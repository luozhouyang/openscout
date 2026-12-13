import {
  QuickCollectPayloadSchema,
  isSafeJsonValue,
  parseMarketplaceListing,
  validateQuickCollectConsistency,
  type QuickCollectPayload,
} from '@product-scout/contracts';
import { canonicalizeUrl } from '@product-scout/shared';

import type { QuickTarget } from './target.ts';

/**
 * Bounds of a quick record, mirrored from QuickRecordSchema.
 *
 * Adapters intentionally keep everything a full collection can use: Etsy's
 * live carousel exposes main images, per-image thumbnails and a video
 * thumbnail in the same subtree, and Temu galleries can be longer than 20.
 * A quick add is a transport snapshot with stricter bounds, so it projects
 * the record instead of failing the whole add on a field the desktop would
 * never accept.
 */
const QUICK_RECORD_LIMITS = {
  title: 500,
  description: 20_000,
  category: 200,
  sellerName: 500,
  images: 20,
  imageUrl: 2048,
  warning: 500,
  warnings: 50,
  attributesBytes: 64 * 1024,
} as const;

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function clampText(value: unknown, max: number): unknown {
  return typeof value === 'string' && value.length > max ? value.slice(0, max) : value;
}

function quickImageList(record: Record<string, unknown>): string[] | undefined {
  const sources = [record['images'], record['imageUrls']].filter((value): value is unknown[] =>
    Array.isArray(value),
  );
  if (sources.length === 0) {
    return undefined;
  }

  // Some adapters populate only one alias, so both lists contribute. Invalid
  // URLs are dropped instead of failing the whole record.
  const images: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const value of source) {
      if (
        typeof value !== 'string' ||
        value.length === 0 ||
        value.length > QUICK_RECORD_LIMITS.imageUrl
      ) {
        continue;
      }
      try {
        if (new URL(value).protocol !== 'https:') {
          continue;
        }
      } catch {
        continue;
      }
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      images.push(value);
      if (images.length === QUICK_RECORD_LIMITS.images) {
        return images;
      }
    }
  }
  return images;
}

function insideQuickAttributes(value: unknown): boolean {
  return (
    isSafeJsonValue(value) && JSON.stringify(value).length <= QUICK_RECORD_LIMITS.attributesBytes
  );
}

/**
 * Projects an adapter record onto the quick-add contract.
 *
 * Only fields that have a bound in QuickRecordSchema are touched; identity
 * fields (platform, externalId, url) are left untouched so a genuinely wrong
 * record still fails validation and is reported as incomplete.
 */
export function normalizeQuickRecord(record: unknown): unknown {
  const source = plainRecord(record);
  if (source === undefined) {
    return record;
  }

  const normalized: Record<string, unknown> = { ...source };
  const images = quickImageList(source);
  if (images !== undefined) {
    if (Array.isArray(source['images'])) {
      normalized['images'] = images;
    }
    if (Array.isArray(source['imageUrls'])) {
      normalized['imageUrls'] = images;
    }
  }

  normalized['title'] = clampText(source['title'], QUICK_RECORD_LIMITS.title);
  normalized['description'] = clampText(source['description'], QUICK_RECORD_LIMITS.description);
  normalized['category'] = clampText(source['category'], QUICK_RECORD_LIMITS.category);

  const seller = plainRecord(source['seller']);
  if (seller !== undefined) {
    normalized['seller'] = {
      ...seller,
      ...(typeof seller['name'] === 'string'
        ? { name: clampText(seller['name'], QUICK_RECORD_LIMITS.sellerName) }
        : {}),
    };
  }

  if (source['attributes'] !== undefined && !insideQuickAttributes(source['attributes'])) {
    delete normalized['attributes'];
  }

  return normalized;
}

export function selectCardRecord(records: unknown[], externalId: string): unknown {
  for (const record of records) {
    if (typeof record !== 'object' || record === null) continue;
    const url = (record as Record<string, unknown>)['url'];
    if (typeof url !== 'string') continue;
    if (parseMarketplaceListing(url)?.externalId === externalId) {
      return record;
    }
  }
  return undefined;
}

export interface BuildPayloadInput {
  quickId: string;
  target: QuickTarget;
  action: 'listing_detail' | 'search';
  targetKind: 'listing' | 'card';
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  warnings: string[];
  completeness: number;
  title?: string;
}

export function buildQuickCollectPayload(input: BuildPayloadInput): QuickCollectPayload {
  const payload = QuickCollectPayloadSchema.parse({
    quickId: input.quickId,
    platform: input.target.platform,
    action: input.action,
    targetKind: input.targetKind,
    url: input.target.url,
    pageUrl: canonicalizeUrl(input.pageUrl),
    records: input.records.map(normalizeQuickRecord),
    extractedAt: input.extractedAt,
    warnings: input.warnings
      .slice(0, QUICK_RECORD_LIMITS.warnings)
      .map((warning) => warning.slice(0, QUICK_RECORD_LIMITS.warning)),
    completeness: input.completeness,
    ...(input.title === undefined
      ? {}
      : { title: input.title.slice(0, QUICK_RECORD_LIMITS.title) }),
  });

  const consistency = validateQuickCollectConsistency(payload);
  if (!consistency.ok) {
    throw new Error(consistency.message);
  }
  return payload;
}
