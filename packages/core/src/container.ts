import type { Market } from '@product-scout/contracts';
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
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  MatchRepository,
  NicheRepository,
  ObservationRepository,
  OpportunityRepository,
  PlatformRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  ResearchRepository,
  ResearchRunRepository,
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
  type DatabaseHandle,
} from '@product-scout/database';
import {
  analyzeCompetition,
  analyzeCustomerSegments,
  analyzeCustomerSegmentsDetailed,
  discoverProductOpportunities,
  extractReviewThemes,
  generateMarketEntryStrategy,
  validateMarket,
} from '@product-scout/intelligence';
import {
  calculateBreakEvenPrice,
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
import {
  sharedTaskScheduler,
  SqliteTaskStore,
  TaskExecutor,
  TaskScheduler,
} from '@product-scout/task-engine';
import {
  registerMarketplaceConnectors,
  registerSourcingConnectors,
  type CollectionGateway,
} from '@product-scout/connectors';
import { ConnectorRegistry } from '@product-scout/connector-sdk';

import { EventBus } from './events/event-bus.ts';
import {
  CollectionService,
  type CollectionServiceOptions,
  type CollectionTransport,
} from './services/collection-service.ts';
import { syncPlatformCatalogue } from './services/platform-catalogue.ts';
import { ProductAnalysisService } from './services/product-analysis-service.ts';
import {
  ProductReportService,
  type ProductReportEntryStrategy,
} from './services/product-report-service.ts';
import { ProductService } from './services/product-service.ts';
import { ResearchService } from './services/research-service.ts';
import { createOpportunityWriter } from './services/opportunity-writer.ts';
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
  pipeline?: CollectionServiceOptions['pipeline'];
  /** Persists finalized research documents; defaults to a throwing stub. */
  reportWriter?: ReportWriterPort;
  /** Optional social post → listing resolver; defaults to the exact-URL resolver. */
  socialProductLinkResolver?: SocialProductLinkResolver;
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
export type { CollectionGateway, CollectionGatewayRequest } from '@product-scout/connectors';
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
  discoverProductOpportunities,
  extractReviewThemes,
  validateMarket,
  type ReviewInput,
  type ReviewTheme,
} from '@product-scout/intelligence';
export {
  calculateBreakEvenPrice,
  calculateProfit,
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
  evidence: EvidenceRepository;
  keywords: KeywordRepository;
  listings: ListingRepository;
  niches: NicheRepository;
  observations: ObservationRepository;
  opportunities: OpportunityRepository;
  platforms: PlatformRepository;
  productLinks: ProductLinkRepository;
  products: ProductRepository;
  profits: ProfitRepository;
  research: ResearchRepository;
  reviews: ReviewRepository;
  sellers: SellerRepository;
  socialAuthors: SocialAuthorRepository;
  socialComments: SocialCommentRepository;
  socialIngestRuns: SocialIngestRunRepository;
  socialMetrics: SocialMetricRepository;
  socialPostListings: SocialPostListingRepository;
  socialPosts: SocialPostRepository;
  socialSignals: SocialSignalRepository;
  socialTrends: SocialTrendRepository;
}

export interface CoreContainer {
  database: DatabaseHandle;
  /** False when the caller supplied a handle that it owns. */
  ownsDatabase: boolean;
  events: EventBus;
  connectors: ConnectorRegistry;
  repositories: CoreRepositories;
  taskStore: SqliteTaskStore;
  taskScheduler: TaskScheduler;
  taskExecutor: TaskExecutor;
  collectionService: CollectionService;
  researchService: ResearchService;
  researchRunService: ResearchRunService;
  socialIngestService: SocialIngestService;
  socialCaptureService: SocialCaptureService;
  products: ProductService;
  /** Demand, competition and customer analysis over the product scope. */
  productAnalysis: ProductAnalysisService;
  /** Assembles evidence-backed six-question reports for one product. */
  productReports: ProductReportService;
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
    const taskStore = new SqliteTaskStore(database.db);
    const taskScheduler = sharedTaskScheduler;
    const taskExecutor = new TaskExecutor(taskStore, taskScheduler);

    // The collection service is built before the product service, but its
    // search-ingest callback only runs after a task has been dispatched, so a
    // late-bound reference is safe and avoids reordering the container.
    let productServiceRef: ProductService | undefined;
    const collectionService = new CollectionService({
      database,
      taskStore,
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
    });

    const repositories: CoreRepositories = {
      collectionChunks: new CollectionChunkRepository(database.db),
      evidence: new EvidenceRepository(database.db),
      keywords: new KeywordRepository(database.db),
      listings: new ListingRepository(database.db),
      niches: new NicheRepository(database.db),
      observations: new ObservationRepository(database.db),
      opportunities: new OpportunityRepository(database.db),
      platforms: new PlatformRepository(database.db),
      productLinks: new ProductLinkRepository(database.db),
      products: new ProductRepository(database.db),
      profits: new ProfitRepository(database.db),
      research: new ResearchRepository(database.db),
      reviews: new ReviewRepository(database.db),
      sellers: new SellerRepository(database.db),
      socialAuthors: new SocialAuthorRepository(database.db),
      socialComments: new SocialCommentRepository(database.db),
      socialIngestRuns: new SocialIngestRunRepository(database.db),
      socialMetrics: new SocialMetricRepository(database.db),
      socialPostListings: new SocialPostListingRepository(database.db),
      socialPosts: new SocialPostRepository(database.db),
      socialSignals: new SocialSignalRepository(database.db),
      socialTrends: new SocialTrendRepository(database.db),
    };

    // Publish the registered marketplaces into the local catalogue so the
    // settings page is never empty on a fresh install. `ensure` keeps an
    // existing row's id, display name and enabled flag.
    syncPlatformCatalogue(repositories.platforms, connectors.listMarketplaces());

    const researchService = new ResearchService({
      tasks: taskStore,
      research: repositories.research,
      collection: collectionService,
      listings: repositories.listings,
      products: repositories.products,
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
    });
    productServiceRef = productService;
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

    // Product analysis reuses the same deterministic engines as the market
    // pages; the scope keeps only confirmed links and persisted evidence.
    const productAnalysis = new ProductAnalysisService({
      products: repositories.products,
      links: repositories.productLinks,
      listings: repositories.listings,
      reviews: repositories.reviews,
      keywords: repositories.keywords,
      observations: repositories.observations,
      socialPostListings: repositories.socialPostListings,
      socialPosts: repositories.socialPosts,
      socialComments: repositories.socialComments,
      opportunities: repositories.opportunities,
      niches: repositories.niches,
      intelligence: {
        validateMarket,
        analyzeCompetition,
        extractReviewThemes,
        analyzeCustomerSegmentsDetailed,
      },
    });

    const productReports = new ProductReportService({
      products: productService,
      analysis: productAnalysis,
      entryStrategy: createProductReportEntryStrategy({
        products: productService,
        analysis: productAnalysis,
        profits: repositories.profits,
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
      profits: repositories.profits,
      evidence: repositories.evidence,
      ...(options.now === undefined ? {} : { now: options.now }),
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
      productAnalysis,
      productReports,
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
 * Local entry-strategy adapter consumed by product report generation.
 *
 * Mirrors the contract of the dedicated EntryStrategyService so report assembly
 * stays independent of that service's lifecycle; conditional results keep
 * their explicit missing reasons instead of fabricating a plan.
 */
function createProductReportEntryStrategy(deps: {
  products: ProductService;
  analysis: ProductAnalysisService;
  profits: ProfitRepository;
  now?: (() => Date) | undefined;
}): {
  getEntryStrategy(input: {
    productId: string;
    market: Market;
  }): Promise<ProductReportEntryStrategy>;
} {
  const now = deps.now ?? (() => new Date());
  return {
    async getEntryStrategy(input: {
      productId: string;
      market: Market;
    }): Promise<ProductReportEntryStrategy> {
      const detail = deps.products.get(input.productId);
      if (detail === undefined) {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_NOT_FOUND: product ${input.productId} does not exist`,
          { context: { reason: 'not_found', productId: input.productId } },
        );
      }
      const current = now();
      const period = {
        start: new Date(current.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString(),
        end: current.toISOString(),
      };
      const [demand, competition, customer] = await Promise.all([
        deps.analysis.getDemandAnalysis({
          productId: input.productId,
          market: input.market,
          period,
        }),
        deps.analysis.getCompetitionAnalysis({
          productId: input.productId,
          market: input.market,
        }),
        deps.analysis.getCustomerAnalysis({
          productId: input.productId,
          market: input.market,
        }),
      ]);

      const warnings = uniqueStrings([
        ...demand.warnings,
        ...competition.warnings,
        ...customer.warnings,
      ]);
      const allEvidence = uniqueStrings([
        ...demand.evidenceIds,
        ...competition.evidenceIds,
        ...customer.evidenceIds,
        ...detail.evidenceIds,
      ]);
      const missing: string[] = [];
      const distribution = competition.priceDistribution ?? demand.priceDistribution;

      if (distribution === undefined) {
        missing.push('price_distribution');
        return {
          productId: input.productId,
          marketId: input.market.id,
          status: 'conditional',
          missing,
          warnings,
          evidenceIds: allEvidence,
        };
      }
      if (distribution.currency !== input.market.currency) {
        missing.push('market_currency_price_distribution');
        return {
          productId: input.productId,
          marketId: input.market.id,
          status: 'conditional',
          missing,
          warnings,
          evidenceIds: allEvidence,
        };
      }
      if (distribution.evidenceIds.length === 0) {
        missing.push('price_evidence');
        return {
          productId: input.productId,
          marketId: input.market.id,
          status: 'conditional',
          missing,
          warnings,
          evidenceIds: allEvidence,
        };
      }

      const confirmedKeywords = detail.keywords
        .filter((link) => link.status === 'confirmed')
        .map((link) => link.term);
      const quotes = deps.profits.listQuotesByProduct(input.productId);
      const sourcingRecommendations = quotes.flatMap((quote) => {
        if (quote.evidenceId === undefined) return [];
        const supplier = deps.profits.findSupplier(quote.supplierId);
        if (supplier === undefined) return [];
        const leadTime = quote.leadTimeDays === undefined ? '' : `，交期 ${quote.leadTimeDays} 天`;
        return [
          {
            supplierId: supplier.id,
            quoteId: quote.id,
            rationale: `报价 ${quote.unitPrice} ${quote.currency}，MOQ ${quote.minimumOrderQuantity}${leadTime}（供应商 ${supplier.name}）`,
            evidenceIds: [quote.evidenceId],
          },
        ];
      });
      if (sourcingRecommendations.length === 0) missing.push('sourcing_quotes_with_evidence');
      if (competition.differentiationOpportunities.length === 0) {
        missing.push('differentiation_opportunities');
      }
      missing.push('marketing_plan');

      const concepts =
        competition.differentiationOpportunities.length > 0 && allEvidence.length > 0
          ? [
              {
                name: detail.product.canonicalName,
                description:
                  detail.product.description?.trim() || `产品：${detail.product.canonicalName}`,
                differentiation: competition.differentiationOpportunities[0]!,
                evidenceIds:
                  competition.evidenceIds.length > 0 ? [...competition.evidenceIds] : allEvidence,
              },
            ]
          : [];

      const actionPlan = [
        ...(sourcingRecommendations.length === 0
          ? [
              {
                id: 'collect-supplier-quotes',
                title: '补充带证据的供应商报价',
                status: 'pending' as const,
              },
            ]
          : []),
        {
          id: 'define-marketing-plan',
          title: '基于目标客户证据定义推广渠道与上市节奏',
          status: 'pending' as const,
        },
      ];

      const strategy = generateMarketEntryStrategy({
        opportunityId: detail.opportunities[0]?.opportunityId ?? detail.product.id,
        targetMarkets: [input.market.id],
        productConcepts: concepts,
        differentiationStrategies: [...competition.differentiationOpportunities],
        sourcingRecommendations,
        pricingStrategy: {
          currency: distribution.currency,
          targetPrice: distribution.median,
          minimumPrice: distribution.p25,
          maximumPrice: distribution.p75,
          rationale:
            competition.priceDistribution === undefined
              ? '基于自有 Listing 价格分布中位数（P25–P75 区间）'
              : '基于已确认竞品价格分布中位数（P25–P75 区间）',
          evidenceIds: [...distribution.evidenceIds],
        },
        listingStrategy: {
          titleTemplate: detail.product.canonicalName,
          keywords: confirmedKeywords,
          descriptionPoints: [...customer.painPoints, ...customer.motivations],
          evidenceIds: allEvidence,
        },
        marketingStrategy: { evidenceIds: [] },
        risks: warnings.map((warning) => ({
          category: 'data_quality',
          description: warning,
          severity: 'medium' as const,
          evidenceIds: [],
        })),
        actionPlan,
        evidenceIds: allEvidence,
        dataGaps: missing,
      });

      return {
        productId: input.productId,
        marketId: input.market.id,
        status: 'available',
        strategy,
        missing,
        warnings,
        evidenceIds: uniqueStrings([...allEvidence, ...(strategy.evidenceIds ?? [])]),
      };
    },
  };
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

  registerMarketplaceConnectors(registry, options.marketplaceGateway, runtimeOptions);
  registerSourcingConnectors(registry, runtimeOptions);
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
