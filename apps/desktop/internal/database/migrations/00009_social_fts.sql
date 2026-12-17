-- Migration 00009 converted from Drizzle migration 0008_social_fts.
-- +goose Up
-- +goose StatementBegin
-- FTS5 external-content indexes for social posts and comments.
-- Two tables on purpose: one content_rowid can only map a single base table.
-- drizzle-kit does not model virtual tables, so this migration is hand-written.

CREATE VIRTUAL TABLE IF NOT EXISTS social_post_fts
USING fts5(title, text, content='social_posts', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_posts_ai
AFTER INSERT ON social_posts BEGIN
  INSERT INTO social_post_fts(rowid, title, text) VALUES (new.rowid, new.title, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_posts_ad
AFTER DELETE ON social_posts BEGIN
  INSERT INTO social_post_fts(social_post_fts, rowid, title, text)
  VALUES ('delete', old.rowid, old.title, old.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_posts_au
AFTER UPDATE ON social_posts BEGIN
  INSERT INTO social_post_fts(social_post_fts, rowid, title, text)
  VALUES ('delete', old.rowid, old.title, old.text);
  INSERT INTO social_post_fts(rowid, title, text) VALUES (new.rowid, new.title, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO social_post_fts(social_post_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE VIRTUAL TABLE IF NOT EXISTS social_comment_fts
USING fts5(text, content='social_comments', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_comments_ai
AFTER INSERT ON social_comments BEGIN
  INSERT INTO social_comment_fts(rowid, text) VALUES (new.rowid, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_comments_ad
AFTER DELETE ON social_comments BEGIN
  INSERT INTO social_comment_fts(social_comment_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS social_comments_au
AFTER UPDATE ON social_comments BEGIN
  INSERT INTO social_comment_fts(social_comment_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO social_comment_fts(rowid, text) VALUES (new.rowid, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO social_comment_fts(social_comment_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
