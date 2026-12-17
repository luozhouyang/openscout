-- Migration 00001 converted from Drizzle migration 0000_groovy_spencer_smythe.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `agent_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`tool_call_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_messages_session` ON `agent_messages` (`session_id`,`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_messages_tool_call` ON `agent_messages` (`tool_call_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `agent_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`goal` text NOT NULL,
	`status` text NOT NULL,
	`plan_id` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_sessions_status` ON `agent_sessions` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_sessions_created_at` ON `agent_sessions` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `agent_tool_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`tool` text NOT NULL,
	`input_json` text DEFAULT '{}' NOT NULL,
	`output_json` text,
	`status` text NOT NULL,
	`started_at` text,
	`completed_at` text,
	`error` text,
	`evidence_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_tool_calls_session` ON `agent_tool_calls` (`session_id`,`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_tool_calls_status` ON `agent_tool_calls` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_agent_tool_calls_tool` ON `agent_tool_calls` (`tool`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `skill_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text,
	`skill_id` text NOT NULL,
	`input_json` text DEFAULT '{}' NOT NULL,
	`output_json` text,
	`status` text NOT NULL,
	`started_at` text,
	`completed_at` text,
	`error` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_skill_executions_session` ON `skill_executions` (`session_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_skill_executions_skill` ON `skill_executions` (`skill_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_skill_executions_status` ON `skill_executions` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`source_type` text NOT NULL,
	`source_id` text,
	`source_url` text,
	`observed_at` text,
	`collected_at` text NOT NULL,
	`field_path` text,
	`raw_value` text,
	`normalized_value` text,
	`methodology` text,
	`confidence` real,
	`metadata_json` text DEFAULT '{}' NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_evidence_source` ON `evidence` (`source_type`,`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_evidence_source_type` ON `evidence` (`source_type`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_evidence_observed_at` ON `evidence` (`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_evidence_collected_at` ON `evidence` (`collected_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `stored_images` (
	`id` text PRIMARY KEY NOT NULL,
	`source_url` text NOT NULL,
	`local_path` text,
	`content_hash` text,
	`width` integer,
	`height` integer,
	`mime_type` text,
	`downloaded_at` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_stored_images_source_url` ON `stored_images` (`source_url`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_stored_images_content_hash` ON `stored_images` (`content_hash`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `keyword_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`keyword_id` text NOT NULL,
	`observed_at` text NOT NULL,
	`search_volume` integer,
	`trend_index` real,
	`source_id` text NOT NULL,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_observations_keyword_time` ON `keyword_observations` (`keyword_id`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keyword_observations_source` ON `keyword_observations` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `keywords` (
	`id` text PRIMARY KEY NOT NULL,
	`term` text NOT NULL,
	`normalized_term` text NOT NULL,
	`market_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_keywords_normalized_market` ON `keywords` (`normalized_term`,`market_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_keywords_market` ON `keywords` (`market_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `markets` (
	`id` text PRIMARY KEY NOT NULL,
	`country_code` text NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	`language` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_markets_country` ON `markets` (`country_code`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `niche_keywords` (
	`niche_id` text NOT NULL,
	`keyword_id` text NOT NULL,
	`weight` real DEFAULT 1 NOT NULL,
	PRIMARY KEY(`niche_id`, `keyword_id`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_niche_keywords_keyword` ON `niche_keywords` (`keyword_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `niches` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`market_id` text,
	`description` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_niches_market` ON `niches` (`market_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `trend_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`keyword_id` text NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`value` real NOT NULL,
	`source_id` text NOT NULL,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_trend_observations_keyword_period` ON `trend_observations` (`keyword_id`,`period_start`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_trend_observations_source` ON `trend_observations` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `listing_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`listing_id` text NOT NULL,
	`observed_at` text NOT NULL,
	`price` real,
	`currency` text,
	`review_count` integer,
	`rating` real,
	`sales_estimate` real,
	`revenue_estimate` real,
	`rank` integer,
	`stock_status` text,
	`source_id` text NOT NULL,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_listing_observations_listing_time` ON `listing_observations` (`listing_id`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_listing_observations_source` ON `listing_observations` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_listing_observations_observed_at` ON `listing_observations` (`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `seller_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`seller_id` text NOT NULL,
	`observed_at` text NOT NULL,
	`listing_count` integer NOT NULL,
	`total_review_count` integer NOT NULL,
	`average_rating` real NOT NULL,
	`source_id` text NOT NULL,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_seller_observations_seller_time` ON `seller_observations` (`seller_id`,`observed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_seller_observations_source` ON `seller_observations` (`source_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `opportunities` (
	`id` text PRIMARY KEY NOT NULL,
	`niche_id` text,
	`name` text NOT NULL,
	`description` text,
	`target_markets_json` text DEFAULT '[]' NOT NULL,
	`platforms_json` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`score` real,
	`confidence` real,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunities_niche` ON `opportunities` (`niche_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunities_status` ON `opportunities` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunities_score` ON `opportunities` (`score`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunities_created_at` ON `opportunities` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `opportunity_evidence` (
	`opportunity_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	`dimension` text NOT NULL,
	`weight` real DEFAULT 1 NOT NULL,
	PRIMARY KEY(`opportunity_id`, `evidence_id`, `dimension`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_evidence_evidence` ON `opportunity_evidence` (`evidence_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_evidence_dimension` ON `opportunity_evidence` (`dimension`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `opportunity_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`opportunity_id` text NOT NULL,
	`dimension` text NOT NULL,
	`score` real NOT NULL,
	`weight` real DEFAULT 1 NOT NULL,
	`confidence` real,
	`explanation` text,
	`evidence_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_opportunity_scores_opportunity_dimension` ON `opportunity_scores` (`opportunity_id`,`dimension`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_scores_opportunity` ON `opportunity_scores` (`opportunity_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_scores_dimension` ON `opportunity_scores` (`dimension`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_opportunity_scores_score` ON `opportunity_scores` (`score`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `connector_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`connector_id` text NOT NULL,
	`platform` text NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `data_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`source_type` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `platforms` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`display_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `platforms_name_unique` ON `platforms` (`name`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `platform_listings` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text,
	`platform_id` text NOT NULL,
	`external_id` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`price` real,
	`currency` text,
	`seller_id` text,
	`category` text,
	`image_urls_json` text DEFAULT '[]' NOT NULL,
	`attributes_json` text DEFAULT '{}' NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_platform_listings_platform_external` ON `platform_listings` (`platform_id`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_platform_listings_platform` ON `platform_listings` (`platform_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_platform_listings_product` ON `platform_listings` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_platform_listings_seller` ON `platform_listings` (`seller_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_platform_listings_last_seen` ON `platform_listings` (`last_seen_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `product_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `product_matches` (
	`id` text PRIMARY KEY NOT NULL,
	`source_listing_id` text NOT NULL,
	`target_listing_id` text NOT NULL,
	`match_type` text NOT NULL,
	`confidence` real NOT NULL,
	`matching_method` text NOT NULL,
	`reviewed_at` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_product_matches_pair` ON `product_matches` (`source_listing_id`,`target_listing_id`,`match_type`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_matches_source` ON `product_matches` (`source_listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_product_matches_target` ON `product_matches` (`target_listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`canonical_name` text NOT NULL,
	`description` text,
	`category_id` text,
	`product_type` text DEFAULT 'unknown' NOT NULL,
	`attributes_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_products_category` ON `products` (`category_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `cost_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text,
	`purchase_cost` real DEFAULT 0 NOT NULL,
	`production_cost` real DEFAULT 0 NOT NULL,
	`packaging_cost` real DEFAULT 0 NOT NULL,
	`inbound_shipping` real DEFAULT 0 NOT NULL,
	`outbound_shipping` real DEFAULT 0 NOT NULL,
	`platform_fees` real DEFAULT 0 NOT NULL,
	`payment_fees` real DEFAULT 0 NOT NULL,
	`advertising_cost` real DEFAULT 0 NOT NULL,
	`refund_allowance` real DEFAULT 0 NOT NULL,
	`tax_cost` real DEFAULT 0 NOT NULL,
	`other_costs` real DEFAULT 0 NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_cost_profiles_product` ON `cost_profiles` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `fee_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`market` text NOT NULL,
	`effective_from` text NOT NULL,
	`effective_to` text,
	`transaction_fee_rate` real,
	`payment_fee_rate` real,
	`fixed_payment_fee` real,
	`listing_fee` real,
	`referral_fee_rate` real,
	`advertising_fee_model` text,
	`source_url` text,
	`verified_at` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_fee_profiles_platform_market` ON `fee_profiles` (`platform`,`market`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_fee_profiles_effective_from` ON `fee_profiles` (`effective_from`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `profit_scenarios` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`input_json` text NOT NULL,
	`result_json` text NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_profit_scenarios_created_at` ON `profit_scenarios` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `supplier_quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`supplier_id` text NOT NULL,
	`product_id` text,
	`unit_price` real NOT NULL,
	`currency` text NOT NULL,
	`minimum_order_quantity` integer NOT NULL,
	`lead_time_days` integer,
	`source_url` text,
	`verified_at` text,
	`evidence_id` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_supplier_quotes_supplier` ON `supplier_quotes` (`supplier_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_supplier_quotes_product` ON `supplier_quotes` (`product_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_supplier_quotes_unit_price` ON `supplier_quotes` (`unit_price`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `suppliers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`platform` text,
	`url` text,
	`country` text,
	`contact` text,
	`minimum_order_quantity` integer,
	`lead_time_days` integer,
	`verification_status` text DEFAULT 'unverified' NOT NULL,
	`verified_at` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_suppliers_name` ON `suppliers` (`name`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_suppliers_platform` ON `suppliers` (`platform`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_suppliers_verification` ON `suppliers` (`verification_status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `research_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`opportunity_ids_json` text DEFAULT '[]' NOT NULL,
	`format` text NOT NULL,
	`file_path` text NOT NULL,
	`generated_at` text NOT NULL,
	`evidence_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_reports_task` ON `research_reports` (`task_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_reports_generated_at` ON `research_reports` (`generated_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `research_task_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`input_json` text,
	`output_json` text,
	`started_at` text,
	`completed_at` text,
	`error` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_task_steps_task` ON `research_task_steps` (`task_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_task_steps_status` ON `research_task_steps` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `research_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`input_json` text DEFAULT '{}' NOT NULL,
	`platforms_json` text DEFAULT '[]' NOT NULL,
	`progress` real DEFAULT 0 NOT NULL,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_tasks_status` ON `research_tasks` (`status`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_research_tasks_created_at` ON `research_tasks` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`listing_id` text NOT NULL,
	`external_id` text NOT NULL,
	`rating` real NOT NULL,
	`content` text NOT NULL,
	`language` text,
	`country` text,
	`created_at` text NOT NULL,
	`collected_at` text NOT NULL,
	`evidence_id` text
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_reviews_listing_external` ON `reviews` (`listing_id`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_reviews_listing` ON `reviews` (`listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_reviews_created_at` ON `reviews` (`created_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `sellers` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`external_id` text NOT NULL,
	`name` text,
	`country` text,
	`shop_url` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `ux_sellers_platform_external` ON `sellers` (`platform`,`external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_sellers_name` ON `sellers` (`name`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
SELECT 1;
-- +goose StatementEnd
