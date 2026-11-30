import { clientDates, rows } from "./db.js";
import { AppError, cleanId } from "./model.js";

// A chapter linked from a writer profile may be older than the reader's initial
// snapshot. Fetch its lineage and neighboring versions so it opens in the tree.
export async function getStoryContext(db, viewer, data) {
  const storyId = cleanId(data.storyId, "Chapter ID");
  const uid = viewer?.id ?? null;
  const chapters = await rows(db, `
    WITH RECURSIVE anchor AS (
      SELECT id, parentId, level FROM stories WHERE id = ? AND status <> 'draft'
    ),
    lineage AS (
      SELECT id, parentId, level FROM anchor
      UNION ALL
      SELECT p.id, p.parentId, p.level
      FROM stories p JOIN lineage child ON child.parentId = p.id
      WHERE p.status <> 'draft' AND p.level < child.level
    ),
    rankedChildren AS (
      SELECT s.id FROM stories s JOIN anchor ON s.parentId = anchor.id
      WHERE s.status <> 'draft'
      ORDER BY (SELECT COUNT(*) FROM storyLikes l WHERE l.storyId = s.id) DESC, s.createdAt DESC, s.id DESC
      LIMIT 100
    ),
    rankedSiblings AS (
      SELECT s.id FROM stories s JOIN anchor ON s.parentId = anchor.parentId
      WHERE s.status <> 'draft'
      ORDER BY (SELECT COUNT(*) FROM storyLikes l WHERE l.storyId = s.id) DESC, s.createdAt DESC, s.id DESC
      LIMIT 100
    ),
    context AS (
      SELECT id FROM lineage
      UNION DISTINCT SELECT id FROM rankedChildren
      UNION DISTINCT SELECT id FROM rankedSiblings
    )
    SELECT s.*,
      (SELECT COUNT(*) FROM storyLikes WHERE storyId = s.id) AS likes,
      (SELECT COUNT(*) FROM comments WHERE storyId = s.id AND status = 'active') AS commentCount,
      EXISTS(SELECT 1 FROM storyLikes WHERE storyId = s.id AND userId = ?) AS liked,
      EXISTS(SELECT 1 FROM reports WHERE storyId = s.id AND userId = ?) AS reported
    FROM context JOIN stories s ON s.id = context.id
    ORDER BY s.createdAt, s.id`, [storyId, uid, uid]);
  if (!chapters.some((chapter) => chapter.id === storyId)) {
    throw new AppError("not-found", "Chapter was not found.");
  }

  const authorIds = [...new Set(chapters.filter((chapter) => chapter.status === "active").map((chapter) => chapter.authorId).filter(Boolean))];
  const users = authorIds.length ? await rows(db, `
    SELECT id, name, handle, initials, bio, tone, avatarUrl FROM users
    WHERE id IN (${authorIds.map(() => "?").join(", ")})
  `, authorIds) : [];
  const stories = chapters.map(({ liked, reported, ...story }) => ({
    ...clientDates(story), likedBy: liked ? [uid] : [], reportedBy: reported ? [uid] : [],
  }));
  return { stories, users };
}
