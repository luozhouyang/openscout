import type { AnalysisScope, MetricDefinition, MetricDefinitions } from '@product-scout/contracts';

export function marketScope(marketId: string, platform?: string): AnalysisScope {
  return {
    kind: 'market',
    marketId,
    ...(platform === undefined ? {} : { platform }),
  };
}

export function productScope(productId: string, marketId: string): AnalysisScope {
  return { kind: 'product', productId, marketId };
}

export const METRIC_DEFINITIONS: Readonly<Record<string, MetricDefinition>> = Object.freeze({
  'market.averagePrice': {
    key: 'market.averagePrice',
    label: 'Average listing price',
    unit: 'market_currency',
    basis: 'listing_price',
    description:
      'Mean of usable prices among market-filtered persisted listings; not sales-weighted.',
  },
  'market.sellerConcentration': {
    key: 'market.sellerConcentration',
    label: 'Seller listing-share concentration',
    unit: 'hhi_0_1',
    basis: 'listing_share',
    description:
      'Listing-share HHI over persisted listings with a seller id; not sales share and not review share.',
  },
  'market.priceRange': {
    key: 'market.priceRange',
    label: 'Price range',
    unit: 'market_currency',
    basis: 'listing_price',
    description: 'Minimum and maximum usable persisted listing prices in the market currency.',
  },
  'product.reviewConcentration': {
    key: 'product.reviewConcentration',
    label: 'Review concentration (HHI)',
    unit: 'hhi_0_1',
    basis: 'review_concentration',
    description: 'HHI over observable review volume; not sales share or revenue share.',
  },
  'product.priceDistribution': {
    key: 'product.priceDistribution',
    label: 'Price distribution',
    unit: 'market_currency',
    basis: 'listing_price',
    description:
      'Quantiles from confirmed competitor listings in one currency; mixed currencies are excluded with a warning.',
  },
  'product.observedTrend': {
    key: 'product.observedTrend',
    label: 'Observed review trend',
    unit: 'reviews_per_day_or_ratio',
    basis: 'listing_observation_proxy',
    description:
      'Listing observation review-count velocity/growth; an observed proxy, not platform sales.',
  },
});

export function metricDefinitionsFor(scope: AnalysisScope): MetricDefinitions {
  const keys =
    scope.kind === 'market'
      ? ['market.averagePrice', 'market.priceRange', 'market.sellerConcentration']
      : scope.kind === 'product'
        ? ['product.priceDistribution', 'product.reviewConcentration', 'product.observedTrend']
        : [];
  return Object.fromEntries(
    keys.flatMap((key) => {
      const definition = METRIC_DEFINITIONS[key];
      return definition === undefined ? [] : [[key, definition]];
    }),
  );
}
