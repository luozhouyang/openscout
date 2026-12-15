export * from './discovery/clustering.ts';
export * from './discovery/engine.ts';
export * from './discovery/trend.ts';
export * from './customer/engine.ts';
export * from './customer/themes.ts';
export * from './customer/review-aspects.ts';
export * from './customer/comment-themes.ts';
export * from './customer/countries.ts';
export {
  validateMarket,
  type KeywordObservationInput,
  type MarketDataStatus,
  type MarketListingObservation,
  type MarketMetrics,
  type MarketValidationInput,
  type PriceDistribution as MarketPriceDistribution,
  type SalesEstimateInput,
} from './market/engine.ts';
export * from './market/metrics.ts';
export * from './market/observation-trend.ts';
export * from './market/seasonality.ts';
export * from './competition/engine.ts';
export * from './competition/distribution.ts';
export * from './competition/concentration.ts';
export { productSimilarityScore, tokenizeTitle } from './competition/similarity.ts';
export {
  MIN_CONFIDENT_EVIDENCE,
  MIN_SCORABLE_COVERAGE,
  OPPORTUNITY_DIMENSIONS,
  OPPORTUNITY_SCORE_VERSION,
  OPPORTUNITY_WEIGHTS,
  type OpportunityDimension,
  type OpportunityDimensionScores,
  type OpportunityScore,
  type OpportunityScoreInput,
  type OpportunityScoreStatus,
} from './opportunity/model.ts';
export { handleMissingDimensions, type MissingDataResult } from './opportunity/missing-data.ts';
export { scoreOpportunity } from './opportunity/scoring.ts';
export {
  buildMarketEntryStrategy,
  generateMarketEntryStrategy,
  type EntryStrategyActionInput,
  type EntryStrategyInput,
  type EntryStrategyListingInput,
  type EntryStrategyMarketingInput,
  type EntryStrategyPricingInput,
  type EntryStrategyProductConceptInput,
  type EntryStrategyRiskInput,
  type EntryStrategySourcingInput,
} from './entry/engine.ts';
export * from './social/metrics.ts';
export * from './social/signals.ts';
export * from './social/comment-signals.ts';
export * from './keywords/normalize.ts';
export * from './keywords/extraction.ts';
