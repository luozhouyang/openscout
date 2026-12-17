-- Migration 00006 converted from Drizzle migration 0005_add_tool_call_provenance.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `agent_tool_calls` ADD `server_id` text;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE `agent_tool_calls` ADD `original_tool` text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
