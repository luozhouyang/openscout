import { createHash } from 'node:crypto';

import type { ProductMatch } from '@openscout/contracts';

/**
 * Product matching v1 (entity resolution, Spec §10).
 *
 * Matching only proposes candidates for human confirmation; it never merges
 * listings or writes `product_id`. Rules:
 *
 * - `same_product`: both records expose the same non-empty platform-scoped
 *   external id (`platform` + `externalId`), confidence 1.
 * - `similar_product`: title token Jaccard >= 0.55 AND attribute consistency
 *   >= 0.6. Records without comparable shared attributes are never similar by
 *   default; sparse platforms can opt in with `allowTitleOnlySimilarity` (which
 *   still needs >= 3 title tokens and never reaches exact-match confidence).
 * - `same_product_concept`: title token Jaccard >= 0.4 AND the normalized
 *   category is non-empty and equal on both sides. Attributes may disagree;
 *   the proposal just says the listings belong to the same concept.
 *
 * Anything else is intentionally not matched. Candidates are returned in a
 * deterministic order (confidence desc, target listing id asc) so repeated
 * runs write the same proposals. Non-external-id proposals are capped below
 * `same_product` confidence.
 */

export const TITLE_JACCARD_THRESHOLD = 0.55;
export const ATTRIBUTE_SIMILARITY_THRESHOLD = 0.6;
export const CONCEPT_TITLE_JACCARD_THRESHOLD = 0.4;
/** Title-only proposals are capped below an exact external-id match. */
export const MAX_TITLE_ONLY_CONFIDENCE = 0.85;
/** Attribute-backed proposals are capped below an exact external-id match. */
export const MAX_SIMILAR_CONFIDENCE = 0.95;
/** Minimum informative title tokens for the opt-in title-only path. */
export const MIN_TITLE_ONLY_TOKENS = 3;

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'de',
  'for',
  'from',
  'in',
  'is',
  'la',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

export interface MatchCandidate {
  /** Listing surrogate id (database id). */
  listingId: string;
  platform?: string;
  externalId?: string;
  title: string;
  /** Explicit category; falls back to `attributes.category`. */
  category?: string;
  attributes?: Record<string, unknown>;
}

export interface ProductMatcherOptions {
  /** Title token Jaccard required for `similar_product`. Defaults to 0.55. */
  titleThreshold?: number;
  /** Shared-attribute consistency required for `similar_product`. Defaults to 0.6. */
  attributeThreshold?: number;
  /** Title token Jaccard required for `same_product_concept`. Defaults to 0.4. */
  conceptTitleThreshold?: number;
  /**
   * Opt-in sparse-platform fallback. When true, two records with no comparable
   * attributes may match on title alone, but only with >= 3 title tokens and a
   * confidence capped at `MAX_TITLE_ONLY_CONFIDENCE`. Defaults to false.
   */
  allowTitleOnlySimilarity?: boolean;
  /** Maximum candidates returned per source listing. Defaults to unlimited. */
  maxResults?: number;
  /** Id factory, injectable for deterministic tests. */
  createId?: () => string;
}

export interface AttributeComparison {
  similarity?: number;
  sharedKeys: number;
}

/**
 * Stable proposal id for an unordered listing pair and match type. Repeated
 * matcher runs produce the same id, matching the repository's canonical pairs.
 */
export function derivedMatchId(
  sourceListingId: string,
  targetListingId: string,
  matchType: ProductMatch['matchType'],
): string {
  const [first, second] =
    sourceListingId <= targetListingId
      ? [sourceListingId, targetListingId]
      : [targetListingId, sourceListingId];
  const hash = createHash('sha256')
    .update(`${first}\u0000${second}\u0000${matchType}`)
    .digest('hex');
  return `match-${hash.slice(0, 32)}`;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function tokenizeTitle(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

export function titleJaccard(sourceTitle: string, targetTitle: string): number {
  const source = new Set(tokenizeTitle(sourceTitle));
  const target = new Set(tokenizeTitle(targetTitle));

  if (source.size === 0 || target.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of source) {
    if (target.has(token)) {
      intersection += 1;
    }
  }

  const union = source.size + target.size - intersection;
  return union === 0 ? 0 : round(intersection / union);
}

function normalizeAttributeValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized.length === 0 ? undefined : normalized;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object')) {
    return [...value]
      .map((item) => String(item).trim().toLowerCase())
      .sort()
      .join('|');
  }
  return undefined;
}

function normalizedAttributes(
  attributes: Record<string, unknown> = {},
  category?: string,
): Map<string, string> {
  const normalized = new Map<string, string>();

  for (const [key, value] of Object.entries(attributes)) {
    const entry = normalizeAttributeValue(value);
    if (entry !== undefined) {
      normalized.set(key.trim().toLowerCase(), entry);
    }
  }

  if (!normalized.has('category') && category !== undefined && category.trim().length > 0) {
    normalized.set('category', category.trim().toLowerCase());
  }

  return normalized;
}

/**
 * Consistency over the keys both records expose:
 * matching shared keys / shared keys. Returns `undefined` when there is no
 * comparable key, which callers must treat as "no attribute evidence".
 */
export function compareAttributes(
  sourceAttributes: Record<string, unknown> = {},
  targetAttributes: Record<string, unknown> = {},
  sourceCategory?: string,
  targetCategory?: string,
): AttributeComparison {
  const source = normalizedAttributes(sourceAttributes, sourceCategory);
  const target = normalizedAttributes(targetAttributes, targetCategory);

  let sharedKeys = 0;
  let matchingKeys = 0;
  for (const [key, value] of source) {
    if (!target.has(key)) {
      continue;
    }
    sharedKeys += 1;
    if (target.get(key) === value) {
      matchingKeys += 1;
    }
  }

  if (sharedKeys === 0) {
    return { sharedKeys: 0 };
  }

  return { similarity: round(matchingKeys / sharedKeys), sharedKeys };
}

/** Attribute consistency, or `undefined` when nothing can be compared. */
export function attributeSimilarity(
  sourceAttributes: Record<string, unknown> = {},
  targetAttributes: Record<string, unknown> = {},
): number | undefined {
  return compareAttributes(sourceAttributes, targetAttributes).similarity;
}

function candidateCategory(candidate: MatchCandidate): string | undefined {
  if (candidate.category !== undefined && candidate.category.trim().length > 0) {
    return candidate.category.trim().toLowerCase();
  }
  const attribute = candidate.attributes?.category;
  if (typeof attribute === 'string' && attribute.trim().length > 0) {
    return attribute.trim().toLowerCase();
  }
  return undefined;
}

function sameCategory(source: MatchCandidate, target: MatchCandidate): boolean {
  const sourceCategory = candidateCategory(source);
  const targetCategory = candidateCategory(target);
  return (
    sourceCategory !== undefined &&
    targetCategory !== undefined &&
    sourceCategory === targetCategory
  );
}

interface MatchEvaluation {
  matchType: ProductMatch['matchType'];
  confidence: number;
  matchingMethod: ProductMatch['matchingMethod'];
}

interface MatchThresholds {
  titleThreshold: number;
  attributeThreshold: number;
  conceptTitleThreshold: number;
  allowTitleOnlySimilarity: boolean;
}

function evaluateMatch(
  source: MatchCandidate,
  target: MatchCandidate,
  options: MatchThresholds,
): MatchEvaluation | undefined {
  if (source.listingId === target.listingId) {
    return undefined;
  }

  const sourceExternalId = source.externalId?.trim() ?? '';
  const targetExternalId = target.externalId?.trim() ?? '';
  const sourcePlatform = source.platform?.trim() ?? '';
  const targetPlatform = target.platform?.trim() ?? '';

  if (
    sourceExternalId.length > 0 &&
    sourceExternalId === targetExternalId &&
    sourcePlatform.length > 0 &&
    sourcePlatform === targetPlatform
  ) {
    return { matchType: 'same_product', confidence: 1, matchingMethod: 'attribute' };
  }

  const textScore = titleJaccard(source.title, target.title);
  if (textScore < options.conceptTitleThreshold) {
    return undefined;
  }

  const attributes = compareAttributes(
    source.attributes,
    target.attributes,
    source.category,
    target.category,
  );
  const hasAttributeEvidence = attributes.similarity !== undefined;
  const categoriesMatch = sameCategory(source, target);

  if (hasAttributeEvidence && textScore >= options.titleThreshold) {
    if ((attributes.similarity as number) >= options.attributeThreshold) {
      const weighted = round(0.6 * textScore + 0.4 * (attributes.similarity as number));
      return {
        matchType: 'similar_product',
        // Never let a text/attribute proposal look like an exact id match.
        confidence: round(Math.min(MAX_SIMILAR_CONFIDENCE, weighted)),
        matchingMethod:
          (attributes.similarity as number) >= textScore ? 'attribute' : 'text_similarity',
      };
    }
  } else if (options.allowTitleOnlySimilarity && !hasAttributeEvidence) {
    const informativeTokens = Math.min(
      tokenizeTitle(source.title).length,
      tokenizeTitle(target.title).length,
    );
    if (textScore >= options.titleThreshold && informativeTokens >= MIN_TITLE_ONLY_TOKENS) {
      return {
        matchType: 'similar_product',
        confidence: round(Math.min(MAX_TITLE_ONLY_CONFIDENCE, textScore)),
        matchingMethod: 'text_similarity',
      };
    }
  }

  if (textScore >= options.conceptTitleThreshold && categoriesMatch) {
    return {
      matchType: 'same_product_concept',
      // Concepts are weaker than similar products; category is the only evidence.
      confidence: round(Math.min(0.65, 0.5 * textScore + 0.15)),
      matchingMethod: 'attribute',
    };
  }

  return undefined;
}

function compareCandidates(
  left: { confidence: number; match: ProductMatch },
  right: { confidence: number; match: ProductMatch },
): number {
  if (right.confidence !== left.confidence) {
    return right.confidence - left.confidence;
  }
  if (left.match.targetListingId !== right.match.targetListingId) {
    return left.match.targetListingId < right.match.targetListingId ? -1 : 1;
  }
  if (left.match.matchType !== right.match.matchType) {
    return left.match.matchType < right.match.matchType ? -1 : 1;
  }
  return 0;
}

export class ProductMatcher {
  constructor(private readonly defaults: ProductMatcherOptions = {}) {}

  match(
    source: MatchCandidate,
    candidates: readonly MatchCandidate[],
    overrides: ProductMatcherOptions = {},
  ): ProductMatch[] {
    const options = { ...this.defaults, ...overrides };
    const thresholds = {
      titleThreshold: options.titleThreshold ?? TITLE_JACCARD_THRESHOLD,
      attributeThreshold: options.attributeThreshold ?? ATTRIBUTE_SIMILARITY_THRESHOLD,
      conceptTitleThreshold: options.conceptTitleThreshold ?? CONCEPT_TITLE_JACCARD_THRESHOLD,
      allowTitleOnlySimilarity: options.allowTitleOnlySimilarity ?? false,
    };
    const createId = options.createId;

    const matched: Array<{ confidence: number; match: ProductMatch }> = [];
    for (const target of candidates) {
      const evaluation = evaluateMatch(source, target, thresholds);
      if (evaluation === undefined) {
        continue;
      }
      matched.push({
        confidence: evaluation.confidence,
        match: {
          id:
            createId === undefined
              ? derivedMatchId(source.listingId, target.listingId, evaluation.matchType)
              : createId(),
          sourceListingId: source.listingId,
          targetListingId: target.listingId,
          matchType: evaluation.matchType,
          confidence: evaluation.confidence,
          matchingMethod: evaluation.matchingMethod,
        },
      });
    }

    matched.sort(compareCandidates);
    const limit = options.maxResults ?? Number.POSITIVE_INFINITY;
    return matched.slice(0, Math.max(0, limit)).map((entry) => entry.match);
  }
}

/** Convenience wrapper for one-vs-many matching. */
export function matchListings(
  source: MatchCandidate,
  candidates: readonly MatchCandidate[],
  options: ProductMatcherOptions = {},
): ProductMatch[] {
  return new ProductMatcher(options).match(source, candidates);
}

/** @deprecated Prefer `ProductMatcher.match`; kept for single-pair callers. */
export interface LegacyMatchCandidate {
  id?: string;
  listingId?: string;
  platform?: string;
  externalId: string;
  title: string;
  attributes?: Record<string, unknown>;
}

/**
 * Legacy single-pair helper. Same rules as `ProductMatcher`, restricted to one
 * candidate, returning at most one proposal.
 */
export function matchProducts(
  source: LegacyMatchCandidate,
  target: LegacyMatchCandidate,
): ProductMatch | undefined {
  const toCandidate = (candidate: LegacyMatchCandidate): MatchCandidate => ({
    listingId: candidate.listingId ?? candidate.id ?? candidate.externalId,
    ...(candidate.platform === undefined ? {} : { platform: candidate.platform }),
    externalId: candidate.externalId,
    title: candidate.title,
    ...(candidate.attributes === undefined ? {} : { attributes: candidate.attributes }),
  });

  const [match] = new ProductMatcher().match(toCandidate(source), [toCandidate(target)]);
  return match;
}
