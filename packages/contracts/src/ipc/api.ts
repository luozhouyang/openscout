import { z } from 'zod';

import { AgentMessageSchema, AgentPlanSchema, AgentSessionSchema } from '../domain/agent.ts';
import { AnalysisScopeSchema, MetricDefinitionsSchema } from '../domain/analysis.ts';
import { CollectionTaskEventSchema } from '../domain/collection-failure.ts';
import { ReasoningEffortSchema } from '../domain/ai.ts';
import { EvidenceSchema } from '../domain/evidence.ts';
import {
  KeywordDetailSchema,
  KeywordExtractProductInputSchema,
  KeywordIdInputSchema,
  KeywordListInputSchema,
  KeywordListResultSchema,
  KeywordMetricImportRequestSchema,
  KeywordMetricImportResultSchema,
  ProductKeywordsInputSchema,
  ProductKeywordsResultSchema,
} from '../domain/keyword.ts';
import { MarketSchema, TrendObservationSchema } from '../domain/market.ts';
import {
  OpportunityDimensionAssessmentSchema,
  OpportunityEvidenceSchema,
  OpportunitySchema,
  OpportunityScoreSchema,
} from '../domain/opportunity.ts';
import {
  McpImportResultSchema,
  McpServerSummarySchema,
  McpServerUpsertSchema,
  McpTestResultSchema,
  McpToolSchema,
} from '../domain/mcp.ts';
import {
  DiscoveryRunInputSchema,
  DiscoveryRunResultSchema,
  DiscoveryRunSummarySchema,
  NicheSummarySchema,
} from '../domain/discovery.ts';
import { DataSourceSchema, PlatformSchema } from '../domain/platform.ts';
import {
  ProfitCalculationInputSchema,
  ProfitCalculationResultSchema,
  ProfitPaybackInputSchema,
  ProfitPaybackResultSchema,
  ProfitScenarioSchema,
} from '../domain/profit.ts';
import {
  ResearchTaskInputSchema,
  ResearchTaskSchema,
  ResearchTaskStepSchema,
  TaskStatusSchema,
} from '../domain/research.ts';
import { CountryDistributionEntrySchema } from '../domain/customer.ts';
import { PlatformListingSchema } from '../domain/product.ts';
import { SellerDetailSchema } from '../domain/seller.ts';
import {
  CustomerAnalysisSegmentSchema,
  ProductBackfillKeywordsResultSchema,
  ProductCompetitionAnalysisSchema,
  ProductCompetitorLinkSchema,
  ProductCustomerAnalysisSchema,
  ProductDemandAnalysisSchema,
  ProductDetailSchema,
  ProductEntryStrategyInputSchema,
  ProductEntryStrategySchema,
  ProductKeywordFacetSchema,
  ProductKeywordLinkSchema,
  ProductListInputSchema,
  ProductListResultSchema,
  ProductMatchListResultSchema,
  ProductMergeInputSchema,
  ProductOpportunityLinkSchema,
  ProductRecordSchema,
  ProductResolveMatchInputSchema,
  ProductReviewListInputSchema,
  ProductReviewListResultSchema,
  ProductReviewSummarySchema,
  ProductSplitInputSchema,
  ProductSuggestionsSchema,
  ProductUpdateCompetitorsInputSchema,
  ProductUpdateInputSchema,
  ProductUpdateKeywordsInputSchema,
  ProductUpdateOpportunitiesInputSchema,
} from '../domain/product-workspace.ts';
import { ResearchContextSchema, ResearchRunSchema } from '../domain/research-run.ts';
import { ReportFormatSchema, ResearchReportSchema } from '../domain/report.ts';
import {
  SocialCaptureRunStatusSchema,
  SocialCaptureRunSummarySchema,
  SocialCommentSummarySchema,
  SocialStartCaptureInputSchema,
  SocialStartCaptureSessionInputSchema,
  SocialStartCaptureSessionResultSchema,
} from '../domain/social-capture.ts';
import { SocialContentKindSchema, SocialPlatformSchema } from '../domain/social.ts';
import { PricingStrategySchema, SupplierQuoteSchema, SupplierSchema } from '../domain/supplier.ts';
import {
  TrackedProductSchema,
  TrackingListInputSchema,
  TrackingListResultSchema,
  TrackingRefreshInputSchema,
  TrackingRefreshResultSchema,
  TrackingUpdateSettingsInputSchema,
} from '../domain/tracking.ts';
import {
  TrendImportRequestSchema,
  TrendImportResultSchema,
  TrendListingViewInputSchema,
  TrendListingViewResultSchema,
  TrendMarketViewInputSchema,
  TrendMarketViewSchema,
  TrendSourceDescriptorSchema,
} from '../domain/trend.ts';
import {
  ConfidenceSchema,
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  NonNegativeIntSchema,
  NonNegativeNumberSchema,
  PositiveIntSchema,
  ScoreSchema,
  UrlSchema,
} from '../schemas/primitives.ts';
import { UpdateStatusSchema } from './update.ts';

const PaginationSchema = z.object({
  limit: PositiveIntSchema.optional(),
  offset: NonNegativeIntSchema.optional(),
});

/** Query for the collected-listings page. */
export const ListingsListInputSchema = PaginationSchema.extend({
  /** Platform id such as `etsy` or `temu`; omit for every platform. */
  platform: z.string().min(1).optional(),
  /** Case-insensitive title substring; omit for no search. */
  query: z.string().trim().min(1).max(200).optional(),
});

export type ListingsListInput = z.infer<typeof ListingsListInputSchema>;

export const ListingsListResultSchema = z.object({
  items: z.array(PlatformListingSchema),
  /** Matching rows before pagination. */
  total: NonNegativeIntSchema,
});

export type ListingsListResult = z.infer<typeof ListingsListResultSchema>;

/** One platform present in persisted collected listings. */
export const ListingPlatformOptionSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  count: NonNegativeIntSchema,
});

export type ListingPlatformOption = z.infer<typeof ListingPlatformOptionSchema>;

export const ListingsDeleteInputSchema = z.object({
  ids: z.array(IdSchema).min(1).max(500),
});

export type ListingsDeleteInput = z.infer<typeof ListingsDeleteInputSchema>;

export const ListingsDeleteResultSchema = z.object({
  deleted: NonNegativeIntSchema,
});

export type ListingsDeleteResult = z.infer<typeof ListingsDeleteResultSchema>;

/** Recent social posts, rendered in the social page's feed. */
export const SocialPostSummarySchema = z.object({
  id: IdSchema,
  platform: SocialPlatformSchema,
  externalId: z.string().min(1),
  kind: SocialContentKindSchema,
  url: UrlSchema,
  title: z.string().max(500).optional(),
  text: z.string().max(20_000).optional(),
  authorHandle: z.string().max(200).optional(),
  publishedAt: IsoDateSchema.optional(),
  lastSeenAt: IsoDateSchema,
});

export type SocialPostSummary = z.infer<typeof SocialPostSummarySchema>;

export const SocialPostsListInputSchema = PaginationSchema.extend({
  platform: SocialPlatformSchema.optional(),
  /** Case-insensitive full-text query over title and text. */
  query: z.string().trim().min(1).max(200).optional(),
  /**
   * Restrict the feed to posts linked to this product's listings.
   *
   * Absent keeps the unfiltered workspace feed unchanged.
   */
  productId: IdSchema.optional(),
});

export type SocialPostsListInput = z.infer<typeof SocialPostsListInputSchema>;

export const SocialPostsListResultSchema = z.object({
  items: z.array(SocialPostSummarySchema),
  /** Matching posts known to the bounded read; see `warnings` for the cap. */
  total: NonNegativeIntSchema,
  warnings: z.array(z.string()),
});

export type SocialPostsListResult = z.infer<typeof SocialPostsListResultSchema>;

/** One capture run with its bounded recent posts and comments. */
export const SocialCaptureRunDetailSchema = z.object({
  run: SocialCaptureRunSummarySchema,
  posts: z.array(SocialPostSummarySchema),
  comments: z.array(SocialCommentSummarySchema),
  truncated: z.boolean(),
});

export type SocialCaptureRunDetail = z.infer<typeof SocialCaptureRunDetailSchema>;

export const AppInfoSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  isPackaged: z.boolean(),
  platform: z.enum(['darwin', 'win32', 'linux']),
  userDataPath: z.string().min(1),
});

export type AppInfo = z.infer<typeof AppInfoSchema>;

export const AppSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  locale: z.string().min(1),
  defaultCurrency: CurrencySchema,
  dataRetentionDays: NonNegativeIntSchema,
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const AppSettingsUpdateSchema = AppSettingsSchema.partial();

export type AppSettingsUpdate = z.infer<typeof AppSettingsUpdateSchema>;

/** Tool-surface budget exposed to the research agent (§5.4). */
export const ToolsetSchema = z.enum(['core', 'full']);

export type Toolset = z.infer<typeof ToolsetSchema>;

export const ToolsetSettingSchema = z.object({ toolset: ToolsetSchema });

export type ToolsetSetting = z.infer<typeof ToolsetSettingSchema>;

/** Desktop window behaviour. Kept out of `AppSettings` while that stays unwired. */
export const WindowSettingsSchema = z.object({ closeToTray: z.boolean() });

export type WindowSettings = z.infer<typeof WindowSettingsSchema>;

export const WindowSettingsUpdateSchema = WindowSettingsSchema.partial();

export type WindowSettingsUpdate = z.infer<typeof WindowSettingsUpdateSchema>;

export const AutoStartStatusSchema = z.object({
  enabled: z.boolean(),
  supported: z.boolean(),
  path: z.string().min(1).optional(),
});

export type AutoStartStatus = z.infer<typeof AutoStartStatusSchema>;

export const AutoStartSetInputSchema = z.object({ enabled: z.boolean() });

export type AutoStartSetInput = z.infer<typeof AutoStartSetInputSchema>;

export const PendingPairingRequestSchema = z.object({
  requestId: z.string().min(1),
  extensionId: z.string().min(1),
  extensionVersion: z.string().min(1),
  requestedAt: IsoDateSchema,
});

export type PendingPairingRequest = z.infer<typeof PendingPairingRequestSchema>;

export const ExtensionStatusSchema = z.object({
  installed: z.boolean(),
  connected: z.boolean(),
  extensionId: z.string().optional(),
  extensionVersion: z.string().optional(),
  lastSeenAt: IsoDateSchema.optional(),
  /** Loopback WebSocket port the browser channel listens on. */
  port: z.number().int().positive().optional(),
  /** Pairing/authorization state of the browser channel. */
  auth: z.enum(['unpaired', 'paired', 'pending']).optional(),
  /**
   * Pending approval details. A recreated desktop window fetches this so a
   * pairing event emitted before the renderer subscribed is not lost.
   */
  pendingRequest: PendingPairingRequestSchema.optional(),
  recommendedVersion: z.string().optional(),
  storeUrl: UrlSchema.optional(),
  updateRecommended: z.boolean().optional(),
});

export type ExtensionStatus = z.infer<typeof ExtensionStatusSchema>;

export const RevokePairingResultSchema = z.object({ revoked: z.boolean() });
export type RevokePairingResult = z.infer<typeof RevokePairingResultSchema>;

export const RespondPairingInputSchema = z.object({
  requestId: z.string().min(1),
  approve: z.boolean(),
});
export type RespondPairingInput = z.infer<typeof RespondPairingInputSchema>;

export const RespondPairingResultSchema = z.object({ ok: z.boolean() });
export type RespondPairingResult = z.infer<typeof RespondPairingResultSchema>;

export const DatabaseInfoSchema = z.object({
  path: z.string().min(1),
  sizeBytes: NonNegativeIntSchema,
  schemaVersion: z.string().min(1),
  walMode: z.boolean(),
});

export type DatabaseInfo = z.infer<typeof DatabaseInfoSchema>;

export const DatabaseBackupInputSchema = z.object({
  destinationPath: z.string().optional(),
});

export type DatabaseBackupInput = z.infer<typeof DatabaseBackupInputSchema>;

export const DatabaseBackupResultSchema = z.object({
  filePath: z.string().min(1),
  sizeBytes: NonNegativeIntSchema,
  createdAt: IsoDateSchema,
});

export type DatabaseBackupResult = z.infer<typeof DatabaseBackupResultSchema>;

export const PlatformUpdateInputSchema = z.object({
  id: IdSchema,
  displayName: z.string().min(1),
});

export type PlatformUpdateInput = z.infer<typeof PlatformUpdateInputSchema>;

/** Upsert payload for a data source; new rows may omit the id, enabled and config. */
export const DataSourceUpsertSchema = DataSourceSchema.extend({
  id: IdSchema.optional(),
  enabled: z.boolean().optional(),
  config: JsonObjectSchema.optional(),
});

export type DataSourceUpsert = z.infer<typeof DataSourceUpsertSchema>;

export const DashboardCountsSchema = z.object({
  platforms: NonNegativeIntSchema,
  listings: NonNegativeIntSchema,
  sellers: NonNegativeIntSchema,
  reviews: NonNegativeIntSchema,
  opportunities: NonNegativeIntSchema,
  researchTasks: NonNegativeIntSchema,
  products: NonNegativeIntSchema.optional(),
  provisionalProducts: NonNegativeIntSchema.optional(),
  pendingMerges: NonNegativeIntSchema.optional(),
  watchProducts: NonNegativeIntSchema.optional(),
  pursueProducts: NonNegativeIntSchema.optional(),
});

export type DashboardCounts = z.infer<typeof DashboardCountsSchema>;

export const DashboardNamedItemSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
});
export type DashboardNamedItem = z.infer<typeof DashboardNamedItemSchema>;

export const DashboardCollectionStatusSchema = z.object({
  connected: z.boolean(),
  pendingTasks: NonNegativeIntSchema,
});

export const DashboardSummarySchema = z.object({
  available: z.boolean(),
  counts: DashboardCountsSchema,
  recentTasks: z.array(ResearchTaskSchema),
  topOpportunities: z.array(OpportunitySchema),
  newOpportunities: z.array(OpportunitySchema).optional(),
  growingNiches: z.array(DashboardNamedItemSchema).optional(),
  competitionChanges: z.array(DashboardNamedItemSchema).optional(),
  profitableOpportunities: z.array(OpportunitySchema).optional(),
  collectionStatus: DashboardCollectionStatusSchema.optional(),
  warnings: z.array(z.string()),
});

export type DashboardSummary = z.infer<typeof DashboardSummarySchema>;

export const ResearchListInputSchema = PaginationSchema.extend({
  status: TaskStatusSchema.optional(),
  /**
   * Restrict the page to tasks started with an explicit collection mode
   * (marketplace keyword/link collection). Filtering happens before pagination
   * so newer research history cannot push collection tasks off the page.
   */
  collectionOnly: z.boolean().optional(),
});

export type ResearchListInput = z.infer<typeof ResearchListInputSchema>;

export const ResearchIdInputSchema = z.object({
  id: IdSchema,
});

export type ResearchIdInput = z.infer<typeof ResearchIdInputSchema>;

export const ResearchRetryInputSchema = ResearchIdInputSchema.extend({
  /** Defaults to resume from checkpoint; rerun is the only mode that purges data. */
  mode: z.enum(['resume', 'rerun']).optional(),
});

export type ResearchRetryInput = z.infer<typeof ResearchRetryInputSchema>;

/**
 * Detail view of a legacy research task. `steps` is optional so older callers
 * that only know the task row keep validating; the desktop handler fills it so
 * the legacy dialog can render per-step progress.
 */
export const ResearchTaskDetailSchema = ResearchTaskSchema.extend({
  steps: ResearchTaskStepSchema.array().optional(),
  events: CollectionTaskEventSchema.array().optional(),
});

export type ResearchTaskDetail = z.infer<typeof ResearchTaskDetailSchema>;

export const ResearchUpdateInputSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
});

export type ResearchUpdateInput = z.infer<typeof ResearchUpdateInputSchema>;

export const ResearchRerunStepInputSchema = z.object({
  taskId: IdSchema,
  stepId: IdSchema,
});

export type ResearchRerunStepInput = z.infer<typeof ResearchRerunStepInputSchema>;

export const ResearchPlanInputSchema = z.object({
  goal: z.string().min(1),
  platforms: z.array(z.string().min(1)).optional(),
});

export type ResearchPlanInput = z.infer<typeof ResearchPlanInputSchema>;

export const OpportunityListInputSchema = PaginationSchema.extend({
  nicheId: IdSchema.optional(),
  status: z.string().min(1).optional(),
  minScore: ScoreSchema.optional(),
});

export type OpportunityListInput = z.infer<typeof OpportunityListInputSchema>;

export const OpportunityIdInputSchema = z.object({
  id: IdSchema,
});

export type OpportunityIdInput = z.infer<typeof OpportunityIdInputSchema>;

export const OpportunityDetailSchema = z.object({
  opportunity: OpportunitySchema,
  score: OpportunityScoreSchema.optional(),
  evidence: z.array(OpportunityEvidenceSchema),
  linkedProductIds: z.array(IdSchema).default([]),
  /** Per-product dimension assessments behind the score snapshot, when wired. */
  dimensionAssessments: z.array(OpportunityDimensionAssessmentSchema).optional(),
});

export type OpportunityDetail = z.infer<typeof OpportunityDetailSchema>;

export const MarketIdInputSchema = z.object({
  marketId: IdSchema,
});

export type MarketIdInput = z.infer<typeof MarketIdInputSchema>;

/**
 * A data-quality caveat in a market payload.
 *
 * `code` is a stable, locale-neutral identifier the renderer maps through its
 * i18n catalog; `message` stays the English sentence so logs, tests and
 * clients without a locale still see the same caveat, and so an unknown code
 * degrades to readable text instead of a bare key.
 */
export const MarketWarningSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

export type MarketWarning = z.infer<typeof MarketWarningSchema>;

export const MarketOverviewSchema = z.object({
  market: MarketSchema,
  available: z.boolean(),
  listingCount: NonNegativeIntSchema,
  sellerCount: NonNegativeIntSchema,
  keywordCount: NonNegativeIntSchema,
  averagePrice: NonNegativeNumberSchema.optional(),
  confidence: ConfidenceSchema,
  warnings: z.array(MarketWarningSchema),
  scope: AnalysisScopeSchema.optional(),
  metricDefinitions: MetricDefinitionsSchema.optional(),
});

export type MarketOverview = z.infer<typeof MarketOverviewSchema>;

export const MarketTrendsInputSchema = z.object({
  marketId: IdSchema,
  keywordIds: z.array(IdSchema).optional(),
  limit: PositiveIntSchema.optional(),
});

export type MarketTrendsInput = z.infer<typeof MarketTrendsInputSchema>;

export const CompetitionAnalysisInputSchema = z.object({
  marketId: IdSchema,
  nicheId: IdSchema.optional(),
});

export type CompetitionAnalysisInput = z.infer<typeof CompetitionAnalysisInputSchema>;

export const PriceRangeSchema = z.object({
  minimum: NonNegativeNumberSchema,
  maximum: NonNegativeNumberSchema,
});

export type PriceRange = z.infer<typeof PriceRangeSchema>;

export const CompetitionAnalysisSchema = z.object({
  competitorCount: NonNegativeIntSchema,
  sellerConcentration: ConfidenceSchema,
  averagePrice: NonNegativeNumberSchema.optional(),
  priceRange: PriceRangeSchema.optional(),
  confidence: ConfidenceSchema,
  warnings: z.array(MarketWarningSchema),
  scope: AnalysisScopeSchema.optional(),
  metricDefinitions: MetricDefinitionsSchema.optional(),
});

export type CompetitionAnalysis = z.infer<typeof CompetitionAnalysisSchema>;

export const CustomerAnalysisInputSchema = z.object({
  marketId: IdSchema,
  nicheId: IdSchema.optional(),
});

export type CustomerAnalysisInput = z.infer<typeof CustomerAnalysisInputSchema>;

export const CustomerAnalysisSchema = z.object({
  segments: z.array(CustomerAnalysisSegmentSchema),
  painPoints: z.array(z.string()),
  motivations: z.array(z.string()),
  countryDistribution: z.array(CountryDistributionEntrySchema).default([]),
  confidence: ConfidenceSchema,
  warnings: z.array(MarketWarningSchema),
});

export type CustomerAnalysis = z.infer<typeof CustomerAnalysisSchema>;

export const ProfitSimulationInputSchema = z.object({
  base: ProfitCalculationInputSchema,
  sellingPrices: z.array(NonNegativeNumberSchema).optional(),
  purchaseCosts: z.array(NonNegativeNumberSchema).optional(),
  advertisingCosts: z.array(NonNegativeNumberSchema).optional(),
  refundRates: z.array(ConfidenceSchema).optional(),
  exchangeRates: z.array(z.number().positive()).optional(),
});

export type ProfitSimulationInput = z.infer<typeof ProfitSimulationInputSchema>;

export const ProfitSimulationResultSchema = z.object({
  label: z.string().min(1),
  input: ProfitCalculationInputSchema,
  result: ProfitCalculationResultSchema,
});

export type ProfitSimulationResult = z.infer<typeof ProfitSimulationResultSchema>;

export const ProfitSaveScenarioInputSchema = z.object({
  productId: IdSchema.optional(),
  name: z.string().min(1),
  input: ProfitCalculationInputSchema,
  pricingStrategy: PricingStrategySchema.optional(),
});

export type ProfitSaveScenarioInput = z.infer<typeof ProfitSaveScenarioInputSchema>;

export const ProfitScenarioIdInputSchema = z.object({
  id: IdSchema,
});

export type ProfitScenarioIdInput = z.infer<typeof ProfitScenarioIdInputSchema>;

export const SourcingListSuppliersInputSchema = PaginationSchema.extend({
  query: z.string().optional(),
  platform: z.string().min(1).optional(),
});

export type SourcingListSuppliersInput = z.infer<typeof SourcingListSuppliersInputSchema>;

export const SourcingGetQuotesInputSchema = z.object({
  supplierId: IdSchema.optional(),
  productId: IdSchema.optional(),
});

export type SourcingGetQuotesInput = z.infer<typeof SourcingGetQuotesInputSchema>;

/** Upsert payload for a supplier; `verificationStatus` stays required so callers pick it. */
export const SupplierUpsertSchema = SupplierSchema.extend({
  id: IdSchema.optional(),
  name: z.string().min(1),
  metadata: JsonObjectSchema.optional(),
});

export type SupplierUpsert = z.infer<typeof SupplierUpsertSchema>;

export const SupplierQuoteUpsertSchema = SupplierQuoteSchema.extend({
  id: IdSchema.optional(),
});

export type SupplierQuoteUpsert = z.infer<typeof SupplierQuoteUpsertSchema>;

export const ReportsListInputSchema = PaginationSchema.extend({
  taskId: IdSchema.optional(),
  opportunityId: IdSchema.optional(),
  productId: IdSchema.optional(),
  format: ReportFormatSchema.optional(),
});

export type ReportsListInput = z.infer<typeof ReportsListInputSchema>;

export const ReportsExportInputSchema = z.object({
  reportId: IdSchema,
  productIds: z.array(IdSchema).optional(),
  format: ReportFormatSchema,
});

export type ReportsExportInput = z.infer<typeof ReportsExportInputSchema>;

export const ReportsIdInputSchema = z.object({
  reportId: IdSchema,
});

export type ReportsIdInput = z.infer<typeof ReportsIdInputSchema>;

export const ReportsGenerateForProductInputSchema = z.object({
  productId: IdSchema,
  marketId: IdSchema,
  format: ReportFormatSchema,
});

export type ReportsGenerateForProductInput = z.infer<typeof ReportsGenerateForProductInputSchema>;

export const AiProviderKindSchema = z.enum([
  'openai',
  'anthropic',
  'opencode',
  'openai_compatible',
  'ollama',
]);

export type AiProviderKind = z.infer<typeof AiProviderKindSchema>;

export const AiProviderSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  kind: AiProviderKindSchema,
  baseUrl: UrlSchema.optional(),
  model: z.string().min(1),
  enabled: z.boolean(),
  hasApiKey: z.boolean(),
});

export type AiProvider = z.infer<typeof AiProviderSchema>;

export const AiProviderUpsertSchema = z.object({
  id: IdSchema.optional(),
  name: z.string().min(1),
  kind: AiProviderKindSchema,
  baseUrl: UrlSchema.optional(),
  model: z.string().min(1),
  apiKey: z.string().optional(),
  enabled: z.boolean().optional(),
});

export type AiProviderUpsert = z.infer<typeof AiProviderUpsertSchema>;

export const AiProviderIdInputSchema = z.object({
  providerId: IdSchema,
});

export type AiProviderIdInput = z.infer<typeof AiProviderIdInputSchema>;

export const AiTestProviderInputSchema = z.object({
  providerId: IdSchema,
});

export type AiTestProviderInput = z.infer<typeof AiTestProviderInputSchema>;

export const AiTestProviderResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: NonNegativeIntSchema.optional(),
  error: z.string().optional(),
});

export type AiTestProviderResult = z.infer<typeof AiTestProviderResultSchema>;

export const AiChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
});

export type AiChatMessage = z.infer<typeof AiChatMessageSchema>;

export const AiChatInputSchema = z.object({
  messages: z.array(AiChatMessageSchema).min(1),
  providerId: IdSchema.optional(),
  model: z.string().optional(),
});

export type AiChatInput = z.infer<typeof AiChatInputSchema>;

export const AiChatResultSchema = z.object({
  content: z.string(),
  model: z.string().min(1),
  usage: z
    .object({
      inputTokens: NonNegativeIntSchema,
      outputTokens: NonNegativeIntSchema,
    })
    .optional(),
});

export type AiChatResult = z.infer<typeof AiChatResultSchema>;

export const SkillSchema = z.object({
  /** Stable id used by `skills.setEnabled`; `<source>:<root>:<name>`. */
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().min(1),
  /** Optional in the Agent Skills spec; the loader fills a default. */
  version: z.string().min(1).default('1'),
  tools: z.array(z.string().min(1)).default([]),
  content: z.string().optional(),
  source: z.enum(['builtin', 'global']).default('builtin'),
  enabled: z.boolean().default(true),
  path: z.string().optional(),
  warnings: z.array(z.string()).default([]),
  shadowedBy: z.string().optional(),
  editable: z.literal(false).default(false),
});

export type Skill = z.infer<typeof SkillSchema>;

export const AgentSessionIdInputSchema = z.object({
  sessionId: IdSchema,
});

export type AgentSessionIdInput = z.infer<typeof AgentSessionIdInputSchema>;

export const AgentSessionUpdateInputSchema = z.object({
  sessionId: IdSchema,
  goal: z.string().min(1),
});

export type AgentSessionUpdateInput = z.infer<typeof AgentSessionUpdateInputSchema>;

/** A single AI SDK `UIMessage`, kept loosely typed until the runtime validates it. */
export const AgentChatMessageSchema = z.record(z.string(), z.unknown());

export const AgentChatStartInputSchema = z.object({
  sessionId: IdSchema,
  runId: IdSchema.optional(),
  messages: z.array(AgentChatMessageSchema).min(1),
  trigger: z.enum(['submit-message', 'regenerate-message']),
  messageId: IdSchema.optional(),
  /** Force-enable these skills for this run (by name). */
  skillNames: z.array(z.string().min(1)).optional(),
  /** Force-disable these skills for this run (by name). */
  disabledSkillNames: z.array(z.string().min(1)).optional(),
  /** Enabled provider to run this turn with; defaults to the first one. */
  providerId: IdSchema.optional(),
  /** Portable AI SDK reasoning level; omitted means provider default. */
  reasoning: ReasoningEffortSchema.optional(),
});

export type AgentChatStartInput = z.infer<typeof AgentChatStartInputSchema>;

export const AgentChatCancelInputSchema = z.object({
  sessionId: IdSchema,
  runId: IdSchema,
});

export type AgentChatCancelInput = z.infer<typeof AgentChatCancelInputSchema>;

export const AgentChatReconnectInputSchema = z.object({ sessionId: IdSchema });

export type AgentChatReconnectInput = z.infer<typeof AgentChatReconnectInputSchema>;

export const AgentStreamEventSchema = z.object({
  runId: IdSchema,
  seq: NonNegativeIntSchema,
  chunk: z.record(z.string(), z.unknown()),
});

export type AgentStreamEvent = z.infer<typeof AgentStreamEventSchema>;

export const AgentGetSessionOutputSchema = z.object({
  session: AgentSessionSchema,
  messages: z.array(AgentMessageSchema),
});

export type AgentGetSessionOutput = z.infer<typeof AgentGetSessionOutputSchema>;

export const AgentChatReconnectOutputSchema = z.object({
  runId: IdSchema.optional(),
  chunks: z.array(AgentChatMessageSchema),
});

export type AgentChatReconnectOutput = z.infer<typeof AgentChatReconnectOutputSchema>;
