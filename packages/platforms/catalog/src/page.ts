import type { PlatformAdapter, PlatformId } from '@product-scout/platform-contract';
import { amazonAdapter } from '@product-scout/platform-amazon/page';
import { etsyAdapter } from '@product-scout/platform-etsy/page';
import { temuAdapter } from '@product-scout/platform-temu/page';

export const PAGE_DRIVERS: ReadonlyMap<PlatformId, PlatformAdapter> = new Map([
  ['amazon', amazonAdapter],
  ['etsy', etsyAdapter],
  ['temu', temuAdapter],
]);
