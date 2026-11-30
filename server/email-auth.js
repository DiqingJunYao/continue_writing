import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { domainToASCII } from "node:url";
import { one, rows, writeTransaction } from "./db.js";
import { AppError, requireObject } from "./model.js";

const LINK_SECONDS = 15 * 60;
const RATE_WINDOW = LINK_SECONDS * 1000;
const MAX_RATE_ENTRIES = 5000;
const ALGORITHM = "aes-256-gcm";
const IV_SIZE = 12;
const TAG_SIZE = 16;

function invalidLink() {
  return new AppError(
    "invalid-argument",
    "This link is invalid, expired, or was already used. Open it in the browser that requested it, or request a new one.",
  );
}

function sha256(token) {
  return createHash("sha256").update(token).digest("hex");
}

function sealLink(key, context, payload) {
  const iv = randomBytes(IV_SIZE);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_SIZE });
  cipher.setAAD(context);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

function openLink(key, context, token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,2048}$/.test(token)) throw invalidLink();
  const bytes = Buffer.from(token, "base64url");
  // A link must have exactly one textual representation for the replay digest.
  if (bytes.toString("base64url") !== token) throw invalidLink();
  try {
    const decipher = createDecipheriv(ALGORITHM, key, bytes.subarray(0, IV_SIZE), {
      authTagLength: TAG_SIZE,
    });
    decipher.setAAD(context);
    decipher.setAuthTag(bytes.subarray(IV_SIZE, IV_SIZE + TAG_SIZE));
    const cleartext = Buffer.concat([
      decipher.update(bytes.subarray(IV_SIZE + TAG_SIZE)), decipher.final(),
    ]);
    return JSON.parse(cleartext.toString("utf8"));
  } catch {
    throw invalidLink();
  }
}

function cleanEmail(value) {
  const recipient = typeof value === "string" ? value.trim() : "";
  const [local, domain, extra] = recipient.split("@");
  const asciiDomain = domain ? domainToASCII(domain).toLowerCase() : "";
  const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const localPart = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
  const validDomain = asciiDomain.includes(".") && asciiDomain.split(".").every((label) => domainLabel.test(label));
  if (extra !== undefined || !localPart.test(local) || local.length > 64 || !validDomain
    || /[/:?#%\\\[\]]/.test(domain)
    || local.length + asciiDomain.length + 1 > 254 || /[\s\x00-\x1f\x7f]/.test(recipient)) {
    throw new AppError("invalid-argument", "Enter a valid email address.");
  }
  return `${local}@${asciiDomain}`;
}

function cleanDisplayName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new AppError("invalid-argument", "Display name must be 80 characters or fewer.");
  }
  return name;
}

function makeSendLimiter(key) {
  const entries = new Map();
  let lastCleanup = 0;

  return (ip, address) => {
    const now = Date.now();
    if (now - lastCleanup >= 60_000 || entries.size >= MAX_RATE_ENTRIES - 2) {
      for (const [id, entry] of entries) {
        if (entry.expiresAt <= now) entries.delete(id);
      }
      lastCleanup = now;
    }
    const addressKey = createHmac("sha256", key).update(`branchline:email-rate:${address.toLowerCase()}`).digest("hex");
    const checks = [[`address:${addressKey}`, 3], [`ip:${ip}`, 12]].map(([id, maximum]) => {
      const entry = entries.get(id);
      return [id, maximum, entry?.expiresAt > now ? entry : { count: 0, expiresAt: now + RATE_WINDOW }];
    });
    if (entries.size >= MAX_RATE_ENTRIES - 2 || checks.some(([, maximum, entry]) => entry.count >= maximum)) {
      throw new AppError("resource-exhausted", "Too many email sign-in requests. Please try again later.");
    }
    for (const [id, , entry] of checks) entries.set(id, { ...entry, count: entry.count + 1 });
  };
}

function checkReauth(current, expectedUser) {
  if (!current || current.provider !== "email" || (expectedUser !== undefined && current.id !== expectedUser)) {
    throw new AppError("unauthenticated", "Your sign-in changed. Sign in again to confirm your email.");
  }
}

function requireSignedOut(current) {
  if (current) {
    throw new AppError("failed-precondition", "You are already signed in. Sign out to switch accounts.");
  }
}

export function registerEmailAuth(app, { key, sendVerification, pool, origin, challengeCookie, session }) {
  const context = Buffer.from(`branchline.email.1\0${origin}`, "utf8");
  const limitSend = makeSendLimiter(key);

  app.post("/api/auth/email/start", async (request, reply) => {
    const body = requireObject(request.body ?? {});
    const mode = body.mode ?? "signin";
    if (!["signin", "signup", "reauth"].includes(mode)) {
      throw new AppError("invalid-argument", "Choose a valid email sign-in mode.");
    }
    const current = await session.read(pool, request);
    let email, displayName, sessionHash, userId;
    if (mode === "reauth") {
      checkReauth(current, request.headers["x-branchline-user"]);
      const account = await one(pool, "SELECT email FROM emailAccounts WHERE userId = ?", [current.id]);
      if (!account) throw new AppError("unauthenticated", "Your email sign-in could not be confirmed.");
      email = account.email;
      sessionHash = session.hash(request);
      userId = current.id;
    } else {
      requireSignedOut(current);
      email = cleanEmail(body.email);
      if (mode === "signup") displayName = cleanDisplayName(body.displayName);
    }

    limitSend(request.ip, email);
    const challenge = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + LINK_SECONDS * 1000;
    const token = sealLink(key, context, {
      email, displayName, mode, sessionHash, userId, expiresAt, browserHash: sha256(challenge),
    });
    // Unverified attempts exist only in the encrypted link and browser cookie.
    try {
      await sendVerification({ email, url: `${origin}/#email-verify/${token}`, mode });
    } catch {
      request.log.warn("Email sign-in delivery failed");
      throw new AppError("unavailable", "The email could not be sent right now. Please try again.");
    }
    reply.setCookie(challengeCookie.name, challenge, { ...challengeCookie.options, maxAge: LINK_SECONDS });
    return reply.code(202).send({ sent: true });
  });

  app.post("/api/auth/email/verify", async (request, reply) => {
    const { token } = requireObject(request.body ?? {});
    const link = openLink(key, context, token);
    if (link.expiresAt <= Date.now() || challengeCookie.hash(request) !== link.browserHash) {
      throw invalidLink();
    }
    const tokenHash = sha256(token);
    const verified = await writeTransaction(pool, async (db) => {
      if (link.expiresAt <= Date.now()
        || await one(db, "SELECT tokenHash FROM usedEmailLinks WHERE tokenHash = ?", [tokenHash])) {
        throw invalidLink();
      }
      const current = await session.read(db, request);
      const account = await one(db, "SELECT userId FROM emailAccounts WHERE email = ?", [link.email]);
      let userId = account?.userId;
      if (link.mode === "reauth") {
        checkReauth(current, link.userId);
        if (session.hash(request) !== link.sessionHash || userId !== current.id) {
          throw new AppError("unauthenticated", "Your sign-in changed. Request a new confirmation email.");
        }
        await rows(db, "DELETE FROM sessions WHERE tokenHash = ?", [link.sessionHash]);
      } else {
        requireSignedOut(current);
        if (!userId) {
          if (link.mode !== "signup") {
            throw new AppError("not-found", "No Branchline account uses this email yet. Choose Sign up to create one.");
          }
          userId = await session.createProfile(db, { name: link.displayName || "Branchline writer" });
          await rows(db, "INSERT INTO emailAccounts (email, userId) VALUES (?, ?)", [link.email, userId]);
        }
      }
      await rows(db, "DELETE FROM usedEmailLinks WHERE expiresAt <= UTC_TIMESTAMP(3) LIMIT 100");
      await rows(db, "INSERT INTO usedEmailLinks (tokenHash, expiresAt) VALUES (?, ?)", [tokenHash, new Date(link.expiresAt)]);
      const sessionToken = await session.create(db, userId, "email");
      const profile = await one(db, "SELECT id, name, avatarUrl FROM users WHERE id = ?", [userId]);
      return {
        sessionToken,
        user: session.present({ ...profile, provider: "email", authAt: new Date() }),
      };
    });

    reply.clearCookie(challengeCookie.name, challengeCookie.options);
    session.receive(reply, verified.sessionToken);
    return { mode: link.mode, user: verified.user };
  });
}
