import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { buildApp } from "../server/index.js";
import { createPool, migrate, one, rows, writeTransaction } from "../server/db.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !decodeURIComponent(new URL(databaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("The integration test database name must end in _test.");
}
const pool = databaseUrl ? createPool({ ...process.env, DATABASE_URL: databaseUrl }) : null;
const skip = pool ? false : "Set TEST_DATABASE_URL to a dedicated MySQL database ending in _test.";

before(async () => {
  if (pool) await migrate(pool);
});

after(async () => {
  if (pool) await pool.end();
});

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function findCookie(response, name) {
  return [response.headers["set-cookie"]].flat().find((cookie) => cookie?.startsWith(`${name}=`));
}

function cookiePair(cookie) {
  return cookie.split(";", 1)[0];
}

function observeStatements(db, statements) {
  return new Proxy(db, {
    get(target, property) {
      if (property === "getConnection") {
        return async () => observeStatements(await target.getConnection(), statements);
      }
      const method = Reflect.get(target, property, target);
      if (property === "execute" || property === "query") {
        return (sql, ...args) => {
          statements.push(sql);
          return method.call(target, sql, ...args);
        };
      }
      return typeof method === "function" ? method.bind(target) : method;
    },
  });
}

async function fixture(t, { secure = false } = {}) {
  const origin = secure ? "https://branchline.example.test" : "http://127.0.0.1:4173";
  const prefix = secure ? "__Host-branchline-" : "branchline-";
  const fixtureId = randomUUID();
  const email = `Writer-${fixtureId}@example.test`;
  const displayName = `Test Writer ${fixtureId}`;
  const deliveries = [];
  const statements = [];
  const app = await buildApp({
    pool: observeStatements(pool, statements),
    env: { PUBLIC_ORIGIN: origin, NODE_ENV: "test" },
    providers: {},
    emailAuth: {
      key: Buffer.alloc(32, 15),
      async sendVerification(message) {
        deliveries.push(message);
      },
    },
  });

  function parseLink(delivery) {
    const link = new URL(delivery.url);
    assert.equal(link.origin, origin);
    assert.equal(link.pathname, "/");
    assert.equal(link.search, "");
    assert.match(link.hash, /^#email-verify\/[A-Za-z0-9_-]+$/);
    return link.hash.slice("#email-verify/".length);
  }

  t.after(async () => {
    await app.close();
    await writeTransaction(pool, async (db) => {
      const account = await one(db, "SELECT userId FROM emailAccounts WHERE email = ?", [email]);
      if (account) await rows(db, "DELETE FROM users WHERE id = ?", [account.userId]);
      for (const delivery of deliveries) {
        await rows(db, "DELETE FROM usedEmailLinks WHERE tokenHash = ?", [hash(parseLink(delivery))]);
      }
    });
  });

  function post(path, payload, { cookies = [], requestOrigin = origin } = {}) {
    return app.inject({
      method: "POST",
      url: path,
      headers: { origin: requestOrigin, ...(cookies.length ? { cookie: cookies.join("; ") } : {}) },
      payload,
    });
  }

  async function send(payload, sessionCookie) {
    const previousCount = deliveries.length;
    const response = await post("/api/auth/email/start", payload, {
      cookies: sessionCookie ? [sessionCookie] : [],
    });
    assert.equal(response.statusCode, 202, response.body);
    assert.deepEqual(response.json(), { sent: true });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(deliveries.length, previousCount + 1);
    const delivery = deliveries.at(-1);
    assert.equal(delivery.email, email);
    assert.equal(delivery.mode, payload.mode ?? "signin");
    const flow = findCookie(response, `${prefix}email-link`);
    assert.match(flow, /; HttpOnly\b/i);
    assert.match(flow, /; SameSite=Lax\b/i);
    if (secure) assert.match(flow, /; Secure\b/i);
    const token = parseLink(delivery);
    assert(!response.body.includes(token), "the verification token is delivered only by email");
    return { token, flowCookie: cookiePair(flow) };
  }

  function verify(flow, sessionCookie) {
    return post("/api/auth/email/verify", { token: flow.token }, {
      cookies: [flow.flowCookie, sessionCookie].filter(Boolean),
    });
  }

  function signedIn(response) {
    assert.equal(response.statusCode, 200, response.body);
    const cookie = findCookie(response, `${prefix}session`);
    assert.match(cookie, /; HttpOnly\b/i);
    assert.match(cookie, /; SameSite=Lax\b/i);
    if (secure) assert.match(cookie, /; Secure\b/i);
    return cookiePair(cookie);
  }

  async function session(sessionCookie) {
    const response = await app.inject({
      url: "/api/session",
      headers: sessionCookie ? { cookie: sessionCookie } : {},
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }

  return { app, displayName, email, statements, post, send, verify, signedIn, session };
}

test("email verification writes nothing before proof and consumes the link once", { skip }, async (t) => {
  const { app, displayName, email, statements, post, send, verify, signedIn, session } = await fixture(t, { secure: true });
  assert.deepEqual(await session(), { user: null, providers: ["email"] });
  assert.equal((await post("/api/auth/email/start", { email }, { requestOrigin: "https://other.example.test" })).statusCode, 403);
  const login = await send({ email });
  const unregistered = await verify(login);
  assert.equal(unregistered.statusCode, 404, unregistered.body);
  assert.equal((await session(login.flowCookie)).user, null);
  assert.equal(await one(pool, "SELECT userId FROM emailAccounts WHERE email = ?", [email]), null);
  assert.equal(await one(pool, "SELECT tokenHash FROM usedEmailLinks WHERE tokenHash = ?", [hash(login.token)]), null);

  const flow = await send({ mode: "signup", email, displayName });

  // A mail scanner loads the page. URL fragments stay in its browser and the
  // page must wait for a confirmation action to use the verification token.
  const scannerGet = await app.inject({ url: "/", headers: { cookie: flow.flowCookie } });
  assert.equal(scannerGet.statusCode, 200);
  assert.equal((await session(flow.flowCookie)).user, null);
  const tampered = `${flow.token[0] === "A" ? "B" : "A"}${flow.token.slice(1)}`;
  const incorrectCookie = `${flow.flowCookie.split("=")[0]}=${"x".repeat(43)}`;
  for (const invalid of [
    { ...flow, flowCookie: null },
    { ...flow, flowCookie: incorrectCookie },
    { ...flow, token: tampered },
  ]) {
    assert.equal((await verify(invalid)).statusCode, 400);
  }
  const realNow = Date.now;
  const future = t.mock.method(Date, "now", () => realNow() + 16 * 60_000);
  try {
    assert.equal((await verify(flow)).statusCode, 400, "expired links cannot create an account");
  } finally {
    future.mock.restore();
  }

  assert(!statements.some((sql) => /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)), "no persistent writes before successful confirmation");
  assert.equal(await one(pool, "SELECT userId FROM emailAccounts WHERE email = ?", [email]), null);
  assert.equal(await one(pool, "SELECT id FROM users WHERE name = ?", [displayName]), null);
  assert.equal(await one(pool, "SELECT tokenHash FROM usedEmailLinks WHERE tokenHash = ?", [hash(flow.token)]), null);

  const confirmations = await Promise.all([verify(flow), verify(flow)]);
  assert.deepEqual(confirmations.map((response) => response.statusCode).sort(), [200, 400]);
  const confirmed = confirmations.find((response) => response.statusCode === 200);
  assert.equal(confirmed.json().mode, "signup");
  const authCookie = signedIn(confirmed);
  const { user } = await session(authCookie);
  assert.equal(user.provider, "email");
  assert.equal(user.displayName, displayName);
  const stored = await one(pool, "SELECT userId, verifiedAt FROM emailAccounts WHERE email = ?", [email]);
  assert.equal(stored.userId, user.uid);
  assert.ok(stored.verifiedAt);
  assert.equal((await rows(pool, "SELECT tokenHash FROM sessions WHERE userId = ?", [user.uid])).length, 1);
  assert.ok(await one(pool, "SELECT tokenHash FROM usedEmailLinks WHERE tokenHash = ?", [hash(flow.token)]));

  const published = await post("/api/actions/getPublicProfile", { userId: user.uid });
  assert.equal(published.statusCode, 200, published.body);
  assert.equal(published.json().result.profile.name, displayName);
  assert(!published.body.includes(email), "an email address is not part of the public profile");
  assert.equal((await post("/api/actions/deleteAccount", {}, { cookies: [authCookie] })).statusCode, 200);
  assert.equal((await session(authCookie)).user, null);
  assert.equal(await one(pool, "SELECT userId FROM emailAccounts WHERE email = ?", [email]), null);
  assert.equal((await verify(flow)).statusCode, 400, "a used link cannot recreate an erased account");
});

test("signing up with an already verified address keeps the original account", { skip }, async (t) => {
  const { displayName, email, send, verify, signedIn, session } = await fixture(t);
  const first = await send({ mode: "signup", email, displayName });
  const firstUser = (await session(signedIn(await verify(first)))).user;
  const repeat = await send({ mode: "signup", email, displayName: "Different name" });
  const repeatUser = (await session(signedIn(await verify(repeat)))).user;
  assert.equal(repeatUser.uid, firstUser.uid);
  assert.equal(repeatUser.displayName, displayName);
});

test("verified email sign-in keeps the same account and reauth binds to the original session", { skip }, async (t) => {
  const { displayName, email, post, send, verify, signedIn, session } = await fixture(t);
  const first = await send({ mode: "signup", email: email.replace("@example.test", "@EXAMPLE.TEST"), displayName });
  const firstCookie = signedIn(await verify(first));
  const firstUser = (await session(firstCookie)).user;
  assert.equal((await post("/api/auth/signout", {}, { cookies: [firstCookie] })).statusCode, 204);

  const second = await send({ email });
  const returned = await verify(second);
  assert.equal(returned.json().mode, "signin");
  const secondCookie = signedIn(returned);
  const secondUser = (await session(secondCookie)).user;
  assert.equal(secondUser.uid, firstUser.uid);
  assert.equal(secondUser.displayName, displayName);
  await rows(pool, "UPDATE sessions SET authAt = '2000-01-01' WHERE userId = ?", [firstUser.uid]);
  assert.equal((await post("/api/actions/deleteAccount", {}, { cookies: [secondCookie] })).statusCode, 401);

  const reauth = await send({ mode: "reauth" }, secondCookie);
  assert.equal((await verify(reauth, firstCookie)).statusCode, 401);
  const renewed = signedIn(await verify(reauth, secondCookie));
  assert.notEqual(renewed, secondCookie);
  assert.equal((await session(secondCookie)).user, null);
  assert.equal((await session(renewed)).user.uid, firstUser.uid);
  assert.equal((await verify(reauth, secondCookie)).statusCode, 400);
  assert.equal((await post("/api/actions/deleteAccount", {}, { cookies: [renewed] })).statusCode, 200);
  assert.equal(await one(pool, "SELECT userId FROM emailAccounts WHERE email = ?", [email]), null);
});
