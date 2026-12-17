-- Migration 00003 converted from Drizzle migration 0002_exotic_mongu.
-- +goose Up
-- +goose StatementBegin
DROP INDEX `idx_evidence_source_type`;
-- +goose StatementEnd

-- +goose StatementBegin
DROP INDEX `ux_opportunity_scores_opportunity_dimension`;
-- +goose StatementEnd

-- +goose StatementBegin
DROP INDEX `idx_opportunity_scores_opportunity`;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_scores_opportunity_dimension_time` ON `opportunity_scores` (`opportunity_id`,`dimension`,`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
DROP INDEX `idx_platform_listings_platform`;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
