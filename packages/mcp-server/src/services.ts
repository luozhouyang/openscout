import type {
  Evidence,
  Keyword,
  KeywordObservation,
  ListingObservation,
  Market,
  Opportunity,
  ProductCompetitionAnalysis,
  ProductConcept,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductDetail,
  ProductEntryStrategy,
  ProductListInput,
  ProductListResult,
  ProductRecord,
  ResearchListInput,
  ResearchReport,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
  SellerObservation,
  SocialPlatform,
  SocialSignalSubjectType,
  Supplier,
  SupplierQuote,
  TrendConsensus,
  TrendObservation,
  TrendSourceDescriptor,
} from '@product-scout/contracts';
import type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  CoreContainer,
  ListingRecord,
  OpportunityScoreRecord,
  ResearchRunServicePort,
  SeasonalityReport,
  SellerRecord,
  SellerStats,
  UpsertOpportunityInput,
} from '@product-scout/core';

/**
 * Narrow application-service ports used by the research tools.
 *
 * Tools never hold a database handle. The desktop composition root builds this
 * object from `CoreContainer`, while tests inject deterministic fakes. Every
 * interface declares only the methods the tools actually call.
 */

export interface ListingRepositoryPort {
  findById(id: string): ListingRecord | undefined;
  search(query: string, limit?: number): ListingRecord[];
}

export interface SellerRepositoryPort {
  findById(id: string): SellerRecord | undefined;
  findByPlatformExternalId(platform: string, externalId: string): SellerRecord | undefined;
  statsForSeller(sellerId: string): SellerStats;
  listObservations(sellerId: string): SellerObservation[];
}

/**
 * Exact row shapes of the committed social repositories.
 *
 * The MCP package may depend only on contracts, shared and core (see
 * tools/check-boundaries), so the record types are derived from the core
 * composition root rather than imported from @product-scout/database. Any
 * signature change in core/database still breaks compilation here.
 */
type SocialRepositories = CoreContainer['repositories'];

export type SocialPostRecord = ReturnType<SocialRepositories['socialPosts']['search']>[number];
export type SocialCommentRecord = ReturnType<
  SocialRepositories['socialComments']['search']
>[number];
export type SocialMetricRecord = ReturnType<
  SocialRepositories['socialMetrics']['listForPost']
>[number];
export type SocialSignalRecord = ReturnType<
  SocialRepositories['socialSignals']['listLatestForSubject']
>[number];
export type SocialTrendRecord = ReturnType<
  SocialRepositories['socialTrends']['listLatest']
>[number];
export type SocialSignalListOptions = NonNullable<
  Parameters<SocialRepositories['socialSignals']['listLatestForSubject']>[2]
>;
export type SocialTrendQuery = NonNullable<
  Parameters<SocialRepositories['socialTrends']['listLatest']>[0]
>;

export interface SocialPostRepositoryPort {
  /** Full-text search narrowed to one platform inside the query/limit. */
  search(query: string, limit?: number, platform?: SocialPlatform): SocialPostRecord[];
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRecord[];
  findByPlatformExternalId(
    platform: SocialPlatform,
    externalId: string,
  ): SocialPostRecord | undefined;
}

export interface SocialCommentRepositoryPort {
  /** Full-text search narrowed to one platform inside the query/limit. */
  search(query: string, limit?: number, platform?: SocialPlatform): SocialCommentRecord[];
  listByPost(postId: string, limit?: number): SocialCommentRecord[];
}

export interface SocialMetricRepositoryPort {
  latestForPost(postId: string): SocialMetricRecord | undefined;
  listForPost(postId: string, limit?: number): SocialMetricRecord[];
}

export interface SocialSignalRepositoryPort {
  listLatestForSubject(
    subjectType: SocialSignalSubjectType,
    subjectId: string,
    options?: SocialSignalListOptions,
  ): SocialSignalRecord[];
}

export interface SocialTrendRepositoryPort {
  listLatest(query?: SocialTrendQuery): SocialTrendRecord[];
}

/**
 * Narrow social-signal application services used by the four social tools.
 *
 * Optional like `sellers`: a deployment without the social repositories still
 * exposes every other tool, and the social tools answer `unsupported` rather
 * than fabricating posts, comments, metrics, signals or trends.
 */
export interface SocialServicePort {
  posts: SocialPostRepositoryPort;
  /** Captured comments. */
  comments: SocialCommentRepositoryPort;
  metrics: SocialMetricRepositoryPort;
  signals: SocialSignalRepositoryPort;
  trends: SocialTrendRepositoryPort;
}

export interface ObservationRepositoryPort {
  listByListing(
    listingId: string,
    range?: { from?: string | undefined; to?: string | undefined },
  ): ListingObservation[];
  latestForListing(listingId: string): ListingObservation | undefined;
}

export interface ReviewServicePort {
  listByListing(listingId: string): Array<{
    id: string;
    listingId: string;
    rating: number;
    content: string;
    evidenceId?: string | undefined;
  }>;
}

export interface OpportunityRepositoryPort {
  findById(id: string): Opportunity | undefined;
  listByStatus(status: string, limit?: number): Opportunity[];
  listByNiche(nicheId: string): Opportunity[];
  listScores(opportunityId: string): OpportunityScoreRecord[];
  listEvidence(
    opportunityId: string,
  ): Array<{ opportunityId: string; evidenceId: string; dimension: string; weight: number }>;
  upsert(input: UpsertOpportunityInput): Opportunity;
  saveScore(input: AppendOpportunityScoreInput): OpportunityScoreRecord;
  addEvidence(input: AddOpportunityEvidenceInput): void;
}

export interface ProfitRepositoryPort {
  findSupplier(id: string): Supplier | undefined;
  listSuppliers(): Supplier[];
  listQuotes(supplierId: string): SupplierQuote[];
}

export interface EvidenceRepositoryPort {
  findById(id: string): Evidence | undefined;
  findByIds(ids: string[]): Evidence[];
  listBySource(sourceType: string, sourceId: string): Evidence[];
}

export interface ResearchServicePort {
  create(input: ResearchTaskInput): Promise<ResearchTask>;
  start(taskId: string): Promise<ResearchTask>;
  cancel(taskId: string): Promise<ResearchTask>;
  get(taskId: string): ResearchTask | undefined;
  steps(taskId: string): ResearchTaskStep[];
  list(input?: ResearchListInput): ResearchTask[];
}

export interface ReportRepositoryPort {
  findReport(id: string): ResearchReport | undefined;
  listReports(taskId: string): ResearchReport[];
}

export type IntelligencePort = CoreContainer['intelligence'];

export type ProfitEnginePort = CoreContainer['profitEngine'];

export type ReportEnginePort = CoreContainer['reportEngine'];

/**
 * Product workspace surface used by the five product tools.
 *
 * A single port spans two application services — `ProductService` for the
 * list/detail/merge/promotion calls and `ProductAnalysisService` for the three
 * analysis reads — plus the market resolver the analyses need. The desktop
 * composition root binds both services and the resolver in one adapter, so the
 * MCP package stays independent of Electron and no tool duplicates service
 * logic or loses a method's `this` binding.
 *
 * Optional like `sellers` and `social`: an unwired deployment still exposes
 * every other tool, and the product tools answer `unsupported` rather than
 * fabricating products.
 */
export interface ProductMcpPort {
  list(options: ProductListInput): ProductListResult;
  get(id: string): ProductDetail | undefined;
  merge(targetId: string, sourceIds: readonly string[]): ProductRecord;
  promoteOpportunity(opportunityId: string): ProductRecord;
  /** Maps a documented market id to the market object the analyses consume. */
  resolveMarket(marketId: string): Market;
  getDemandAnalysis(input: {
    productId: string;
    market: Market;
    period: { start: string; end: string };
  }): Promise<ProductDemandAnalysis>;
  getCompetitionAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCompetitionAnalysis>;
  getCustomerAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCustomerAnalysis>;
  /** First product promoted from an opportunity, if any. */
  findProductIdByOpportunity(opportunityId: string): string | undefined;
}

/** Market entry strategy application service used by the three entry tools. */
export interface EntryServicePort {
  getEntryStrategy(input: { productId: string; market: Market }): Promise<ProductEntryStrategy>;
}

/**
 * Evidence-scoped input for optional model-backed entry content.
 *
 * Mirrors the agent-runtime generator contract without importing that package:
 * the MCP server may depend only on contracts, shared and core.
 */
export interface EntryContentInput {
  productName: string;
  market: string;
  allowedEvidenceIds: readonly string[];
  competitionGaps: readonly string[];
  customerPainPoints: readonly string[];
  customerMotivations: readonly string[];
  pricing: {
    currency: string;
    targetPrice: number;
    minimumPrice?: number | undefined;
    maximumPrice?: number | undefined;
  };
}

export interface EntryContentDraft {
  productConcepts: ProductConcept[];
  differentiationStrategies: string[];
  listingStrategy: { descriptionPoints: string[]; imageGuidance: string[] };
  marketingStrategy: { channels: string[]; messaging: string[]; launchPlan: string[] };
  assumptions: string[];
  warnings: string[];
  generatedAt?: string | undefined;
}

/** Optional model-backed entry content generator; structurally satisfied by EntryContentGenerator. */
export interface EntryContentServicePort {
  generate(input: EntryContentInput): Promise<EntryContentDraft>;
}

/**
 * Keyword-trend application service used by the three trend tools.
 *
 * Optional like `sellers`: a deployment without persisted keyword
 * observations still exposes the other tools, and the trend tools answer
 * `unsupported` rather than fabricating volumes or seasonal indices.
 */
export interface TrendServicePort {
  searchKeywords?: (input: { query: string; market?: string; limit?: number }) => Promise<{
    status: 'ok' | 'unavailable' | 'failed';
    data?: Array<{
      keyword: string;
      observations: Array<{
        observedAt: string;
        searchVolume?: number;
        trendIndex?: number;
        evidenceId?: string;
      }>;
    }>;
    warnings?: string[];
  }>;
  getKeywordTrends(input: { keyword: string; marketId?: string; from?: string; to?: string }): {
    keyword?: Keyword;
    observations: KeywordObservation[];
    trendPoints: TrendObservation[];
    sources: Array<{
      sourceId: string;
      sourceType?: 'third_party' | 'user_provided' | undefined;
      unit: 'searchVolume' | 'trendIndex';
      pointCount: number;
      earliest: string;
      latest: string;
    }>;
    directions: Array<{
      sourceId: string;
      sourceType?: 'third_party' | 'user_provided' | undefined;
      unit: 'searchVolume' | 'trendIndex';
      direction: 'rising' | 'stable' | 'declining' | 'unknown';
      pointCount: number;
      latestAt: string;
      evidenceIds: string[];
    }>;
    consensus: TrendConsensus;
  };
  getSeasonality(input: {
    keyword: string;
    marketId?: string;
    from?: string;
    to?: string;
    sourceId?: string;
  }): SeasonalityReport;
  listSources(): TrendSourceDescriptor[];
  /**
   * Persisted keyword/trend observations scoped to an explicit market for
   * niche discovery. Optional so trimmed deployments degrade with a warning
   * instead of pretending trend direction is known.
   */
  getDiscoveryInput?: (input: { marketId: string; from?: string; to?: string }) => {
    keywordObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string | undefined;
    }>;
    trendObservations: Array<{
      keyword: string;
      observedAt: string;
      value: number;
      evidenceId?: string | undefined;
    }>;
    warnings: string[];
  };
}

export interface McpServices {
  listings: ListingRepositoryPort;
  observations: ObservationRepositoryPort;
  /** Persisted review rows; optional so trimmed deployments degrade with a warning. */
  reviews?: ReviewServicePort | undefined;
  opportunities: OpportunityRepositoryPort;
  profits: ProfitRepositoryPort;
  evidence: EvidenceRepositoryPort;
  research: ResearchServicePort;
  /** Research-run blackboard used by the six research-run tools. */
  runs: ResearchRunServicePort;
  reports: ReportRepositoryPort;
  /** Seller repository is optional so a trimmed deployment can still expose all other tools. */
  sellers?: SellerRepositoryPort;
  /** Social repositories; optional for the same reason as `sellers`. */
  social?: SocialServicePort;
  /** Product workspace adapter; optional for the same reason as `sellers`. */
  products?: ProductMcpPort;
  /** Entry strategy service; optional for the same reason as `sellers`. */
  entry?: EntryServicePort | undefined;
  /** Model-backed entry content generator; optional so unconfigured deployments stay deterministic. */
  entryContent?: EntryContentServicePort | undefined;
  /** Keyword-trend service; optional for the same reason as `sellers`. */
  trends?: TrendServicePort | undefined;
  intelligence: IntelligencePort;
  profitEngine: ProfitEnginePort;
  reportEngine: ReportEnginePort;
  now?: () => Date;
  createId?: () => string;
}
