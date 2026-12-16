import type { CollectAction } from '@product-scout/contracts';
import { AppError, isAppError, type AppErrorCode } from '@product-scout/shared';

import type { ExtractionResult, PageContext, PlatformAdapter } from '@product-scout/contracts';
import type { AdapterRegistry } from '../../../adapters/base/registry';
import {
  actionForPageType,
  blockForDetection,
  requiredSelectors,
  type PageDetection,
} from './page-detector.ts';
import { waitForElements } from './page-observer.ts';
import { isSameDocumentTarget } from './url-match.ts';

/** Terminal outcome of one adapter extraction, success or typed failure. */
export type ExtractionOutcome = ExtractionSuccess | ExtractionFailure;

/**
 * Wire shape returned by the content script for `pi.collect`.
 *
 * Exported so the background's page runner (`toPageResult`) can consume the
 * same type instead of re-deriving it from untyped records.
 */
export type CollectPageResponse = ExtractionOutcome;

export interface ExtractionSuccess {
  ok: true;
  adapter: PlatformAdapter;
  page: PageContext;
  action: CollectAction;
  result: ExtractionResult<unknown>;
  /** The URL of the document that was actually read. */
  pageUrl: string;
  durationMs: number;
}

/**
 * Empty-result envelope carried with failures.
 *
 * Task 2.4's `toPageResult` reads `result`/`data`; including an empty result
 * keeps the failure consumable while `ok`/`errorCode` preserve the real error
 * classification.
 */
export interface ExtractionFailureResult {
  data: unknown[];
  records: unknown[];
  warnings: string[];
  sourceUrl: string;
  extractedAt: string;
  completeness: number;
}

export interface ExtractionFailure {
  ok: false;
  errorCode: AppErrorCode;
  message: string;
  retryable: boolean;
  /**
   * Machine-readable sub-reason from the adapter (for example `captcha`,
   * `access_denied` or `challenge`). Serializable on purpose: the background
   * uses it to classify platform blocks for pacing.
   */
  reason?: string;
  /** The URL of the document that was actually read. */
  pageUrl: string;
  result: ExtractionFailureResult;
}

export interface ExtractionRuntimeOptions {
  registry: AdapterRegistry;
  document: Document;
  /** Defaults to `document.URL`. */
  url?: string;
  /** Defaults to the action implied by the detected page type. */
  action?: CollectAction;
  /** Pre-computed detection, when the content script already resolved it. */
  detection?: PageDetection;
  /** Time allowed for adapter target nodes to render. */
  readinessTimeoutMs?: number;
  /** Time allowed for the adapter call itself. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_READINESS_TIMEOUT_MS = 15_000;
const DEFAULT_EXTRACTION_TIMEOUT_MS = 30_000;

type ExtractionMethod = (document: Document) => Promise<ExtractionResult<unknown>>;

function failure(
  errorCode: AppErrorCode,
  message: string,
  retryable: boolean,
  pageUrl: string,
  extractedAt: string,
  reason?: string,
): ExtractionFailure {
  return {
    ok: false,
    errorCode,
    message,
    retryable,
    ...(reason === undefined ? {} : { reason }),
    pageUrl,
    // Keep the failure consumable by the background page runner, which reads
    // `result`/`data`; `ok`/`errorCode` carry the real classification.
    result: {
      data: [],
      records: [],
      warnings: [],
      sourceUrl: pageUrl,
      extractedAt,
      completeness: 0,
    },
  };
}

/**
 * Rebuilds the typed error used by the scroll extractor.
 *
 * `reason` is kept in the error context so the page runner and the background
 * can classify captcha/access-denied pages for pacing.
 */
export function appErrorFromExtractionFailure(failure: ExtractionFailure): AppError {
  return new AppError(failure.errorCode, failure.message, {
    retryable: failure.retryable,
    ...(failure.reason === undefined ? {} : { context: { reason: failure.reason } }),
  });
}

function toFailure(error: unknown, pageUrl: string, extractedAt: string): ExtractionFailure {
  if (isAppError(error)) {
    const reason =
      typeof error.context?.['reason'] === 'string' ? error.context['reason'] : undefined;
    return failure(error.code, error.message, error.retryable, pageUrl, extractedAt, reason);
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return failure('TASK_CANCELLED', 'Extraction was cancelled', true, pageUrl, extractedAt);
  }
  return failure(
    'EXTRACTION_FAILED',
    error instanceof Error ? error.message : String(error),
    true,
    pageUrl,
    extractedAt,
  );
}

/**
 * Picks the adapter method for an action without assuming optional methods
 * exist. Temu, for example, does not implement seller extraction.
 */
function methodFor(adapter: PlatformAdapter, action: CollectAction): ExtractionMethod | undefined {
  switch (action) {
    case 'search':
      return (document) => adapter.extractSearchResults(document);
    case 'listing_detail':
      return (document) => adapter.extractListingDetail(document);
    case 'seller_detail': {
      const method = adapter.extractSellerDetail?.bind(adapter);
      return method === undefined ? undefined : (document) => method(document);
    }
    case 'reviews': {
      const method = adapter.extractReviews?.bind(adapter);
      return method === undefined ? undefined : (document) => method(document);
    }
  }
}

/**
 * Runs one adapter call with a timeout and abort support.
 *
 * The adapter promise itself cannot be force-cancelled once it starts; the
 * contract is that adapters are read-only DOM readers, so abandoning the
 * promise after a timeout is harmless and leaves no observers behind.
 */
function withTimeout<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function cleanup(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', handleAbort);
    }

    function finish(callback: () => void): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      callback();
    }

    function handleAbort(): void {
      finish(() =>
        reject(new AppError('TASK_CANCELLED', 'Extraction was cancelled', { retryable: true })),
      );
    }

    timer = setTimeout(() => {
      finish(() =>
        reject(
          new AppError('EXTRACTION_FAILED', `Extraction timed out after ${timeoutMs}ms`, {
            retryable: true,
            context: { timeoutMs },
          }),
        ),
      );
    }, timeoutMs);

    signal?.addEventListener('abort', handleAbort, { once: true });
    if (signal?.aborted === true) {
      handleAbort();
      return;
    }

    void Promise.resolve()
      .then(run)
      .then(
        (value) => {
          finish(() => resolve(value));
        },
        (error: unknown) => {
          finish(() => reject(error));
        },
      );
  });
}

/**
 * Drives one extraction against the adapter registry.
 *
 * The runtime waits (bounded) for the adapter's target nodes, then invokes the
 * matching adapter method under its own timeout. It never fabricates records:
 * an unsupported page, an unsupported action or a timeout is returned as a
 * typed failure for the overlay/task engine to surface.
 */
export async function runExtraction(options: ExtractionRuntimeOptions): Promise<ExtractionOutcome> {
  const pageUrl = options.document.URL;
  const url = options.url ?? pageUrl;
  const extractedAt = new Date().toISOString();

  // A tab navigation may be committed in the browser while the old document
  // is still live. Extracting the old DOM under the new page's classification
  // would attribute records to the wrong page, so incompatible documents fail
  // retryably. Benign redirects (extra query params, tracking rewrites) are
  // accepted, matching the background's navigation target check.
  if (!isSameDocumentTarget(url, pageUrl)) {
    return failure(
      'EXTRACTION_FAILED',
      `Collect request URL ${url} does not match the live document ${pageUrl}`,
      true,
      pageUrl,
      extractedAt,
    );
  }

  // Blocked pages have no adapter-ready content. Resolve detection first so a
  // platform-aware adapter can classify the block (and so a collectable page
  // is never blocked by a product title that happens to say "Access Denied").
  const detection = options.detection ?? options.registry.detect(pageUrl, options.document);
  const block = blockForDetection(detection, options.document);
  if (block !== undefined) {
    return failure(block.code, block.message, false, pageUrl, extractedAt, block.reason);
  }

  if (detection === undefined) {
    return failure(
      'CONNECTOR_UNSUPPORTED',
      `No adapter recognizes ${pageUrl}`,
      false,
      pageUrl,
      extractedAt,
    );
  }

  const action = options.action ?? actionForPageType(detection.page.pageType);
  if (action === undefined) {
    return failure(
      'EXTRACTION_FAILED',
      `The ${detection.page.pageType} page has no collectable action`,
      false,
      pageUrl,
      extractedAt,
    );
  }

  const method = methodFor(detection.adapter, action);
  if (method === undefined) {
    return failure(
      'NOT_IMPLEMENTED',
      `${detection.adapter.platform} does not implement ${action}`,
      false,
      pageUrl,
      extractedAt,
    );
  }

  if (options.signal?.aborted === true) {
    return failure('TASK_CANCELLED', 'Extraction was cancelled', true, pageUrl, extractedAt);
  }

  try {
    const selectors = requiredSelectors(detection.adapter.platform, detection.page.pageType);
    await waitForElements(selectors, {
      document: options.document,
      timeoutMs: options.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });

    const startedAt = Date.now();
    const result = await withTimeout(
      () => method(options.document),
      options.timeoutMs ?? DEFAULT_EXTRACTION_TIMEOUT_MS,
      options.signal,
    );

    return {
      ok: true,
      adapter: detection.adapter,
      page: detection.page,
      action,
      result,
      pageUrl,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return toFailure(error, pageUrl, extractedAt);
  }
}
