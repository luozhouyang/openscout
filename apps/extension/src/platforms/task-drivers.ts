import type {
  PageHost,
  PlatformId,
  PlatformOperation,
  PlatformRequest,
  PlatformResult,
} from '@product-scout/contracts';
import { platformAdapter as amazonPlatformAdapter } from './amazon/adapter.ts';
import { platformAdapter as etsyPlatformAdapter } from './etsy/adapter.ts';
import { platformAdapter as redditPlatformAdapter } from './reddit/adapter.ts';
import { platformAdapter as temuPlatformAdapter } from './temu/adapter.ts';

export interface PlatformTaskDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>>;
}

export const TASK_DRIVERS: ReadonlyMap<PlatformId, PlatformTaskDriver> = new Map<
  PlatformId,
  PlatformTaskDriver
>([
  ['amazon', amazonPlatformAdapter],
  ['etsy', etsyPlatformAdapter],
  ['temu', temuPlatformAdapter],
  ['reddit', redditPlatformAdapter],
]);
