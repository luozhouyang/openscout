-- Migration 00002 converted from Drizzle migration 0001_fts.
-- +goose Up
-- +goose StatementBegin
-- FTS5 external-content indexes and sync triggers.
-- drizzle-kit does not model virtual tables, so this migration is maintained by hand.

CREATE VIRTUAL TABLE IF NOT EXISTS listing_fts
USING fts5(title, description, content='platform_listings', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS platform_listings_ai
AFTER INSERT ON platform_listings BEGIN
  INSERT INTO listing_fts(rowid, title, description)
  VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS platform_listings_ad
AFTER DELETE ON platform_listings BEGIN
  INSERT INTO listing_fts(listing_fts, rowid, title, description)
  VALUES ('delete', old.rowid, old.title, old.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS platform_listings_au
AFTER UPDATE ON platform_listings BEGIN
  INSERT INTO listing_fts(listing_fts, rowid, title, description)
  VALUES ('delete', old.rowid, old.title, old.description);
  INSERT INTO listing_fts(rowid, title, description)
  VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO listing_fts(listing_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE VIRTUAL TABLE IF NOT EXISTS review_fts
USING fts5(content, content='reviews', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS reviews_ai
AFTER INSERT ON reviews BEGIN
  INSERT INTO review_fts(rowid, content) VALUES (new.rowid, new.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS reviews_ad
AFTER DELETE ON reviews BEGIN
  INSERT INTO review_fts(review_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS reviews_au
AFTER UPDATE ON reviews BEGIN
  INSERT INTO review_fts(review_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
  INSERT INTO review_fts(rowid, content) VALUES (new.rowid, new.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO review_fts(review_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE VIRTUAL TABLE IF NOT EXISTS seller_fts
USING fts5(name, content='sellers', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS sellers_ai
AFTER INSERT ON sellers BEGIN
  INSERT INTO seller_fts(rowid, name) VALUES (new.rowid, new.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS sellers_ad
AFTER DELETE ON sellers BEGIN
  INSERT INTO seller_fts(seller_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS sellers_au
AFTER UPDATE ON sellers BEGIN
  INSERT INTO seller_fts(seller_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
  INSERT INTO seller_fts(rowid, name) VALUES (new.rowid, new.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO seller_fts(seller_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE VIRTUAL TABLE IF NOT EXISTS niche_fts
USING fts5(name, description, content='niches', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS niches_ai
AFTER INSERT ON niches BEGIN
  INSERT INTO niche_fts(rowid, name, description) VALUES (new.rowid, new.name, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS niches_ad
AFTER DELETE ON niches BEGIN
  INSERT INTO niche_fts(niche_fts, rowid, name, description)
  VALUES ('delete', old.rowid, old.name, old.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS niches_au
AFTER UPDATE ON niches BEGIN
  INSERT INTO niche_fts(niche_fts, rowid, name, description)
  VALUES ('delete', old.rowid, old.name, old.description);
  INSERT INTO niche_fts(rowid, name, description) VALUES (new.rowid, new.name, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO niche_fts(niche_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE VIRTUAL TABLE IF NOT EXISTS keyword_fts
USING fts5(term, content='keywords', content_rowid='rowid');
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS keywords_ai
AFTER INSERT ON keywords BEGIN
  INSERT INTO keyword_fts(rowid, term) VALUES (new.rowid, new.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS keywords_ad
AFTER DELETE ON keywords BEGIN
  INSERT INTO keyword_fts(keyword_fts, rowid, term) VALUES ('delete', old.rowid, old.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER IF NOT EXISTS keywords_au
AFTER UPDATE ON keywords BEGIN
  INSERT INTO keyword_fts(keyword_fts, rowid, term) VALUES ('delete', old.rowid, old.term);
  INSERT INTO keyword_fts(rowid, term) VALUES (new.rowid, new.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
INSERT INTO keyword_fts(keyword_fts) VALUES ('rebuild');
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
