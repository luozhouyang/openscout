import type {
  ListingObservation,
  Market,
  PlatformFeeRule,
  PlatformListing,
  ProductCompetitionAnalysis,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductDetail,
  Supplier,
  SupplierQuote,
} from '@product-scout/contracts';

export const US_MARKET: Market = {
  id: 'US',
  countryCode: 'US',
  name: 'United States',
  currency: 'USD',
};

export const FIXTURE_LISTINGS: PlatformListing[] = [
  {
    id: 'l1',
    productId: 'p1',
    platform: 'etsy',
    externalId: 'e1',
    url: 'https://example.com/e1',
    title: 'Botanical wall art print A',
    price: 22,
    currency: 'USD',
    sellerId: 's1',
    category: 'wall art',
    imageUrls: [],
    attributes: { material: 'paper' },
    marketId: 'US',
    firstSeenAt: '2026-10-01T00:00:00.000Z',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'l2',
    productId: 'p1',
    platform: 'etsy',
    externalId: 'e2',
    url: 'https://example.com/e2',
    title: 'Botanical wall art print B',
    price: 28,
    currency: 'USD',
    sellerId: 's2',
    category: 'wall art',
    imageUrls: [],
    attributes: { material: 'paper' },
    marketId: 'US',
    firstSeenAt: '2026-10-01T00:00:00.000Z',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
  },
];

export const FIXTURE_OBSERVATIONS: ListingObservation[] = [
  {
    id: 'o1',
    listingId: 'l1',
    observedAt: '2026-10-01T00:00:00.000Z',
    price: 22,
    currency: 'USD',
    reviewCount: 100,
    sourceId: 'etsy',
    evidenceId: 'ev-obs-1',
  },
  {
    id: 'o2',
    listingId: 'l1',
    observedAt: '2026-11-01T00:00:00.000Z',
    price: 22,
    currency: 'USD',
    reviewCount: 140,
    sourceId: 'etsy',
    evidenceId: 'ev-obs-2',
  },
  {
    id: 'o3',
    listingId: 'l2',
    observedAt: '2026-10-01T00:00:00.000Z',
    price: 28,
    currency: 'USD',
    reviewCount: 50,
    sourceId: 'etsy',
    evidenceId: 'ev-obs-3',
  },
  {
    id: 'o4',
    listingId: 'l2',
    observedAt: '2026-11-01T00:00:00.000Z',
    price: 28,
    currency: 'USD',
    reviewCount: 80,
    sourceId: 'etsy',
    evidenceId: 'ev-obs-4',
  },
];

export const FIXTURE_PRODUCT: ProductDetail = {
  product: {
    id: 'p1',
    canonicalName: 'Botanical wall art print',
    description: 'Museum-style botanical print',
    productType: 'physical',
    attributes: {},
    status: 'confirmed',
    decision: 'watch',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  listings: FIXTURE_LISTINGS,
  keywords: [
    {
      productId: 'p1',
      keywordId: 'k1',
      term: 'botanical wall art',
      origin: 'manual',
      status: 'confirmed',
    },
  ],
  competitors: [
    {
      productId: 'p1',
      listingId: 'l2',
      title: 'Botanical wall art print B',
      platform: 'etsy',
      url: 'https://example.com/e2',
      origin: 'manual',
      status: 'confirmed',
    },
  ],
  opportunities: [
    {
      productId: 'p1',
      opportunityId: 'op-1',
      name: 'Botanical wall art',
      status: 'candidate',
      origin: 'manual',
    },
  ],
  pendingMatches: [],
  summary: {
    id: 'p1',
    canonicalName: 'Botanical wall art print',
    status: 'confirmed',
    decision: 'watch',
    platforms: ['etsy'],
    listingCount: 2,
    priceRanges: [],
    reviewCoverage: 0.8,
  },
  evidenceIds: ['ev-obs-1', 'ev-obs-2', 'ev-obs-3', 'ev-obs-4', 'ev-review-1'],
  warnings: [],
};

export const FIXTURE_QUOTE: SupplierQuote = {
  id: 'q1',
  supplierId: 's1',
  productId: 'p1',
  unitPrice: 7,
  currency: 'USD',
  minimumOrderQuantity: 100,
  leadTimeDays: 12,
  verifiedAt: '2026-12-01T00:00:00.000Z',
  evidenceId: 'ev-quote-1',
};

export const FIXTURE_SUPPLIER: Supplier = {
  id: 's1',
  name: 'Print Factory',
  verificationStatus: 'verified',
  metadata: {},
  country: 'US',
};

export const FIXTURE_REVIEWS = [
  {
    id: 'rv1',
    listingId: 'l1',
    rating: 5,
    content: 'colors look different in person',
    country: 'United States',
    createdAt: '2026-11-01T00:00:00.000Z',
    collectedAt: '2026-11-02T00:00:00.000Z',
    evidenceId: 'ev-review-1',
  },
  {
    id: 'rv2',
    listingId: 'l2',
    rating: 4,
    content: 'ready to frame and easy to hang',
    country: '美国',
    createdAt: '2026-11-03T00:00:00.000Z',
    collectedAt: '2026-11-04T00:00:00.000Z',
    evidenceId: 'ev-review-2',
  },
];

export const FIXTURE_SOCIAL_COMMENTS = [
  {
    id: 'sc1',
    postId: 'post-1',
    platform: 'reddit',
    externalId: 'reddit-c1',
    text: 'thin straps on tote bags keep breaking',
    collectedAt: '2026-11-05T00:00:00.000Z',
    evidenceId: 'ev-social-1',
  },
];

export const FIXTURE_FEE_RULE: PlatformFeeRule = {
  platform: 'etsy',
  market: 'US',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  transactionFeeRate: 0.065,
  paymentFeeRate: 0.03,
  fixedPaymentFee: 0.3,
  listingFee: 0.2,
};

export const FIXTURE_DEMAND: ProductDemandAnalysis = {
  status: 'ok',
  marketId: 'US',
  period: { start: '2026-01-01T00:00:00.000Z', end: '2026-12-31T23:59:59.999Z' },
  listingCount: {
    value: 2,
    unit: 'listings',
    confidence: 0.8,
    evidenceIds: ['ev-obs-1', 'ev-obs-3'],
  },
  priceDistribution: {
    currency: 'USD',
    sampleSize: 2,
    min: 22,
    max: 28,
    median: 25,
    p25: 23,
    p75: 27,
    confidence: 0.8,
    evidenceIds: ['ev-obs-1', 'ev-obs-3'],
  },
  trendPoints: [],
  warnings: [],
  evidenceIds: ['ev-obs-1', 'ev-obs-2', 'ev-obs-3', 'ev-obs-4'],
};

export const FIXTURE_COMPETITION: ProductCompetitionAnalysis = {
  status: 'ok',
  marketId: 'US',
  competitorSource: 'manual',
  competitorCount: 1,
  topProducts: ['Botanical wall art print B'],
  topSellers: ['s2'],
  priceDistribution: {
    currency: 'USD',
    sampleSize: 1,
    min: 28,
    max: 28,
    median: 28,
    p25: 28,
    p75: 28,
    confidence: 0.7,
    evidenceIds: ['ev-obs-3'],
  },
  concentrationBasis: 'review_concentration',
  concentrationHhi: 1,
  topShare: 1,
  differentiationOpportunities: ['Bundle with matching frame'],
  confidence: 0.7,
  warnings: [],
  evidenceIds: ['ev-obs-3', 'ev-review-1'],
};

export const FIXTURE_CUSTOMER: ProductCustomerAnalysis = {
  status: 'partial',
  marketId: 'US',
  segments: [{ name: 'Home decorators' }],
  painPoints: ['colors look different in person'],
  motivations: ['ready to frame'],
  countryDistribution: [{ country: 'US', count: 2, evidenceIds: ['ev-review-1', 'ev-review-2'] }],
  socialThemes: [],
  evidenceSource: 'own_reviews',
  confidence: 0.6,
  warnings: [],
  evidenceIds: ['ev-review-1', 'ev-review-2'],
};

export function buildSixQuestionFixture() {
  return {
    market: US_MARKET,
    product: FIXTURE_PRODUCT,
    observations: FIXTURE_OBSERVATIONS,
    quote: FIXTURE_QUOTE,
    supplier: FIXTURE_SUPPLIER,
    reviews: FIXTURE_REVIEWS,
    socialComments: FIXTURE_SOCIAL_COMMENTS,
    feeRule: FIXTURE_FEE_RULE,
    demand: FIXTURE_DEMAND,
    competition: FIXTURE_COMPETITION,
    customer: FIXTURE_CUSTOMER,
  };
}
