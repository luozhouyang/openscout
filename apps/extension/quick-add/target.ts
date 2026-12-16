import { parseMarketplaceListing, type CollectPlatform } from '@product-scout/contracts';

export interface QuickTarget {
  platform: CollectPlatform;
  url: string;
  externalId: string;
}

export interface CachedTarget {
  url: string;
  capturedAt: number;
  title?: string | undefined;
}

export interface ResolveInput {
  linkUrl?: string;
  cached?: CachedTarget;
  documentUrl: string;
  now: number;
  maxAgeMs?: number;
}

export function resolveQuickTarget(input: ResolveInput): QuickTarget | undefined {
  const fromLink = input.linkUrl === undefined ? undefined : parseMarketplaceListing(input.linkUrl);
  if (fromLink !== undefined) {
    return {
      platform: fromLink.platform,
      url: fromLink.canonicalUrl,
      externalId: fromLink.externalId,
    };
  }

  const maxAge = input.maxAgeMs ?? 60_000;
  if (input.cached !== undefined && input.now - input.cached.capturedAt <= maxAge) {
    const fromCache = parseMarketplaceListing(input.cached.url);
    if (fromCache !== undefined) {
      return {
        platform: fromCache.platform,
        url: fromCache.canonicalUrl,
        externalId: fromCache.externalId,
      };
    }
  }

  const fromDocument = parseMarketplaceListing(input.documentUrl);
  return fromDocument === undefined
    ? undefined
    : {
        platform: fromDocument.platform,
        url: fromDocument.canonicalUrl,
        externalId: fromDocument.externalId,
      };
}
