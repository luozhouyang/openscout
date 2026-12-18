-- Migration 00025 adds platform-declared per-listing rating histograms to observations.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `listing_observations` ADD `rating_distribution_json` text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
