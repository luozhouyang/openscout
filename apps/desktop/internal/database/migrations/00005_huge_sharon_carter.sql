-- Migration 00005 converted from Drizzle migration 0004_huge_sharon_carter.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `agent_messages` ADD `parts_json` text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
