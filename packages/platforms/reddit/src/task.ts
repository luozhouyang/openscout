import {
  failed,
  partial,
  success,
  type PageHost,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@product-scout/platform-contract';

import { REDDIT_MANIFEST } from './manifest.ts';
import { createRedditAdapter } from './page.ts';

export class RedditPageDriver {
  readonly platform = REDDIT_MANIFEST.id;
  readonly operations = [
    'social.normalizeResponse',
    'social.extractDomSnapshot',
  ] as const satisfies readonly PlatformOperation[];

  private readonly adapter = createRedditAdapter();

  async execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    const provenance = {
      capturedAt: host.now().toISOString(),
      extractorVersion: REDDIT_MANIFEST.extractorVersion,
      accessMethod: 'user-assisted' as const,
    };
    if (request.operation === 'social.normalizeResponse') {
      const input = request.input as {
        responseUrl: string;
        status?: number;
        body: unknown;
        pageUrl: string;
        capturedAt: string;
      };
      try {
        const normalized = this.adapter.normalize({
          url: new URL(input.responseUrl),
          ...(input.status === undefined ? {} : { status: input.status }),
          body: input.body,
          pageUrl: new URL(input.pageUrl),
          capturedAt: input.capturedAt,
          source: 'network',
        });
        const inputBase = {
          platform: this.platform,
          operation: request.operation,
          transport: 'page' as const,
          provenance: { ...provenance, sourceUrl: input.responseUrl },
          warnings: normalized.warnings,
        };
        const data = { posts: normalized.posts, comments: normalized.comments };
        return (
          normalized.warnings.length > 0
            ? partial({ ...inputBase, data: data as never })
            : success({ ...inputBase, data: data as never })
        ) as PlatformResult<Op>;
      } catch (error) {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance,
          error: {
            code: 'EXTRACTION_FAILED',
            message: error instanceof Error ? error.message : String(error),
            retryable: false,
          },
        }) as PlatformResult<Op>;
      }
    }
    if (request.operation === 'social.extractDomSnapshot') {
      const input = request.input as { pageUrl: string };
      if (typeof this.adapter.extractDomSnapshot !== 'function') {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance,
          error: {
            code: 'UNSUPPORTED',
            message: 'DOM snapshot extraction is not supported.',
            retryable: false,
          },
        }) as PlatformResult<Op>;
      }
      const loaded = await host.load(input.pageUrl);
      if (!loaded.ok) {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance: { ...provenance, sourceUrl: loaded.url },
          error: loaded.error,
        }) as PlatformResult<Op>;
      }
      const snapshot = this.adapter.extractDomSnapshot(loaded.document);
      if (snapshot === undefined) {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'page',
          provenance: { ...provenance, sourceUrl: loaded.url },
          error: {
            code: 'EXTRACTION_FAILED',
            message: 'No Reddit DOM snapshot found.',
            retryable: false,
          },
        }) as PlatformResult<Op>;
      }
      return success({
        platform: this.platform,
        operation: request.operation,
        transport: 'page',
        data: snapshot as never,
        provenance: { ...provenance, sourceUrl: loaded.url },
      }) as PlatformResult<Op>;
    }
    return failed({
      platform: this.platform,
      operation: request.operation,
      transport: 'page',
      provenance,
      error: {
        code: 'UNSUPPORTED',
        message: 'Unsupported Reddit page operation',
        retryable: false,
      },
    }) as PlatformResult<Op>;
  }
}

export const redditPageDriver = new RedditPageDriver();
