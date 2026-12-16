import type { ResearchTask, ResearchTaskInput, ResearchTaskStep } from '@product-scout/contracts';
import { platformRegistry } from '@product-scout/platform-catalog';
import { GatewayMarketplaceConnector } from './platforms/gateway-marketplace-connector.ts';
import {
  runDataPipeline,
  deduplicateListings,
  deduplicateReviews,
  normalizeListing,
  parsePrice,
  assessQuality,
} from '@product-scout/data-engine';
import {
  CollectionChunkRepository,
  createDatabase,
  DiscoveryRunRepository,
  EvidenceRepository,
  KeywordMetricEstimateRepository,
  KeywordRepository,
  KeywordSerpRepository,
  ListingRepository,
  MatchRepository,
  NicheRepository,
  ObservationRepository,
  OpportunityRepository,
  OpportunityScoringRepository,
  PlatformRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  ResearchReportRepository,
  ResearchRunRepository,
  TaskJobEventRepository,
  ReviewAspectRepository,
  ReviewRepository,
  SellerRepository,
  SocialAuthorRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  SocialSignalRepository,
  SocialTrendRepository,
  TrackingRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import {
  analyzeCompetition,
  analyzeCustomerSegments,
  analyzeCustomerSegmentsDetailed,
  discoverProductOpportunities,
  extractCommentThemes,
  extractReviewThemes,
  validateMarket,
} from '@product-scout/intelligence';
import {
  calculateBreakEvenPrice,
  calculatePayback,
  calculateProfit,
  resolveFeeRule,
  simulateProfit,
} from '@product-scout/profit-engine';
import {
  generateCsvReport,
  generateHtmlReport,
  generateMarkdownReport,
} from '@product-scout/report-engine';
import { AppError, newId } from '@product-scout/shared';
import { sharedTaskScheduler, TaskExecutor, TaskScheduler } from '@product-scout/task-engine';
import {
  createExtensionCollectionGateway,
  type CollectionGateway,
  type CollectionGatewayRequest,
} from './platforms/collection-gateway.ts';
import { createSourcingConnectors } from './platforms/sourcing-connectors.ts';
import { ConnectorRegistry } from './platforms/connector-types.ts';

import { EventBus } from './events/event-bus.ts';
import {
  CollectionService,
  type CollectionServiceOptions,
  type CollectionTransport,
} from './services/collection-service.ts';
import { CollectionTaskReporter } from './services/collection-task-reporter.ts';
import { createDashboardService, type DashboardService } from './services/dashboard-service.ts';
import { DiscoveryService } from './services/discovery-service.ts';
import { syncPlatformCatalogue } from './services/platform-catalogue.ts';
import { EntryStrategyService } from './services/entry-strategy-service.ts';
import { KeywordBackfillService } from './services/keyword-backfill-service.ts';
import { KeywordService } from './services/keyword-service.ts';
import { KeywordTrendService } from './services/keyword-trend-service.ts';
import { ListingTrendService } from './services/listing-trend-service.ts';
import { ProductAnalysisService } from './services/product-analysis-service.ts';
import { ProductReportService } from './services/product-report-service.ts';
import { ProductService } from './services/product-service.ts';
import { ResearchService } from './services/research-service.ts';
import { SqliteResearchTaskStore, type ResearchTaskStore } from './services/research-task-store.ts';
import {
  ReviewAnalysisService,
  type ReviewAspectLlmClient,
} from './services/review-analysis-service.ts';
import { createOpportunityWriter } from './services/opportunity-writer.ts';
import { OpportunityScoringService } from './services/opportunity-scoring-service.ts';
import { ResearchRunService, type ReportWriterPort } from './services/research-run-service.ts';
import {
  SocialIngestService,
  type SocialProductLinkResolver,
} from './services/social-ingest-service.ts';
import {
  SocialCaptureService,
  type SocialCaptureTransport,
} from './services/social-capture-service.ts';
import { createSocialProductLinkResolver } from './services/social-product-link-resolver.ts';
import { SocialSubjectResolver } from './services/social-subject-resolver.ts';
import { TrackingService } from './services/tracking-service.ts';

/**
 * Composition root for the non-Electron application services.
 *
 * Paths are injected (the Electron shell supplies its user-data layout) so the
 * container can also run from tests and future workers. Opening the database is
 * the only filesystem side effect.
 */

export interface CoreContainerOptions {
  /** SQLite file path; ignored when `database` is supplied. */
  databasePath?: string;
  /** Drizzle migrations folder, normally resolved by the Electron shell. */
  migrationsFolder?: string;
  runMigrations?: boolean;
  /** Pre-opened handle for tests or restore flows. */
  database?: DatabaseHandle;
  transport?: CollectionTransport;
  events?: EventBus;
  /** Pre-built registry; when supplied the caller owns connector registration. */
  connectors?: ConnectorRegistry;
  /** Extension collection port used by the default Etsy/Temu/Amazon registration. */
  marketplaceGateway?: CollectionGateway;
  now?: () => Date;
  createId?: () => string;
  /** Whether the browser extension is currently connected for tracking refreshes. */
  isBrowserConnected?: () => boolean;
  pipeline?: CollectionServiceOptions['pipeline'];
  /** Persists finalized research documents; defaults to a throwing stub. */
  reportWriter?: ReportWriterPort;
  /** Optional social post → listing resolver; defaults to the exact-URL resolver. */
  socialProductLinkResolver?: SocialProductLinkResolver;
  /**
   * Optional batched LLM client for low-coverage review aspects. Omitting it
   * keeps rule extraction fully functional.
   */
  reviewAspectLlm?: ReviewAspectLlmClient | undefined;
  /**
   * Extension capture channel. Without it `startTask` reports
   * BROWSER_DISCONNECTED while already-sent batches stay ingestable.
   */
  socialCaptureTransport?: SocialCaptureTransport;
}

export type {
  CollectionTransport,
  CollectionTransportRequest,
  CollectionTransportResult,
} from './services/collection-service.ts';
export type { SocialCaptureTransport } from './services/social-capture-service.ts';
export type { ReviewAspectLlmClient } from './services/review-analysis-service.ts';
export { createExtensionCollectionGateway };
export type { CollectionGateway, CollectionGatewayRequest };
export type {
  ListingRecord,
  OpportunityScoreRecord,
  ReviewRecord,
  SellerRecord,
  SellerStats,
} from '@product-scout/database';

/**
 * Domain functions consumed by application adapters (MCP tools, IPC handlers).
 *
 * Re-exported here so adapters depend on the core application surface instead
 * of the domain packages directly (architecture §13).
 */
export {
  analyzeCompetition,
  analyzeCustomerSegments,
  analyzeCustomerSegmentsDetailed,
  computeObservationTrend,
  discoverProductOpportunities,
  extractCommentThemes,
  extractReviewThemes,
  normalizeCountry,
  validateMarket,
  type ObservationTrendInput,
  type ObservationTrendResult,
  type ReviewInput,
  type ReviewTheme,
} from '@product-scout/intelligence';
export {
  calculateBreakEvenPrice,
  calculatePayback,
  calculateProfit,
  feeRuleConfidence,
  feeRuleRequiresConfiguration,
  resolveFeeRule,
  simulateProfit,
} from '@product-scout/profit-engine';
export {
  generateCsvReport,
  generateHtmlReport,
  generateMarkdownReport,
} from '@product-scout/report-engine';

export interface CoreRepositories {
  collectionChunks: CollectionChunkRepository;
  discoveryRuns: DiscoveryRunRepository;
  evidence: EvidenceRepository;
  keywordMetricEstimates: KeywordMetricEstimateRepository;
  keywordSerp: KeywordSerpRepository;
  keywords: KeywordRepository;
  listings: ListingRepository;
  niches: NicheRepository;
  observations: ObservationRepository;
  opportunities: OpportunityRepository;
  opportunityAssessments: OpportunityScoringRepository;
  platforms: PlatformRepository;
  productLinks: ProductLinkRepository;
  products: ProductRepository;
  profits: ProfitRepository;
  researchReports: ResearchReportRepository;
  reviews: ReviewRepository;
  reviewAspects: ReviewAspectRepository;
  sellers: SellerRepository;
  socialAuthors: SocialAuthorRepository;
  socialComments: SocialCommentRepository;
  socialIngestRuns: SocialIngestRunRepository;
  socialMetrics: SocialMetricRepository;
  socialPostListings: SocialPostListingRepository;
  socialPosts: SocialPostRepository;
  socialSignals: SocialSignalRepository;
  socialTrends: SocialTrendRepository;
  tracking: TrackingRepository;
}

export interface CoreContainer {
  database: DatabaseHandle;
  /** False when the caller supplied a handle that it owns. */
  ownsDatabase: boolean;
  events: EventBus;
  connectors: ConnectorRegistry;
  repositories: CoreRepositories;
  taskStore: ResearchTaskStore;
  taskScheduler: TaskScheduler;
  taskExecutor: TaskExecutor<ResearchTask, ResearchTaskStep, ResearchTaskInput>;
  collectionService: CollectionService;
  researchService: ResearchService;
  researchRunService: ResearchRunService;
  socialIngestService: SocialIngestService;
  socialCaptureService: SocialCaptureService;
  products: ProductService;
  /** Watch/pursue tracking workspace over persisted observations. */
  tracking: TrackingService;
  /** Local-data aggregation behind the dashboard summary. */
  dashboard: DashboardService;
  keywordBackfill: KeywordBackfillService;
  /** Keyword library, product keywords and search-results snapshots. */
  keywordService: KeywordService;
  /** Evidence-backed keyword/trend observation writer and reader. */
  keywordTrendService: KeywordTrendService;
  /** Evidence-backed listing observation trend read model. */
  listingTrendService: ListingTrendService;
  /** Evidence-backed dimension assessments and opportunity score recomputation. */
  opportunityScoring: OpportunityScoringService;
  /** Demand, competition and customer analysis over the product scope. */
  productAnalysis: ProductAnalysisService;
  /** Background review aspect extraction and optional LLM enrichment. */
  reviewAnalysis: ReviewAnalysisService;
  /** Evidence-backed market entry strategy for a product. */
  entryStrategy: EntryStrategyService;
  /** Assembles evidence-backed six-question reports for one product. */
  productReports: ProductReportService;
  /** Deterministic local niche discovery and persisted niche listing. */
  discovery: DiscoveryService;
  dataEngine: {
    runPipeline: typeof runDataPipeline;
    normalizeListing: typeof normalizeListing;
    parsePrice: typeof parsePrice;
    deduplicateListings: typeof deduplicateListings;
    deduplicateReviews: typeof deduplicateReviews;
    assessQuality: typeof assessQuality;
  };
  profitEngine: {
    calculateProfit: typeof calculateProfit;
    calculateBreakEvenPrice: typeof calculateBreakEvenPrice;
    calculatePayback: typeof calculatePayback;
    resolveFeeRule: typeof resolveFeeRule;
    simulateProfit: typeof simulateProfit;
  };
  intelligence: {
    validateMarket: typeof validateMarket;
    analyzeCompetition: typeof analyzeCompetition;
    analyzeCustomerSegments: typeof analyzeCustomerSegments;
    discoverProductOpportunities: typeof discoverProductOpportunities;
  };
  reportEngine: {
    generateMarkdownReport: typeof generateMarkdownReport;
    generateHtmlReport: typeof generateHtmlReport;
    generateCsvReport: typeof generateCsvReport;
  };
  close(): void;
}

export function createCoreContainer(options: CoreContainerOptions = {}): CoreContainer {
  const ownsDatabase = options.database === undefined;
  const database = options.database ?? openDatabase(options);

  try {
    const events = options.events ?? new EventBus();
    const connectors = options.connectors ?? createDefaultConnectorRegistry(options);
    const taskStore = new SqliteResearchTaskStore(database.db);
    const taskScheduler = sharedTaskScheduler;
    const taskExecutor = new TaskExecutor(taskStore, taskScheduler);

    // The collection service is built before the product service, but its
    // search-ingest callback only runs after a task has been dispatched, so a
    // late-bound reference is safe and avoids reordering the container.
    let productServiceRef: ProductService | undefined;
    let keywordServiceRef: KeywordService | undefined;
    let reviewAnalysisServiceRef: ReviewAnalysisService | undefined;
    const taskEvents = new TaskJobEventRepository(database.db);
    const taskReporter = new CollectionTaskReporter({
      tasks: taskStore,
      taskEvents,
      events,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
    });
    const collectionService = new CollectionService({
      database,
      taskStore,
      taskEvents,
      reporter: taskReporter,
      events,
      ...(options.transport === undefined ? {} : { transport: options.transport }),
      ...(options.pipeline === undefined ? {} : { pipeline: options.pipeline }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
      onListingsIngested: (batch) => {
        productServiceRef?.linkCollectedListings({
          term: batch.term,
          ...(batch.marketId === undefined ? {} : { marketId: batch.marketId }),
          platform: batch.platform,
          listingExternalIds: batch.listingExternalIds,
        });
      },
      onReviewsIngested: (batch) => {
        reviewAnalysisServiceRef?.handleReviewsIngested(batch);
      },
      keywordSnapshots: {
        recordSearchSnapshot: (input) => keywordServiceRef?.recordSearchSnapshot(input),
      },
    });

    const repositories: CoreRepositories = {
      collectionChunks: new CollectionChunkRepository(database.db),
      discoveryRuns: new DiscoveryRunRepository(database.db),
      evidence: new EvidenceRepository(database.db),
      keywordMetricEstimates: new KeywordMetricEstimateRepository(
        database.db,
        options.now === undefined ? undefined : () => options.now!().toISOString(),
      ),
      keywordSerp: new KeywordSerpRepository(
        database.db,
        options.createId ?? newId,
        options.now === undefined ? undefined : () => options.now!().toISOString(),
      ),
      keywords: new KeywordRepository(database.db),
      listings: new ListingRepository(database.db),
      niches: new NicheRepository(database.db),
      observations: new ObservationRepository(database.db),
      opportunities: new OpportunityRepository(database.db, options.createId ?? newId),
      opportunityAssessments: new OpportunityScoringRepository(database.db),
      platforms: new PlatformRepository(database.db),
      productLinks: new ProductLinkRepository(database.db),
      products: new ProductRepository(database.db),
      profits: new ProfitRepository(database.db),
      researchReports: new ResearchReportRepository(database.db),
      reviews: new ReviewRepository(database.db),
      reviewAspects: new ReviewAspectRepository(database.db),
      sellers: new SellerRepository(database.db),
      socialAuthors: new SocialAuthorRepository(database.db),
      socialComments: new SocialCommentRepository(database.db),
      socialIngestRuns: new SocialIngestRunRepository(database.db),
      socialMetrics: new SocialMetricRepository(database.db),
      socialPostListings: new SocialPostListingRepository(database.db),
      socialPosts: new SocialPostRepository(database.db),
      socialSignals: new SocialSignalRepository(database.db),
      socialTrends: new SocialTrendRepository(database.db),
      tracking: new TrackingRepository(database.db),
    };

    const listingTrendService = new ListingTrendService({
      listings: repositories.listings,
      observations: repositories.observations,
      evidence: repositories.evidence,
      ...(options.now === undefined ? {} : { now: () => options.now!().toISOString() }),
    });

    const keywordService = new KeywordService({
      keywords: repositories.keywords,
      serp: repositories.keywordSerp,
      metrics: repositories.keywordMetricEstimates,
      products: repositories.products,
      links: repositories.productLinks,
      listings: repositories.listings,
      evidence: repositories.evidence,
      ...(options.createId === undefined ? {} : { createId: options.createId }),
      ...(options.now === undefined ? {} : { now: () => options.now!().toISOString() }),
    });
    keywordServiceRef = keywordService;

    // Publish the registered marketplaces into the local catalogue so the
    // settings page is never empty on a fresh install. `ensure` keeps an
    // existing row's id, display name and enabled flag.
    syncPlatformCatalogue(repositories.platforms, connectors.listMarketplaces());

    const researchService = new ResearchService({
      tasks: taskStore,
      research: repositories.researchReports,
      collection: collectionService,
      listings: repositories.listings,
      products: repositories.products,
      taskEvents,
    });

    const reportWriter: ReportWriterPort = options.reportWriter ?? {
      async write() {
        throw new AppError('NOT_IMPLEMENTED', 'Report writer is not configured');
      },
    };
    const researchRunService = new ResearchRunService({
      runs: new ResearchRunRepository(database.db),
      listings: repositories.listings,
      observations: repositories.observations,
      reviews: repositories.reviews,
      writer: reportWriter,
      opportunities: createOpportunityWriter(repositories.opportunities),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
    });

    // v1 links posts to listings only through an exact marketplace URL; the
    // container wires the real resolver so batches never silently skip linking.
    const socialProductLinkResolver =
      options.socialProductLinkResolver ??
      createSocialProductLinkResolver({ listings: repositories.listings });

    const socialIngestService = new SocialIngestService({
      database,
      repositories: {
        authors: repositories.socialAuthors,
        posts: repositories.socialPosts,
        comments: repositories.socialComments,
        metrics: repositories.socialMetrics,
        postListings: repositories.socialPostListings,
        signals: repositories.socialSignals,
        evidence: repositories.evidence,
      },
      productLinkResolver: socialProductLinkResolver,
      ...(options.now === undefined ? {} : { now: options.now }),
    });

    const socialSubjectResolver = new SocialSubjectResolver({
      listings: repositories.listings,
      keywords: repositories.keywords,
      niches: repositories.niches,
      opportunities: repositories.opportunities,
    });

    const socialCaptureService = new SocialCaptureService({
      ingest: socialIngestService,
      subjectResolver: socialSubjectResolver,
      repositories: {
        runs: repositories.socialIngestRuns,
        posts: repositories.socialPosts,
        comments: repositories.socialComments,
        metrics: repositories.socialMetrics,
        postListings: repositories.socialPostListings,
        listings: repositories.listings,
        evidence: repositories.evidence,
        trends: repositories.socialTrends,
      },
      ...(options.socialCaptureTransport === undefined
        ? {}
        : { transport: options.socialCaptureTransport }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
    });
    // Startup recovery: sessions left running by a previous process are closed
    // as partial instead of being resumed with a missing extension stream.
    socialCaptureService.sweepIdleSessions();

    const productService = new ProductService({
      db: database.db,
      products: repositories.products,
      links: repositories.productLinks,
      listings: repositories.listings,
      matches: new MatchRepository(database.db),
      profits: repositories.profits,
      evidence: repositories.evidence,
      opportunities: repositories.opportunities,
      keywords: repositories.keywords,
      niches: repositories.niches,
      sellers: repositories.sellers,
      tracking: repositories.tracking,
    });
    productServiceRef = productService;
    const tracking = new TrackingService({
      products: productService,
      listings: repositories.listings,
      observations: repositories.observations,
      links: repositories.productLinks,
      settings: repositories.tracking,
      research: researchService,
      ...(options.isBrowserConnected === undefined
        ? {}
        : { isBrowserConnected: options.isBrowserConnected }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const keywordBackfill = new KeywordBackfillService({
      research: taskStore,
      chunks: repositories.collectionChunks,
      products: productService,
    });
    // Startup backfill: existing listings get a provisional product so the
    // product workspace is populated on first open. Failures propagate.
    productService.backfillFromListings();

    // Keep the product workspace current: group listings written by a
    // collection task as soon as that task settles instead of waiting for the
    // next desktop start. The event bus isolates listener failures, and this
    // listener only touches listings no product has claimed yet.
    events.on('research.task.updated', (task) => {
      if (task.status !== 'completed' && task.status !== 'partial') {
        return;
      }
      try {
        productService.backfillFromListings();
      } catch (error) {
        console.error('[products] failed to group collected listings', error);
      }
    });

    const containerNowIso =
      options.now === undefined ? undefined : () => options.now!().toISOString();
    const opportunityScoring = new OpportunityScoringService({
      assessments: repositories.opportunityAssessments,
      opportunities: repositories.opportunities,
      links: repositories.productLinks,
      ...(containerNowIso === undefined ? {} : { now: containerNowIso }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
    });

    const reviewAnalysis = new ReviewAnalysisService({
      reviews: repositories.reviews,
      aspects: repositories.reviewAspects,
      ...(options.reviewAspectLlm === undefined ? {} : { llm: options.reviewAspectLlm }),
      scheduler: taskScheduler,
      events,
      ...(containerNowIso === undefined ? {} : { now: containerNowIso }),
      ...(options.createId === undefined ? {} : { createId: options.createId }),
    });
    reviewAnalysisServiceRef = reviewAnalysis;

    const keywordTrendService = new KeywordTrendService({
      keywords: repositories.keywords,
      ...(options.now === undefined ? {} : { now: () => options.now!().toISOString() }),
    });

    // Product analysis reuses the same deterministic engines as the market
    // pages; the scope keeps only confirmed links and persisted evidence.
    const productAnalysis = new ProductAnalysisService({
      products: repositories.products,
      links: repositories.productLinks,
      listings: repositories.listings,
      reviews: repositories.reviews,
      reviewAspects: repositories.reviewAspects,
      reviewAnalysis,
      keywords: repositories.keywords,
      observations: repositories.observations,
      socialPostListings: repositories.socialPostListings,
      socialPosts: repositories.socialPosts,
      socialComments: repositories.socialComments,
      opportunities: repositories.opportunities,
      niches: repositories.niches,
      scoring: opportunityScoring,
      trends: keywordTrendService,
      ...(containerNowIso === undefined ? {} : { now: containerNowIso }),
      intelligence: {
        validateMarket,
        analyzeCompetition,
        extractReviewThemes,
        extractCommentThemes,
        analyzeCustomerSegmentsDetailed,
      },
    });

    const dashboard = createDashboardService({
      platforms: repositories.platforms,
      listings: repositories.listings,
      sellers: repositories.sellers,
      reviews: repositories.reviews,
      opportunities: repositories.opportunities,
      research: taskStore,
    });

    const entryStrategy = new EntryStrategyService({
      products: productService,
      analysis: productAnalysis,
      profits: repositories.profits,
    });

    const productReports = new ProductReportService({
      products: productService,
      analysis: productAnalysis,
      entryStrategy,
      profits: repositories.profits,
      evidence: repositories.evidence,
      ...(options.now === undefined ? {} : { now: options.now }),
    });

    const discovery = new DiscoveryService({
      listings: repositories.listings,
      observations: repositories.observations,
      reviews: repositories.reviews,
      niches: repositories.niches,
      opportunities: repositories.opportunities,
      keywords: repositories.keywords,
      trends: keywordTrendService,
      runs: repositories.discoveryRuns,
      products: {
        linkDerivedOpportunity: (productId, opportunityId) =>
          productService.linkDerivedOpportunity(productId, opportunityId),
      },
    });

    return {
      database,
      ownsDatabase,
      events,
      connectors,
      repositories,
      taskStore,
      taskScheduler,
      taskExecutor,
      collectionService,
      researchService,
      researchRunService,
      socialIngestService,
      socialCaptureService,
      products: productService,
      tracking,
      dashboard,
      keywordBackfill,
      keywordService,
      keywordTrendService,
      listingTrendService,
      opportunityScoring,
      productAnalysis,
      reviewAnalysis,
      entryStrategy,
      productReports,
      discovery,
      dataEngine: {
        runPipeline: runDataPipeline,
        normalizeListing,
        parsePrice,
        deduplicateListings,
        deduplicateReviews,
        assessQuality,
      },
      profitEngine: {
        calculateProfit,
        calculateBreakEvenPrice,
        calculatePayback,
        resolveFeeRule,
        simulateProfit,
      },
      intelligence: {
        validateMarket,
        analyzeCompetition,
        analyzeCustomerSegments,
        discoverProductOpportunities,
      },
      reportEngine: {
        generateMarkdownReport,
        generateHtmlReport,
        generateCsvReport,
      },
      close(): void {
        reviewAnalysis.dispose();
        if (ownsDatabase) {
          database.close();
        }
      },
    };
  } catch (error) {
    if (ownsDatabase) {
      database.close();
    }
    throw error;
  }
}

function uniqueStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Builds the default connector registry: extension-backed marketplaces plus the
 * Alibaba/1688 sourcing connectors.
 *
 * Both groups register without their transport (a `CollectionGateway` for
 * marketplaces, an authorised JSON endpoint for sourcing). Construction stays
 * lazy and network-free: the connectors list their honest capabilities and
 * answer `unavailable` until a caller supplies the missing dependency.
 */
function createDefaultConnectorRegistry(options: CoreContainerOptions): ConnectorRegistry {
  const runtimeOptions = options.now === undefined ? {} : { now: options.now };
  const registry = new ConnectorRegistry();

  for (const connector of createSourcingConnectors(runtimeOptions.now))
    registry.registerSourcing(connector);
  for (const manifest of platformRegistry.listByKind('marketplace')) {
    const routes = Object.values(manifest.routes).flat();
    const pageOnly = routes.length > 0 && routes.every((route) => route?.transport === 'page');
    if (!pageOnly) continue;
    registry.registerMarketplace(
      new GatewayMarketplaceConnector({
        manifest,
        ...(options.marketplaceGateway === undefined
          ? {}
          : { gateway: options.marketplaceGateway }),
        ...runtimeOptions,
      }),
    );
  }
  return registry;
}

function openDatabase(options: CoreContainerOptions): DatabaseHandle {
  if (options.databasePath === undefined) {
    throw new AppError(
      'INVALID_INPUT',
      'createCoreContainer requires either database or databasePath',
    );
  }

  return createDatabase({
    path: options.databasePath,
    runMigrations: options.runMigrations ?? true,
    ...(options.migrationsFolder === undefined
      ? {}
      : { migrationsFolder: options.migrationsFolder }),
  });
}

/** Stable default id generator for callers that do not inject one. */
export const defaultCreateId = newId;
