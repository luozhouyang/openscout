import type {
  Evidence,
  ListingObservation,
  Opportunity,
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
} from '@product-scout/contracts';
import type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  CoreContainer,
  ImportZeeschuimerInput,
  ListingRecord,
  OpportunityScoreRecord,
  ResearchRunServicePort,
  SellerRecord,
  SellerStats,
  SocialIngestResult,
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
  search(query: string, limit?: number): SocialPostRecord[];
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRecord[];
  findByPlatformExternalId(
    platform: SocialPlatform,
    externalId: string,
  ): SocialPostRecord | undefined;
}

export interface SocialCommentRepositoryPort {
  search(query: string, limit?: number): SocialCommentRecord[];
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

export interface SocialIngestServicePort {
  importZeeschuimer(input: ImportZeeschuimerInput): Promise<SocialIngestResult>;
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
  /**
   * Captured comments. Optional only while the desktop composition root does
   * not pass it yet; until then `search_social_comments` answers
   * `unsupported` instead of failing. Task 11 wires the real repository.
   */
  comments?: SocialCommentRepositoryPort;
  metrics: SocialMetricRepositoryPort;
  signals: SocialSignalRepositoryPort;
  trends: SocialTrendRepositoryPort;
  ingest: SocialIngestServicePort;
}

export interface ObservationRepositoryPort {
  listByListing(
    listingId: string,
    range?: { from?: string | undefined; to?: string | undefined },
  ): ListingObservation[];
  latestForListing(listingId: string): ListingObservation | undefined;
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

export interface McpServices {
  listings: ListingRepositoryPort;
  observations: ObservationRepositoryPort;
  opportunities: OpportunityRepositoryPort;
  profits: ProfitRepositoryPort;
  evidence: EvidenceRepositoryPort;
  research: ResearchServicePort;
  /** Research-run blackboard used by the six research-run tools. */
  runs: ResearchRunServicePort;
  reports: ReportRepositoryPort;
  /** Seller repository is optional so a trimmed deployment can still expose all other tools. */
  sellers?: SellerRepositoryPort;
  /** Social repositories and ingest service; optional for the same reason as `sellers`. */
  social?: SocialServicePort;
  intelligence: IntelligencePort;
  profitEngine: ProfitEnginePort;
  reportEngine: ReportEnginePort;
  now?: () => Date;
  createId?: () => string;
}
