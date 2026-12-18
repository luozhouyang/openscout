-- Migration 00026: light operations workspace core tables.
-- +goose Up
-- +goose StatementBegin
CREATE TABLE `ops_channel_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`shop_external_id` text NOT NULL,
	`shop_name` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'disconnected' NOT NULL,
	`scopes_json` text DEFAULT '[]' NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`token_secret_ref` text,
	`last_synced_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `idx_ops_channel_connections_platform_shop` ON `ops_channel_connections` (`platform`,`shop_external_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `ops_sync_cursors` (
	`connection_id` text NOT NULL,
	`resource` text NOT NULL,
	`cursor` text,
	`watermark` text,
	`last_success_at` text,
	`last_error` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY (`connection_id`,`resource`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `ops_products` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`external_listing_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`price_minor` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`selection_product_id` text,
	`raw_snapshot_json` text DEFAULT '{}' NOT NULL,
	`synced_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `idx_ops_products_connection_external` ON `ops_products` (`connection_id`,`external_listing_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_ops_products_connection` ON `ops_products` (`connection_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`external_order_id` text NOT NULL,
	`status` text DEFAULT 'paid' NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`subtotal_minor` integer DEFAULT 0 NOT NULL,
	`shipping_minor` integer DEFAULT 0 NOT NULL,
	`tax_minor` integer DEFAULT 0 NOT NULL,
	`total_minor` integer DEFAULT 0 NOT NULL,
	`buyer_name` text DEFAULT '' NOT NULL,
	`shipping_address_json` text DEFAULT '{}' NOT NULL,
	`placed_at` text NOT NULL,
	`synced_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX `idx_orders_connection_external` ON `orders` (`connection_id`,`external_order_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_orders_status_placed` ON `orders` (`status`,`placed_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `order_items` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`external_line_id` text NOT NULL,
	`ops_product_id` text,
	`title` text NOT NULL,
	`sku` text,
	`quantity` integer DEFAULT 1 NOT NULL,
	`unit_price_minor` integer DEFAULT 0 NOT NULL,
	`cost_minor` integer,
	UNIQUE (`order_id`,`external_line_id`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_order_items_order` ON `order_items` (`order_id`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `order_supplier_links` (
	`order_id` text PRIMARY KEY NOT NULL,
	`supplier_id` text NOT NULL,
	`purchase_status` text DEFAULT 'pending' NOT NULL,
	`purchase_cost_minor` integer,
	`currency` text DEFAULT 'USD' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `shipping_quote_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`origin_json` text DEFAULT '{}' NOT NULL,
	`destination_json` text DEFAULT '{}' NOT NULL,
	`weight_grams` integer DEFAULT 0 NOT NULL,
	`dimensions_json` text DEFAULT '{}' NOT NULL,
	`requirements_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_shipping_quote_requests_order` ON `shipping_quote_requests` (`order_id`,`requested_at`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `shipping_quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`provider` text NOT NULL,
	`service_code` text NOT NULL,
	`carrier_name` text NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`total_minor` integer NOT NULL,
	`breakdown_json` text DEFAULT '{}' NOT NULL,
	`eta_min_days` integer,
	`eta_max_days` integer,
	`valid_until` text NOT NULL,
	`raw_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'available' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_shipping_quotes_request` ON `shipping_quotes` (`request_id`,`total_minor`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `shipments` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL UNIQUE,
	`quote_id` text,
	`carrier` text DEFAULT '' NOT NULL,
	`tracking_number` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`shipped_at` text,
	`external_sync_status` text DEFAULT 'not_synced' NOT NULL,
	`idempotency_key` text NOT NULL UNIQUE,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `ops_ad_metrics_daily` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`campaign_id` text NOT NULL,
	`campaign_name` text DEFAULT '' NOT NULL,
	`date` text NOT NULL,
	`impressions` integer DEFAULT 0 NOT NULL,
	`clicks` integer DEFAULT 0 NOT NULL,
	`spend_minor` integer DEFAULT 0 NOT NULL,
	`revenue_minor` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	UNIQUE (`connection_id`,`campaign_id`,`date`)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_ops_ad_metrics_connection_date` ON `ops_ad_metrics_daily` (`connection_id`,`date`);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace` text NOT NULL,
	`aggregate_type` text NOT NULL,
	`aggregate_id` text NOT NULL,
	`action` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX `idx_audit_events_aggregate` ON `audit_events` (`aggregate_type`,`aggregate_id`,`created_at`);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS `audit_events`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `ops_ad_metrics_daily`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `shipments`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `shipping_quotes`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `shipping_quote_requests`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `order_supplier_links`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `order_items`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `orders`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `ops_products`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `ops_sync_cursors`;
-- +goose StatementEnd
-- +goose StatementBegin
DROP TABLE IF EXISTS `ops_channel_connections`;
-- +goose StatementEnd
