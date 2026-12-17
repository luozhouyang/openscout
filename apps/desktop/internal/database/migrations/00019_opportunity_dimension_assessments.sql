-- Migration 00019 converted from Drizzle migration 0018_opportunity_dimension_assessments.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `opportunity_dimension_assessments` (
	`opportunity_id` text NOT NULL,
	`product_id` text NOT NULL,
	`dimension` text NOT NULL,
	`score` real NOT NULL,
	`confidence` real,
	`evidence_ids_json` text DEFAULT '[]' NOT NULL,
	`method` text NOT NULL,
	`assessed_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`opportunity_id`, `product_id`, `dimension`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opp_dim_assessments_product` ON `opportunity_dimension_assessments` (`product_id`,`dimension`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
