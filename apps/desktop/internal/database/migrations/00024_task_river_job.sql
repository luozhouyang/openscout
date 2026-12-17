-- +goose Up
-- +goose StatementBegin
ALTER TABLE task_jobs ADD COLUMN river_job_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_task_jobs_river_job_id ON task_jobs(river_job_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd