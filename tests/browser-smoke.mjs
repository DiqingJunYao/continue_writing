import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright-core";
import { buildApp } from "../server/index.js";
import { createPool, migrate, one, rows, writeTransaction } from "../server/db.js";
import { seed } from "../server/seed.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test")) {
  throw new Error("Set TEST_DATABASE_URL to a dedicated MySQL database ending in _test.");
}
const pool = createPool({ DATABASE_URL: databaseUrl });
const port = Number(process.env.TEST_PORT || 4179);
const origin = `http://127.0.0.1:${port}`;
const subject = randomUUID();
const emailAddress = `writer-${subject}@example.test`;
const verificationMail = [];
const providerForTest = (name) => ({
  start({ redirectUri, state }) {
    const callback = new URL(redirectUri);
    callback.search = new URLSearchParams({ state, code: "browser-test" });
    return callback;
  },
  identity({ callbackUrl }) {
    assert.equal(callbackUrl.searchParams.get("code"), "browser-test");
    return { subject, name: `Browser ${name} Writer` };
  },
});
let server;
let browser;
let page;
let schemaReady = false;
const browserErrors = [];

async function completeOAuth(provider, targetPage = page) {
  await targetPage.locator(`[data-oauth="${provider}"]`).click();
  await targetPage.locator('[data-action="user-menu"]').waitFor({ state: "visible", timeout: 20_000 });
}

async function signOutFromUi() {
  await page.locator('[data-action="user-menu"]').click();
  await page.locator('#app-dialog [data-action="sign-out"]').click();
  await page.locator('header [data-action="sign-in"]').waitFor({ state: "visible", timeout: 20_000 });
}

async function assertNoSeriousAccessibilityViolations(label) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const violations = results.violations
    .filter((violation) => violation.impact === "critical" || violation.impact === "serious")
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target.join(" "))
    }));
  assert.deepEqual(violations, [], `${label}: ${JSON.stringify(violations)}`);
}

async function assertVersionRanking() {
  const parentId = "seed_house";
  const favorite = { id: randomUUID(), title: "Community favorite", createdAt: "2020-01-01", updatedAt: "2020-01-01" };
  const newestTie = { id: randomUUID(), title: "Newer tied version", createdAt: "2020-03-01", updatedAt: "2020-03-01" };
  const olderTie = { id: randomUUID(), title: "Older tied version", createdAt: "2020-02-01", updatedAt: "2020-04-01" };
  const ranked = [favorite, newestTie, olderTie];

  await writeTransaction(pool, async (db) => {
    for (const chapter of [olderTie, newestTie, favorite]) {
      await rows(db, `
        INSERT INTO stories (id, parentId, rootId, level, authorId, status, title, deck, genre, body, createdAt, updatedAt)
        VALUES (?, ?, ?, 1, 'demo_imani', 'active', ?, '', 'Fantasy', 'A short variation for the reader test.', ?, ?)`,
      [chapter.id, parentId, parentId, chapter.title, chapter.createdAt, chapter.updatedAt]);
    }
    await rows(db, "INSERT INTO storyLikes (storyId, userId) VALUES (?, 'demo_nora'), (?, 'demo_jules'), (?, 'demo_nora'), (?, 'demo_nora')", [favorite.id, favorite.id, newestTie.id, olderTie.id]);
  });

  let context;
  try {
    context = await browser.newContext({ reducedMotion: "reduce" });
    const reader = await context.newPage();
    await reader.addInitScript(({ parentId, olderId }) => {
      localStorage.setItem("branchline-preferred-branches-v1", JSON.stringify({ [parentId]: olderId }));
    }, { parentId, olderId: olderTie.id });
    await reader.goto(`${origin}/#story/${parentId}`);

    const orderedTitles = ranked.map(({ title }) => title);
    const sidebar = reader.locator(".mini-branch-list [data-select-child]");
    await sidebar.first().waitFor();
    assert.deepEqual(await sidebar.allTextContents(), orderedTitles, "sidebar ranks by likes, then by creation time");
    await reader.locator('[data-action="pick-branch"]').click();
    const picker = reader.locator(".branch-picker-list [data-choose-branch]");
    await picker.first().waitFor();
    assert.deepEqual(await picker.allTextContents(), orderedTitles, "picker follows the sidebar order");
    await reader.keyboard.press("Escape");

    await reader.locator("#story-card").focus();
    await reader.keyboard.press("ArrowDown");
    await reader.waitForURL(`**/#story/${favorite.id}`);
    await reader.locator(".version-text").filter({ hasText: "Version 1 of 3" }).waitFor();
    assert.equal(await reader.locator('[data-story-nav="left"]').isDisabled(), true);

    for (const chapter of [newestTie, olderTie]) {
      await reader.locator('[data-story-nav="right"]').click();
      await reader.waitForURL(`**/#story/${chapter.id}`);
      await reader.locator("#story-title").filter({ hasText: chapter.title }).waitFor();
    }
    assert.equal(await reader.locator('[data-story-nav="right"]').isDisabled(), true);
    await reader.locator('[data-story-nav="left"]').click();
    await reader.waitForURL(`**/#story/${newestTie.id}`);
    await reader.locator(".version-text").filter({ hasText: "Version 2 of 3" }).waitFor();

    await reader.route("**/api/actions/bootstrap", async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.result.stories = payload.result.stories.filter((story) => story.id !== favorite.id);
      payload.result.truncated = true;
      await route.fulfill({ response, json: payload });
    });
    await reader.goto(`${origin}/?limited=1#story/${parentId}`);
    await sidebar.first().filter({ hasText: favorite.title }).waitFor();
    assert.deepEqual(await sidebar.allTextContents(), orderedTitles, "the ranked branch includes versions outside the initial reader snapshot");
  } finally {
    await writeTransaction(pool, (db) => rows(db, "DELETE FROM stories WHERE id IN (?, ?, ?)", ranked.map(({ id }) => id)));
    await context?.close();
  }
}

async function assertEmailSignIn() {
  await page.goto(`${origin}/#story`, { waitUntil: "networkidle" });
  await page.locator('header [data-action="sign-up"]').click();
  await page.getByRole("heading", { name: "Sign up for Branchline" }).waitFor();
  const form = page.locator("#email-sign-in-form");
  await form.locator('[name="email"]').fill(emailAddress);
  await form.locator('[name="displayName"]').fill("Browser Email Writer");
  await assertNoSeriousAccessibilityViolations("email sign-up dialog");
  await form.getByRole("button", { name: "Send verification link" }).click();
  await form.getByRole("status").filter({ hasText: /check your email/i }).waitFor();
  const message = verificationMail.at(-1);
  assert.equal(message?.email, emailAddress);
  assert.equal(message.mode, "signup");
  const emailAccount = () => one(pool, "SELECT userId FROM emailAccounts WHERE email = ?", [emailAddress]);
  assert.equal(await emailAccount(), null, "sending the link must not create an email account");

  await page.goto(message.url);
  const confirm = page.getByRole("button", { name: "Verify email and continue" });
  await confirm.waitFor();
  assert.equal(await emailAccount(), null, "loading the verification page must not create an account");
  await confirm.click();
  await page.locator('header [data-action="user-menu"]').waitFor();
  const verified = await emailAccount();
  assert.ok(verified?.userId);
  assert.doesNotMatch(page.url(), /#email-verify\//);

  await signOutFromUi();
  await page.locator('header [data-action="sign-in"]').click();
  await form.getByRole("button", { name: "Send sign-in link" }).waitFor();
  assert.equal(await form.locator('[name="displayName"]').count(), 0);
  await form.locator('[name="email"]').fill(emailAddress);
  await form.getByRole("button", { name: "Send sign-in link" }).click();
  await form.getByRole("status").filter({ hasText: /check your email/i }).waitFor();
  const returning = verificationMail.at(-1);
  assert.equal(returning.mode, "signin");
  await page.goto(returning.url);
  await confirm.click();
  await page.locator('header [data-action="user-menu"]').waitFor();
  const session = await (await page.request.get(`${origin}/api/session`)).json();
  assert.equal(session.user.uid, verified.userId);

  await rows(pool, "UPDATE sessions SET authAt = TIMESTAMPADD(MINUTE, -10, UTC_TIMESTAMP(3)) WHERE userId = ?", [verified.userId]);
  await page.locator('header a[href="#profile"]').click();
  await page.locator('main [data-action="account-data"]').click();
  await page.locator('#app-dialog [data-action="delete-account"]').click();
  await page.getByText(/check your email/i).waitFor();
  const confirmation = verificationMail.at(-1);
  assert.equal(confirmation?.mode, "reauth");
  await page.goto(confirmation.url);
  await confirm.click();
  await page.locator('main [data-action="account-data"]').waitFor();
  await page.locator('main [data-action="account-data"]').click();
  await page.locator('#app-dialog [data-action="delete-account"]').click();
  await page.locator('header [data-action="sign-in"]').waitFor();
  assert.equal(await emailAccount(), null, "account deletion removes the verified address");
}

async function assertEmailFormsWithoutDelivery() {
  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.providers = payload.providers.filter((provider) => provider !== "email");
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`${origin}/?email-unavailable=1#story`, { waitUntil: "networkidle" });
  await page.locator('header [data-action="sign-in"]').click();
  const dialog = page.locator("#app-dialog[open]");
  const form = dialog.locator("#email-sign-in-form");
  await form.getByLabel("Email address").waitFor();
  await dialog.getByText("Email delivery is currently unavailable.").waitFor();
  assert.equal(await form.getByRole("button", { name: "Send sign-in link" }).isDisabled(), true);

  await dialog.locator('[data-action="auth-switch"][data-mode="signup"]').click();
  await dialog.getByRole("heading", { name: "Sign up for Branchline" }).waitFor();
  await form.getByLabel("Email address").waitFor();
  assert.equal(await form.getByRole("button", { name: "Send verification link" }).isDisabled(), true);

  await dialog.locator('[data-action="auth-switch"][data-mode="signin"]').click();
  await dialog.getByRole("heading", { name: "Sign in to Branchline" }).waitFor();
}

try {
  await migrate(pool);
  schemaReady = true;
  await seed(pool);
  server = await buildApp({
    pool,
    env: { PUBLIC_ORIGIN: origin },
    providers: { google: providerForTest("Google"), facebook: providerForTest("Facebook") },
    emailAuth: {
      key: Buffer.alloc(32, 44),
      sendVerification: async (message) => { verificationMail.push(message); },
    },
  });
  await server.listen({ port, host: "127.0.0.1" });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/snap/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({ reducedMotion: "reduce" });
  page = await context.newPage();
  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText || "request failed";
    // A successful popup closes while its document is still settling.
    if (failure === "net::ERR_ABORTED" && request.isNavigationRequest()) return;
    browserErrors.push(`request: ${request.url()} (${failure})`);
  });
  await assertVersionRanking();
  await page.goto(`${origin}/#story/seed_lightkeeper`, { waitUntil: "networkidle" });
  await page.locator("#story-card").waitFor({ state: "visible", timeout: 20_000 });

  const title = await page.locator("#story-title").textContent();
  assert(title?.trim(), "a seeded story title should render");
  assert.match(
    (await page.locator('[data-action="open-comments"]').textContent()) || "",
    /1/,
    "an unopened story must use its persisted comment counter"
  );
  assert.equal(await page.locator(".root-card").count(), 2, "both independent root stories should render");
  assert.equal(await page.locator('[data-story-nav="left"]:not([disabled])').count(), 0, "independent roots are not alternate versions");
  assert.equal(await page.locator('[data-story-nav="right"]:not([disabled])').count(), 0, "independent roots are not alternate versions");
  await assertNoSeriousAccessibilityViolations("guest reader");

  await page.locator("#story-card a.author-line").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Nora Vale" }).waitFor();
  const publishedChapter = page.getByRole("link", { name: title.trim(), exact: true });
  await publishedChapter.waitFor();
  await assertNoSeriousAccessibilityViolations("public writer profile");
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await page.locator("#app-dialog[open]").getByText("Sign in to follow this writer.").waitFor();
  await page.keyboard.press("Escape");
  await publishedChapter.click();
  await page.locator("#story-title").filter({ hasText: title.trim() }).waitFor();

  await page.locator("#story-card").focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForURL(/#story\/seed_signal$/);
  assert.equal((await page.locator("#story-title").textContent())?.trim(), "A Signal in the Fog");
  await page.locator("#story-card").focus();
  await page.keyboard.press("ArrowUp");
  await page.locator("#story-title").filter({ hasText: title.trim() }).waitFor({ state: "visible" });

  await page.locator('[data-action="open-comments"]').click();
  await page.locator("#comments-dialog[open]").waitFor({ state: "visible" });
  assert.match(await page.locator("#comments-dialog").textContent(), /Sign in to join/i);
  await page.locator("#comments-dialog").getByRole("link", { name: "Imani Cross", exact: true }).click();
  await page.getByRole("heading", { name: "Imani Cross" }).waitFor();
  await page.goBack();
  await page.locator("#story-title").filter({ hasText: title.trim() }).waitFor();

  await page.locator('[data-action="continue-story"]').first().click();
  await page.locator("#app-dialog[open]").waitFor({ state: "visible" });
  assert.match(await page.locator("#app-dialog").textContent(), /Continue with Google/i);
  assert.match(await page.locator("#app-dialog").textContent(), /Continue with Facebook/i);
  await completeOAuth("google");

  await page.locator("#story-editor").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await page.locator(".reference-panel").textContent(), new RegExp(title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await page.locator("#story-title-input").fill("Browser Continuation");
  await page.locator("#story-deck-input").fill("A continuation created through the complete browser flow.");
  await page.locator("#story-body-input").fill("We go to a new sea at dawn.");
  assert.equal(
    await page.locator("#story-editor").evaluate((form) => form.checkValidity()),
    true,
    "the native form must accept a short chapter that satisfies the eight-word rule"
  );
  await page.locator("#story-body-input").fill("The browser writer opened another door and followed the quiet light into a future no one had named before.");
  const unsavedBeforeSessionRefresh = await page.locator("#story-editor").evaluate((form) => ({
    title: form.elements.title.value,
    deck: form.elements.deck.value,
    body: form.elements.body.value
  }));
  await page.evaluate(async () => {
    const client = await import("./backend-client.js");
    await client.refreshSession();
  });
  await page.waitForTimeout(300);
  assert.equal(await page.locator("#story-editor").count(), 1, "same-user session refresh must preserve the editor");
  assert.deepEqual(
    await page.locator("#story-editor").evaluate((form) => ({
      title: form.elements.title.value,
      deck: form.elements.deck.value,
      body: form.elements.body.value
    })),
    unsavedBeforeSessionRefresh,
    "same-user session refresh must preserve unsaved writing"
  );
  const editorState = await page.locator("#story-editor").evaluate((form) => ({
    valid: form.checkValidity(),
    mode: form.dataset.mode,
    storyId: form.dataset.storyId,
    submitDisabled: form.querySelector('button[type="submit"]')?.disabled || false
  }));
  assert.equal(editorState.valid, true, JSON.stringify(editorState));
  await page.locator("#story-editor button[type=submit]").click();
  try {
    await page.locator("#story-title").filter({ hasText: "Browser Continuation" }).waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      hash: location.hash,
      main: document.querySelector("main")?.innerText.slice(0, 1500),
      toasts: [...document.querySelectorAll(".toast")].map((item) => item.innerText),
      formPresent: Boolean(document.querySelector("#story-editor"))
    }));
    throw new Error(`Continuation was not published: ${JSON.stringify({ editorState, diagnostic })}`, { cause: error });
  }
  const continuationUrl = page.url();

  await page.locator('[data-action="like-story"]').click();
  await page.locator('[data-action="like-story"][aria-pressed="true"]').waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-action="open-comments"]').click();
  await page.locator("#comment-text").fill("This comment was saved by the shared backend.");
  await page.locator("#comment-form button[type=submit]").click();
  const savedComment = page.locator("#comments-dialog .comment-row").filter({ hasText: "This comment was saved" });
  await savedComment.locator(".comment-text").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator("#comment-text").fill("An unfinished comment that should survive a reply action.");
  await savedComment.locator("[data-comment-reply]").click();
  assert.equal(
    await page.locator("#comment-text").inputValue(),
    "An unfinished comment that should survive a reply action.",
    "opening a reply must preserve the comment draft"
  );
  await page.locator(".inline-reply-form textarea").fill("An unfinished reply that should survive the same action.");
  await savedComment.locator("[data-comment-reply]").click();
  assert.equal(
    await page.locator(".inline-reply-form textarea").inputValue(),
    "An unfinished reply that should survive the same action.",
    "rebuilding the thread must preserve the reply draft"
  );
  await page.locator('[data-action="close-comments"]').click();

  await page.goto(`${origin}/#profile`, { waitUntil: "networkidle" });
  await page.locator(".story-list-card").filter({ hasText: "Browser Continuation" }).waitFor({ state: "visible" });
  await assertNoSeriousAccessibilityViolations("member profile");
  await signOutFromUi();

  await page.locator('header [data-action="sign-in"]').click();
  await page.locator("#app-dialog[open]").waitFor({ state: "visible" });
  await completeOAuth("facebook");
  assert.match(await page.locator("header").textContent(), /My stories/i);

  const recipientContext = await browser.newContext({ reducedMotion: "reduce" });
  const recipientPage = await recipientContext.newPage();
  await recipientPage.goto(continuationUrl);
  await recipientPage.locator('header [data-action="sign-in"]').click();
  await completeOAuth("google", recipientPage);
  await recipientPage.locator("#story-card a.author-line").click();
  await recipientPage.getByRole("link", { name: "Manage my stories" }).waitFor();
  assert.equal(await recipientPage.locator('[data-action="toggle-follow"]').count(), 0, "writers cannot follow themselves");

  await page.goto(continuationUrl);
  await page.locator("#story-card a.author-line").click();
  await page.getByRole("heading", { name: "Browser Google Writer" }).waitFor();
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await page.getByRole("button", { name: "Unfollow", exact: true }).waitFor();
  assert.equal(await page.locator(".public-profile-followers").textContent(), "1 follower");

  await recipientPage.locator('header [data-action="open-inbox"]').click();
  const followNotice = recipientPage.getByRole("link", { name: "Browser Facebook Writer started following you" });
  await followNotice.waitFor();
  await followNotice.click();
  await recipientPage.getByRole("heading", { name: "Browser Facebook Writer" }).waitFor();
  await recipientPage.getByText("This writer has no published chapters yet.").waitFor();
  await recipientContext.close();

  await page.locator('header a[href="#profile"]').click();
  await page.locator('main [data-action="account-data"]').click();
  await page.locator('#app-dialog [data-action="delete-account"]').click();
  await page.locator('header [data-action="sign-in"]').waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await one(pool, "SELECT userId FROM oauthAccounts WHERE provider = 'facebook' AND subject = ?", [subject]), null);

  await assertEmailSignIn();

  await page.goto(`${origin}/#write/start`, { waitUntil: "networkidle" });
  await page.locator(".auth-wall").waitFor({ state: "visible" });
  assert.match(await page.locator("main").textContent(), /Sign in to Branchline/i);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/#story`, { waitUntil: "networkidle" });
  await page.locator("#story-card").waitFor({ state: "visible" });
  const mobileLayout = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  assert(mobileLayout.scrollWidth <= mobileLayout.clientWidth + 1, `mobile page overflows: ${JSON.stringify(mobileLayout)}`);
  await assertNoSeriousAccessibilityViolations("mobile guest reader");
  await assertEmailFormsWithoutDelivery();

  assert.deepEqual(browserErrors, [], browserErrors.join("\n"));
  console.log("Branchline Fastify/MySQL browser smoke passed");
} finally {
  try {
    await browser?.close();
    await server?.close();
    if (schemaReady) {
      await writeTransaction(pool, async (db) => {
        const accounts = await rows(db, "SELECT userId FROM oauthAccounts WHERE subject = ? AND provider IN ('google', 'facebook')", [subject]);
        for (const { userId } of accounts) {
          await rows(db, "DELETE FROM stories WHERE authorId = ?", [userId]);
          await rows(db, "DELETE FROM users WHERE id = ?", [userId]);
        }
        await rows(db, "DELETE u FROM users u JOIN emailAccounts e ON e.userId = u.id WHERE e.email = ?", [emailAddress]);
      });
    }
  } finally {
    await pool.end();
  }
}
