-- 为已部署的社区 D1 库增加 v2 互动与教研室字段（题包留言/勘误、收藏、关注、擅长标签、可信作者免审）。
ALTER TABLE users ADD COLUMN specialty_tags TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN trusted_author INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS pack_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'errata')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS pack_comments_pack ON pack_comments(pack_id, created_at);

CREATE TABLE IF NOT EXISTS pack_bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS pack_bookmarks_pack ON pack_bookmarks(pack_id);

CREATE TABLE IF NOT EXISTS user_follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (follower_id, author_id),
  CHECK (follower_id != author_id)
);
CREATE INDEX IF NOT EXISTS user_follows_author ON user_follows(author_id);
