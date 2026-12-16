import type { PlatformId, PlatformOperation } from '@product-scout/platform-contract';
import { amazonPageDriver } from '@product-scout/platform-amazon/task';
import { etsyPageDriver } from '@product-scout/platform-etsy/task';
import { temuPageDriver } from '@product-scout/platform-temu/task';
import { redditPageDriver } from '@product-scout/platform-reddit/task';

export interface PlatformTaskDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
}

export const TASK_DRIVERS: ReadonlyMap<PlatformId, PlatformTaskDriver> = new Map<
  PlatformId,
  PlatformTaskDriver
>([
  ['amazon', amazonPageDriver],
  ['etsy', etsyPageDriver],
  ['temu', temuPageDriver],
  ['reddit', redditPageDriver],
]);
