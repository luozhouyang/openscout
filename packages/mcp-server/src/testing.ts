import type {
  Evidence,
  ListingObservation,
  Opportunity,
  ResearchArtifact,
  ResearchContext,
  ResearchCriticReport,
  ResearchPublishResult,
  ResearchReport,
  ResearchRun,
  ResearchRunNote,
  ResearchTask,
  ResearchTaskStep,
  SellerObservation,
} from '@product-scout/contracts';
import type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  ListingRecord,
  OpportunityScoreRecord,
  OpportunityWriterPort,
  RecordResearchEventInput,
  ResearchRunServicePort,
  SellerRecord,
  UpsertOpportunityInput,
} from '@product-scout/core';
import {
  analyzeCompetition,
  analyzeCustomerSegments,
  createOpportunityWriter,
  calculateBreakEvenPrice,
  calculatePayback,
  calculateProfit,
  discoverProductOpportunities,
  generateCsvReport,
  generateHtmlReport,
  generateMarkdownReport,
  resolveFeeRule,
  simulateProfit,
  validateMarket,
} from '@product-scout/core';
import { AppError } from '@product-scout/shared';

import type { EntryContentDraft, McpServices, OpportunityRepositoryPort } from './services.ts';

export const NOW = '2026-12-08T00:00:00.000Z';

export const testListing: ListingRecord = {
  id: 'l1',
  platformId: 'etsy',
  marketId: 'US',
  externalId: 'e1',
  url: 'https://example.com/l1',
  title: 'Botanical Wall Art Print',
  description: 'A framed botanical print',
  price: 24,
  currency: 'USD',
  sellerId: 's1',
  category: 'wall art',
  imageUrls: [],
  attributes: { material: 'paper' },
  firstSeenAt: '2026-11-01T00:00:00.000Z',
  lastSeenAt: '2026-12-01T00:00:00.000Z',
};

export const testObservation: ListingObservation = {
  id: 'o1',
  listingId: 'l1',
  observedAt: '2026-12-01T00:00:00.000Z',
  price: 24,
  currency: 'USD',
  reviewCount: 120,
  rating: 4.7,
  sourceId: 'etsy',
  evidenceId: 'ev-1',
};

export const testSeller: SellerRecord = {
  id: 's1',
  platform: 'etsy',
  externalId: 'seller-1',
  name: 'Botanical Studio',
  country: 'US',
  shopUrl: 'https://example.com/shop',
  metadata: {},
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

export const testSellerObservation: SellerObservation = {
  id: 'so1',
  sellerId: 's1',
  observedAt: '2026-12-01T00:00:00.000Z',
  listingCount: 1,
  totalReviewCount: 120,
  averageRating: 4.7,
  sourceId: 'etsy',
  evidenceId: 'ev-2',
};

export const testOpportunity: Opportunity = {
  id: 'op-1',
  name: 'Botanical wall art',
  description: 'Evidence-backed wall art niche',
  targetMarkets: ['US'],
  platforms: ['etsy'],
  status: 'candidate',
  score: 87,
  confidence: 0.8,
  createdAt: '2026-12-01T00:00:00.000Z',
};

export const testScore: OpportunityScoreRecord = {
  id: 'sc-1',
  opportunityId: 'op-1',
  dimension: 'demand',
  score: 90,
  weight: 1,
  evidenceIds: ['ev-score'],
  createdAt: '2026-12-01T00:00:00.000Z',
};

export const testTask: ResearchTask = {
  id: 'rt-1',
  name: 'Wall art research',
  status: 'completed',
  input: { goal: 'find wall art opportunities', platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 1,
  startedAt: '2026-12-01T00:00:00.000Z',
  completedAt: '2026-12-02T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
};

export const testStep: ResearchTaskStep = {
  id: 'st-1',
  taskId: 'rt-1',
  name: 'collect listings',
  status: 'completed',
  retryCount: 0,
};

export const testReport: ResearchReport = {
  id: 'rp-1',
  taskId: 'rt-1',
  opportunityIds: ['op-1'],
  format: 'markdown',
  filePath: '/tmp/rp-1.md',
  generatedAt: '2026-12-02T00:00:00.000Z',
  evidenceIds: ['ev-1'],
};

export const testRun: ResearchRun = {
  id: 'r1',
  sessionId: 'sess-1',
  objective: 'find wall art opportunities',
  markets: ['US'],
  platforms: ['etsy'],
  constraints: {},
  status: 'open',
  createdAt: NOW,
};

/** Task returned by the fake research service's `create`; `start_research` links it to run r1. */
export const testCreatedTask: ResearchTask = { ...testTask, id: 't1' };

export const testArtifact: ResearchArtifact = {
  id: 'ra-1',
  researchId: 'r1',
  kind: 'market',
  scope: {},
  output: { demand: 'high' },
  evidenceIds: ['ev-1'],
  unknowns: [],
  inputHash: 'hash-1',
  status: 'fresh',
  computedAt: NOW,
};

export const testEntryContentDraft: EntryContentDraft = {
  productConcepts: [
    {
      name: 'Botanical print set',
      description: 'Evidence-backed three-print set',
      differentiation: 'Curated color palette',
      evidenceIds: ['ev-1'],
    },
  ],
  differentiationStrategies: ['Curated color palette'],
  listingStrategy: {
    descriptionPoints: ['ready to frame'],
    imageGuidance: ['Show framed on a neutral wall'],
  },
  marketingStrategy: {
    channels: ['Etsy search ads'],
    messaging: ['Bring calm walls home'],
    launchPlan: ['Launch with three sizes'],
  },
  assumptions: ['Colorways are a proposal'],
  warnings: [],
  generatedAt: NOW,
};

export const testEvidence: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceId: 'l1',
  sourceUrl: 'https://example.com/l1',
  observedAt: '2026-12-01T00:00:00.000Z',
  collectedAt: '2026-12-01T00:00:00.000Z',
  fieldPath: 'price',
  rawValue: '24',
  normalizedValue: '24',
  methodology: 'observed listing price',
  confidence: 0.9,
  metadata: {},
};

type SaveRunReportInput = Parameters<ResearchRunServicePort['saveReport']>[0];

/** Fake research-run service that exposes the arrays it mutates to tests. */
export interface FakeResearchRuns extends ResearchRunServicePort {
  notes: ResearchRunNote[];
  artifacts: ResearchArtifact[];
  opportunities: unknown[];
  events: RecordResearchEventInput[];
  taskIds: string[];
  published: ResearchPublishResult[];
}

/**
 * Deterministic research-run blackboard: one listing, two observation points
 * and no gaps, so tools can be exercised without a database.
 */
export type FakeOpportunityRepository = OpportunityRepositoryPort & {
  /** Every upsert input the discovery tools persisted. */
  written: UpsertOpportunityInput[];
  scores: AppendOpportunityScoreInput[];
  evidenceLinks: AddOpportunityEvidenceInput[];
};

/** In-memory opportunity repository whose writes stay inspectable. */
export function createFakeOpportunities(): FakeOpportunityRepository {
  const written: UpsertOpportunityInput[] = [];
  const scores: AppendOpportunityScoreInput[] = [];
  const evidenceLinks: AddOpportunityEvidenceInput[] = [];

  return {
    written,
    scores,
    evidenceLinks,
    findById: (id) => {
      const match = written.find((opportunity) => opportunity.id === id);
      if (match === undefined) {
        return id === testOpportunity.id ? testOpportunity : undefined;
      }
      return { ...testOpportunity, ...match, createdAt: match.createdAt ?? NOW };
    },
    listByStatus: () => [testOpportunity],
    listByNiche: () => [testOpportunity],
    listScores: () => [testScore],
    listEvidence: () => [
      { opportunityId: 'op-1', evidenceId: 'ev-score', dimension: 'demand', weight: 1 },
    ],
    upsert: (input) => {
      const existing = written.findIndex((opportunity) => opportunity.id === input.id);
      if (existing === -1) {
        written.push(input);
      } else {
        written[existing] = input;
      }
      return { ...testOpportunity, ...input, createdAt: input.createdAt ?? NOW };
    },
    saveScore: (input) => {
      scores.push(input);
      return {
        id: input.id,
        opportunityId: input.opportunityId,
        dimension: input.dimension,
        score: input.score,
        weight: input.weight ?? 1,
        evidenceIds: [...(input.evidenceIds ?? [])],
        createdAt: input.createdAt ?? NOW,
      };
    },
    addEvidence: (input) => {
      evidenceLinks.push(input);
    },
  };
}

export function createFakeRuns(opportunityWriter?: OpportunityWriterPort): FakeResearchRuns {
  const notes: ResearchRunNote[] = [];
  const artifacts: ResearchArtifact[] = [];
  const opportunities: unknown[] = [];
  const events: RecordResearchEventInput[] = [];
  const taskIds: string[] = [];
  const published: ResearchPublishResult[] = [];

  return {
    notes,
    artifacts,
    opportunities,
    events,
    taskIds,
    published,
    create: (input) => ({
      ...testRun,
      objective: input.objective,
      markets: [...(input.markets ?? [])],
      platforms: [...(input.platforms ?? [])],
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    }),
    getBySession: (sessionId) => (sessionId === testRun.sessionId ? testRun : undefined),
    updateObjective: (researchId, objective) => {
      notes.push({
        id: 'rn-' + (notes.length + 1),
        researchId,
        kind: 'objective',
        content: objective,
        evidenceIds: [],
        createdAt: NOW,
      });
      return { ...testRun, id: researchId, objective };
    },
    getContext: (researchId): ResearchContext => ({
      research: { ...testRun, id: researchId },
      coverage: { listings: 1, priced: 1, sellers: 1, observationPoints: 2, reviews: 1 },
      unknowns: [],
      gaps: [],
      artifacts: [...artifacts],
      notes: [...notes],
      budget: { toolCalls: events.length, collections: 0, elapsedMs: 0 },
    }),
    note: (researchId, kind, content, evidenceIds = []) => {
      const note: ResearchRunNote = {
        id: 'rn-' + (notes.length + 1),
        researchId,
        kind,
        content,
        evidenceIds: [...evidenceIds],
        createdAt: NOW,
      };
      notes.push(note);
      return note;
    },
    recordArtifact: (input) => {
      const artifact: ResearchArtifact = {
        id: 'ra-' + (artifacts.length + 1),
        researchId: input.researchId,
        kind: input.kind,
        scope: input.scope as ResearchArtifact['scope'],
        output: input.output,
        evidenceIds: [...(input.evidenceIds ?? [])],
        unknowns: [...(input.unknowns ?? [])],
        inputHash: 'hash-' + (artifacts.length + 1),
        status: 'fresh',
        computedAt: NOW,
      };
      artifacts.push(artifact);
      return artifact;
    },
    review: (): ResearchCriticReport => ({ findings: [], checkedAt: NOW }),
    finalize: async (_researchId, options = {}) => {
      if (options.allowInconclusive !== true) {
        throw new AppError('CONTRACT_REFUSED', 'stale artifact');
      }
      const result: ResearchPublishResult = {
        status: 'inconclusive',
        reportId: 'rp-1',
        filePath: '/tmp/rp-1.md',
        confidence: 0.5,
        unknowns: [],
        nextDataToCollect: [],
        findings: [],
      };
      published.push(result);
      return result;
    },
    persistOpportunities: (researchId, items, evidenceIds) => {
      opportunities.push(...items);
      opportunityWriter?.persistOpportunities({
        researchId,
        markets: testRun.markets,
        platforms: testRun.platforms,
        opportunities: items,
        evidenceIds,
      });
    },
    linkTask: (_researchId, taskId) => {
      taskIds.push(taskId);
      return true;
    },
    listTaskIds: () => [...taskIds],
    saveReport: (_input: SaveRunReportInput) => undefined,
    recordEvent: (input) => {
      events.push(input);
    },
  };
}

/** `McpServices` with the fake run service, whose arrays tests can inspect. */
export interface FakeMcpServices extends McpServices {
  runs: FakeResearchRuns;
  opportunities: FakeOpportunityRepository;
}

/**
 * Network- and database-free services for tests.
 *
 * Repositories return one deterministic listing/seller/task; the intelligence
 * and profit engines are the real deterministic implementations.
 */
export function createFakeServices(overrides: Partial<FakeMcpServices> = {}): FakeMcpServices {
  const opportunities = createFakeOpportunities();
  const base: FakeMcpServices = {
    listings: {
      findById: (id) => (id === testListing.id ? testListing : undefined),
      search: (_query, limit = 20) => [testListing].slice(0, limit),
    },
    observations: {
      listByListing: (listingId) =>
        listingId === testObservation.listingId ? [testObservation] : [],
      latestForListing: (listingId) =>
        listingId === testObservation.listingId ? testObservation : undefined,
    },
    reviews: {
      listByListing: () => [],
    },
    opportunities,
    profits: {
      findSupplier: () => undefined,
      listSuppliers: () => [],
      listQuotes: () => [],
    },
    evidence: {
      findById: (id) => (id === testEvidence.id ? testEvidence : undefined),
      findByIds: (ids) => (ids.includes(testEvidence.id) ? [testEvidence] : []),
      listBySource: () => [],
    },
    research: {
      create: async () => testCreatedTask,
      start: async () => ({ ...testTask, status: 'running' }),
      cancel: async () => ({ ...testTask, status: 'cancelled' }),
      get: (id) => (id === testTask.id ? testTask : undefined),
      steps: () => [testStep],
      list: () => [testTask],
    },
    runs: createFakeRuns(createOpportunityWriter(opportunities)),
    reports: {
      findReport: (id) => (id === testReport.id ? testReport : undefined),
      listReports: () => [testReport],
    },
    products: {
      list: () => ({
        items: [
          {
            id: 'p1',
            canonicalName: 'Botanical Wall Art',
            status: 'confirmed',
            decision: 'watch',
            platforms: [],
            listingCount: 0,
            priceRanges: [],
            reviewCoverage: 0,
          },
        ],
        total: 1,
      }),
      get: (id) =>
        id === 'p1'
          ? {
              product: {
                id: 'p1',
                canonicalName: 'Botanical Wall Art',
                attributes: {},
                productType: 'unknown',
                status: 'confirmed',
                decision: 'watch',
                createdAt: NOW,
                updatedAt: NOW,
              },
              listings: [],
              keywords: [],
              competitors: [],
              opportunities: [],
              pendingMatches: [],
              summary: {
                id: 'p1',
                canonicalName: 'Botanical Wall Art',
                status: 'confirmed',
                decision: 'watch',
                platforms: [],
                listingCount: 0,
                priceRanges: [],
                reviewCoverage: 0,
              },
              evidenceIds: [],
              warnings: [],
            }
          : undefined,
      merge: () => ({
        id: 'p1',
        canonicalName: 'Botanical Wall Art',
        attributes: {},
        productType: 'unknown',
        status: 'confirmed',
        decision: 'watch',
        createdAt: NOW,
        updatedAt: NOW,
      }),
      promoteOpportunity: () => ({
        id: 'p1',
        canonicalName: 'Botanical Wall Art',
        attributes: {},
        productType: 'unknown',
        status: 'confirmed',
        decision: 'watch',
        createdAt: NOW,
        updatedAt: NOW,
      }),
      resolveMarket: (marketId) => ({
        id: marketId,
        countryCode: marketId,
        name: marketId,
        currency: 'USD',
      }),
      getDemandAnalysis: async (input) => ({
        status: 'insufficient_data',
        marketId: input.market.id,
        period: input.period,
        trendPoints: [],
        warnings: [],
        evidenceIds: [],
      }),
      getCompetitionAnalysis: async (input) => ({
        status: 'insufficient_data',
        marketId: input.market.id,
        competitorSource: 'none',
        competitorCount: 0,
        topProducts: [],
        topSellers: [],
        differentiationOpportunities: [],
        confidence: 0,
        warnings: [],
        evidenceIds: [],
      }),
      getCustomerAnalysis: async (input) => ({
        status: 'insufficient_data',
        marketId: input.market.id,
        segments: [],
        painPoints: [],
        motivations: [],
        countryDistribution: [],
        socialThemes: [],
        confidence: 0,
        warnings: [],
        evidenceIds: [],
      }),
      findProductIdByOpportunity: () => 'p1',
    },
    trends: {
      getKeywordTrends: () => ({
        observations: [],
        trendPoints: [],
        sources: [],
        directions: [],
        consensus: {
          keywordId: 'unknown',
          keyword: '',
          direction: 'unknown',
          agreement: 'insufficient_data',
          sourceCount: 0,
          signals: [],
          warnings: ['no persisted trend observations'],
          evidenceIds: [],
        },
      }),
      getSeasonality: () => ({
        status: 'insufficient_data',
        warnings: ['no persisted observations'],
        evidenceIds: [],
      }),
      listSources: () => [],
      getDiscoveryInput: () => ({
        keywordObservations: [],
        trendObservations: [],
        warnings: [],
      }),
    },
    entry: {
      getEntryStrategy: async () => ({
        productId: 'p1',
        marketId: 'US',
        status: 'conditional',
        missing: ['price_distribution'],
        warnings: [],
        evidenceIds: [],
      }),
    },
    sellers: {
      findById: (id) => (id === testSeller.id ? testSeller : undefined),
      findByPlatformExternalId: (platform, externalId) =>
        platform === testSeller.platform && externalId === testSeller.externalId
          ? testSeller
          : undefined,
      statsForSeller: () => ({
        listingCount: 1,
        totalReviewCount: 120,
        averageRating: 4.7,
      }),
      listObservations: () => [testSellerObservation],
    },
    intelligence: {
      validateMarket,
      analyzeCompetition,
      analyzeCustomerSegments,
      discoverProductOpportunities,
    },
    profitEngine: {
      calculateProfit,
      calculateBreakEvenPrice,
      calculatePayback,
      resolveFeeRule,
      simulateProfit,
    },
    reportEngine: {
      generateMarkdownReport,
      generateHtmlReport,
      generateCsvReport,
    },
    now: () => new Date(NOW),
    createId: () => 'generated-id',
  };

  return { ...base, ...overrides };
}

export const EXPECTED_TOOL_NAMES = [
  'search_marketplace_products',
  'get_listing_detail',
  'get_seller_detail',
  'get_listing_reviews',
  'get_listing_observations',
  'search_trend_keywords',
  'get_keyword_trends',
  'analyze_seasonality',
  'discover_emerging_niches',
  'estimate_market_demand',
  'analyze_market_growth',
  'analyze_competition',
  'analyze_seller_concentration',
  'discover_product_gaps',
  'calculate_unit_economics',
  'calculate_platform_fees',
  'simulate_pricing',
  'compare_market_profitability',
  'search_suppliers',
  'compare_supplier_quotes',
  'generate_product_concepts',
  'recommend_differentiation',
  'generate_market_entry_plan',
  'create_research_task',
  'get_research_task',
  'get_research_results',
  'generate_research_report',
  'start_research',
  'cancel_research',
  'get_research_context',
  'check_research',
  'note_finding',
  'finalize_research',
  'search_social_posts',
  'search_social_comments',
  'get_product_social_signals',
  'get_social_trends',
  'list_products',
  'get_product',
  'get_product_analysis',
  'merge_products',
  'promote_opportunity_to_product',
] as const;
