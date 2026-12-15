CREATE TABLE `discovery_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`discovered_at` text NOT NULL,
	`scope_json` text NOT NULL,
	`stats_json` text NOT NULL,
	`warnings_json` text NOT NULL,
	`niche_ids_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_discovery_runs_discovered_at` ON `discovery_runs` (`discovered_at`);