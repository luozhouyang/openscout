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

export const IpcMap = {
  'update.getStatus': { input: z.undefined(), output: UpdateStatusSchema },
  'update.check': { input: z.undefined(), output: UpdateStatusSchema },
  'update.install': { input: z.undefined(), output: z.object({ ok: z.boolean() }) },
  'update.openReleasePage': { input: z.undefined(), output: z.object({ ok: z.boolean() }) },
  'extension.openStorePage': { input: z.undefined(), output: z.object({ ok: z.boolean() }) },
  'app.getInfo': { input: z.undefined(), output: AppInfoSchema },
  'settings.get': { input: z.undefined(), output: AppSettingsSchema },
  'settings.update': { input: AppSettingsUpdateSchema, output: AppSettingsSchema },
  'settings.getToolset': { input: z.undefined(), output: ToolsetSettingSchema },
  'settings.updateToolset': { input: ToolsetSettingSchema, output: ToolsetSettingSchema },
  'settings.getWindow': { input: z.undefined(), output: WindowSettingsSchema },
  'settings.updateWindow': { input: WindowSettingsUpdateSchema, output: WindowSettingsSchema },
  'extension.getStatus': { input: z.undefined(), output: ExtensionStatusSchema },
  'extension.revokePairing': { input: z.undefined(), output: RevokePairingResultSchema },
  'extension.respondPairing': {
    input: RespondPairingInputSchema,
    output: RespondPairingResultSchema,
  },
  'database.getInfo': { input: z.undefined(), output: DatabaseInfoSchema },
  'database.backup': { input: DatabaseBackupInputSchema, output: DatabaseBackupResultSchema },
  'platforms.list': { input: z.undefined(), output: z.array(PlatformSchema) },
  'platforms.setEnabled': {
    input: z.object({ id: IdSchema, enabled: z.boolean() }),
    output: PlatformSchema,
  },
  'platforms.update': {
    input: PlatformUpdateInputSchema,
    output: PlatformSchema,
  },
  'dataSources.list': { input: z.undefined(), output: z.array(DataSourceSchema) },
  'dataSources.save': { input: DataSourceUpsertSchema, output: DataSourceSchema },
  'dataSources.delete': {
    input: z.object({ id: IdSchema }),
    output: z.object({ deleted: z.boolean() }),
  },
  'dashboard.getSummary': { input: z.undefined(), output: DashboardSummarySchema },
  'listings.list': { input: ListingsListInputSchema, output: ListingsListResultSchema },
  'products.list': { input: ProductListInputSchema, output: ProductListResultSchema },
  'products.get': { input: z.object({ id: IdSchema }), output: ProductDetailSchema },
  'products.update': { input: ProductUpdateInputSchema, output: ProductRecordSchema },
  'products.merge': { input: ProductMergeInputSchema, output: ProductRecordSchema },
  'products.split': { input: ProductSplitInputSchema, output: ProductRecordSchema },
  'products.archive': { input: z.object({ id: IdSchema }), output: ProductRecordSchema },
  'products.delete': {
    input: z.object({ id: IdSchema }),
    output: z.object({ deleted: z.boolean() }),
  },
  'products.listMatches': {
    input: z.object({
      limit: z.number().int().positive().max(100).optional(),
      offset: z.number().int().nonnegative().optional(),
    }),
    output: ProductMatchListResultSchema,
  },
  'products.resolveMatch': {
    input: ProductResolveMatchInputSchema,
    output: z.object({ merged: z.boolean() }),
  },
  'products.promoteOpportunity': {
    input: z.object({ opportunityId: IdSchema }),
    output: ProductRecordSchema,
  },
  'products.updateKeywords': {
    input: ProductUpdateKeywordsInputSchema,
    output: z.array(ProductKeywordLinkSchema),
  },
  'products.updateCompetitors': {
    input: ProductUpdateCompetitorsInputSchema,
    output: z.array(ProductCompetitorLinkSchema),
  },
  'products.updateOpportunities': {
    input: ProductUpdateOpportunitiesInputSchema,
    output: z.array(ProductOpportunityLinkSchema),
  },
  'products.suggestKeywords': {
    input: z.object({ productId: IdSchema }),
    output: ProductSuggestionsSchema,
  },
  'products.suggestCompetitors': {
    input: z.object({ productId: IdSchema, marketId: IdSchema }),
    output: ProductSuggestionsSchema,
  },
  'products.getEvidence': {
    input: z.object({
      productId: IdSchema,
      limit: z.number().int().positive().max(200).optional(),
    }),
    output: z.array(EvidenceSchema),
  },
  'products.getDemandAnalysis': {
    input: z.object({
      productId: IdSchema,
      marketId: IdSchema,
      period: z.object({ start: IsoDateSchema, end: IsoDateSchema }),
    }),
    output: ProductDemandAnalysisSchema,
  },
  'products.getCompetitionAnalysis': {
    input: z.object({ productId: IdSchema, marketId: IdSchema }),
    output: ProductCompetitionAnalysisSchema,
  },
  'products.getCustomerAnalysis': {
    input: z.object({ productId: IdSchema, marketId: IdSchema }),
    output: ProductCustomerAnalysisSchema,
  },
  'products.getEntryStrategy': {
    input: ProductEntryStrategyInputSchema,
    output: ProductEntryStrategySchema,
  },
  'products.getReviewSummary': {
    input: z.object({ productId: IdSchema, listingId: IdSchema.optional() }),
    output: ProductReviewSummarySchema,
  },
  'products.getReviews': {
    input: ProductReviewListInputSchema,
    output: ProductReviewListResultSchema,
  },
  'products.listKeywordFacets': {
    input: z.undefined(),
    output: z.array(ProductKeywordFacetSchema),
  },
  'products.backfillKeywords': {
    input: z.object({ dryRun: z.boolean().optional() }).optional(),
    output: ProductBackfillKeywordsResultSchema,
  },
  'keywords.list': { input: KeywordListInputSchema, output: KeywordListResultSchema },
  'keywords.get': { input: KeywordIdInputSchema, output: KeywordDetailSchema },
  'keywords.getProductKeywords': {
    input: ProductKeywordsInputSchema,
    output: ProductKeywordsResultSchema,
  },
  'keywords.extractProductKeywords': {
    input: KeywordExtractProductInputSchema,
    output: ProductKeywordsResultSchema,
  },
  'keywords.importMetrics': {
    input: KeywordMetricImportRequestSchema,
    output: KeywordMetricImportResultSchema,
  },
  'social.listPosts': { input: SocialPostsListInputSchema, output: SocialPostsListResultSchema },
  'social.startCapture': {
    input: SocialStartCaptureInputSchema,
    output: SocialCaptureRunSummarySchema,
  },
  'social.startSession': {
    input: SocialStartCaptureSessionInputSchema,
    output: SocialStartCaptureSessionResultSchema,
  },
  'social.cancelCapture': {
    input: z.object({ runId: IdSchema }),
    output: SocialCaptureRunSummarySchema,
  },
  'social.getCapture': {
    input: z.object({
      runId: IdSchema,
      postLimit: PositiveIntSchema.optional(),
      commentLimit: PositiveIntSchema.optional(),
    }),
    output: SocialCaptureRunDetailSchema,
  },
  'social.listCaptures': {
    input: z.object({
      limit: PositiveIntSchema.optional(),
      status: SocialCaptureRunStatusSchema.optional(),
    }),
    output: z.object({ runs: z.array(SocialCaptureRunSummarySchema), truncated: z.boolean() }),
  },
  'social.listComments': {
    input: z.object({ postId: IdSchema, limit: PositiveIntSchema.optional() }),
    output: z.object({ comments: z.array(SocialCommentSummarySchema), truncated: z.boolean() }),
  },
  'evidence.get': {
    input: z.object({ evidenceId: IdSchema }),
    output: EvidenceSchema,
  },
  'research.create': { input: ResearchTaskInputSchema, output: ResearchTaskSchema },
  'research.collectReviews': {
    input: z.object({ productId: IdSchema, listingId: IdSchema }),
    output: ResearchTaskSchema,
  },
  'research.list': { input: ResearchListInputSchema, output: z.array(ResearchTaskSchema) },
  'research.get': { input: ResearchIdInputSchema, output: ResearchTaskDetailSchema },
  'research.getSummary': {
    input: z.object({ sessionId: IdSchema }),
    output: z
      .object({
        research: ResearchRunSchema,
        context: ResearchContextSchema,
      })
      .optional(),
  },
  'research.start': { input: ResearchIdInputSchema, output: ResearchTaskSchema },
  'research.pause': { input: ResearchIdInputSchema, output: ResearchTaskSchema },
  'research.resume': { input: ResearchIdInputSchema, output: ResearchTaskSchema },
  'research.cancel': { input: ResearchIdInputSchema, output: ResearchTaskSchema },
  'research.retry': { input: ResearchRetryInputSchema, output: ResearchTaskSchema },
  'research.rerunStep': {
    input: ResearchRerunStepInputSchema,
    output: ResearchTaskStepSchema,
  },
  'research.plan': { input: ResearchPlanInputSchema, output: AgentPlanSchema },
  'research.update': { input: ResearchUpdateInputSchema, output: ResearchTaskSchema },
  'research.updateObjective': {
    input: z.object({ sessionId: IdSchema, objective: z.string().min(1) }),
    output: ResearchRunSchema.optional(),
  },
  'research.delete': {
    input: ResearchIdInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
  'opportunities.list': {
    input: OpportunityListInputSchema,
    output: z.array(OpportunitySchema),
  },
  'opportunities.get': { input: OpportunityIdInputSchema, output: OpportunityDetailSchema },
  'opportunities.recomputeScore': {
    input: OpportunityIdInputSchema,
    output: OpportunityDetailSchema,
  },
  'discovery.getNiches': { input: z.undefined(), output: z.array(NicheSummarySchema) },
  'discovery.discoverNiches': { input: DiscoveryRunInputSchema, output: DiscoveryRunResultSchema },
  'discovery.getLastRun': {
    input: z.undefined(),
    output: DiscoveryRunSummarySchema.nullable(),
  },
  'market.getOverview': { input: MarketIdInputSchema, output: MarketOverviewSchema },
  'market.getTrends': {
    input: MarketTrendsInputSchema,
    output: z.array(TrendObservationSchema),
  },
  'trends.import': { input: TrendImportRequestSchema, output: TrendImportResultSchema },
  'trends.getMarketView': { input: TrendMarketViewInputSchema, output: TrendMarketViewSchema },
  'trends.getListingView': {
    input: TrendListingViewInputSchema,
    output: TrendListingViewResultSchema,
  },
  'trends.listSources': { input: z.undefined(), output: z.array(TrendSourceDescriptorSchema) },
  'market.getCompetition': {
    input: CompetitionAnalysisInputSchema,
    output: CompetitionAnalysisSchema,
  },
  'market.getCustomer': {
    input: CustomerAnalysisInputSchema,
    output: CustomerAnalysisSchema,
  },
  'profit.calculate': {
    input: ProfitCalculationInputSchema,
    output: ProfitCalculationResultSchema,
  },
  'profit.calculatePayback': {
    input: ProfitPaybackInputSchema,
    output: ProfitPaybackResultSchema,
  },
  'profit.simulate': {
    input: ProfitSimulationInputSchema,
    output: z.array(ProfitSimulationResultSchema),
  },
  'profit.saveScenario': {
    input: ProfitSaveScenarioInputSchema,
    output: ProfitScenarioSchema,
  },
  'profit.listScenarios': {
    input: PaginationSchema.extend({ productId: IdSchema.optional() }),
    output: z.array(ProfitScenarioSchema),
  },
  'profit.deleteScenario': {
    input: ProfitScenarioIdInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
  'tracking.list': { input: TrackingListInputSchema, output: TrackingListResultSchema },
  'tracking.updateSettings': {
    input: TrackingUpdateSettingsInputSchema,
    output: TrackedProductSchema,
  },
  'tracking.refresh': { input: TrackingRefreshInputSchema, output: TrackingRefreshResultSchema },
  'sellers.get': {
    input: z.object({ sellerId: IdSchema }),
    output: SellerDetailSchema,
  },
  'sourcing.listSuppliers': {
    input: SourcingListSuppliersInputSchema,
    output: z.array(SupplierSchema),
  },
  'sourcing.getQuotes': {
    input: SourcingGetQuotesInputSchema,
    output: z.array(SupplierQuoteSchema),
  },
  'sourcing.saveSupplier': { input: SupplierUpsertSchema, output: SupplierSchema },
  'sourcing.deleteSupplier': {
    input: z.object({ id: IdSchema }),
    output: z.object({ deleted: z.boolean() }),
  },
  'sourcing.saveQuote': { input: SupplierQuoteUpsertSchema, output: SupplierQuoteSchema },
  'sourcing.deleteQuote': {
    input: z.object({ id: IdSchema }),
    output: z.object({ deleted: z.boolean() }),
  },
  'reports.list': { input: ReportsListInputSchema, output: z.array(ResearchReportSchema) },
  'reports.export': { input: ReportsExportInputSchema, output: ResearchReportSchema },
  'reports.generateForProduct': {
    input: ReportsGenerateForProductInputSchema,
    output: ResearchReportSchema,
  },
  'reports.delete': {
    input: ReportsIdInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
  'reports.open': {
    input: ReportsIdInputSchema,
    output: z.object({ opened: z.boolean() }),
  },
  'ai.listProviders': { input: z.undefined(), output: z.array(AiProviderSchema) },
  'ai.saveProvider': { input: AiProviderUpsertSchema, output: AiProviderSchema },
  'ai.deleteProvider': {
    input: AiProviderIdInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
  'ai.testProvider': { input: AiTestProviderInputSchema, output: AiTestProviderResultSchema },
  'ai.chat': { input: AiChatInputSchema, output: AiChatResultSchema },
  'skills.list': { input: z.undefined(), output: z.array(SkillSchema) },
  'skills.refresh': { input: z.undefined(), output: z.array(SkillSchema) },
  'skills.get': { input: z.object({ id: z.string().min(1) }), output: SkillSchema },
  'skills.setEnabled': {
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }),
    output: z.undefined(),
  },
  'skills.getSettings': {
    input: z.undefined(),
    output: z.object({ scanGlobal: z.boolean(), roots: z.array(z.string()) }),
  },
  'skills.setScanGlobal': {
    input: z.object({ enabled: z.boolean() }),
    output: z.undefined(),
  },
  'skills.setRoots': {
    input: z.object({ roots: z.array(z.string().min(1)) }),
    output: z.undefined(),
  },
  'mcp.listServers': { input: z.undefined(), output: z.array(McpServerSummarySchema) },
  'mcp.saveServer': { input: McpServerUpsertSchema, output: McpServerSummarySchema },
  'mcp.deleteServer': {
    input: z.object({ id: IdSchema }),
    output: z.object({ deleted: z.boolean() }),
  },
  'mcp.importServers': {
    input: z.object({ document: z.unknown() }),
    output: McpImportResultSchema,
  },
  'mcp.exportServers': { input: z.undefined(), output: z.unknown() },
  'mcp.testServer': { input: z.object({ id: IdSchema }), output: McpTestResultSchema },
  'mcp.listTools': { input: z.undefined(), output: z.array(McpToolSchema) },
  'mcp.setToolExposed': {
    input: z.object({ serverId: IdSchema, toolName: z.string().min(1), exposed: z.boolean() }),
    output: z.undefined(),
  },
  'agent.chat.start': {
    input: AgentChatStartInputSchema,
    output: z.object({ runId: IdSchema }),
  },
  'agent.chat.cancel': {
    input: AgentChatCancelInputSchema,
    output: z.object({ cancelled: z.boolean() }),
  },
  'agent.chat.reconnect': {
    input: AgentChatReconnectInputSchema,
    output: AgentChatReconnectOutputSchema,
  },
  'agent.listSessions': { input: z.undefined(), output: z.array(AgentSessionSchema) },
  'agent.getSession': {
    input: AgentSessionIdInputSchema,
    // A session can disappear between the list query and a deep link/refetch;
    // treat a missing row as an empty read instead of a failed IPC call.
    output: AgentGetSessionOutputSchema.optional(),
  },
  'agent.updateSession': {
    input: AgentSessionUpdateInputSchema,
    output: AgentSessionSchema,
  },
  'agent.deleteSession': {
    input: AgentSessionIdInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
} as const;

export type IpcMap = typeof IpcMap;

export type IpcChannel = keyof IpcMap;

export type IpcInput<K extends IpcChannel> = z.infer<IpcMap[K]['input']>;

export type IpcOutput<K extends IpcChannel> = z.infer<IpcMap[K]['output']>;

/** Channels that are contractually defined but may return `NOT_IMPLEMENTED`. */
export const M1_IPC_CHANNELS = [
  'app.getInfo',
  'settings.get',
  'settings.update',
  'extension.getStatus',
  'extension.revokePairing',
  'extension.respondPairing',
  'database.getInfo',
  'database.backup',
  'platforms.list',
  'platforms.setEnabled',
  'dashboard.getSummary',
] as const satisfies readonly IpcChannel[];

export type M1IpcChannel = (typeof M1_IPC_CHANNELS)[number];
