import type { HttpDriver, PlatformId } from '@product-scout/platform-contract';
import { redditHttpDriver } from '@product-scout/platform-reddit/http';

export const HTTP_DRIVERS: ReadonlyMap<PlatformId, HttpDriver> = new Map([
  ['reddit', redditHttpDriver],
]);
