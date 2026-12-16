import type { ExternalToolPolicy } from '@openscout/contracts';

/**
 * SellerSprite tool policy preset.
 *
 * This is **data**, not policy-engine logic: nothing in `approval.ts` imports
 * or reads it, and no vendor vocabulary ever reaches the classifier. It exists
 * so the settings UI can pre-fill `server.toolPolicies` when the user first
 * enables the SellerSprite server; the user still confirms or edits every
 * entry.
 *
 * The read/query tools of the SellerSprite family are pre-filled as `auto`;
 * anything mutation-like stays at `approval`. Keys are original
 * (pre-namespace) tool names, matching `toolPolicies`.
 *
 * Tool family source: the SellerSprite MCP tool list
 * (https://open.sellersprite.com/mcp).
 */
export const SELLERSPRITE_TOOL_POLICIES: Record<string, ExternalToolPolicy> = {
  // ASIN
  asin_detail: 'auto',
  asin_competitor: 'auto',
  asin_coupon_trend: 'auto',
  asin_detail_with_coupon_trend: 'auto',
  asin_sales_trend: 'auto',
  asin_prediction: 'auto',
  asin_edit: 'approval',
  asin_add: 'approval',

  // Category
  product_node: 'auto',
  category_detail: 'auto',
  category_stats_list: 'auto',
  category_report: 'auto',
  category_push: 'approval',
  category_update: 'approval',

  // Keyword
  keyword_search: 'auto',
  keyword_research: 'auto',
  keyword_research_trends: 'auto',
  keyword_miner: 'auto',
  keyword_conversion: 'auto',
  keyword_order: 'auto',
  keyword_add: 'approval',
  keyword_edit: 'approval',

  // ABA
  aba_research_weekly: 'auto',
  aba_research_monthly: 'auto',
  aba_research_trend: 'auto',
  google_trend: 'auto',

  // BSR
  bsr_prediction: 'auto',
  bsr_refresh: 'approval',
  bsr_update: 'approval',

  // Keepa
  keepa_info: 'auto',
  keepa_trend: 'auto',
  keepa_refresh: 'approval',

  // Review
  review: 'auto',
  review_reply: 'approval',

  // Traffic
  traffic_keyword: 'auto',
  traffic_keyword_stat: 'auto',
  traffic_extend: 'auto',
  traffic_listing: 'auto',
  traffic_listing_stat: 'auto',
  traffic_source: 'auto',
  traffic_sync: 'approval',

  // Product research
  product_research: 'auto',
  product_research_save: 'approval',

  // Market
  market_research: 'auto',
  market_research_statistics: 'auto',
  market_product_concentration: 'auto',
  market_brand_concentration: 'auto',
  market_seller_country_distribution: 'auto',
  market_seller_concentration: 'auto',
  market_seller_type_concentration: 'auto',
  market_product_demand_trend: 'auto',
  market_listing_date_distribution: 'auto',
  market_listing_trend_distribution: 'auto',
  market_ratings_count_distribution: 'auto',
  market_rating_distribution: 'auto',
  market_price_distribution: 'auto',
  market_ebc_distribution: 'auto',
  market_update: 'approval',
  market_push: 'approval',

  // Trademark
  trademark_country_list: 'auto',
  trademark_detail: 'auto',
  trademark_list: 'auto',
  trademark_stats: 'auto',
};
