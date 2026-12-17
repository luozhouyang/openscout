-- Migration 00016 converted from Drizzle migration 0015_report_documents.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `research_reports` ADD `document_json` text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
