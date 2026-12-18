-- Migration 00027 links review analysis jobs to taskengine runs for dedupe/observability.
-- +goose Up
-- +goose StatementBegin
ALTER TABLE `review_analysis_jobs` ADD `task_id` text;
CREATE INDEX IF NOT EXISTS `idx_review_analysis_jobs_task` ON `review_analysis_jobs` (`task_id`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
