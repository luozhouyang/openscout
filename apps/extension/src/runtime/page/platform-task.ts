import type { CollectAction, NormalizedListing, NormalizedReview } from '@product-scout/contracts';
import {
  CONTRACT_VERSION,
  type PageHost,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@product-scout/contracts';

import type { PlatformAdapter } from '@product-scout/contracts';
import type { ExtractionOutcome, ExtractionSuccess } from './extraction-runtime.ts';
import type { PageDetection } from './page-detector.ts';

function operationFor(action: CollectAction): PlatformOperation | undefined {
  switch (action) {
    case 'search':
      return 'marketplace.search';
    case 'listing_detail':
      return 'marketplace.productDetail';
    case 'seller_detail':
      return 'marketplace.sellerDetail';
    case 'reviews':
      return 'marketplace.reviews';
    default:
      return undefined;
  }
}

function inputFor(action: CollectAction, url: string): Record<string, unknown> {
  const parsed = new URL(url);
  switch (action) {
    case 'search':
      return { query: parsed.searchParams.get('k') ?? '' };
    case 'listing_detail': {
      const match = parsed.pathname.match(/\/(?:dp|gp\/product)\/([A-Za-z0-9]{10})/);
      return { externalId: match?.[1] ?? '' };
    }
    case 'seller_detail':
      return { externalId: parsed.searchParams.get('seller') ?? '' };
    case 'reviews': {
      const match = parsed.pathname.match(/\/product-reviews\/([A-Za-z0-9]{10})/);
      return { listingExternalId: match?.[1] ?? '' };
    }
  }
}

function hostFor(currentUrl: string, currentDocument: Document): PageHost {
  return {
    now: () => new Date(),
    delay: async () => {},
    load: async (url) => {
      if (url === currentUrl) return { ok: true, url, document: currentDocument };
      try {
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) {
          return {
            ok: false,
            url,
            error: {
              code: response.status === 429 ? 'RATE_LIMITED' : 'EXTRACT_HTTP_ERROR',
              message: 'HTTP ' + response.status,
              retryable: response.status >= 500 || response.status === 429,
            },
          };
        }
        const html = await response.text();
        return {
          ok: true,
          url: response.url || url,
          document: new DOMParser().parseFromString(html, 'text/html'),
        };
      } catch (error) {
        return {
          ok: false,
          url,
          error: {
            code: 'CONNECTOR_UNAVAILABLE',
            message: error instanceof Error ? error.message : String(error),
            retryable: true,
          },
        };
      }
    },
  };
}

export interface PlatformTaskDriverLike {
  execute(
    request: PlatformRequest<PlatformOperation>,
    host: PageHost,
  ): Promise<PlatformResult<PlatformOperation>>;
}

export async function runAmazonPlatformCollect(input: {
  getDriver: (platform: string) => PlatformTaskDriverLike | undefined;
  request: {
    taskId?: string;
    platform?: string;
    action?: CollectAction;
    url?: string;
    maxItems?: number;
    pageIndex?: number;
  };
  detection: PageDetection;
  document: Document;
  adapter: PlatformAdapter;
  liveUrl: string;
}): Promise<ExtractionOutcome> {
  const { request, detection, document, adapter, liveUrl } = input;
  const action = request.action;
  if (action === undefined) {
    return {
      ok: false,
      errorCode: 'EXTRACTION_FAILED' as never,
      message: 'Missing collect action',
      retryable: false,
      pageUrl: liveUrl,
      result: {
        data: [],
        records: [],
        warnings: [],
        sourceUrl: liveUrl,
        extractedAt: new Date().toISOString(),
        completeness: 0,
      },
    };
  }
  const operation = operationFor(action);
  const startedAt = Date.now();
  const url = request.url ?? liveUrl;
  if (operation === undefined) {
    return {
      ok: false,
      errorCode: 'EXTRACTION_FAILED' as never,
      message: 'Unsupported platform action',
      retryable: false,
      pageUrl: liveUrl,
      result: {
        data: [],
        records: [],
        warnings: [],
        sourceUrl: liveUrl,
        extractedAt: new Date().toISOString(),
        completeness: 0,
      },
    };
  }
  const platform =
    request.platform === 'etsy' || request.platform === 'temu' ? request.platform : 'amazon';
  const platformRequest = {
    contractVersion: CONTRACT_VERSION,
    platform,
    operation,
    input: inputFor(action, url),
    options: {
      maxPages: 1,
      ...(request.maxItems === undefined ? {} : { limit: request.maxItems }),
    },
  } as PlatformRequest<PlatformOperation>;
  const driver = input.getDriver(platform);
  if (driver === undefined) {
    return {
      ok: false,
      errorCode: 'EXTRACTION_FAILED' as never,
      message: 'No platform task driver for ' + platform,
      retryable: false,
      pageUrl: liveUrl,
      result: {
        data: [],
        records: [],
        warnings: [],
        sourceUrl: liveUrl,
        extractedAt: new Date().toISOString(),
        completeness: 0,
      },
    };
  }
  const result = (await driver.execute(
    platformRequest,
    hostFor(liveUrl, document),
  )) as PlatformResult<PlatformOperation>;
  if (result.status === 'success' || result.status === 'partial') {
    const raw = result.data;
    const data = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    const success: ExtractionSuccess = {
      ok: true,
      adapter,
      page: detection.page,
      action,
      pageUrl: result.provenance.sourceUrl ?? liveUrl,
      durationMs: Date.now() - startedAt,
      result: {
        data: data as (NormalizedListing | NormalizedReview)[],
        sourceUrl: result.provenance.sourceUrl ?? liveUrl,
        extractedAt: result.provenance.capturedAt,
        completeness: result.completeness ?? 1,
        warnings: result.warnings,
        done: true,
      },
    };
    return success;
  }
  return {
    ok: false,
    errorCode: (result.error?.code ?? 'EXTRACTION_FAILED') as never,
    message: result.error?.message ?? 'Amazon platform task failed',
    retryable: result.error?.retryable ?? false,
    pageUrl: result.provenance.sourceUrl ?? liveUrl,
    result: {
      data: [],
      records: [],
      warnings: result.warnings,
      sourceUrl: result.provenance.sourceUrl ?? liveUrl,
      extractedAt: result.provenance.capturedAt,
      completeness: 0,
    },
  };
}
