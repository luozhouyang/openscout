import { z } from 'zod';

import { COLLECT_PLATFORMS, type CollectPlatform } from '../domain/platforms.ts';
import { IsoDateSchema } from '../schemas/primitives.ts';
import { CollectPlatformSchema } from './collect.ts';

const MAX_URL_LENGTH = 2048;

export interface MarketplaceListingRef {
  platform: CollectPlatform;
  externalId: string;
  canonicalUrl: string;
}

interface PlatformHostRule {
  readonly apex: string;
  /** When false, only the exact host is accepted; subdomains are lookalikes. */
  readonly includeSubdomains: boolean;
}

const PLATFORM_HOSTS: Readonly<Record<CollectPlatform, readonly PlatformHostRule[]>> = {
  etsy: [{ apex: 'etsy.com', includeSubdomains: true }],
  temu: [{ apex: 'temu.com', includeSubdomains: true }],
  amazon: [
    { apex: 'amazon.com', includeSubdomains: false },
    { apex: 'www.amazon.com', includeSubdomains: false },
  ],
};

function normalizedHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/u, '');
}

/**
 * True when a hostname belongs to the platform.
 *
 * Etsy and Temu accept their apex and any subdomain. Amazon v1 accepts only
 * `amazon.com` and `www.amazon.com`: ccTLDs and `smile.amazon.com` are out of
 * scope, and a suffix match must never accept a lookalike such as
 * `www.amazon.com.example.net`.
 */
export function marketplaceHostMatches(hostname: string, platform: CollectPlatform): boolean {
  const host = normalizedHost(hostname);
  return PLATFORM_HOSTS[platform].some(({ apex, includeSubdomains }) =>
    includeSubdomains ? host === apex || host.endsWith(`.${apex}`) : host === apex,
  );
}

function parseUrl(raw: string): URL | undefined {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    return undefined;
  }
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      /^https:\/\/[^/]*@/u.test(url.href) ||
      url.hostname.endsWith('.')
    ) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

/** Amazon product paths, including locale prefixes and a slug before `/dp/`. */
const AMAZON_PRODUCT_PATH = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Za-z0-9]{10})(?:\/|$)/u;

function parseListingId(url: URL): { platform: CollectPlatform; externalId: string } | undefined {
  const host = normalizedHost(url.hostname);

  if (marketplaceHostMatches(host, 'etsy')) {
    const match = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)(?:\/|$)/u);
    return match?.[1] === undefined ? undefined : { platform: 'etsy', externalId: match[1] };
  }

  if (marketplaceHostMatches(host, 'temu')) {
    const fromQuery =
      url.searchParams.get('goods_id') ??
      url.searchParams.get('goodsId') ??
      url.searchParams.get('product_id');
    const fromPath =
      url.pathname.match(/\/(?:goods|product)\/([^/?#]+)/iu)?.[1] ??
      url.pathname.match(/-g-([^/?#]+)\.html$/iu)?.[1];
    const rawId = fromQuery ?? fromPath?.replace(/\.html?$/iu, '');
    if (rawId === undefined || !/^[A-Za-z0-9_-]{1,128}$/u.test(rawId)) {
      return undefined;
    }
    return { platform: 'temu', externalId: rawId };
  }

  if (marketplaceHostMatches(host, 'amazon')) {
    const match = url.pathname.match(AMAZON_PRODUCT_PATH);
    if (match?.[1] === undefined) {
      return undefined;
    }
    // ASINs are uppercase; a lowercase path normalizes to the same listing.
    return { platform: 'amazon', externalId: match[1].toUpperCase() };
  }

  return undefined;
}

function canonicalListingUrl(platform: CollectPlatform, externalId: string): string {
  switch (platform) {
    case 'etsy':
      return `https://www.etsy.com/listing/${externalId}`;
    case 'temu':
      return `https://www.temu.com/goods.html?goods_id=${encodeURIComponent(externalId)}`;
    case 'amazon':
      return `https://www.amazon.com/dp/${externalId}`;
  }
}

export function parseMarketplaceListing(raw: string): MarketplaceListingRef | undefined {
  const url = parseUrl(raw);
  if (url === undefined) {
    return undefined;
  }
  const parsed = parseListingId(url);
  if (parsed === undefined) {
    return undefined;
  }
  return {
    platform: parsed.platform,
    externalId: parsed.externalId,
    canonicalUrl: canonicalListingUrl(parsed.platform, parsed.externalId),
  };
}

export const MarketplaceUrlSchema = z
  .string()
  .max(MAX_URL_LENGTH)
  .superRefine((value, ctx) => {
    const url = parseUrl(value);
    if (url === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'Expected an https marketplace URL without userinfo',
      });
      return;
    }
    const host = normalizedHost(url.hostname);
    if (!COLLECT_PLATFORMS.some((platform) => marketplaceHostMatches(host, platform))) {
      ctx.addIssue({ code: 'custom', message: 'Expected an Etsy, Temu or Amazon host' });
    }
  });

export const ListingUrlSchema = MarketplaceUrlSchema.superRefine((value, ctx) => {
  if (parseMarketplaceListing(value) === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Expected an Etsy, Temu or Amazon listing URL' });
  }
});

export const QUICK_ADD_FEATURE = 'collect.quick';
export const QUICK_COLLECT_ENVELOPE_TYPE = 'collect.quick';
export const QUICK_COLLECT_ACK_ENVELOPE_TYPE = 'collect.quick.ack';
export const QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE = 'collect.quick.request';

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 5) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 2000;
  if (Array.isArray(value)) {
    return value.length <= 50 && value.every((item) => isSafeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return (
      entries.length <= 50 &&
      entries.every(
        ([key, item]) =>
          key.length <= 128 && !BLOCKED_KEYS.has(key) && isSafeJsonValue(item, depth + 1),
      )
    );
  }
  return false;
}

const CurrencySchema = z.string().regex(/^[A-Z]{3}$/u);

export const ImageUrlSchema = z
  .string()
  .max(MAX_URL_LENGTH)
  .superRefine((value, ctx) => {
    const url = parseUrl(value);
    if (url === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Expected an https image URL without userinfo' });
    }
  });

export const QuickRecordSchema = z
  .object({
    platform: CollectPlatformSchema,
    externalId: z
      .string()
      .min(1)
      .max(128)
      // eslint-disable-next-line no-control-regex -- marketplace ids must not carry control characters
      .regex(/^[^\u0000-\u001f\u007f]+$/u),
    title: z.string().min(1).max(500),
    url: ListingUrlSchema,
    description: z.string().max(20_000).optional(),
    price: z
      .union([
        z.number().nonnegative(),
        z.string().max(64),
        z.object({ amount: z.number().nonnegative(), currency: CurrencySchema }),
      ])
      .optional(),
    currency: CurrencySchema.optional(),
    rating: z.number().min(0).max(5).optional(),
    reviewCount: z.number().int().nonnegative().optional(),
    seller: z
      .object({ externalId: z.string().min(1).max(128), name: z.string().max(500).optional() })
      .optional(),
    images: z.array(ImageUrlSchema).max(20).optional(),
    imageUrls: z.array(ImageUrlSchema).max(20).optional(),
    category: z.string().max(200).optional(),
    attributes: z.unknown().optional(),
    source: z
      .object({
        sourceUrl: MarketplaceUrlSchema,
        collectedAt: IsoDateSchema,
        extractionMethod: z.string().min(1).max(64),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.attributes !== undefined) {
      if (!isSafeJsonValue(value.attributes)) {
        ctx.addIssue({ code: 'custom', message: 'attributes exceed safety bounds' });
        return;
      }
      if (JSON.stringify(value.attributes).length > 64 * 1024) {
        ctx.addIssue({ code: 'custom', message: 'attributes exceed 64 KiB' });
      }
    }
  });

const QuickIdSchema = z
  .string()
  .regex(
    /^quick:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    'Expected quick:<uuid>',
  );

export const QuickCaptureRequestSchema = z.object({
  quickId: QuickIdSchema,
  platform: CollectPlatformSchema,
  url: ListingUrlSchema,
  pageUrl: MarketplaceUrlSchema,
  targetKind: z.enum(['listing', 'card']),
  title: z.string().max(500).optional(),
});

export type QuickCaptureRequest = z.infer<typeof QuickCaptureRequestSchema>;

export const QuickCollectPayloadSchema = z.object({
  quickId: QuickIdSchema,
  platform: CollectPlatformSchema,
  action: z.enum(['listing_detail', 'search']),
  targetKind: z.enum(['listing', 'card']),
  url: ListingUrlSchema,
  pageUrl: MarketplaceUrlSchema,
  records: z.tuple([QuickRecordSchema]),
  extractedAt: IsoDateSchema,
  warnings: z.array(z.string().max(500)).max(50),
  completeness: z.number().min(0).max(1),
  title: z.string().max(500).optional(),
});

export type QuickCollectPayload = z.infer<typeof QuickCollectPayloadSchema>;

export const QuickCollectAckPayloadSchema = z.object({
  quickId: QuickCollectPayloadSchema.shape.quickId,
  status: z.enum(['accepted', 'rejected']),
  retryable: z.boolean().default(false),
  errorCode: z.string().max(64).optional(),
  message: z.string().max(500).optional(),
});

export type QuickCollectAckPayload = z.infer<typeof QuickCollectAckPayloadSchema>;

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

export function validateQuickCollectConsistency(
  payload: QuickCollectPayload,
): { ok: true } | { ok: false; message: string } {
  const target = parseMarketplaceListing(payload.url);
  if (target === undefined || target.platform !== payload.platform) {
    return fail('platform does not match the target URL');
  }
  const record = payload.records[0];
  if (record.platform !== payload.platform) {
    return fail('record platform does not match the payload platform');
  }
  const recordTarget = parseMarketplaceListing(record.url);
  if (recordTarget === undefined || recordTarget.externalId !== target.externalId) {
    return fail('record URL does not canonicalize to the target listing');
  }
  if (recordTarget.platform !== payload.platform) {
    return fail('record URL platform does not match the payload platform');
  }
  if (record.externalId !== target.externalId) {
    return fail('record external id does not match the target URL');
  }
  if (payload.targetKind === 'listing' && payload.action !== 'listing_detail') {
    return fail('targetKind listing requires action listing_detail');
  }
  if (payload.targetKind === 'card' && payload.action !== 'search') {
    return fail('targetKind card requires action search');
  }
  return { ok: true };
}
