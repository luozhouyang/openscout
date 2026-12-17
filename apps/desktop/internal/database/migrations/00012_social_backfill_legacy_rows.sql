-- Migration 00012 converted from Drizzle migration 0011_social_backfill_legacy_rows.
-- +goose Up
-- +goose StatementBegin
-- Normalize rows written by earlier dev builds.
-- 1. The run kind union no longer includes 'zeeschuimer-import'; those runs are
--    provider captures.
UPDATE `social_ingest_runs` SET `kind` = 'provider' WHERE `kind` = 'zeeschuimer-import';
-- +goose StatementEnd

-- +goose StatementBegin
-- 2. Comment evidence was re-keyed from '<platform>:<id>' to
--    'comment:<platform>:<id>'. Comment evidence ids are content hashes
--    ('evidence-social-<hash>'), so the writer's always-present
--    metadata.postExternalId identifies them; the id pattern says nothing.
UPDATE `evidence` SET `source_id` = 'comment:' || `source_id` WHERE json_extract(`metadata_json`, '$.postExternalId') IS NOT NULL AND `source_id` IS NOT NULL AND `source_id` NOT LIKE 'comment:%';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
