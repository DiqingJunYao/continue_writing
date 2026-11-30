import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createPool, migrate, rows, writeTransaction } from "../server/db.js";
import { buildApp } from "../server/index.js";

const origin = "http://127.0.0.1:4173";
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

async function fixtures(t) {
  const users = ["Author", "Reader", "Other reader"].map((name) => ({
    id: randomUUID(), name, token: randomBytes(32).toString("base64url"),
  }));
  const ids = users.map(({ id }) => id);
  const app = await buildApp({
    pool,
    env: { NODE_ENV: "test", PUBLIC_ORIGIN: origin },
    providers: {},
  });
  t.after(async () => {
    await app.close();
    await writeTransaction(pool, async (db) => {
      await rows(db, "DELETE FROM stories WHERE authorId IN (?, ?, ?) ORDER BY level DESC", ids);
      await rows(db, "DELETE FROM users WHERE id IN (?, ?, ?)", ids);
    });
  });
  await writeTransaction(pool, async (db) => {
    for (const { id, name, token } of users) {
      await rows(db, `
        INSERT INTO users (id, name, handle, initials, tone, bio, avatarUrl)
        VALUES (?, ?, '@writer', 'WR', 'green', 'A public writer bio.', '')`, [id, name]);
      await rows(db, `
        INSERT INTO sessions (tokenHash, userId, provider, authAt, expiresAt)
        VALUES (?, ?, 'google', UTC_TIMESTAMP(3), TIMESTAMPADD(DAY, 1, UTC_TIMESTAMP(3)))`, [
        createHash("sha256").update(token).digest("hex"), id,
      ]);
    }
  });

  function request(name, data, session) {
    return app.inject({
      method: "POST",
      url: `/api/actions/${name}`,
      headers: {
        origin,
        ...(session ? { cookie: `branchline-session=${session.token}`, "x-branchline-user": session.id } : {}),
      },
      payload: data,
    });
  }
  async function action(name, data, session) {
    const response = await request(name, data, session);
    assert.equal(response.statusCode, 200, response.body);
    return response.json().result;
  }
  return { users, request, action };
}

test("public chapter lists page by creation time beyond the reader snapshot", { skip }, async (t) => {
  const { users: [author, other], request, action } = await fixtures(t);
  const published = Array.from({ length: 45 }, (_, index) => ({
    id: `${author.id}-${String(index).padStart(2, "0")}`,
    authorId: author.id,
    status: "active",
    createdAt: index < 10 ? "2000-01-01 15:00:00.000" : "2000-01-01 15:00:00.001",
    updatedAt: index === 0 ? "2000-03-01 15:00:00.000" : "2000-02-01 15:00:00.000",
  }));
  const hidden = ["draft", "reported", "deleted"].map((status) => ({
    id: `${author.id}-${status}`, authorId: author.id, status,
    createdAt: "2000-04-01 15:00:00.000", updatedAt: "2000-04-01 15:00:00.000",
  }));
  const newerStories = Array.from({ length: 501 }, (_, index) => ({
    id: `${other.id}-${index}`, authorId: other.id, status: "active",
    createdAt: "2001-01-01 15:00:00.000", updatedAt: "2001-01-01 15:00:00.000",
  }));
  const stories = [...published, ...hidden, ...newerStories];
  await writeTransaction(pool, (db) => rows(db, `
    INSERT INTO stories (id, rootId, level, authorId, status, title, deck, genre, body, createdAt, updatedAt)
    VALUES ${stories.map(() => "(?, ?, 0, ?, ?, 'A fixture chapter', '', 'Fantasy', 'Fixture body', ?, ?)").join(", ")}`,
  stories.flatMap(({ id, authorId, status, createdAt, updatedAt }) => [id, id, authorId, status, createdAt, updatedAt])));

  const bootstrap = await action("bootstrap", {});
  assert.ok(!bootstrap.stories.some((story) => story.authorId === author.id));
  const first = await action("getPublicProfile", { userId: author.id });
  assert.equal(first.profile.id, author.id);
  assert.equal(first.profile.bio, "A public writer bio.");
  assert.equal(first.isFollowing, false);
  assert.equal(first.followersCount, 0);
  assert.ok(first.nextCursor, "the first page points to older chapters");
  const next = await action("getPublicProfile", { userId: author.id, cursor: first.nextCursor });
  assert.equal(next.nextCursor, null);
  const visible = [...first.stories, ...next.stories];
  assert.deepEqual(visible.map(({ id }) => id), published.map(({ id }) => id).reverse());
  assert.ok(visible.every(({ status }) => status === "active"));
  assert.equal((await request("getPublicProfile", { userId: randomUUID() })).statusCode, 404);
  assert.equal((await request("getPublicProfile", {
    userId: author.id, cursor: { id: published[0].id, createdAt: "last summer" },
  })).statusCode, 400);

  const [target, sibling, child] = published;
  const [draft, ancestor] = hidden;
  await writeTransaction(pool, async (db) => {
    await rows(db, "UPDATE stories SET title = 'Reported chapter', body = '', updatedAt = updatedAt WHERE id = ?", [ancestor.id]);
    await rows(db, `
      UPDATE stories SET parentId = ?, rootId = ?, level = 1, updatedAt = updatedAt WHERE id IN (?, ?)`,
    [ancestor.id, ancestor.id, target.id, sibling.id]);
    await rows(db, `
      UPDATE stories SET parentId = ?, rootId = ?, level = 2, updatedAt = updatedAt WHERE id IN (?, ?)`,
    [target.id, ancestor.id, child.id, draft.id]);
  });
  const context = await action("getStoryContext", { storyId: target.id });
  assert.deepEqual(new Set(context.stories.map(({ id }) => id)), new Set([
    ancestor.id, target.id, sibling.id, child.id,
  ]));
  const redacted = context.stories.find(({ id }) => id === ancestor.id);
  assert.equal(redacted.status, "reported");
  assert.equal(redacted.body, "");
  assert.ok(context.users.some(({ id }) => id === author.id));
  assert.equal((await request("getStoryContext", { storyId: draft.id })).statusCode, 404);
});

test("large branch neighborhoods select the most liked and newest versions before the cutoff", { skip }, async (t) => {
  const { users: [author, reader], action } = await fixtures(t);
  const parentId = `${author.id}-parent`;
  const versionIds = Array.from({ length: 102 }, (_, index) => `${author.id}-version-${index}`);
  await writeTransaction(pool, async (db) => {
    await rows(db, `
      INSERT INTO stories (id, rootId, level, authorId, status, title, deck, genre, body)
      VALUES (?, ?, 0, ?, 'active', 'Ranking test parent', '', 'Fantasy', 'Fixture body')`,
    [parentId, parentId, author.id]);
    await rows(db, `
      INSERT INTO stories (id, parentId, rootId, level, authorId, status, title, deck, genre, body, createdAt)
      VALUES ${versionIds.map(() => "(?, ?, ?, 1, ?, 'active', 'Ranking test version', '', 'Fantasy', 'Fixture body', ?)").join(", ")}`,
    versionIds.flatMap((id, index) => [id, parentId, parentId, author.id, `2000-01-01 15:00:00.${String(index).padStart(3, "0")}`]));
    await rows(db, "INSERT INTO storyLikes (storyId, userId) VALUES (?, ?)", [versionIds[0], reader.id]);
  });

  const expectedIds = new Set([versionIds[0], ...versionIds.slice(3)]);
  for (const storyId of [parentId, versionIds.at(-1)]) {
    const context = await action("getStoryContext", { storyId });
    const versions = context.stories.filter((story) => story.parentId === parentId);
    assert.equal(versions.length, expectedIds.size, `ranked version count for ${storyId}`);
    assert.deepEqual(new Set(versions.map((story) => story.id)), expectedIds);
    assert.equal(Number(versions.find((story) => story.id === versionIds[0]).likes), 1);
  }
});

test("follows notify only the recipient, resist repeats, and disappear when the reader erases their account", { skip }, async (t) => {
  const { users: [author, reader, other], request, action } = await fixtures(t);
  const target = { userId: author.id, following: true };
  assert.equal((await request("setFollow", target)).statusCode, 401);
  assert.equal((await request("setFollow", target, author)).statusCode, 400);
  assert.equal((await request("setFollow", { ...target, following: "true" }, reader)).statusCode, 400);
  assert.equal((await request("setFollow", { ...target, userId: randomUUID() }, reader)).statusCode, 404);

  const follows = await Promise.all([action("setFollow", target, reader), action("setFollow", target, reader)]);
  for (const result of follows) {
    assert.equal(result.isFollowing, true);
    assert.equal(result.followersCount, 1);
  }
  const readerView = await action("getPublicProfile", { userId: author.id }, reader);
  assert.equal(readerView.isFollowing, true);
  assert.equal(readerView.followersCount, 1);
  assert.deepEqual(readerView.stories, [], "writers can be followed before writing any chapters");
  const guestView = await action("getPublicProfile", { userId: author.id });
  assert.equal(guestView.isFollowing, false);
  assert.equal(guestView.followersCount, 1);

  const inbox = await action("bootstrap", {}, author);
  assert.equal(inbox.unreadCount, 1);
  assert.equal(inbox.notifications.length, 1);
  const [notification] = inbox.notifications;
  assert.equal(notification.type, "follow");
  assert.equal(notification.actorId, reader.id);
  assert.equal(notification.recipientId, author.id);
  assert.equal(notification.storyId, null);
  assert.equal(notification.targetStoryId, null);
  assert.equal(notification.read, false);
  assert.ok(inbox.users.some(({ id }) => id === reader.id));
  assert.deepEqual((await action("bootstrap", {}, other)).notifications, []);
  assert.deepEqual((await action("bootstrap", {})).notifications, []);
  assert.deepEqual(await action("markNotificationsRead", { notificationIds: [notification.id] }, other), { updated: 0 });
  assert.deepEqual(await action("markNotificationsRead", { notificationIds: [notification.id] }, author), { updated: 1 });

  for (let attempt = 0; attempt < 2; attempt++) {
    const unfollowed = await action("setFollow", { ...target, following: false }, reader);
    assert.equal(unfollowed.isFollowing, false);
    assert.equal(unfollowed.followersCount, 0);
  }
  await action("setFollow", target, reader);
  const readInbox = await action("bootstrap", {}, author);
  assert.equal(readInbox.unreadCount, 0);
  assert.deepEqual(readInbox.notifications.map(({ id, read }) => ({ id, read })), [{ id: notification.id, read: true }]);

  const deletion = await action("deleteAccount", {}, reader);
  assert.equal(deletion.deleted, true);
  assert.equal((await action("getPublicProfile", { userId: author.id })).followersCount, 0);
  assert.deepEqual((await action("bootstrap", {}, author)).notifications, []);
});
