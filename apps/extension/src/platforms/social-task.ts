import {
  failed,
  partial,
  success,
  type PageHost,
  type PlatformManifest,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
  type SocialPlatformAdapter,
} from '@openscout/contracts';

/**
 * Reusable page/network task driver for social adapters.
 *
 * Social capture normally runs through the page hook and the social
 * dispatcher. This driver exposes the same adapter contract through the
 * platform task surface so every registered social platform has an explicit,
 * testable operation set instead of being absent from TASK_DRIVERS.
 */
export class SocialPageDriver {
  readonly platform: string;
  readonly operations: readonly PlatformOperation[];
  readonly manifest: PlatformManifest;

  constructor(
    manifest: PlatformManifest,
    private readonly adapter: SocialPlatformAdapter,
  ) {
    this.manifest = manifest;
    this.platform = manifest.id;
    this.operations =
      typeof adapter.extractDomSnapshot === 'function'
        ? ['social.normalizeResponse', 'social.extractDomSnapshot']
        : ['social.normalizeResponse'];
  }

  async execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>> {
    const provenance = {
      capturedAt: host.now().toISOString(),
      extractorVersion: this.manifest.extractorVersion,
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
        const base = {
          platform: this.platform,
          operation: request.operation,
          transport: 'http' as const,
          provenance: { ...provenance, sourceUrl: input.responseUrl },
          warnings: normalized.warnings,
        };
        const data = { posts: normalized.posts, comments: normalized.comments };
        return (
          normalized.warnings.length > 0
            ? partial({ ...base, data: data as never })
            : success({ ...base, data: data as never })
        ) as PlatformResult<Op>;
      } catch (error) {
        return failed({
          platform: this.platform,
          operation: request.operation,
          transport: 'http',
          provenance: { ...provenance, sourceUrl: input.responseUrl },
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
            message: `${this.manifest.name} DOM snapshot extraction is not supported.`,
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
            message: `No ${this.manifest.name} DOM snapshot found.`,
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
        message: `Unsupported ${this.manifest.name} social operation`,
        retryable: false,
      },
    }) as PlatformResult<Op>;
  }
}
