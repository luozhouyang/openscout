import type {
  ProductDetail,
  ProductSummary,
  ResearchTask,
  ResearchTaskInput,
  TrackedProduct,
  TrackingCadence,
  TrackingDelta,
  TrackingNextAction,
  TrackingListInput,
  TrackingListResult,
  TrackingObservation,
  TrackingRefreshResult,
  TrackingRefreshStatus,
} from '@product-scout/contracts';
import type {
  ListingRecord,
  ListingRepository,
  ObservationRepository,
  ProductLinkRepository,
  TrackingRepository,
  TrackingSettingsRecord,
} from '@product-scout/database';
import { AppError } from '@product-scout/shared';

import type { ProductService } from './product-service.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const WAITING_RETRY_MS = 15 * 60 * 1000;
const FAILURE_BACKOFF_MS = 30 * 60 * 1000;
const TERMINAL_TASK_STATUSES = new Set(['completed', 'partial', 'failed', 'cancelled']);
const TRACKING_ERROR = {
  extensionDisconnected: 'tracking_extension_disconnected',
  taskInterrupted: 'tracking_refresh_task_interrupted',
  taskMissing: 'tracking_refresh_task_missing',
  startFailed: 'tracking_refresh_start_failed',
} as const;

function pickPrimaryListing(
  listings: readonly ListingRecord[],
  preferredId: string | undefined,
): ListingRecord | undefined {
  if (listings.length === 0) return undefined;
  if (preferredId !== undefined) {
    const preferred = listings.find((listing) => listing.id === preferredId);
    if (preferred !== undefined) return preferred;
  }
  return [...listings].sort(
    (left, right) =>
      left.firstSeenAt.localeCompare(right.firstSeenAt) || left.id.localeCompare(right.id),
  )[0];
}

export interface TrackingServiceDeps {
  products: Pick<ProductService, 'list' | 'get'>;
  listings: Pick<ListingRepository, 'listByProduct'>;
  observations: Pick<ObservationRepository, 'listByListing'>;
  links: Pick<ProductLinkRepository, 'listKeywords' | 'listOpportunities' | 'listCompetitors'>;
  settings: TrackingRepository;
  research: {
    create(input: ResearchTaskInput): Promise<ResearchTask>;
    start(taskId: string): Promise<ResearchTask>;
    get(taskId: string): ResearchTask | undefined;
  };
  isBrowserConnected?: () => boolean;
  now?: () => Date;
}

function nextCadenceAt(cadence: TrackingCadence, fromIso: string): string | undefined {
  if (cadence === 'manual') return undefined;
  const days = cadence === 'daily' ? 1 : 7;
  return new Date(Date.parse(fromIso) + days * DAY_MS).toISOString();
}

function plusMinutes(iso: Date, minutes: number): string {
  return new Date(iso.getTime() + minutes * 60_000).toISOString();
}

function addWarning(warnings: Map<string, Set<string>>, productId: string, code: string): void {
  const current = warnings.get(productId) ?? new Set<string>();
  current.add(code);
  warnings.set(productId, current);
}

function flattenWarnings(warnings: Map<string, Set<string>>): string[] {
  return [...new Set([...warnings.values()].flatMap((set) => [...set]))];
}

export class TrackingService {
  private readonly now: () => Date;
  private readonly isBrowserConnected: () => boolean;

  constructor(private readonly deps: TrackingServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.isBrowserConnected = deps.isBrowserConnected ?? (() => true);
  }

  list(input: TrackingListInput = {}): TrackingListResult {
    const now = this.now();
    this.reconcile(now);
    const warnings = new Map<string, Set<string>>();
    const stage = input.stage;
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const offset = Math.max(0, input.offset ?? 0);
    const counts = {
      watch: this.deps.products.list({ decision: 'watch', limit: 1, offset: 0 }).total,
      pursue: this.deps.products.list({ decision: 'pursue', limit: 1, offset: 0 }).total,
    };

    let items: TrackedProduct[];
    let total: number;
    if (stage !== undefined) {
      const page = this.deps.products.list({ decision: stage, limit, offset });
      total = page.total;
      items = page.items.flatMap((summary) => {
        if (summary.decision !== 'watch' && summary.decision !== 'pursue') return [];
        const built = this.buildTracked(summary, now, warnings);
        return built === undefined ? [] : [built];
      });
    } else {
      const watch = this.deps.products.list({
        decision: 'watch',
        limit: offset + limit,
        offset: 0,
      }).items;
      const pursue = this.deps.products.list({
        decision: 'pursue',
        limit: offset + limit,
        offset: 0,
      }).items;
      const combined = [...watch, ...pursue].sort((left, right) => {
        const bySeen = (right.lastSeenAt ?? '').localeCompare(left.lastSeenAt ?? '');
        return bySeen !== 0 ? bySeen : left.id.localeCompare(right.id);
      });
      total = counts.watch + counts.pursue;
      items = combined.slice(offset, offset + limit).flatMap((summary) => {
        if (summary.decision !== 'watch' && summary.decision !== 'pursue') return [];
        const built = this.buildTracked(summary, now, warnings);
        return built === undefined ? [] : [built];
      });
    }
    return { items, total, counts, warnings: flattenWarnings(warnings) };
  }

  updateSettings(input: { productId: string; cadence: TrackingCadence }): TrackedProduct {
    this.requireTracked(input.productId);
    const now = this.now();
    const existing = this.deps.settings.find(input.productId);
    const primaryListing = pickPrimaryListing(
      this.deps.listings.listByProduct(input.productId),
      existing?.primaryListingId,
    );
    const nextRefreshAt =
      input.cadence === 'manual' ? null : (nextCadenceAt(input.cadence, now.toISOString()) ?? null);
    this.deps.settings.upsert({
      productId: input.productId,
      cadence: input.cadence,
      startedAt: existing?.startedAt ?? now.toISOString(),
      ...(primaryListing === undefined ? {} : { primaryListingId: primaryListing.id }),
      ...(input.cadence === 'manual' ? { nextRefreshAt: null } : { nextRefreshAt }),
    });
    const detail = this.deps.products.get(input.productId);
    const summary = detail?.summary;
    if (summary === undefined)
      throw new AppError('INVALID_INPUT', `TRACKING_NOT_TRACKED: ${input.productId}`);
    const built = this.buildTracked(summary, now, new Map());
    if (built === undefined)
      throw new AppError('INVALID_INPUT', `TRACKING_NOT_TRACKED: ${input.productId}`);
    return built;
  }

  async refresh(input: { productId: string }): Promise<TrackingRefreshResult> {
    this.requireTracked(input.productId);
    // 先处理陈旧 running（例如上次进程中断后遗留在 settings 的状态），避免按钮被永久禁用。
    this.reconcile(this.now());
    const existing = this.deps.settings.find(input.productId);
    const listing = pickPrimaryListing(
      this.deps.listings.listByProduct(input.productId),
      existing?.primaryListingId,
    );
    if (listing === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `TRACKING_NO_LISTING: product ${input.productId} has no listing`,
      );
    }
    const now = this.now();
    const cadence = existing?.cadence ?? 'manual';

    let task: ResearchTask | undefined;
    if (existing?.lastRefreshTaskId !== undefined) {
      const previous = this.deps.research.get(existing.lastRefreshTaskId);
      if (
        previous !== undefined &&
        (previous.status === 'pending' || previous.status === 'waiting_for_browser')
      ) {
        task = previous;
      }
    }
    if (task === undefined) {
      try {
        // 主 Listing 固定：首次创建任务时把选中的 Listing 写入 settings.primaryListingId，之后不变。
        task = await this.deps.research.create({
          goal: `Tracking refresh: ${listing.title}`,
          platforms: [listing.platformId],
          mode: 'link',
          url: listing.url,
        });
      } catch (error) {
        return this.recordFailure(input.productId, now, cadence);
      }
    }

    if (!this.isBrowserConnected()) {
      const message = TRACKING_ERROR.extensionDisconnected;
      this.deps.settings.upsert({
        productId: input.productId,
        cadence,
        primaryListingId: listing.id,
        startedAt: existing?.startedAt ?? now.toISOString(),
        lastRefreshStatus: 'waiting_for_browser',
        lastRefreshTaskId: task.id,
        lastRefreshError: message,
        nextRefreshAt: cadence === 'manual' ? null : plusMinutes(now, 15),
      });
      return { status: 'waiting_for_browser', taskId: task.id, message };
    }

    this.deps.settings.upsert({
      productId: input.productId,
      cadence,
      primaryListingId: listing.id,
      startedAt: existing?.startedAt ?? now.toISOString(),
      lastRefreshStatus: 'running',
      lastRefreshTaskId: task.id,
      lastRefreshError: null,
    });
    try {
      await this.deps.research.start(task.id);
      return { status: 'started', taskId: task.id };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const waiting =
        rawMessage.includes('Collection transport is not configured') ||
        rawMessage.includes('BROWSER_DISCONNECTED');
      if (waiting) {
        const message = TRACKING_ERROR.extensionDisconnected;
        this.deps.settings.upsert({
          productId: input.productId,
          primaryListingId: listing.id,
          lastRefreshStatus: 'waiting_for_browser',
          lastRefreshError: message,
          nextRefreshAt: cadence === 'manual' ? null : plusMinutes(now, 15),
        });
        return { status: 'waiting_for_browser', taskId: task.id, message };
      }
      return this.recordFailure(input.productId, now, cadence, task.id);
    }
  }

  reconcile(now: Date): void {
    for (const settings of this.deps.settings.listRunning()) {
      if (settings.lastRefreshTaskId === undefined) {
        this.deps.settings.upsert({
          productId: settings.productId,
          lastRefreshStatus: 'failed',
          lastRefreshError: TRACKING_ERROR.taskMissing,
          nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 30),
        });
        continue;
      }
      const task = this.deps.research.get(settings.lastRefreshTaskId);
      // 任务被删除或数据采集页清理：不能永远卡在 running 禁用刷新按钮，清理为可重试失败态。
      if (task === undefined) {
        this.deps.settings.upsert({
          productId: settings.productId,
          lastRefreshStatus: 'failed',
          lastRefreshError: TRACKING_ERROR.taskMissing,
          nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 30),
        });
        continue;
      }
      if (task.status === 'waiting_for_browser') {
        this.deps.settings.upsert({
          productId: settings.productId,
          lastRefreshStatus: 'waiting_for_browser',
          lastRefreshError: TRACKING_ERROR.extensionDisconnected,
          nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 15),
        });
        continue;
      }
      // recoverInterruptedTasks 会把上次进程遗留的 running 任务改成 paused；视为中断失败并允许重试。
      if (task.status === 'paused') {
        this.deps.settings.upsert({
          productId: settings.productId,
          lastRefreshStatus: 'failed',
          lastRefreshError: TRACKING_ERROR.taskInterrupted,
          nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 30),
        });
        continue;
      }
      if (!TERMINAL_TASK_STATUSES.has(task.status)) continue;
      if (task.status === 'completed' || task.status === 'partial') {
        const completedAt = task.completedAt ?? now.toISOString();
        this.deps.settings.upsert({
          productId: settings.productId,
          lastRefreshStatus: 'completed',
          lastRefreshAt: completedAt,
          lastRefreshError: null,
          nextRefreshAt: nextCadenceAt(settings.cadence, completedAt) ?? null,
        });
        continue;
      }
      this.deps.settings.upsert({
        productId: settings.productId,
        lastRefreshStatus: 'failed',
        lastRefreshError: TRACKING_ERROR.taskInterrupted,
        nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 30),
      });
    }
  }

  /** Reconciles running tasks and returns watch/pursue product ids whose auto cadence is due. */
  listDueProductIds(now: Date): string[] {
    this.reconcile(now);
    return this.deps.settings.listDue(now.toISOString()).flatMap((settings) => {
      const detail = this.deps.products.get(settings.productId);
      if (detail === undefined) return [];
      const { decision, status } = detail.product;
      if (status === 'archived') return [];
      return decision === 'watch' || decision === 'pursue' ? [settings.productId] : [];
    });
  }

  /** Scheduler path when the browser extension is not connected. */
  markWaitingForBrowser(productId: string, now: Date): void {
    const settings = this.deps.settings.find(productId);
    if (settings === undefined) return;
    this.deps.settings.upsert({
      productId,
      lastRefreshStatus: 'waiting_for_browser',
      lastRefreshError: TRACKING_ERROR.extensionDisconnected,
      nextRefreshAt: settings.cadence === 'manual' ? null : plusMinutes(now, 15),
    });
  }

  private recordFailure(
    productId: string,
    now: Date,
    cadence: TrackingCadence,
    taskId?: string,
  ): TrackingRefreshResult {
    const message = TRACKING_ERROR.startFailed;
    this.deps.settings.upsert({
      productId,
      cadence,
      lastRefreshStatus: 'failed',
      lastRefreshError: message,
      ...(taskId === undefined ? {} : { lastRefreshTaskId: taskId }),
      nextRefreshAt: cadence === 'manual' ? null : plusMinutes(now, 30),
    });
    // 底层异常详情不写入 UI 展示字段，避免中文界面显示英文句子。
    return { status: 'failed', ...(taskId === undefined ? {} : { taskId }), message };
  }

  private requireTracked(productId: string): ProductDetail {
    const detail = this.deps.products.get(productId);
    if (detail === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_NOT_FOUND: product ${productId} does not exist`);
    }
    const decision = detail.product.decision;
    if (decision !== 'watch' && decision !== 'pursue') {
      throw new AppError(
        'INVALID_INPUT',
        `TRACKING_NOT_TRACKED: product ${productId} must be watch or pursue`,
      );
    }
    if (detail.product.status === 'archived') {
      throw new AppError('INVALID_INPUT', `TRACKING_ARCHIVED: product ${productId} is archived`);
    }
    return detail;
  }

  private buildTracked(
    summary: ProductSummary,
    now: Date,
    warnings: Map<string, Set<string>>,
  ): TrackedProduct | undefined {
    if (summary.decision !== 'watch' && summary.decision !== 'pursue') return undefined;
    const settings = this.deps.settings.find(summary.id);
    const cadence = settings?.cadence ?? 'manual';
    const listing = pickPrimaryListing(
      this.deps.listings.listByProduct(summary.id),
      settings?.primaryListingId,
    );
    let latestObservation: TrackingObservation | undefined;
    let delta: TrackingDelta | undefined;
    let observationCount = 0;
    if (listing !== undefined) {
      const ordered = [...this.deps.observations.listByListing(listing.id)].sort((left, right) => {
        const byTime = left.observedAt.localeCompare(right.observedAt);
        return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
      });
      observationCount = ordered.length;
      const latest = ordered.at(-1);
      if (latest !== undefined) {
        latestObservation = {
          observedAt: latest.observedAt,
          ...(latest.price === undefined ? {} : { price: latest.price }),
          ...(latest.currency === undefined ? {} : { currency: latest.currency }),
          ...(latest.rating === undefined ? {} : { rating: latest.rating }),
          ...(latest.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
          ...(latest.stockStatus === undefined ? {} : { stockStatus: latest.stockStatus }),
        };
        const previous = ordered.at(-2);
        if (previous !== undefined)
          delta = this.computeDelta(previous, latest, summary.id, warnings);
      }
    } else {
      addWarning(warnings, summary.id, 'tracking_no_listing');
    }
    return {
      productId: summary.id,
      name: summary.canonicalName,
      decision: summary.decision,
      ...(listing === undefined
        ? {}
        : {
            primaryListing: {
              id: listing.id,
              title: listing.title,
              platformId: listing.platformId,
              url: listing.url,
            },
          }),
      platforms: [...summary.platforms],
      listingCount: summary.listingCount,
      ...(summary.thumbnailUrl === undefined ? {} : { thumbnailUrl: summary.thumbnailUrl }),
      ...(summary.opportunityScore === undefined
        ? {}
        : { opportunityScore: summary.opportunityScore }),
      ...(summary.profitMargin === undefined ? {} : { profitMargin: summary.profitMargin }),
      tracking: {
        cadence,
        ...(listing === undefined ? {} : { primaryListingId: listing.id }),
        ...(settings?.startedAt === undefined ? {} : { startedAt: settings.startedAt }),
        ...(settings?.lastRefreshAt === undefined ? {} : { lastRefreshAt: settings.lastRefreshAt }),
        ...(settings?.nextRefreshAt === undefined ? {} : { nextRefreshAt: settings.nextRefreshAt }),
        ...(settings?.lastRefreshStatus === undefined
          ? {}
          : { lastRefreshStatus: settings.lastRefreshStatus }),
        ...(settings?.lastRefreshError === undefined
          ? {}
          : { lastRefreshError: settings.lastRefreshError }),
        ...(settings?.lastRefreshTaskId === undefined
          ? {}
          : { lastRefreshTaskId: settings.lastRefreshTaskId }),
      },
      ...(latestObservation === undefined ? {} : { latestObservation }),
      observationCount,
      ...(delta === undefined ? {} : { delta }),
      nextActions: this.deriveNextActions(
        summary.id,
        summary.decision,
        summary.profitMargin,
        settings,
      ),
    };
  }

  private deriveNextActions(
    productId: string,
    decision: 'watch' | 'pursue',
    profitMargin: number | undefined,
    settings: TrackingSettingsRecord | undefined,
  ): TrackingNextAction[] {
    const actions: TrackingNextAction[] = [];
    if (this.deps.links.listKeywords(productId).length === 0)
      actions.push({ code: 'add_keywords' });
    if (this.deps.links.listOpportunities(productId).length === 0) {
      actions.push({ code: 'link_opportunity' });
    }
    if (profitMargin === undefined) actions.push({ code: 'calculate_profit' });
    if (this.deps.links.listCompetitors(productId).length === 0) {
      actions.push({ code: 'confirm_competitors' });
    }
    if (settings?.lastRefreshAt === undefined) actions.push({ code: 'refresh_listing' });
    if (actions.length === 0 && decision === 'pursue') {
      actions.push({ code: 'open_entry_strategy' }, { code: 'open_report' });
    }
    return actions;
  }

  private computeDelta(
    previous: {
      price?: number | undefined;
      currency?: string | undefined;
      rating?: number | undefined;
      reviewCount?: number | undefined;
    },
    current: {
      price?: number | undefined;
      currency?: string | undefined;
      rating?: number | undefined;
      reviewCount?: number | undefined;
    },
    productId: string,
    warnings: Map<string, Set<string>>,
  ): TrackingDelta | undefined {
    let delta: TrackingDelta = {};
    if (previous.price !== undefined && current.price !== undefined) {
      const prevCurrency = previous.currency?.trim().toUpperCase();
      const currCurrency = current.currency?.trim().toUpperCase();
      if (
        prevCurrency === undefined ||
        currCurrency === undefined ||
        prevCurrency !== currCurrency
      ) {
        addWarning(warnings, productId, 'tracking_price_currency_mismatch');
      } else {
        const diff = Math.round((current.price - previous.price) * 100) / 100;
        if (diff !== 0) {
          delta = {
            ...delta,
            price: {
              previous: previous.price,
              current: current.price,
              delta: diff,
              currency: currCurrency,
            },
          };
        }
      }
    }
    if (previous.rating !== undefined && current.rating !== undefined) {
      const diff = Math.round((current.rating - previous.rating) * 10) / 10;
      if (diff !== 0) {
        delta = {
          ...delta,
          rating: { previous: previous.rating, current: current.rating, delta: diff },
        };
      }
    }
    if (previous.reviewCount !== undefined && current.reviewCount !== undefined) {
      const diff = current.reviewCount - previous.reviewCount;
      if (diff !== 0) {
        delta = {
          ...delta,
          reviewCount: {
            previous: previous.reviewCount,
            current: current.reviewCount,
            delta: diff,
          },
        };
      }
    }
    return Object.keys(delta).length === 0 ? undefined : delta;
  }
}
