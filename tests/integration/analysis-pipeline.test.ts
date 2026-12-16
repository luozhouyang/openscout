import {
  analyzeCompetition,
  analyzeCustomerSegments,
  extractReviewThemes,
  scoreOpportunity,
  validateMarket,
  type CustomerSegment,
  type MarketMetrics,
} from '@openscout/intelligence';
import { calculateProfit } from '@openscout/profit-engine';
import { generateMarkdownReport, type ReportDocument } from '@openscout/report-engine';
import type { DatabaseHandle } from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedAnalysisFixture, type AnalysisFixture } from '../fixtures/database/analysis-seed.ts';
import { createTestDatabase } from '../fixtures/database/seed.ts';
import { FIXED_NOW, fixedDaysAgo } from '../fixtures/time.ts';

const PERIOD = { start: fixedDaysAgo(90), end: FIXED_NOW };
const CURRENCY = 'USD';

let handle: DatabaseHandle | undefined;
let fixture: AnalysisFixture | undefined;

beforeEach(() => {
  handle = createTestDatabase();
  fixture = seedAnalysisFixture(handle);
});

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
  handle?.close();
  handle = undefined;
});

function requireFixture(): { handle: DatabaseHandle; fixture: AnalysisFixture } {
  if (handle === undefined || fixture === undefined) {
    throw new Error('analysis fixture was not initialised');
  }
  return { handle, fixture };
}

function listingEvidenceId(fixture: AnalysisFixture, listingIndex: number): string {
  const listing = fixture.listings[listingIndex];
  if (listing === undefined) {
    throw new Error(`listing ${listingIndex} is missing from the fixture`);
  }
  return (
    listing.observations[listing.observations.length - 1]?.evidenceId ??
    fixture.evidenceIds[0] ??
    ''
  );
}

function validateSeededMarket(fixture: AnalysisFixture): MarketMetrics {
  return validateMarket({
    nicheId: 'niche-botanical-wall-art',
    market: 'US',
    period: PERIOD,
    listings: fixture.listings.map((listing, index) => ({
      reviewCount: listing.reviewCount,
      ...(listing.price === undefined ? {} : { price: listing.price }),
      evidenceIds: [listingEvidenceId(fixture, index)],
    })),
    keywordObservations: fixture.keywordObservations.map((observation) => ({
      keywordId: observation.keywordId,
      observedAt: observation.observedAt,
      searchVolume: observation.searchVolume,
      sourceType: 'third_party' as const,
      evidenceIds: [observation.evidenceId],
    })),
    salesEstimates: [
      {
        unitsSold: 420,
        revenue: 10_290,
        methodology: 'fixture: latest observed review velocity scaled by category conversion',
        confidence: 0.7,
        sourceType: 'estimated',
        evidenceIds: fixture.evidenceIds.slice(0, 3),
      },
    ],
    evidenceIds: fixture.evidenceIds,
    currency: CURRENCY,
  });
}

describe('analysis pipeline', () => {
  it('seeds a deterministic fixture large enough for every analysis stage', () => {
    const { handle, fixture } = requireFixture();

    expect(fixture.counts.platforms).toBe(2);
    expect(fixture.counts.listings).toBeGreaterThanOrEqual(20);
    expect(fixture.counts.observations).toBeGreaterThanOrEqual(30);
    expect(fixture.counts.reviews).toBeGreaterThanOrEqual(40);
    expect(fixture.counts.keywords).toBeGreaterThanOrEqual(4);
    expect(fixture.counts.keywordObservations).toBeGreaterThanOrEqual(16);
    expect(fixture.counts.trendObservations).toBeGreaterThanOrEqual(16);
    expect(fixture.counts.suppliers).toBeGreaterThanOrEqual(3);
    expect(fixture.counts.quotes).toBeGreaterThanOrEqual(6);
    expect(fixture.counts.feeRules).toBe(2);
    expect(fixture.counts.evidence).toBeGreaterThan(0);

    // Re-seeding is idempotent: identical ids and no duplicated rows.
    const second = seedAnalysisFixture(handle);
    expect(second.counts).toEqual(fixture.counts);
    expect(second.listings).toHaveLength(fixture.listings.length);
  });

  it('validates the market with evidence-backed metrics and honest gaps', () => {
    const { fixture } = requireFixture();
    const market = validateSeededMarket(fixture);

    expect(market.nicheId).toBe('niche-botanical-wall-art');
    expect(market.market).toBe('US');
    expect(market.status).toBe('partial');
    expect(market.warnings.some((warning) => warning.includes('seasonality'))).toBe(true);
    expect(market.seasonality).toBeUndefined();

    const evidence = new Set(fixture.evidenceIds);

    expect(market.listingCount?.value).toBe(fixture.listings.length);
    expect(market.reviewCount?.value).toBeGreaterThan(0);
    expect(market.searchDemand?.value).toBeGreaterThan(0);
    expect(market.searchDemand?.evidenceIds.every((id) => evidence.has(id))).toBe(true);
    expect(market.growthRate?.value).toBeGreaterThan(0);
    expect(market.growthRate?.evidenceIds.every((id) => evidence.has(id))).toBe(true);
    expect(market.medianPrice?.value).toBeGreaterThan(0);
    expect(market.priceDistribution?.sampleSize).toBe(fixture.listings.length);
    expect(market.estimatedSales?.value).toBe(420);
    expect(market.estimatedRevenue?.value).toBe(10_290);

    // Missing sales estimates stay absent instead of being derived from listings.
    const withoutEstimates = validateMarket({
      nicheId: 'niche-botanical-wall-art',
      market: 'US',
      period: PERIOD,
      listings: fixture.listings.map((listing, index) => ({
        reviewCount: listing.reviewCount,
        ...(listing.price === undefined ? {} : { price: listing.price }),
        evidenceIds: [listingEvidenceId(fixture, index)],
      })),
      keywordObservations: [],
      salesEstimates: [],
      evidenceIds: fixture.evidenceIds,
      currency: CURRENCY,
    });

    expect(withoutEstimates.estimatedSales).toBeUndefined();
    expect(withoutEstimates.estimatedRevenue).toBeUndefined();
    expect(
      withoutEstimates.warnings.some((warning) => warning.includes('no sales estimates provided')),
    ).toBe(true);
  });

  it('analyses competition with bounded review-concentration HHI', () => {
    const { fixture } = requireFixture();

    const competition = analyzeCompetition({
      nicheId: 'niche-botanical-wall-art',
      listings: fixture.listings.map((listing) => ({
        id: listing.id,
        platform: listing.platformId === fixture.platforms.etsy.id ? 'etsy' : 'temu',
        externalId: listing.externalId,
        title: listing.title,
        ...(listing.price === undefined
          ? {}
          : { price: { amount: listing.price, currency: listing.currency ?? CURRENCY } }),
        reviewCount: listing.reviewCount,
        seller: {
          externalId: listing.sellerId ?? 'unknown-seller',
          name: listing.sellerId ?? 'Unknown seller',
        },
        attributes: listing.attributes,
      })),
      reviews: fixture.reviews.map((review) => ({
        id: review.id,
        listingId: review.listingId,
        content: review.content,
      })),
      evidenceIds: fixture.evidenceIds,
    });

    expect(competition.listingCount).toBe(fixture.listings.length);
    expect(competition.priceDistribution.count).toBeGreaterThan(0);
    expect(competition.topProducts.length).toBeGreaterThan(0);
    expect(competition.topSellers.length).toBeGreaterThan(0);
    expect(competition.evidenceIds.length).toBeGreaterThan(0);

    const concentration = competition.concentration;
    expect(concentration).toBeDefined();
    expect(concentration?.basis).toBe('review_concentration');
    expect(concentration?.volumeBasis).toBe('declared_review_count');
    expect(concentration?.hhi).toBeGreaterThan(0);
    expect(concentration?.hhi).toBeLessThanOrEqual(10_000);
    expect(concentration?.reviewCoverage).toBe(1);
    expect(concentration?.topShare).toBeGreaterThan(0);
    expect(concentration?.topShare).toBeLessThanOrEqual(1);
  });

  it('derives user segments only from evidenced review and keyword signals', () => {
    const { fixture } = requireFixture();

    const themes = extractReviewThemes(
      fixture.reviews.map((review) => ({
        id: review.id,
        content: review.content,
        rating: review.rating,
        evidenceId: review.evidenceId,
      })),
      { minCount: 2, maxThemes: 8 },
    );
    expect(themes.length).toBeGreaterThan(0);
    expect(themes.every((theme) => theme.evidenceIds.length > 0)).toBe(true);

    const countryEvidence = new Map<string, string[]>();
    for (const review of fixture.reviews) {
      const ids = countryEvidence.get(review.country) ?? [];
      ids.push(review.evidenceId);
      countryEvidence.set(review.country, ids);
    }

    const segments = analyzeCustomerSegments({
      countrySignals: [...countryEvidence.entries()].map(([country, evidenceIds]) => ({
        country,
        count: evidenceIds.length,
        evidenceIds,
      })),
      reviewThemes: themes,
      keywordSignals: fixture.keywords.map((keyword) => ({
        keyword: keyword.term,
        count: keyword.observations.length,
        evidenceIds: [
          ...new Set(keyword.observations.map((observation) => observation.evidenceId)),
        ],
        kind: 'interest' as const,
      })),
      priceSignals: [
        {
          priceSensitivity: 'medium' as const,
          count: fixture.listings.length,
          evidenceIds: fixture.listings.map((_, index) => listingEvidenceId(fixture, index)),
        },
      ],
      evidenceIds: fixture.evidenceIds,
    });

    expect(segments.length).toBeGreaterThan(0);
    const allEvidence = new Set(fixture.evidenceIds);
    for (const segment of segments) {
      expect(segment.evidenceIds.length).toBeGreaterThan(0);
      expect(segment.evidenceIds.every((id) => allEvidence.has(id))).toBe(true);
    }
    expect(segments.some((segment: CustomerSegment) => segment.targetCountries.length > 0)).toBe(
      true,
    );
  });

  it('calculates finite unit economics from a persisted fee rule', () => {
    const { fixture } = requireFixture();
    const market = validateSeededMarket(fixture);
    const sellingPrice = market.medianPrice?.value ?? 24.5;

    const profit = calculateProfit({
      sellingPrice,
      quantity: 1,
      costs: {
        purchaseCost: 3.5,
        productionCost: 0,
        packagingCost: 0.75,
        inboundShipping: 1.25,
        outboundShipping: 3.5,
        platformFees: 0,
        paymentFees: 0,
        advertisingCost: 1,
        refundAllowance: 0.5,
        taxCost: 0,
        otherCosts: 0,
        currency: CURRENCY,
      },
      feeRule: fixture.feeRules.etsyUs,
    });

    expect(Number.isFinite(profit.revenue)).toBe(true);
    expect(Number.isFinite(profit.netProfit)).toBe(true);
    expect(Number.isFinite(profit.netMargin)).toBe(true);
    expect(Number.isFinite(profit.breakEvenPrice)).toBe(true);
    expect(profit.revenue).toBeCloseTo(sellingPrice, 2);
    expect(profit.netMargin).toBeGreaterThanOrEqual(-1);
    expect(profit.netMargin).toBeLessThanOrEqual(1);
    expect(profit.breakEvenPrice).toBeGreaterThan(0);
    expect(profit.requiresConfiguration).toBe(false);
  });

  it('scores the opportunity from all five evidenced dimensions', () => {
    const { fixture } = requireFixture();
    const market = validateSeededMarket(fixture);
    const competition = analyzeCompetition({
      nicheId: 'niche-botanical-wall-art',
      listings: fixture.listings.map((listing) => ({
        id: listing.id,
        title: listing.title,
        reviewCount: listing.reviewCount,
        ...(listing.price === undefined
          ? {}
          : { price: { amount: listing.price, currency: listing.currency ?? CURRENCY } }),
      })),
      evidenceIds: fixture.evidenceIds,
    });

    const score = scoreOpportunity({
      opportunityId: 'opportunity-botanical-wall-art',
      dimensions: {
        demand: 82,
        growth: 68,
        competition: 58,
        profitability: 74,
        entryFeasibility: 63,
      },
      evidenceConfidence: market.confidence,
      evidenceIds: fixture.evidenceIds,
      dimensionEvidence: {
        demand: market.searchDemand?.evidenceIds ?? [],
        growth: market.growthRate?.evidenceIds ?? [],
        competition: competition.evidenceIds,
        profitability: fixture.quotes.flatMap((quote) =>
          quote.evidenceId === undefined ? [] : [quote.evidenceId],
        ),
        entryFeasibility: fixture.evidenceIds.filter((id) => id.startsWith('a7')),
      },
    });

    expect(score.status).toBe('scored');
    expect(score.coverage).toBe(1);
    expect(score.totalScore).toBeDefined();
    expect(score.totalScore).toBeGreaterThanOrEqual(0);
    expect(score.totalScore).toBeLessThanOrEqual(100);
    expect(score.missingData).toEqual([]);
    expect(Object.keys(score.dimensions)).toHaveLength(5);

    // A score without evidence-backed dimensions is unusable, not zero.
    const incomplete = scoreOpportunity({
      opportunityId: 'opportunity-missing',
      dimensions: { demand: 82 },
      evidenceConfidence: 0.9,
      evidenceIds: [],
    });

    expect(incomplete.status).toBe('insufficient_data');
    expect(incomplete.totalScore).toBeUndefined();
    expect(incomplete.missingData).toHaveLength(5);
    expect(incomplete.coverage).toBe(0);
  });

  it('renders the canonical ten-section markdown report with sources', () => {
    const { fixture } = requireFixture();
    const market = validateSeededMarket(fixture);
    const competition = analyzeCompetition({
      nicheId: 'niche-botanical-wall-art',
      listings: fixture.listings.map((listing) => ({
        id: listing.id,
        title: listing.title,
        reviewCount: listing.reviewCount,
        ...(listing.price === undefined
          ? {}
          : { price: { amount: listing.price, currency: listing.currency ?? CURRENCY } }),
      })),
      evidenceIds: fixture.evidenceIds,
    });
    const profit = calculateProfit({
      sellingPrice: market.medianPrice?.value ?? 24.5,
      quantity: 1,
      costs: {
        purchaseCost: 3.5,
        productionCost: 0,
        packagingCost: 0.75,
        inboundShipping: 1.25,
        outboundShipping: 3.5,
        platformFees: 0,
        paymentFees: 0,
        advertisingCost: 1,
        refundAllowance: 0.5,
        taxCost: 0,
        otherCosts: 0,
        currency: CURRENCY,
      },
      feeRule: fixture.feeRules.etsyUs,
    });

    const document: ReportDocument = {
      title: 'Botanical Wall Art Opportunity',
      generatedAt: fixture.now,
      executiveSummary: 'Review-backed botanical wall art niche with a finite profit path.',
      opportunity: `Scored ${competition.listingCount ?? 0} observed listings in the US market.`,
      customers: 'US and DE buyers interested in botanical wall art and home office storage.',
      market: `Median price ${market.medianPrice?.value ?? 0} ${CURRENCY} across ${market.listingCount?.value ?? 0} listings.`,
      competition: `Review-concentration HHI ${competition.concentration?.hhi ?? 0} on the 0-10000 scale.`,
      profit: `Net profit ${profit.netProfit} ${CURRENCY} per unit at ${profit.revenue} revenue.`,
      sourcing: `${fixture.quotes.length} verified supplier quotes from ${fixture.suppliers.length} suppliers.`,
      entryPlan: 'Launch a small print bundle, then expand into bamboo desk storage.',
      sources: [
        { title: 'Etsy listing observations', url: 'https://www.etsy.com/' },
        { title: 'Supplier quotes', url: 'https://suppliers.example.com/' },
      ],
      risks: ['Seasonality needs a full year of observations before it can be reported.'],
      sectionEvidence: {
        market: market.searchDemand?.evidenceIds ?? [],
        competition: competition.evidenceIds,
        profit: fixture.quotes.flatMap((quote) =>
          quote.evidenceId === undefined ? [] : [quote.evidenceId],
        ),
      },
      evidence: fixture.evidenceIds.slice(0, 3).map((id) => ({ id, title: `Evidence ${id}` })),
    };

    const markdown = generateMarkdownReport(document);

    expect(markdown.startsWith('# Botanical Wall Art Opportunity')).toBe(true);
    expect(markdown.match(/^## /gm) ?? []).toHaveLength(10);
    expect(markdown).toContain('## 数据来源');
    expect(markdown).toContain('## 执行摘要');
    expect(markdown).toContain('## 风险和不确定性');
    expect(markdown).toContain('### 证据附录');
    expect(markdown).toContain('HHI');
    expect(markdown).toContain('Net profit');
  });

  it('removes only the analysis rows during explicit cleanup', () => {
    const { handle, fixture } = requireFixture();
    const extraListingId = fixture.listings[fixture.listings.length - 1]?.id;
    if (extraListingId === undefined) {
      throw new Error('fixture has no analysis listing');
    }

    fixture.cleanup();

    expect(
      handle.sqlite
        .prepare('SELECT 1 AS found FROM platform_listings WHERE id = ?')
        .get(extraListingId),
    ).toBeUndefined();
    expect(
      handle.sqlite
        .prepare('SELECT 1 AS found FROM platform_listings WHERE id = ?')
        .get(fixture.base.listings.botanicalPrint.id),
    ).toEqual({ found: 1 });
    expect(
      handle.sqlite
        .prepare('SELECT 1 AS found FROM suppliers WHERE id = ?')
        .get(fixture.suppliers[0]?.id),
    ).toBeUndefined();

    // The explicit cleanup is idempotent.
    fixture.cleanup();
    expect(fixture).toBeDefined();
    expect(fixedDaysAgo(0)).toBe(FIXED_NOW);
  });
});
