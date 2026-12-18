import { DESKTOP_LAUNCH_URL, parseMarketplaceListing } from '@openscout/contracts';
import { canonicalizeUrl, isAppError, type AppErrorCode } from '@openscout/shared';
import { browser, type Browser } from 'wxt/browser';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';

import type { PageType, SearchPagination } from '@openscout/contracts';
import { adapterRegistry } from '../src/runtime/page/registry.ts';
import { CheckpointCache } from '../src/runtime/page/checkpoint-cache.ts';
import {
  COLLECT_MESSAGE_TYPE,
  parseCollectRequest,
  type CollectRequest,
} from '../src/messaging/collect-request.ts';
import { ScrollCollector } from '../src/runtime/page/scroll-collector.ts';
import { runAmazonPlatformCollect } from '../src/runtime/page/platform-task.ts';
import {
  readPageCurrencyHints,
  validateMarketConsistency,
} from '../src/runtime/page/market-consistency.ts';
import { TASK_DRIVERS } from '../src/platforms/registry.ts';
import { resolveSearchPaginationAction } from '../src/runtime/page/search-pagination.ts';
import {
  appErrorFromExtractionFailure,
  runExtraction,
  type ExtractionFailure,
  type ExtractionOutcome,
  type ExtractionSuccess,
} from '../src/runtime/page/extraction-runtime.ts';
import { evaluateCollectGate } from '../src/runtime/page/collect-gate.ts';
import { NavigationWatcher } from '../src/runtime/page/navigation.ts';
import {
  isPlatformProbeMessage,
  probeCurrentPage,
  type PlatformProbeResponse,
} from '../src/runtime/page/page-probe.ts';
import {
  actionForPageType,
  detectPage,
  waitForDocumentReady,
  type PageDetection,
} from '../src/runtime/page/page-detector.ts';
import { PageObserver } from '../src/runtime/page/page-observer.ts';
import {
  SessionCaptureController,
  type SessionCaptureState,
} from '../src/host/session/session-capture.ts';
import { INTERNAL_MESSAGE_TYPE, sendInternalRequest } from '../messaging/internal';
import {
  QUICK_TARGET_MESSAGE,
  QUICK_TOAST_MESSAGE,
  readQuickExtractMessage,
} from '../quick-add/messages';
import { buildFallbackQuickRecord } from '../quick-add/fallback';
import { selectCardRecord } from '../quick-add/payload';
import { planQuickToast, type QuickToastSnapshot } from '../quick-add/toast';
import { describeResponseError } from '../src/errors';
import { sendRuntimeMessageQuietly } from '../src/extension-context';
import { initActiveLocale, t } from '../src/i18n';
import { applyStoredTheme } from '../src/theme';
import { PLATFORM_MATCHES } from '../src/platforms/platform-manifest.ts';
import {
  buildPlatformStatusReport,
  installPlatformStatusReporting,
  isPlatformStatusCheckMessage,
  type PlatformStatusReportMessage,
} from '../src/platforms/reporting.ts';
import { recordIdentity } from '../src/runtime/task/page-runtime.ts';
import {
  CONTENT_PING_MESSAGE,
  type ContentPingResponse,
} from '../src/host/execution/tab-manager.ts';
import {
  mountOverlay,
  type OverlayController,
  type OverlayState,
  type OverlayStatus,
} from '../ui/content-overlay';
import { OVERLAY_MESSAGE_TYPE, readOverlayEnvelope } from '../ui/overlay-events';

import '../ui/overlay.css';

export { OVERLAY_MESSAGE_TYPE };

export { COLLECT_MESSAGE_TYPE };

interface CachedContextTarget {
  url: string;
  capturedAt: number;
  /** Anchor text at right-click time, used by the URL fallback. */
  title?: string | undefined;
  imageUrl?: string | undefined;
}

interface QuickTargetResponse {
  target: CachedContextTarget | null;
}

type QuickExtractResponse = Omit<ExtractionSuccess, 'adapter'> | ExtractionFailure;

type ContentMessageResponse =
  | ContentPingResponse
  | ExtractionOutcome
  | QuickTargetResponse
  | QuickExtractResponse
  | PlatformProbeResponse
  | { ok: boolean }
  | undefined;

let contextTarget: CachedContextTarget | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function sendPlatformStatusReport(report: PlatformStatusReportMessage): void {
  // A closed worker/no receiver must never disturb collection. Chrome also
  // throws synchronously when the extension was reloaded while this page
  // stayed open, so the plain `.catch()` form was not enough.
  sendRuntimeMessageQuietly(report);
}

/** Manual popup check: report even if the tab is momentarily hidden. */
function reportPlatformStatusNow(): void {
  const report = buildPlatformStatusReport(document, window.location.href, 'marketplace');
  if (report !== undefined) {
    sendPlatformStatusReport(report);
  }
}

function captureContextTarget(event: MouseEvent): void {
  const element = event.target instanceof Element ? event.target : null;
  const anchor = element?.closest<HTMLAnchorElement>(
    'a[href*="/listing/"], a[href*="goods_id="], a[href*="goodsId="], a[href*="product_id="], a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/gp/aw/d/"]',
  );
  const parsed =
    anchor === null || anchor === undefined ? undefined : parseMarketplaceListing(anchor.href);

  let imageUrl: string | undefined;
  const image =
    element?.closest<HTMLImageElement>('img') ?? anchor?.querySelector<HTMLImageElement>('img');
  const rawImage = image?.currentSrc || image?.src;
  if (rawImage !== undefined && rawImage.length > 0) {
    try {
      const url = new URL(rawImage);
      if (url.protocol === 'https:') {
        imageUrl = url.toString();
      }
    } catch {
      imageUrl = undefined;
    }
  }
  const rawTitle =
    anchor?.getAttribute('aria-label') ??
    anchor?.getAttribute('title') ??
    anchor?.textContent ??
    image?.getAttribute('alt');
  const title = rawTitle?.replace(/\s+/gu, ' ').trim().slice(0, 500);

  // Every context menu overwrites the cache, including one opened on empty
  // space: a stale target must never be offered for the wrong element.
  contextTarget =
    parsed === undefined
      ? null
      : {
          url: parsed.canonicalUrl,
          capturedAt: Date.now(),
          ...(title === undefined || title.length === 0 ? {} : { title }),
          ...(imageUrl === undefined ? {} : { imageUrl }),
        };
}

/** Finds the card anchor for a target when the context cache is missing. */
function findAnchorByListing(
  document: Document,
  externalId: string,
): HTMLAnchorElement | undefined {
  const anchors = document.querySelectorAll<HTMLAnchorElement>(
    'a[href*="/listing/"], a[href*="goods_id="], a[href*="goodsId="], a[href*="product_id="], a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/gp/aw/d/"]',
  );
  for (const anchor of anchors) {
    if (parseMarketplaceListing(anchor.href)?.externalId === externalId) {
      return anchor;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function between(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function extractionFailure(
  errorCode: AppErrorCode,
  message: string,
  retryable: boolean,
  pageUrl: string,
  reason?: string,
): ExtractionFailure {
  return {
    ok: false,
    errorCode,
    message,
    retryable,
    ...(reason === undefined ? {} : { reason }),
    pageUrl,
    result: {
      data: [],
      records: [],
      warnings: [],
      sourceUrl: pageUrl,
      extractedAt: new Date().toISOString(),
      completeness: 0,
    },
  };
}

/** Reads the serializable adapter sub-reason from an AppError-like value. */
function failureReason(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const context = (error as Record<string, unknown>)['context'];
  if (typeof context !== 'object' || context === null) {
    return undefined;
  }
  const reason = (context as Record<string, unknown>)['reason'];
  return typeof reason === 'string' ? reason : undefined;
}

function failureFromError(error: unknown, pageUrl: string): ExtractionFailure {
  const reason = failureReason(error);
  if (isAppError(error)) {
    return extractionFailure(error.code, error.message, error.retryable, pageUrl, reason);
  }
  const rawCode =
    typeof error === 'object' && error !== null
      ? (error as Record<string, unknown>)['code']
      : undefined;
  const code: AppErrorCode =
    typeof rawCode === 'string' ? (rawCode as AppErrorCode) : 'EXTRACTION_FAILED';
  return extractionFailure(
    code,
    error instanceof Error ? error.message : String(error),
    true,
    pageUrl,
    reason,
  );
}

/**
 * Applies the request's `maxItems` cap to a single response. The background
 * also enforces the task cap across pages; this keeps a direct `pi.collect`
 * request honest as well.
 */
function limitOutcome(outcome: ExtractionOutcome, maxItems: number | undefined): ExtractionOutcome {
  if (!outcome.ok || maxItems === undefined || outcome.result.data.length <= maxItems) {
    return outcome;
  }
  return {
    ...outcome,
    result: {
      ...outcome.result,
      data: outcome.result.data.slice(0, maxItems),
      warnings: [
        ...outcome.result.warnings,
        'truncated to ' + String(maxItems) + ' records by maxItems',
      ],
    },
  };
}

interface ScrollCapture {
  taskId: string;
  snapshot: ExtractionSuccess;
  collector: ScrollCollector<unknown>;
  /** Responses keyed by the checkpoint that produced them (replay-safe). */
  batches: CheckpointCache<ExtractionSuccess>;
  /** The only checkpoint that may advance the collector next. */
  nextCheckpoint: string;
  /** Number of records already returned to the background. */
  emitted: number;
  maxItems: number | undefined;
  controller: AbortController;
}

export default defineContentScript({
  matches: [...PLATFORM_MATCHES],
  cssInjectionMode: 'ui',
  async main(ctx) {
    let overlay: OverlayController | undefined;
    let activeTaskId: string | undefined;
    let activeController: AbortController | null = null;
    let detection: PageDetection | undefined;
    let unsupportedUrl: string | undefined;
    let status: OverlayStatus = 'idle';
    let overlaySnapshot: QuickToastSnapshot = {
      status: 'idle',
      collectedCount: 0,
      warningCount: 0,
    };

    const setOverlay = (patch: Partial<OverlayState>): void => {
      if (patch.status !== undefined) {
        status = patch.status;
      }
      // Mirror the fields a quick toast must restore. `in` checks keep an
      // explicit `undefined` meaningful so a patch can clear stale values.
      overlaySnapshot = {
        status: patch.status ?? overlaySnapshot.status,
        message: 'message' in patch ? patch.message : overlaySnapshot.message,
        progress: 'progress' in patch ? patch.progress : overlaySnapshot.progress,
        collectedCount: patch.collectedCount ?? overlaySnapshot.collectedCount,
        warningCount: patch.warningCount ?? overlaySnapshot.warningCount,
        errorCode: 'errorCode' in patch ? patch.errorCode : overlaySnapshot.errorCode,
      };
      overlay?.update(patch);
    };

    let scrollCapture: ScrollCapture | null = null;
    const clearScrollCapture = (): void => {
      scrollCapture = null;
    };

    let sessionCapture: SessionCaptureController | null = null;

    /** Search-results containers per platform; observation never leaves them. */
    const SEARCH_RESULT_CONTAINER_SELECTORS: Record<string, string> = {
      etsy: '[data-search-results]',
      temu: '[data-testid="search-results"], main',
      amazon: '[data-component-type="s-search-results"]',
    };

    function currentDetection(): PageDetection | undefined {
      return detection ?? detectPage(adapterRegistry, window.location.href, document);
    }

    function applySessionState(state: SessionCaptureState): void {
      if (state.errorCode === 'SESSION_UNSUPPORTED_PAGE') {
        setOverlay({
          status: 'error',
          errorCode: state.errorCode,
          captureActive: false,
          sessionCount: state.count,
          collectedCount: state.count,
          message: t('overlay.sessionUnsupported'),
        });
        return;
      }

      if (state.errorCode === 'SESSION_START_FAILED') {
        // Keep the page idle so the start control stays available for a retry.
        setOverlay({
          status: 'idle',
          errorCode: state.errorCode,
          captureActive: false,
          sessionCount: state.count,
          collectedCount: state.count,
          message: state.message ?? t('overlay.sessionStartFailed'),
        });
        return;
      }

      if (state.active) {
        setOverlay({
          status: 'idle',
          captureActive: true,
          sessionCount: state.count,
          collectedCount: state.count,
          errorCode: undefined,
          message: state.message ?? t('overlay.sessionCapturing'),
        });
        return;
      }

      if (state.errorCode !== undefined) {
        setOverlay({
          status: 'error',
          errorCode: state.errorCode,
          captureActive: false,
          sessionCount: state.count,
          collectedCount: state.count,
          message:
            state.errorCode === 'AUTH_STATE_CHANGED'
              ? t('overlay.sessionAuthChanged')
              : (state.message ?? t('overlay.sessionFailed')),
        });
        return;
      }

      setOverlay({
        status: 'idle',
        captureActive: false,
        sessionCount: state.count,
        collectedCount: state.count,
        errorCode: undefined,
        message: t('overlay.sessionStopped', { count: state.count }),
      });
    }

    function ensureSessionCapture(): SessionCaptureController {
      if (sessionCapture !== null) {
        return sessionCapture;
      }
      sessionCapture = new SessionCaptureController({
        document,
        send: (request) => sendInternalRequest(request),
        extract: async () => {
          const current = currentDetection();
          const outcome = await runExtraction({
            registry: adapterRegistry,
            document,
            url: window.location.href,
            ...(current === undefined ? {} : { detection: current }),
            action: 'search',
          });
          if (!outcome.ok) {
            throw appErrorFromExtractionFailure(outcome);
          }
          return outcome.result;
        },
        detect: () => {
          // Always re-detect: a same-document login/logout must be observed at
          // append time, not read from the cached navigation snapshot.
          const current = detectPage(adapterRegistry, window.location.href, document);
          if (current === undefined) {
            return undefined;
          }
          return {
            platform: current.page.platform,
            pageType: current.page.pageType,
            ...(current.page.authState === undefined ? {} : { authState: current.page.authState }),
          };
        },
        resolveTarget: () => {
          const platform = currentDetection()?.page.platform;
          const selector =
            platform === undefined ? undefined : SEARCH_RESULT_CONTAINER_SELECTORS[platform];
          if (selector === undefined) {
            return null;
          }
          // Only the known search-results container is observed; the collector
          // retries until it renders instead of falling back to the body.
          return document.querySelector(selector);
        },
        onState: (state) => {
          applySessionState(state);
        },
      });
      return sessionCapture;
    }

    async function startSessionCapture(): Promise<void> {
      if (activeController !== null || status === 'collecting' || status === 'paused') {
        setOverlay({ message: t('overlay.sessionBusy') });
        return;
      }
      // Re-classify before starting so a stale detection cannot start a
      // session on a page the adapter no longer recognizes as a search page.
      detection = detectPage(adapterRegistry, window.location.href, document);
      const controller = ensureSessionCapture();
      await controller.start();
    }

    async function stopSessionCapture(errorCode?: string): Promise<void> {
      if (sessionCapture === null) {
        return;
      }
      await sessionCapture.stop(errorCode);
    }

    /**
     * One randomized scroll step. Only distance and wait time vary: the
     * content script never synthesizes mouse movement, hovers or clicks.
     * Background tabs are already throttled, so halve their tempo again.
     */
    const scrollOneStep = async (pagination: SearchPagination): Promise<void> => {
      const ratio = between(0.55, 0.85);
      const target = pagination.scrollTarget ?? null;
      if (target === null) {
        window.scrollBy(0, Math.max(320, Math.floor(window.innerHeight * ratio)));
      } else {
        target.scrollTop += Math.max(320, Math.floor(target.clientHeight * ratio));
      }

      const base = between(600, 1_400);
      const delay = document.visibilityState === 'hidden' ? base * 2 : base;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    };

    const startScrollCapture = (
      outcome: ExtractionSuccess,
      request: CollectRequest,
      pagination: SearchPagination,
      controller: AbortController,
      current: PageDetection | undefined,
    ): ExtractionSuccess => {
      const collector = new ScrollCollector<unknown>(
        {
          extract: async () => {
            const next = await runExtraction({
              registry: adapterRegistry,
              document,
              url: request.url ?? window.location.href,
              ...(current === undefined ? {} : { detection: current }),
              action: 'search',
              signal: controller.signal,
            });
            if (!next.ok) {
              throw appErrorFromExtractionFailure(next);
            }
            return next.result;
          },
          scroll: () => scrollOneStep(pagination),
          keyOf: (record) => recordIdentity(record),
          ...(pagination.maxSteps === undefined ? {} : { maxSteps: pagination.maxSteps }),
          ...(request.maxItems === undefined ? {} : { maxItems: request.maxItems }),
          signal: controller.signal,
        },
        outcome.result.data,
      );

      const {
        nextCursor: _cursor,
        nextUrl: _nextUrl,
        done: _done,
        ...snapshotResult
      } = outcome.result;
      const snapshot: ExtractionSuccess = {
        ...outcome,
        result: {
          ...snapshotResult,
          nextCursor: 'scroll:1',
        },
      };
      scrollCapture = {
        taskId: request.taskId ?? '',
        snapshot,
        collector,
        batches: new CheckpointCache<ExtractionSuccess>(8),
        nextCheckpoint: 'scroll:1',
        emitted: outcome.result.data.length,
        maxItems: request.maxItems,
        controller,
      };
      return snapshot;
    };

    const continueScroll = async (
      request: CollectRequest,
      capture: ScrollCapture,
    ): Promise<ExtractionOutcome> => {
      activeTaskId = request.taskId;
      activeController = capture.controller;
      setOverlay({
        status: 'collecting',
        platform: capture.snapshot.page.platform,
        pageType: capture.snapshot.page.pageType,
        action: 'search',
        collectedCount: capture.emitted,
        warningCount: capture.snapshot.result.warnings.length,
        progress: undefined,
        errorCode: undefined,
        message: t('overlay.collectingPage'),
      });

      const checkpoint = request.checkpoint ?? '';
      try {
        // A replayed checkpoint must return the exact batch the background
        // already saw, not advance the collector.
        const cached = capture.batches.get(checkpoint);
        if (cached !== undefined) {
          setOverlay({
            status: 'completed',
            collectedCount: cached.result.data.length,
            warningCount: cached.result.warnings.length,
            progress: 1,
            message: t('overlay.completedWithTime', { ms: 0 }),
          });
          return cached;
        }

        if (checkpoint !== capture.nextCheckpoint) {
          // A skipped/unknown checkpoint cannot be served safely. Reset and
          // re-snapshot instead; the dispatcher dedupes replayed cards by
          // platform + externalId across the whole task.
          clearScrollCapture();
          const { checkpoint: _ignored, ...restart } = request;
          return collect(restart);
        }

        const batch = await capture.collector.next();
        const remaining =
          capture.maxItems === undefined
            ? batch.records.length
            : Math.max(0, capture.maxItems - capture.emitted);
        const records = batch.records.slice(0, remaining);
        capture.emitted += records.length;
        const maxReached = capture.maxItems !== undefined && capture.emitted >= capture.maxItems;
        const done = batch.done || records.length < batch.records.length || maxReached;
        const warnings = done
          ? [...capture.snapshot.result.warnings, 'scroll capture finished']
          : capture.snapshot.result.warnings;
        const {
          nextCursor: _cursor,
          nextUrl: _nextUrl,
          done: _done,
          ...snapshotResult
        } = capture.snapshot.result;

        const outcome: ExtractionSuccess = {
          ...capture.snapshot,
          durationMs: 0,
          result: {
            ...snapshotResult,
            data: records,
            warnings,
            ...(done
              ? { done: true }
              : batch.nextCursor === undefined
                ? {}
                : { nextCursor: batch.nextCursor }),
          },
        };

        // Cache even a final batch: a lost reply is replayed with the same
        // checkpoint and must return byte-for-byte the same outcome. The
        // capture is discarded on navigation, a new collect or pause/cancel.
        capture.batches.set(checkpoint, outcome);
        capture.nextCheckpoint = done ? '' : (batch.nextCursor ?? capture.nextCheckpoint);

        setOverlay({
          status: 'completed',
          collectedCount: records.length,
          warningCount: warnings.length,
          progress: 1,
          message: t('overlay.completedWithTime', { ms: 0 }),
        });
        return outcome;
      } catch (error) {
        clearScrollCapture();
        const failure = failureFromError(error, window.location.href);
        setOverlay({
          status: 'error',
          errorCode: failure.errorCode,
          message: failure.message,
        });
        return failure;
      } finally {
        if (activeController === capture.controller) {
          activeController = null;
        }
      }
    };

    const applySearchPagination = (
      outcome: ExtractionSuccess,
      pagination: SearchPagination,
      request: CollectRequest,
      controller: AbortController,
      current: PageDetection | undefined,
    ): ExtractionSuccess => {
      const action = resolveSearchPaginationAction({
        pagination,
        done: outcome.result.done === true,
        maxItemsReached:
          request.maxItems !== undefined && outcome.result.data.length >= request.maxItems,
        liveUrl: window.location.href,
      });

      if (action === 'next' && pagination.nextUrl !== undefined) {
        const { nextCursor: _cursor, done: _done, ...rest } = outcome.result;
        return {
          ...outcome,
          result: {
            ...rest,
            nextUrl: pagination.nextUrl,
          },
        };
      }

      if (action === 'scroll') {
        return startScrollCapture(outcome, request, pagination, controller, current);
      }

      const { nextCursor: _cursor, nextUrl: _nextUrl, ...rest } = outcome.result;
      return {
        ...outcome,
        result: { ...rest, done: true },
      };
    };

    const ui = await createShadowRootUi<OverlayController>(ctx, {
      name: 'openscout-overlay',
      position: 'overlay',
      anchor: 'body',
      zIndex: 2147483647,
      onMount: (container) =>
        mountOverlay(container, {
          onPause: () => {
            void runTaskAction('task.pause');
          },
          onResume: () => {
            void runTaskAction('task.resume');
          },
          onCancel: () => {
            void runTaskAction('task.cancel');
          },
          onOpenDesktop: () => {
            void openDesktop();
          },
          onViewResults: () => {
            void openDesktop();
          },
          onStartCapture: () => {
            void startSessionCapture();
          },
          onStopCapture: () => {
            void stopSessionCapture();
          },
        }),
    });
    if (!ctx.isValid) {
      ui.remove();
      return;
    }
    ui.mount();

    overlay = ui.mounted;
    setOverlay({ message: t('overlay.idle') });
    const disposeTheme = await applyStoredTheme(ui.uiContainer);
    const disposeLocale = await initActiveLocale();
    // Login state is page-rendered, not a credential: report it on load and
    // whenever this tab becomes visible again (no polling timer).
    const disposePlatformStatus = installPlatformStatusReporting({
      document,
      pageUrl: () => window.location.href,
      kind: 'marketplace',
      send: sendPlatformStatusReport,
    });

    function refreshPageState(url: string, force = false): void {
      // A late document-ready or observer callback must not reset an overlay
      // that is mid-collection; SPA navigation passes `force`.
      if (!force && (activeController !== null || status !== 'idle')) {
        return;
      }

      // Unsupported pages inside a matched host are re-detected only when the
      // URL changes; the 250ms mutation observer must not re-run DOM heuristics
      // for the lifetime of an unsupported tab.
      const key = canonicalizeUrl(url);
      if (!force && unsupportedUrl !== undefined && key === unsupportedUrl) {
        return;
      }

      const next = detectPage(adapterRegistry, url, document);
      detection = next;
      unsupportedUrl = next === undefined ? key : undefined;

      if (next === undefined) {
        setOverlay({
          status: 'idle',
          platform: undefined,
          pageType: undefined,
          action: undefined,
          progress: undefined,
          collectedCount: 0,
          warningCount: 0,
          errorCode: undefined,
          message: t('overlay.idle'),
        });
        return;
      }

      setOverlay({
        status: 'idle',
        platform: next.page.platform,
        pageType: next.page.pageType,
        action: actionForPageType(next.page.pageType),
        progress: undefined,
        collectedCount: 0,
        warningCount: 0,
        errorCode: undefined,
        message: t('overlay.idleWithContext', {
          platform: next.page.platform,
          pageType: next.page.pageType,
        }),
      });
    }

    async function runTaskAction(
      action: 'task.pause' | 'task.resume' | 'task.cancel',
    ): Promise<void> {
      const taskId = activeTaskId;
      if (taskId !== undefined) {
        const response = await sendInternalRequest({
          type: INTERNAL_MESSAGE_TYPE,
          action,
          taskId,
        });
        if (!response.ok) {
          setOverlay({
            status: 'error',
            errorCode: 'INTERNAL_ERROR',
            message: describeResponseError(response) ?? response.error,
          });
          return;
        }
      }

      if (action === 'task.pause') {
        activeController?.abort();
        activeController = null;
        // The aborted controller cannot drive another scroll step; resume
        // re-snapshots and the background de-duplicates replayed cards.
        clearScrollCapture();
        setOverlay({ status: 'paused', message: t('overlay.pausedWaiting') });
        return;
      }

      if (action === 'task.cancel') {
        activeController?.abort();
        activeController = null;
        clearScrollCapture();
        activeTaskId = undefined;
        setOverlay({ status: 'idle', progress: undefined, message: t('overlay.taskCancelled') });
        return;
      }

      setOverlay({ message: t('overlay.resumeRequested') });
    }

    async function openDesktop(): Promise<void> {
      const focus = await sendInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'desktop.open',
      });
      if (focus.ok) {
        setOverlay({ message: t('overlay.switchedToDesktop') });
        return;
      }
      const blocking = focus.code;
      if (
        blocking === 'DESKTOP_PAIRING' ||
        blocking === 'DESKTOP_CONNECTING' ||
        blocking === 'DESKTOP_UNAUTHORIZED' ||
        blocking === 'DESKTOP_DISCONNECTED' ||
        blocking === 'DESKTOP_NOT_READY'
      ) {
        setOverlay({ message: describeResponseError(focus) ?? focus.error });
        return;
      }

      // Offline: hand the custom scheme to the OS from this click, then let the
      // background wait for the channel and focus the launched window.
      setOverlay({ message: t('guidance.starting') });
      window.open(DESKTOP_LAUNCH_URL, '_blank');
      const launched = await sendInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'desktop.launch',
      });
      setOverlay({
        message: launched.ok
          ? launched.state.connection === 'pairing'
            ? t('guidance.reconnect.pairing')
            : t('guidance.launched')
          : (describeResponseError(launched) ?? launched.error),
      });
    }

    async function collect(request: CollectRequest): Promise<ExtractionOutcome> {
      // A background task owns the document; a user-assisted session must end
      // first so the two collection scopes never mix in the overlay or storage.
      await stopSessionCapture();
      // Classify the live document, not the requested URL: the background may
      // have started a navigation whose document has not committed yet.
      const liveUrl = window.location.href;
      const current = detectPage(adapterRegistry, liveUrl, document);
      detection = current;
      unsupportedUrl = current === undefined ? canonicalizeUrl(liveUrl) : undefined;

      // Block classification must precede the expected-login gate: a
      // captcha/403 page has no meaningful auth state, and reporting
      // AUTH_STATE_MISMATCH would hide CAPTCHA/FORBIDDEN from pacing.
      const gate = evaluateCollectGate({
        expectedAuthState: request.expectedAuthState,
        detection: current,
        document,
      });
      if (gate.kind === 'blocked') {
        activeTaskId = request.taskId;
        activeController?.abort();
        activeController = null;
        clearScrollCapture();
        setOverlay({
          status: 'error',
          errorCode: gate.block.code,
          message: gate.block.message,
        });
        return extractionFailure(
          gate.block.code,
          gate.block.message,
          false,
          liveUrl,
          gate.block.reason,
        );
      }
      if (gate.kind === 'auth_mismatch') {
        activeTaskId = request.taskId;
        activeController?.abort();
        activeController = null;
        clearScrollCapture();
        setOverlay({
          status: 'error',
          errorCode: 'AUTH_STATE_MISMATCH',
          message: gate.message,
        });
        return extractionFailure('AUTH_STATE_MISMATCH', gate.message, false, liveUrl);
      }

      // Continue an in-progress scroll capture: the same document already
      // holds the seed records, so this returns exactly one new batch.
      if (
        request.checkpoint?.startsWith('scroll:') &&
        scrollCapture !== null &&
        scrollCapture.taskId === (request.taskId ?? '')
      ) {
        return continueScroll(request, scrollCapture);
      }

      // Any non-scroll message starts a new snapshot; an old capture must not
      // leak records into the new task or document.
      clearScrollCapture();

      // A later collect must never inherit the previous task's id.
      activeTaskId = request.taskId;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      setOverlay({
        status: 'collecting',
        platform: current?.page.platform,
        pageType: current?.page.pageType,
        action:
          request.action ??
          (current === undefined ? undefined : actionForPageType(current.page.pageType)),
        collectedCount: 0,
        warningCount: 0,
        progress: undefined,
        errorCode: undefined,
        message: t('overlay.collectingPage'),
      });

      const extracted =
        request.platform !== undefined && current !== undefined
          ? await runAmazonPlatformCollect({
              getDriver: (platform) => TASK_DRIVERS.get(platform as never) as never,
              request,
              detection: current,
              document,
              adapter: current.adapter,
              liveUrl,
            })
          : await runExtraction({
              registry: adapterRegistry,
              document,
              url: request.url ?? liveUrl,
              ...(current === undefined ? {} : { detection: current }),
              ...(request.action === undefined ? {} : { action: request.action }),
              signal: controller.signal,
            });
      let outcome = limitOutcome(extracted, request.maxItems);

      if (outcome.ok) {
        const marketCheck = validateMarketConsistency({
          records: outcome.result.data,
          action: outcome.action,
          marketId: request.marketId,
          expectedCurrency: request.expectedCurrency,
          pageCurrencies: readPageCurrencyHints(document),
        });
        if (!marketCheck.ok) {
          if (activeController === controller) {
            activeController = null;
          }
          setOverlay({
            status: 'error',
            errorCode: marketCheck.code,
            message: marketCheck.message,
          });
          return extractionFailure(
            marketCheck.code,
            marketCheck.message,
            false,
            outcome.pageUrl ?? liveUrl,
          );
        }
      }

      // Search pagination is adapter-declared. Etsy follows the next-page
      // link; Temu hands the same document to ScrollCollector.
      if (outcome.ok && outcome.action === 'search') {
        const pagination = outcome.adapter.searchPagination?.(document) ?? {
          mode: 'none' as const,
        };
        outcome = applySearchPagination(outcome, pagination, request, controller, current);
      }

      // A scroll capture owns the controller so a pause can abort its next
      // step; a finished single response releases it immediately.
      if (activeController === controller && scrollCapture === null) {
        activeController = null;
      }

      if (outcome.ok) {
        setOverlay({
          status: 'completed',
          collectedCount: outcome.result.data.length,
          warningCount: outcome.result.warnings.length,
          progress: 1,
          message: t('overlay.completedWithTime', { ms: outcome.durationMs }),
        });
      } else if (outcome.errorCode !== 'TASK_CANCELLED') {
        setOverlay({
          status: 'error',
          errorCode: outcome.errorCode,
          message: outcome.message,
        });
      }

      return outcome;
    }

    const listener = async (
      message: unknown,
      sender: Browser.runtime.MessageSender,
    ): Promise<ContentMessageResponse> => {
      if (!isRecord(message)) {
        return undefined;
      }

      if (message['type'] === CONTENT_PING_MESSAGE) {
        return { ready: true, url: window.location.href };
      }

      if (isPlatformProbeMessage(message)) {
        if (sender.id !== browser.runtime.id) return undefined;
        // Read-only probe for the popup's dev action. It never persists and
        // never touches the active collection controller or overlay.
        return probeCurrentPage({
          registry: adapterRegistry,
          document,
          url: window.location.href,
        });
      }

      if (isPlatformStatusCheckMessage(message)) {
        if (sender.id !== browser.runtime.id) return undefined;
        reportPlatformStatusNow();
        return { ok: true };
      }

      const overlayUpdate = readOverlayEnvelope(message);
      if (overlayUpdate !== undefined) {
        if (overlayUpdate.taskId !== undefined) {
          activeTaskId = overlayUpdate.taskId;
        }
        if (Object.keys(overlayUpdate.patch).length > 0) {
          setOverlay(overlayUpdate.patch);
        }
        return undefined;
      }

      if (message['type'] === QUICK_TARGET_MESSAGE) {
        if (sender.id !== browser.runtime.id) return undefined;
        const fresh =
          contextTarget !== null && Date.now() - contextTarget.capturedAt <= 60_000
            ? contextTarget
            : null;
        return { target: fresh };
      }

      const quickExtract = readQuickExtractMessage(message);
      if (quickExtract !== undefined) {
        if (sender.id !== browser.runtime.id) return undefined;
        // Quick add is independent of the task engine: it must never touch
        // `activeController`/`activeTaskId` or call `collect()`.
        const target = parseMarketplaceListing(quickExtract.targetUrl);
        if (target === undefined) {
          return {
            ok: false,
            errorCode: 'EXTRACTION_FAILED',
            message: '未识别到商品，请在商品卡片或详情页右键',
            retryable: false,
            pageUrl: window.location.href,
            result: {
              data: [],
              records: [],
              warnings: [],
              sourceUrl: window.location.href,
              extractedAt: new Date().toISOString(),
              completeness: 0,
            },
          };
        }

        const action = quickExtract.targetKind === 'card' ? 'search' : 'listing_detail';
        const current = detectPage(adapterRegistry, window.location.href, document);
        const extracted =
          current === undefined
            ? undefined
            : await runExtraction({
                registry: adapterRegistry,
                document,
                url: window.location.href,
                detection: current,
                action,
              });

        let records: unknown[] = [];
        if (extracted !== undefined && extracted.ok) {
          records = extracted.result.data;
          if (quickExtract.targetKind === 'card') {
            const selected = selectCardRecord(extracted.result.data, target.externalId);
            records = selected === undefined ? [] : [selected];
          }
        }

        if (extracted !== undefined && extracted.ok && records.length === 1) {
          return {
            ok: true,
            page: extracted.page,
            action,
            pageUrl: extracted.pageUrl,
            durationMs: extracted.durationMs,
            result: { ...extracted.result, data: records },
          };
        }

        // Unknown page type or unreadable markup must not discard a product
        // whose identity is already in the URL. Rebuild the minimum record
        // from the URL, the right-clicked card and page metadata.
        const cached =
          contextTarget !== null &&
          Date.now() - contextTarget.capturedAt <= 60_000 &&
          parseMarketplaceListing(contextTarget.url)?.externalId === target.externalId
            ? contextTarget
            : undefined;
        const anchor =
          cached === undefined ? findAnchorByListing(document, target.externalId) : undefined;
        const anchorImage = anchor?.querySelector<HTMLImageElement>('img');
        const anchorTitle =
          anchor?.getAttribute('aria-label') ??
          anchor?.getAttribute('title') ??
          anchor?.textContent ??
          anchorImage?.getAttribute('alt');
        const anchorImageUrl = anchorImage?.currentSrc || anchorImage?.src;
        const heading = document.querySelector('h1')?.textContent;
        const ogTitle = document.querySelector<HTMLMetaElement>(
          'meta[property="og:title"]',
        )?.content;
        const ogImage = document.querySelector<HTMLMetaElement>(
          'meta[property="og:image"]',
        )?.content;

        // A card page's <title>/<h1> describe the grid, not the product, so
        // cards only trust the right-clicked card itself. Detail pages may use
        // page metadata and finally the document title.
        const candidates =
          quickExtract.targetKind === 'card'
            ? [
                { title: cached?.title, imageUrl: cached?.imageUrl },
                { title: anchorTitle ?? undefined, imageUrl: anchorImageUrl },
              ]
            : [
                { title: cached?.title, imageUrl: cached?.imageUrl },
                { title: ogTitle ?? undefined, imageUrl: ogImage ?? undefined },
                { title: heading ?? undefined, imageUrl: undefined },
                { title: document.title, imageUrl: undefined },
              ];
        const { record, warning } = buildFallbackQuickRecord({
          platform: target.platform,
          externalId: target.externalId,
          url: target.canonicalUrl,
          candidates,
        });

        const fallbackPageType: PageType =
          quickExtract.targetKind === 'card' ? 'search' : 'listing';
        const page =
          extracted !== undefined && extracted.ok
            ? extracted.page
            : {
                platform: target.platform,
                url: canonicalizeUrl(window.location.href),
                pageType: fallbackPageType,
                detectedAt: new Date().toISOString(),
              };

        return {
          ok: true,
          page,
          action,
          pageUrl: window.location.href,
          durationMs: 0,
          result: {
            data: [record],
            sourceUrl: window.location.href,
            extractedAt: new Date().toISOString(),
            completeness: 0.25,
            warnings: [warning],
          },
        };
      }

      if (message['type'] === QUICK_TOAST_MESSAGE) {
        if (sender.id !== browser.runtime.id) return undefined;
        const plan = planQuickToast({
          text: typeof message['message'] === 'string' ? message['message'] : '',
          collectionActive: activeController !== null,
          snapshot: overlaySnapshot,
          tone: message['tone'] === 'error' ? 'error' : 'success',
        });
        if (!plan.show) {
          console.debug(`[product-scout] quick toast skipped: ${plan.reason}`);
          return undefined;
        }

        const { restore } = plan;
        setOverlay(plan.patch);
        if (toastTimer !== null) clearTimeout(toastTimer);
        const dismissMs = plan.patch.status === 'error' ? 8_000 : 2_500;
        toastTimer = setTimeout(() => {
          toastTimer = null;
          // A collection started during the toast keeps ownership of the overlay.
          if (activeController === null) {
            setOverlay(restore);
          }
        }, dismissMs);
        return undefined;
      }

      const request = parseCollectRequest(message);
      if (request !== undefined) {
        return collect(request);
      }

      return undefined;
    };

    browser.runtime.onMessage.addListener(listener);
    document.addEventListener('contextmenu', captureContextTarget, true);

    const watcher = new NavigationWatcher();
    watcher.onChange((url) => {
      // Leaving the search page always ends the manual session; it never
      // follows the user to another page or tab.
      void stopSessionCapture();
      if (activeController !== null) {
        activeController.abort();
        activeController = null;
      }
      clearScrollCapture();
      activeTaskId = undefined;
      refreshPageState(url, true);
    });
    watcher.start();

    const pageObserver = new PageObserver({
      document,
      debounceMs: 250,
      onMutation: () => {
        // The initial classification may run before an SPA shell renders its
        // content; re-check only while nothing has been recognized.
        if (detection === undefined && status !== 'error') {
          refreshPageState(window.location.href);
        }
      },
    });
    pageObserver.start();

    void waitForDocumentReady(document)
      .then(() => {
        refreshPageState(window.location.href);
      })
      .catch(() => {
        setOverlay({
          status: 'error',
          errorCode: 'EXTRACTION_FAILED',
          message: t('overlay.pageTimeout'),
        });
      });

    ctx.onInvalidated(() => {
      browser.runtime.onMessage.removeListener(listener);
      document.removeEventListener('contextmenu', captureContextTarget, true);
      if (toastTimer !== null) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      contextTarget = null;
      clearScrollCapture();
      void stopSessionCapture();
      sessionCapture = null;
      watcher.stop();
      pageObserver.stop();
      activeController?.abort();
      activeController = null;
      disposeTheme();
      disposeLocale();
      disposePlatformStatus();
      overlay?.destroy();
      overlay = undefined;
    });
  },
});
