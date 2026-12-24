import {
  createPlatformRegistry,
  type PageHost,
  type PlatformAdapter,
  type PlatformId,
  type PlatformOperation,
  type PlatformRequest,
  type PlatformResult,
} from '@openscout/contracts';

import { platformAdapter as amazonPlatformAdapter } from './amazon/adapter.ts';
import { AMAZON_MANIFEST } from './amazon/manifest.ts';
import { platformAdapter as etsyPlatformAdapter } from './etsy/adapter.ts';
import { ETSY_MANIFEST } from './etsy/manifest.ts';
import { platformAdapter as instagramPlatformAdapter } from './instagram/adapter.ts';
import { PLATFORM_MANIFEST as INSTAGRAM_MANIFEST } from './instagram/manifest.ts';
import { platformAdapter as pinterestPlatformAdapter } from './pinterest/adapter.ts';
import { PLATFORM_MANIFEST as PINTEREST_MANIFEST } from './pinterest/manifest.ts';
import { platformAdapter as redditPlatformAdapter } from './reddit/adapter.ts';
import { REDDIT_MANIFEST } from './reddit/manifest.ts';
import { SocialPageDriver } from './social-task.ts';
import { platformAdapter as temuPlatformAdapter } from './temu/adapter.ts';
import { TEMU_MANIFEST } from './temu/manifest.ts';
import { platformAdapter as tiktokPlatformAdapter } from './tiktok/adapter.ts';
import { PLATFORM_MANIFEST as TIKTOK_MANIFEST } from './tiktok/manifest.ts';
import { platformAdapter as xPlatformAdapter } from './x/adapter.ts';
import { PLATFORM_MANIFEST as X_MANIFEST } from './x/manifest.ts';
import { platformAdapter as youtubePlatformAdapter } from './youtube/adapter.ts';
import { PLATFORM_MANIFEST as YOUTUBE_MANIFEST } from './youtube/manifest.ts';

export interface PlatformTaskDriver {
  platform: PlatformId;
  operations: readonly PlatformOperation[];
  execute<Op extends PlatformOperation>(
    request: PlatformRequest<Op>,
    host: PageHost,
  ): Promise<PlatformResult<Op>>;
}

export const PLATFORM_MANIFESTS = [
  AMAZON_MANIFEST,
  ETSY_MANIFEST,
  TEMU_MANIFEST,
  REDDIT_MANIFEST,
  PINTEREST_MANIFEST,
  INSTAGRAM_MANIFEST,
  TIKTOK_MANIFEST,
  X_MANIFEST,
  YOUTUBE_MANIFEST,
] as const;
export const platformRegistry = createPlatformRegistry(PLATFORM_MANIFESTS);

const redditSocialDriver = new SocialPageDriver(REDDIT_MANIFEST, redditPlatformAdapter);
const pinterestSocialDriver = new SocialPageDriver(PINTEREST_MANIFEST, pinterestPlatformAdapter);
const instagramSocialDriver = new SocialPageDriver(INSTAGRAM_MANIFEST, instagramPlatformAdapter);
const tiktokSocialDriver = new SocialPageDriver(TIKTOK_MANIFEST, tiktokPlatformAdapter);
const xSocialDriver = new SocialPageDriver(X_MANIFEST, xPlatformAdapter);
const youtubeSocialDriver = new SocialPageDriver(YOUTUBE_MANIFEST, youtubePlatformAdapter);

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
  ['reddit', redditSocialDriver],
  ['pinterest', pinterestSocialDriver],
  ['instagram', instagramSocialDriver],
  ['tiktok', tiktokSocialDriver],
  ['x', xSocialDriver],
  ['youtube', youtubeSocialDriver],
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
