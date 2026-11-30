import { clientDates, rows } from "./db.js";
import { AppError, cleanId } from "./model.js";

// A chapter linked from a writer profile may be older than the reader's initial
// snapshot. Fetch its lineage and neighboring versions so it opens in the tree.
export async function getStoryContext(db, viewer, data) {
  const storyId = cleanId(data.storyId, "Chapter ID");
  const uid = viewer?.id ?? null;
  const chapters = await rows(db, `
    WITH RECURSIVE lineage AS (
      SELECT id, parentId, level FROM stories WHERE id = ? AND status <> 'draft'
      UNION ALL
      SELECT p.id, p.parentId, p.level
      FROM stories p JOIN lineage child ON child.parentId = p.id
      WHERE p.status <> 'draft' AND p.level < child.level
    ),
    neighbors AS (
      (SELECT s.id FROM stories s JOIN lineage anchor ON anchor.id = ?
        WHERE s.parentId = anchor.id AND s.status <> 'draft'
        ORDER BY s.createdAt, s.id LIMIT 100)
      UNION DISTINCT
      (SELECT s.id FROM stories s JOIN lineage anchor ON anchor.id = ?
        WHERE s.parentId = anchor.parentId AND s.status <> 'draft'
        ORDER BY s.createdAt, s.id LIMIT 100)
    ),
    context AS (SELECT id FROM lineage UNION DISTINCT SELECT id FROM neighbors)
    SELECT s.*,
      (SELECT COUNT(*) FROM storyLikes WHERE storyId = s.id) AS likes,
      (SELECT COUNT(*) FROM comments WHERE storyId = s.id AND status = 'active') AS commentCount,
      EXISTS(SELECT 1 FROM storyLikes WHERE storyId = s.id AND userId = ?) AS liked,
      EXISTS(SELECT 1 FROM reports WHERE storyId = s.id AND userId = ?) AS reported
    FROM context JOIN stories s ON s.id = context.id
    ORDER BY s.createdAt, s.id`, [storyId, storyId, storyId, uid, uid]);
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
