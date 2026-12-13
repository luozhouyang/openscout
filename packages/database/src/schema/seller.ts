import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const sellers = sqliteTable(
  'sellers',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name'),
    country: text('country'),
    shopUrl: text('shop_url'),
    logoUrl: text('logo_url'),
    bannerUrl: text('banner_url'),
    description: text('description'),
    announcement: text('announcement'),
    location: text('location'),
    currency: text('currency'),
    salesCount: integer('sales_count'),
    reviewCount: integer('review_count'),
    rating: real('rating'),
    followerCount: integer('follower_count'),
    listingCount: integer('listing_count'),
    joinedYear: integer('joined_year'),
    /** Last successful profile refresh; drives the enrichment TTL. */
    profileUpdatedAt: text('profile_updated_at'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_sellers_platform_external').on(table.platform, table.externalId),
    index('idx_sellers_name').on(table.name),
    index('idx_sellers_profile_updated').on(table.profileUpdatedAt),
  ],
);
