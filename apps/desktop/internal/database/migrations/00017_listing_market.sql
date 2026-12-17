-- Migration 00017 converted from Drizzle migration 0016_listing_market.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `platform_listings` ADD `market_id` text;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_platform_listings_market` ON `platform_listings` (`market_id`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
