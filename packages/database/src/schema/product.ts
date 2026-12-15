import { index, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const productCategories = sqliteTable('product_categories', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  parentId: text('parent_id'),
  createdAt: text('created_at').notNull(),
});

export const products = sqliteTable(
  'products',
  {
    id: text('id').primaryKey(),
    canonicalName: text('canonical_name').notNull(),
    description: text('description'),
    categoryId: text('category_id'),
    productType: text('product_type').notNull().default('unknown'),
    attributesJson: text('attributes_json').notNull().default('{}'),
    status: text('status').notNull().default('provisional'),
    decision: text('decision').notNull().default('undecided'),
    mergedIntoId: text('merged_into_id'),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_products_category').on(table.categoryId),
    index('idx_products_status_decision').on(table.status, table.decision),
    index('idx_products_merged_into').on(table.mergedIntoId),
  ],
);

export const productKeywords = sqliteTable(
  'product_keywords',
  {
    productId: text('product_id').notNull(),
    keywordId: text('keyword_id').notNull(),
    origin: text('origin').notNull(),
    status: text('status').notNull().default('proposed'),
    sourceKind: text('source_kind').notNull().default('search_query'),
    confidence: real('confidence'),
    createdAt: text('created_at').notNull(),
    confirmedAt: text('confirmed_at'),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.keywordId] }),
    index('idx_product_keywords_product').on(table.productId),
    index('idx_product_keywords_keyword').on(table.keywordId),
  ],
);

export const productCompetitors = sqliteTable(
  'product_competitors',
  {
    productId: text('product_id').notNull(),
    listingId: text('listing_id').notNull(),
    origin: text('origin').notNull(),
    status: text('status').notNull().default('proposed'),
    confidence: real('confidence'),
    createdAt: text('created_at').notNull(),
    confirmedAt: text('confirmed_at'),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.listingId] }),
    index('idx_product_competitors_product').on(table.productId),
    index('idx_product_competitors_listing').on(table.listingId),
  ],
);

export const productOpportunities = sqliteTable(
  'product_opportunities',
  {
    productId: text('product_id').notNull(),
    opportunityId: text('opportunity_id').notNull(),
    origin: text('origin').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.opportunityId] }),
    index('idx_product_opportunities_product').on(table.productId),
    index('idx_product_opportunities_opportunity').on(table.opportunityId),
  ],
);

export const nicheListings = sqliteTable(
  'niche_listings',
  {
    nicheId: text('niche_id').notNull(),
    listingId: text('listing_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.nicheId, table.listingId] }),
    index('idx_niche_listings_niche').on(table.nicheId),
    index('idx_niche_listings_listing').on(table.listingId),
  ],
);

export const platformListings = sqliteTable(
  'platform_listings',
  {
    id: text('id').primaryKey(),
    productId: text('product_id'),
    platformId: text('platform_id').notNull(),
    marketId: text('market_id'),
    externalId: text('external_id').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    price: real('price'),
    currency: text('currency'),
    sellerId: text('seller_id'),
    category: text('category'),
    imageUrlsJson: text('image_urls_json').notNull().default('[]'),
    attributesJson: text('attributes_json').notNull().default('{}'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_platform_listings_platform_external').on(table.platformId, table.externalId),
    index('idx_platform_listings_product').on(table.productId),
    index('idx_platform_listings_seller').on(table.sellerId),
    index('idx_platform_listings_market').on(table.marketId),
    index('idx_platform_listings_last_seen').on(table.lastSeenAt),
  ],
);

export const productMatches = sqliteTable(
  'product_matches',
  {
    id: text('id').primaryKey(),
    sourceListingId: text('source_listing_id').notNull(),
    targetListingId: text('target_listing_id').notNull(),
    matchType: text('match_type').notNull(),
    confidence: real('confidence').notNull(),
    matchingMethod: text('matching_method').notNull(),
    reviewedAt: text('reviewed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_product_matches_pair').on(
      table.sourceListingId,
      table.targetListingId,
      table.matchType,
    ),
    index('idx_product_matches_source').on(table.sourceListingId),
    index('idx_product_matches_target').on(table.targetListingId),
  ],
);
