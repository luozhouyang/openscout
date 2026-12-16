import {
  createPlatformRegistry,
  type PageHost,
  type PlatformAdapter,
  type PlatformId,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@product-scout/contracts';

import { platformAdapter as amazonPlatformAdapter } from './amazon/adapter.ts';
import { AMAZON_MANIFEST } from './amazon/manifest.ts';
import { platformAdapter as etsyPlatformAdapter } from './etsy/adapter.ts';
import { ETSY_MANIFEST } from './etsy/manifest.ts';
import { platformAdapter as instagramPlatformAdapter } from './instagram/adapter.ts';
import { platformAdapter as pinterestPlatformAdapter } from './pinterest/adapter.ts';
import { platformAdapter as redditPlatformAdapter } from './reddit/adapter.ts';
import { platformAdapter as temuPlatformAdapter } from './temu/adapter.ts';
import { TEMU_MANIFEST } from './temu/manifest.ts';
import { platformAdapter as tiktokPlatformAdapter } from './tiktok/adapter.ts';
import { platformAdapter as xPlatformAdapter } from './x/adapter.ts';
import { platformAdapter as youtubePlatformAdapter } from './youtube/adapter.ts';

export interface PlatformTaskDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>>;
}

export const PLATFORM_MANIFESTS = [AMAZON_MANIFEST, ETSY_MANIFEST, TEMU_MANIFEST] as const;
export const platformRegistry = createPlatformRegistry(PLATFORM_MANIFESTS);

export const PAGE_DRIVERS: ReadonlyMap<PlatformId, PlatformAdapter> = new Map<
  PlatformId,
  PlatformAdapter
>([
  ['amazon', amazonPlatformAdapter],
  ['etsy', etsyPlatformAdapter],
  ['temu', temuPlatformAdapter],
]);

export const TASK_DRIVERS: ReadonlyMap<PlatformId, PlatformTaskDriver> = new Map<
  PlatformId,
  PlatformTaskDriver
>([
  ['amazon', amazonPlatformAdapter],
  ['etsy', etsyPlatformAdapter],
  ['temu', temuPlatformAdapter],
  ['reddit', redditPlatformAdapter],
]);

export const PLATFORM_ADAPTERS = {
  amazon: amazonPlatformAdapter,
  etsy: etsyPlatformAdapter,
  temu: temuPlatformAdapter,
  reddit: redditPlatformAdapter,
  pinterest: pinterestPlatformAdapter,
  instagram: instagramPlatformAdapter,
  tiktok: tiktokPlatformAdapter,
  x: xPlatformAdapter,
  youtube: youtubePlatformAdapter,
} as const;
