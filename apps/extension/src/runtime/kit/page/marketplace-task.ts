import {
  blocked,
  failed,
  partial,
  rateLimited,
  success,
  type PageHost,
  type PlatformError,
  type PlatformManifest,
  type PlatformOperation,
  type PlatformProvenance,
  type PlatformRequest,
  type PlatformResult,
  type PlatformStatus,
  type SearchPagination,
} from '@openscout/contracts';
import { isAppError } from '@openscout/shared';

export interface MarketplacePageUrls {
  search(query: string): string;
  product(externalId: string): string;
  seller(externalId: string): string;
  reviews(listingExternalId: string): string;
}

export interface MarketplacePageAdapterLike {
  platform: string;
  detectPage(url: string, document: Document): { blocked?: { code: string; message: string } };
  detectBlock?(document: Document): { code: string; message: string } | undefined;
  extractSearchResults(document: Document): Promise<{
    data: unknown[];
    nextUrl?: string | undefined;
    warnings: string[];
    completeness: number;
  }>;
  extractListingDetail(document: Document): Promise<{
    data: unknown[];
    warnings: string[];
    completeness: number;
  }>;
  extractSellerDetail?(document: Document): Promise<{
    data: unknown[];
    warnings: string[];
    completeness: number;
  }>;
  extractReviews?(document: Document): Promise<{
    data: unknown[];
    nextUrl?: string | undefined;
    warnings: string[];
    completeness: number;
  }>;
  searchPagination?(document: Document): SearchPagination;
}

/**
 * Runs complete marketplace page-collection tasks against an injected host.
 * Platform packages supply only their adapter, manifest and URL shapes.
 */
export class MarketplacePageTaskRunner {
  readonly operations = [
    'marketplace.search',
    'marketplace.productDetail',
    'marketplace.sellerDetail',
    'marketplace.reviews',
  ] as const satisfies readonly PlatformOperation[];

  readonly platform: string;

  constructor(
    private readonly config: {
      manifest: PlatformManifest;
      adapter: MarketplacePageAdapterLike;
      urls: MarketplacePageUrls;
    },
  ) {
    this.platform = config.manifest.id;
  }

  async execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    const provenance = (sourceUrl?: string): PlatformProvenance => ({
      ...(sourceUrl === undefined ? {} : { sourceUrl }),
      capturedAt: host.now().toISOString(),
      extractorVersion: this.config.manifest.extractorVersion,
      accessMethod: 'user-assisted',
    });
    const invalid = (message: string): PlatformResult<Op> =>
      failed({
        platform: this.platform,
        operation: request.operation,
        transport: 'page',
        provenance: provenance(),
        error: { code: 'INVALID_INPUT', message, retryable: false },
      }) as PlatformResult<Op>;

    const adapter = this.config.adapter;
    const urls = this.config.urls;

    if (request.operation === 'marketplace.search') {
      const input = request.input as { query: string; limit?: number; cursor?: string };
      if (input.query.trim().length === 0) return invalid('A non-empty search query is required.');
      const maxPages = request.options?.maxPages ?? 1;
      const limit = request.options?.limit ?? input.limit ?? 60;
      const pages = await this.collectPages(
        input.cursor ?? urls.search(input.query.trim()),
        maxPages,
        host,
        async (doc) => {
          const result = await adapter.extractSearchResults(doc);
          const pagination = adapter.searchPagination?.(doc);
          const nextUrl =
            pagination !== undefined && pagination.mode !== 'next' ? undefined : result.nextUrl;
          return {
            items: result.data,
            nextUrl,
            warnings: result.warnings,
            completeness: result.completeness,
          };
        },
      );
      if (!pages.ok) return this.failure(request, host, pages.error) as PlatformResult<Op>;
      return this.build(
        request,
        host,
        pages.sourceUrl,
        pages.items.slice(0, limit),
        pages.warnings,
        pages.nextUrl,
        pages.completeness,
      ) as PlatformResult<Op>;
    }

    if (request.operation === 'marketplace.productDetail') {
      const input = request.input as { externalId: string; url?: string };
      if (!input.externalId && !input.url) return invalid('externalId or url is required.');
      const loaded = await host.load(input.url ?? urls.product(input.externalId));
      if (!loaded.ok) return this.failure(request, host, loaded.error) as PlatformResult<Op>;
      const blockedResult = this.checkBlocked(request, host, loaded.url, loaded.document);
      if (blockedResult) return blockedResult as PlatformResult<Op>;
      try {
        const result = await adapter.extractListingDetail(loaded.document);
        const item = result.data[0];
        if (item === undefined) {
          return failed({
            platform: this.platform,
            operation: request.operation,
            transport: 'page',
            provenance: provenance(loaded.url),
            error: {
              code: 'EXTRACTION_FAILED',
              message: 'No product detail found on the page.',
              retryable: false,
            },
          }) as PlatformResult<Op>;
        }
        return success({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          data: item as never,
          provenance: provenance(loaded.url),
          warnings: result.warnings,
          completeness: result.completeness,
        }) as PlatformResult<Op>;
      } catch (error) {
        return this.failure(request, host, this.errorFrom(error)) as PlatformResult<Op>;
      }
    }

    if (request.operation === 'marketplace.sellerDetail') {
      const input = request.input as { externalId: string; url?: string };
      if (!input.externalId && !input.url) return invalid('externalId or url is required.');
      if (typeof adapter.extractSellerDetail !== 'function') {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance: provenance(),
          error: {
            code: 'UNSUPPORTED',
            message: 'Seller detail extraction is not supported.',
            retryable: false,
          },
        }) as PlatformResult<Op>;
      }
      const loaded = await host.load(input.url ?? urls.seller(input.externalId));
      if (!loaded.ok) return this.failure(request, host, loaded.error) as PlatformResult<Op>;
      const blockedResult = this.checkBlocked(request, host, loaded.url, loaded.document);
      if (blockedResult) return blockedResult as PlatformResult<Op>;
      try {
        const result = await adapter.extractSellerDetail(loaded.document);
        const item = result.data[0];
        if (item === undefined) {
          return failed({
            platform: this.platform,
            operation: request.operation,
            transport: 'page',
            provenance: provenance(loaded.url),
            error: {
              code: 'EXTRACTION_FAILED',
              message: 'No seller detail found on the page.',
              retryable: false,
            },
          }) as PlatformResult<Op>;
        }
        return success({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          data: item as never,
          provenance: provenance(loaded.url),
          warnings: result.warnings,
          completeness: result.completeness,
        }) as PlatformResult<Op>;
      } catch (error) {
        return this.failure(request, host, this.errorFrom(error)) as PlatformResult<Op>;
      }
    }

    if (request.operation === 'marketplace.reviews') {
      const input = request.input as { listingExternalId: string; limit?: number; cursor?: string };
      if (!input.listingExternalId) return invalid('listingExternalId is required.');
      if (typeof adapter.extractReviews !== 'function') {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance: provenance(),
          error: {
            code: 'UNSUPPORTED',
            message: 'Review extraction is not supported.',
            retryable: false,
          },
        }) as PlatformResult<Op>;
      }
      const maxPages = request.options?.maxPages ?? 1;
      const limit = request.options?.limit ?? input.limit ?? 100;
      const pages = await this.collectPages(
        input.cursor ?? urls.reviews(input.listingExternalId),
        maxPages,
        host,
        async (doc) => {
          const result = await adapter.extractReviews!(doc);
          return {
            items: result.data,
            nextUrl: result.nextUrl,
            warnings: result.warnings,
            completeness: result.completeness,
          };
        },
      );
      if (!pages.ok) return this.failure(request, host, pages.error) as PlatformResult<Op>;
      return this.build(
        request,
        host,
        pages.sourceUrl,
        pages.items.slice(0, limit),
        pages.warnings,
        pages.nextUrl,
        pages.completeness,
      ) as PlatformResult<Op>;
    }

    return failed({
      platform: this.platform,
      operation: request.operation,
      transport: 'page',
      provenance: provenance(),
      error: {
        code: 'UNSUPPORTED',
        message: 'Unsupported operation: ' + request.operation,
        retryable: false,
      },
    }) as PlatformResult<Op>;
  }

  private async collectPages<T>(
    startUrl: string,
    maxPages: number,
    host: PageHost,
    extract: (document: Document) => Promise<{
      items: T[];
      nextUrl?: string | undefined;
      warnings: string[];
      completeness: number;
    }>,
  ): Promise<
    | {
        ok: true;
        items: T[];
        warnings: string[];
        sourceUrl: string;
        nextUrl?: string | undefined;
        completeness: number;
      }
    | { ok: false; error: PlatformError }
  > {
    let url: string | undefined = startUrl;
    let pages = 0;
    let sourceUrl = startUrl;
    const items: T[] = [];
    const warnings: string[] = [];
    let completeness = 1;
    let nextUrl: string | undefined;
    while (url !== undefined && pages < maxPages) {
      const loaded = await host.load(url);
      if (!loaded.ok) return { ok: false, error: loaded.error };
      const blocked = this.config.adapter.detectBlock?.(loaded.document);
      if (blocked !== undefined) {
        return {
          ok: false,
          error: {
            code: blocked.code,
            message: blocked.message,
            retryable: blocked.code === 'RATE_LIMITED',
          },
        };
      }
      sourceUrl = loaded.url;
      let extracted;
      try {
        extracted = await extract(loaded.document);
      } catch (error) {
        return { ok: false, error: this.errorFrom(error) };
      }
      items.push(...extracted.items);
      warnings.push(...extracted.warnings);
      completeness = Math.min(completeness, extracted.completeness);
      nextUrl = extracted.nextUrl;
      pages += 1;
      url = extracted.nextUrl;
      if (url !== undefined) await host.delay(0);
    }
    return {
      ok: true,
      items,
      warnings,
      sourceUrl,
      ...(nextUrl === undefined ? {} : { nextUrl }),
      completeness,
    };
  }

  private checkBlocked<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
    url: string,
    document: Document,
  ): PlatformResult<Op> | undefined {
    const page = this.config.adapter.detectPage(url, document);
    if (page.blocked === undefined) return undefined;
    const code = page.blocked.code;
    const error: PlatformError = {
      code,
      message: page.blocked.message,
      retryable: code === 'RATE_LIMITED',
    };
    const input = {
      platform: this.platform,
      operation: request.operation,
      transport: 'page' as const,
      provenance: {
        sourceUrl: url,
        capturedAt: host.now().toISOString(),
        extractorVersion: this.config.manifest.extractorVersion,
        accessMethod: 'user-assisted' as const,
      },
      error,
    };
    if (code === 'RATE_LIMITED') return rateLimited(input) as PlatformResult<Op>;
    return blocked(input) as PlatformResult<Op>;
  }

  private build<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
    sourceUrl: string,
    data: unknown,
    warnings: string[],
    nextUrl: string | undefined,
    completeness: number,
  ): PlatformResult<Op> {
    const input = {
      platform: this.platform,
      operation: request.operation,
      transport: 'page' as const,
      data: data as never,
      provenance: {
        sourceUrl,
        capturedAt: host.now().toISOString(),
        extractorVersion: this.config.manifest.extractorVersion,
        accessMethod: 'user-assisted' as const,
      },
      warnings,
      completeness,
      ...(nextUrl === undefined ? {} : { pagination: { nextUrl, done: false } }),
    };
    return (warnings.length > 0 ? partial(input) : success(input)) as PlatformResult<Op>;
  }

  private errorFrom(error: unknown): PlatformError {
    if (isAppError(error)) {
      return { code: error.code, message: error.message, retryable: error.retryable };
    }
    return {
      code: 'EXTRACTION_FAILED',
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    };
  }

  private failure<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
    error: PlatformError,
  ): PlatformResult<Op> {
    const status: PlatformStatus =
      error.code === 'RATE_LIMITED'
        ? 'rate_limited'
        : error.code === 'CAPTCHA' || error.code === 'FORBIDDEN' || error.code === 'BLOCKED'
          ? 'blocked'
          : error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_STATE_MISMATCH'
            ? 'auth_required'
            : error.code === 'UNSUPPORTED'
              ? 'unsupported'
              : error.code === 'CONNECTOR_UNAVAILABLE' || error.code === 'BROWSER_DISCONNECTED'
                ? 'unavailable'
                : 'failed';
    const input = {
      platform: this.platform,
      operation: request.operation,
      transport: 'page' as const,
      provenance: {
        capturedAt: host.now().toISOString(),
        extractorVersion: this.config.manifest.extractorVersion,
        accessMethod: 'user-assisted' as const,
      },
      error,
    };
    if (status === 'blocked') return blocked(input) as PlatformResult<Op>;
    if (status === 'rate_limited') return rateLimited(input) as PlatformResult<Op>;
    return failed(input) as PlatformResult<Op>;
  }
}
