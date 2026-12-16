import type { PlatformAdapter, PlatformId } from '@product-scout/contracts';
import { platformAdapter as amazonPlatformAdapter } from './amazon/adapter.ts';
import { platformAdapter as etsyPlatformAdapter } from './etsy/adapter.ts';
import { platformAdapter as temuPlatformAdapter } from './temu/adapter.ts';

export const PAGE_DRIVERS: ReadonlyMap<PlatformId, PlatformAdapter> = new Map([
  ['amazon', amazonPlatformAdapter],
  ['etsy', etsyPlatformAdapter],
  ['temu', temuPlatformAdapter],
]);
