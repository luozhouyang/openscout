import type { CollectAction } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import type { PageBlock, PageContext, PageType, PlatformAdapter } from '@product-scout/contracts';
import type { AdapterRegistry } from '../../../adapters/base/registry';
import { detectAuthState } from '../../../adapters/base/auth-state';
import { readinessSelectors } from '../../../platform-manifest';
import { detectBlockedPage } from './blocked-page.ts';

/** Adapter plus page classification for the current tab. */
export interface PageDetection {
  adapter: PlatformAdapter;
  page: PageContext;
}

const ACTIONS_BY_PAGE_TYPE: Record<PageType, CollectAction | undefined> = {
  search: 'search',
  listing: 'listing_detail',
  seller: 'seller_detail',
  reviews: 'reviews',
  unknown: undefined,
};

/**
 * Returns the selectors that prove a page has rendered its content.
 *
 * Delegates to the platform manifest: a ready page either contains
 * adapter-collectable content or an explicit empty/error state. This makes
 * zero-result searches and listings with no reviews valid empty extractions
 * without accepting a bare page shell.
 */
export function requiredSelectors(platform: string, pageType: PageType): string[] {
  return readinessSelectors(platform, pageType);
}

/**
 * Classifies the current page through the adapters, not a URL allow-list.
 *
 * The adapter owns page-type detection; the detector wraps it so every
 * `PageContext` also carries the page-level login state observed right now.
 */
export function detectPage(
  registry: AdapterRegistry,
  url: string,
  document: Document,
): PageDetection | undefined {
  const detection = registry.detect(url, document);
  if (detection === undefined) {
    return undefined;
  }
  return {
    ...detection,
    page: {
      ...detection.page,
      authState: detectAuthState(detection.page.platform, document),
    },
  };
}

/**
 * Resolves the block classification for a detection.
 *
 * The adapter wins when it owns block detection (`detectBlock` present), even
 * when it returns undefined: that is an explicit "this collectable page is not
 * a block". The shared generic detector is only a fallback for adapters that
 * have not moved to platform-aware detection and for unrecognized hosts.
 */
export function blockForDetection(
  detection: PageDetection | undefined,
  document: Document,
): PageBlock | undefined {
  if (detection?.page.blocked !== undefined) {
    return detection.page.blocked;
  }
  if (detection?.adapter.detectBlock !== undefined) {
    return detection.adapter.detectBlock(document);
  }

  const generic = detectBlockedPage(document);
  if (generic === undefined) {
    return undefined;
  }
  return { code: generic.code, reason: generic.reason, message: generic.message };
}

/** Maps a detected page type to the adapter method that collects it. */
export function actionForPageType(pageType: PageType): CollectAction | undefined {
  return ACTIONS_BY_PAGE_TYPE[pageType];
}

export interface DocumentReadyOptions {
  /** Defaults to 10s so a stalled document cannot wedge the content script. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

function isDocumentReady(document: Document): boolean {
  return document.readyState === 'interactive' || document.readyState === 'complete';
}

/**
 * Resolves once the document can be queried for static markup.
 *
 * The content script may run at `loading`; adapters need `interactive` at
 * minimum. A timeout surfaces as a typed extraction failure rather than
 * leaving the overlay in `collecting` forever.
 */
export function waitForDocumentReady(
  document: Document,
  options: DocumentReadyOptions = {},
): Promise<void> {
  if (isDocumentReady(document)) {
    return Promise.resolve();
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  const signal = options.signal;

  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      document.removeEventListener('DOMContentLoaded', handleReady);
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', handleAbort);
    };

    const settle = (error?: AppError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    };

    const handleReady = (): void => {
      if (isDocumentReady(document)) {
        settle();
      }
    };

    const handleAbort = (): void => {
      settle(new AppError('TASK_CANCELLED', 'Waiting for the document was cancelled'));
    };

    const timer = window.setTimeout(() => {
      settle(
        new AppError('EXTRACTION_FAILED', `Document did not become ready within ${timeoutMs}ms`, {
          retryable: true,
          context: { timeoutMs },
        }),
      );
    }, timeoutMs);

    document.addEventListener('DOMContentLoaded', handleReady);
    signal?.addEventListener('abort', handleAbort, { once: true });

    if (signal?.aborted === true) {
      handleAbort();
    }
  });
}
