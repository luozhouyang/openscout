import type { CollectAction, NormalizedListing, NormalizedReview } from '@openscout/contracts';
import {
  CONTRACT_VERSION,
  type PageHost,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@openscout/contracts';

import type { PlatformAdapter } from '@openscout/contracts';
import type { ExtractionOutcome, ExtractionSuccess } from './extraction-runtime.ts';
import type { PageDetection } from './page-detector.ts';
import { isSameNavigationTarget } from './url-identity.ts';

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

function searchQueryFromUrl(platform: string, url: URL): string {
  switch (platform) {
    case 'etsy':
      return url.searchParams.get('q') ?? url.searchParams.get('search_query') ?? '';
    case 'temu':
      return url.searchParams.get('search_key') ?? url.searchParams.get('q') ?? '';
    case 'amazon':
      return url.searchParams.get('k') ?? url.searchParams.get('q') ?? '';
    default:
      return (
        url.searchParams.get('q') ??
        url.searchParams.get('k') ??
        url.searchParams.get('search_query') ??
        url.searchParams.get('search_key') ??
        ''
      );
  }
}

function listingExternalIdFromUrl(platform: string, url: URL): string {
  switch (platform) {
    case 'etsy': {
      const match = url.pathname.match(/\/listing\/([^/?#]+)/);
      return match?.[1] ?? url.searchParams.get('listing_id') ?? '';
    }
    case 'temu': {
      const match = url.pathname.match(/\/goods\/([^/?#]+)/);
      if (match?.[1] !== undefined) return match[1].replace(/\.html$/i, '');
      const slug = url.pathname.match(/-g-(\d+)\.html/i);
      return slug?.[1] ?? url.searchParams.get('goods_id') ?? '';
    }
    case 'amazon': {
      const match = url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Za-z0-9]{10})/);
      return match?.[1] ?? url.searchParams.get('asin') ?? '';
    }
    default: {
      const match = url.pathname.match(/\/listing\/([^/?#]+)/);
      return match?.[1] ?? '';
    }
  }
}

function inputFor(
  action: CollectAction,
  urlString: string,
  platform: string,
  query?: string,
): Record<string, unknown> {
  const url = new URL(urlString);
  switch (action) {
    case 'search': {
      const trimmed = query?.trim() ?? '';
      return {
        query: trimmed.length > 0 ? trimmed : searchQueryFromUrl(platform, url),
        cursor: urlString,
      };
    }
    case 'listing_detail':
      return { externalId: listingExternalIdFromUrl(platform, url), url: urlString };
    case 'seller_detail':
      switch (platform) {
        case 'etsy': {
          const match = url.pathname.match(/\/shop\/([^/?#]+)/);
          return {
            externalId: match?.[1] ?? url.searchParams.get('seller') ?? '',
            url: urlString,
          };
        }
        case 'temu':
          return {
            externalId: url.searchParams.get('mall_id') ?? url.searchParams.get('seller') ?? '',
            url: urlString,
          };
        default:
          return { externalId: url.searchParams.get('seller') ?? '', url: urlString };
      }
    case 'reviews': {
      if (platform === 'amazon') {
        const match = url.pathname.match(
          /\/(?:product-reviews|customer-reviews|gp\/customer-reviews)\/([A-Za-z0-9]{10})/,
        );
        if (match?.[1] !== undefined) {
          return { listingExternalId: match[1], cursor: urlString };
        }
      }
      return { listingExternalId: listingExternalIdFromUrl(platform, url), cursor: urlString };
    }
  }
}

function hostFor(currentUrl: string, currentDocument: Document): PageHost {
  return {
    now: () => new Date(),
    delay: async () => {},
    load: async (url) => {
      if (isSameNavigationTarget(url, currentUrl)) {
        return { ok: true, url, document: currentDocument };
      }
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
    query?: string;
    marketId?: string;
    expectedCurrency?: string;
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
    input: inputFor(action, url, platform, request.query),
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
