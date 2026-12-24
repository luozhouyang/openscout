-- Migration 00008: external-content FTS5 indexes and sync triggers.
-- +goose Up
CREATE VIRTUAL TABLE product_listing_fts
USING fts5(title, description, content='product_listings', content_rowid='rowid');

CREATE VIRTUAL TABLE review_fts
USING fts5(content, content='reviews', content_rowid='rowid');

CREATE VIRTUAL TABLE seller_fts
USING fts5(name, content='sellers', content_rowid='rowid');

CREATE VIRTUAL TABLE keyword_fts
USING fts5(term, content='keywords', content_rowid='rowid');

CREATE VIRTUAL TABLE niche_fts
USING fts5(name, description, content='niches', content_rowid='rowid');

CREATE VIRTUAL TABLE social_post_fts
USING fts5(title, text, content='social_posts', content_rowid='rowid');

CREATE VIRTUAL TABLE social_comment_fts
USING fts5(text, content='social_comments', content_rowid='rowid');

-- +goose StatementBegin
CREATE TRIGGER product_listings_ai
AFTER INSERT ON product_listings BEGIN
  INSERT INTO product_listing_fts(rowid, title, description)
  VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER product_listings_ad
AFTER DELETE ON product_listings BEGIN
  INSERT INTO product_listing_fts(product_listing_fts, rowid, title, description)
  VALUES ('delete', old.rowid, old.title, old.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER product_listings_au
AFTER UPDATE ON product_listings BEGIN
  INSERT INTO product_listing_fts(product_listing_fts, rowid, title, description)
  VALUES ('delete', old.rowid, old.title, old.description);
  INSERT INTO product_listing_fts(rowid, title, description)
  VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER reviews_ai
AFTER INSERT ON reviews BEGIN
  INSERT INTO review_fts(rowid, content) VALUES (new.rowid, new.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER reviews_ad
AFTER DELETE ON reviews BEGIN
  INSERT INTO review_fts(review_fts, rowid, content)
  VALUES ('delete', old.rowid, old.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER reviews_au
AFTER UPDATE ON reviews BEGIN
  INSERT INTO review_fts(review_fts, rowid, content)
  VALUES ('delete', old.rowid, old.content);
  INSERT INTO review_fts(rowid, content) VALUES (new.rowid, new.content);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER sellers_ai
AFTER INSERT ON sellers BEGIN
  INSERT INTO seller_fts(rowid, name) VALUES (new.rowid, new.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER sellers_ad
AFTER DELETE ON sellers BEGIN
  INSERT INTO seller_fts(seller_fts, rowid, name)
  VALUES ('delete', old.rowid, old.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER sellers_au
AFTER UPDATE ON sellers BEGIN
  INSERT INTO seller_fts(seller_fts, rowid, name)
  VALUES ('delete', old.rowid, old.name);
  INSERT INTO seller_fts(rowid, name) VALUES (new.rowid, new.name);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER keywords_ai
AFTER INSERT ON keywords BEGIN
  INSERT INTO keyword_fts(rowid, term) VALUES (new.rowid, new.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER keywords_ad
AFTER DELETE ON keywords BEGIN
  INSERT INTO keyword_fts(keyword_fts, rowid, term)
  VALUES ('delete', old.rowid, old.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER keywords_au
AFTER UPDATE ON keywords BEGIN
  INSERT INTO keyword_fts(keyword_fts, rowid, term)
  VALUES ('delete', old.rowid, old.term);
  INSERT INTO keyword_fts(rowid, term) VALUES (new.rowid, new.term);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER niches_ai
AFTER INSERT ON niches BEGIN
  INSERT INTO niche_fts(rowid, name, description)
  VALUES (new.rowid, new.name, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER niches_ad
AFTER DELETE ON niches BEGIN
  INSERT INTO niche_fts(niche_fts, rowid, name, description)
  VALUES ('delete', old.rowid, old.name, old.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER niches_au
AFTER UPDATE ON niches BEGIN
  INSERT INTO niche_fts(niche_fts, rowid, name, description)
  VALUES ('delete', old.rowid, old.name, old.description);
  INSERT INTO niche_fts(rowid, name, description)
  VALUES (new.rowid, new.name, new.description);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_posts_ai
AFTER INSERT ON social_posts BEGIN
  INSERT INTO social_post_fts(rowid, title, text)
  VALUES (new.rowid, new.title, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_posts_ad
AFTER DELETE ON social_posts BEGIN
  INSERT INTO social_post_fts(social_post_fts, rowid, title, text)
  VALUES ('delete', old.rowid, old.title, old.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_posts_au
AFTER UPDATE ON social_posts BEGIN
  INSERT INTO social_post_fts(social_post_fts, rowid, title, text)
  VALUES ('delete', old.rowid, old.title, old.text);
  INSERT INTO social_post_fts(rowid, title, text)
  VALUES (new.rowid, new.title, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_comments_ai
AFTER INSERT ON social_comments BEGIN
  INSERT INTO social_comment_fts(rowid, text) VALUES (new.rowid, new.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_comments_ad
AFTER DELETE ON social_comments BEGIN
  INSERT INTO social_comment_fts(social_comment_fts, rowid, text)
  VALUES ('delete', old.rowid, old.text);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER social_comments_au
AFTER UPDATE ON social_comments BEGIN
  INSERT INTO social_comment_fts(social_comment_fts, rowid, text)
  VALUES ('delete', old.rowid, old.text);
  INSERT INTO social_comment_fts(rowid, text) VALUES (new.rowid, new.text);
END;
-- +goose StatementEnd

INSERT INTO product_listing_fts(product_listing_fts) VALUES ('rebuild');
INSERT INTO review_fts(review_fts) VALUES ('rebuild');
INSERT INTO seller_fts(seller_fts) VALUES ('rebuild');
INSERT INTO keyword_fts(keyword_fts) VALUES ('rebuild');
INSERT INTO niche_fts(niche_fts) VALUES ('rebuild');
INSERT INTO social_post_fts(social_post_fts) VALUES ('rebuild');
INSERT INTO social_comment_fts(social_comment_fts) VALUES ('rebuild');

-- +goose Down
DROP TRIGGER IF EXISTS social_comments_au;
DROP TRIGGER IF EXISTS social_comments_ad;
DROP TRIGGER IF EXISTS social_comments_ai;
DROP TRIGGER IF EXISTS social_posts_au;
DROP TRIGGER IF EXISTS social_posts_ad;
DROP TRIGGER IF EXISTS social_posts_ai;
DROP TRIGGER IF EXISTS niches_au;
DROP TRIGGER IF EXISTS niches_ad;
DROP TRIGGER IF EXISTS niches_ai;
DROP TRIGGER IF EXISTS keywords_au;
DROP TRIGGER IF EXISTS keywords_ad;
DROP TRIGGER IF EXISTS keywords_ai;
DROP TRIGGER IF EXISTS sellers_au;
DROP TRIGGER IF EXISTS sellers_ad;
DROP TRIGGER IF EXISTS sellers_ai;
DROP TRIGGER IF EXISTS reviews_au;
DROP TRIGGER IF EXISTS reviews_ad;
DROP TRIGGER IF EXISTS reviews_ai;
DROP TRIGGER IF EXISTS product_listings_au;
DROP TRIGGER IF EXISTS product_listings_ad;
DROP TRIGGER IF EXISTS product_listings_ai;
DROP TABLE IF EXISTS social_comment_fts;
DROP TABLE IF EXISTS social_post_fts;
DROP TABLE IF EXISTS niche_fts;
DROP TABLE IF EXISTS keyword_fts;
DROP TABLE IF EXISTS seller_fts;
DROP TABLE IF EXISTS review_fts;
DROP TABLE IF EXISTS product_listing_fts;
