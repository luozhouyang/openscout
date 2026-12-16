import type { PlatformId } from './platform-id.ts';
import type { PlatformOperation } from './operations.ts';
import type { PlatformRequest, PlatformResult } from './envelope.ts';

export interface HttpDriverContext {
  fetch: typeof globalThis.fetch;
  now: () => Date;
  credentials?: Record<string, string>;
}

export interface HttpDriver {
  operations: readonly PlatformOperation[];
  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    ctx: HttpDriverContext,
  ): Promise<PlatformResult<Op>>;
}

export interface PageDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
}
