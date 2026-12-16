import type { PlatformId } from './platform-id.ts';
import type { PlatformOperation } from './operations.ts';

export interface PageDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
}
