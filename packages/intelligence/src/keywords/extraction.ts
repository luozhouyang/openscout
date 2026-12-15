import { keywordTokens, normalizeKeywordKey } from './normalize.ts';

export type KeywordCandidateSourceKind =
  | 'title_extract'
  | 'description_extract'
  | 'category_extract';

export interface KeywordCandidate {
  term: string;
  sourceKind: KeywordCandidateSourceKind;
  confidence: number;
}

export interface KeywordListingFields {
  title?: string | undefined;
  description?: string | undefined;
  category?: string | undefined;
}

export interface KeywordCandidateInput {
  titles?: readonly string[] | undefined;
  descriptions?: readonly string[] | undefined;
  categories?: readonly string[] | undefined;
  title?: string | undefined;
  description?: string | undefined;
  category?: string | undefined;
  listings?: readonly KeywordListingFields[] | undefined;
}

export interface ExtractKeywordCandidatesOptions {
  /** Maximum candidates returned. Defaults to 20. */
  limit?: number | undefined;
}

const DEFAULT_CANDIDATE_LIMIT = 20;
const MAX_PHRASE_TOKENS = 4;

const SOURCE_BASE_CONFIDENCE: Readonly<Record<KeywordCandidateSourceKind, number>> = {
  title_extract: 0.65,
  category_extract: 0.55,
  description_extract: 0.42,
};

const SOURCE_PRIORITY: Readonly<Record<KeywordCandidateSourceKind, number>> = {
  title_extract: 0,
  category_extract: 1,
  description_extract: 2,
};

interface CandidateAccumulator {
  tokens: string[];
  counts: Record<KeywordCandidateSourceKind, number>;
  totalCount: number;
}

function isMeaningfulToken(token: string): boolean {
  return token.length > 1 && !/^\d+$/u.test(token);
}

function splitSegments(text: string, category: boolean): string[] {
  const pattern = category ? /[>/|,;\n\r]+/u : /[.!?;:|,\n\r]+/u;
  return text.split(pattern);
}

function textSegments(text: string, category: boolean): string[][] {
  return splitSegments(text, category)
    .map((segment) => keywordTokens(segment).filter(isMeaningfulToken))
    .filter((tokens) => tokens.length > 0);
}

function collectInputTexts(
  input: KeywordCandidateInput,
): Record<KeywordCandidateSourceKind, string[]> {
  const titles: string[] = [];
  const descriptions: string[] = [];
  const categories: string[] = [];
  if (input.title !== undefined) titles.push(input.title);
  if (input.description !== undefined) descriptions.push(input.description);
  if (input.category !== undefined) categories.push(input.category);
  if (input.titles !== undefined) titles.push(...input.titles);
  if (input.descriptions !== undefined) descriptions.push(...input.descriptions);
  if (input.categories !== undefined) categories.push(...input.categories);
  if (input.listings !== undefined) {
    for (const listing of input.listings) {
      if (listing.title !== undefined) titles.push(listing.title);
      if (listing.description !== undefined) descriptions.push(listing.description);
      if (listing.category !== undefined) categories.push(listing.category);
    }
  }
  return {
    title_extract: titles,
    description_extract: descriptions,
    category_extract: categories,
  };
}

function addNgrams(
  accumulators: Map<string, CandidateAccumulator>,
  tokens: readonly string[],
  sourceKind: KeywordCandidateSourceKind,
): void {
  for (let length = 1; length <= Math.min(MAX_PHRASE_TOKENS, tokens.length); length += 1) {
    for (let start = 0; start + length <= tokens.length; start += 1) {
      const phrase = tokens.slice(start, start + length);
      const key = phrase.join(' ');
      let accumulator = accumulators.get(key);
      if (accumulator === undefined) {
        accumulator = {
          tokens: phrase,
          counts: { title_extract: 0, description_extract: 0, category_extract: 0 },
          totalCount: 0,
        };
        accumulators.set(key, accumulator);
      }
      accumulator.counts[sourceKind] += 1;
      accumulator.totalCount += 1;
    }
  }
}

function roundConfidence(value: number): number {
  return Math.min(1, Math.round(value * 10000) / 10000);
}

function dominantSource(
  counts: Record<KeywordCandidateSourceKind, number>,
): KeywordCandidateSourceKind {
  const present = (Object.keys(counts) as KeywordCandidateSourceKind[]).filter(
    (kind) => counts[kind] > 0,
  );
  present.sort(
    (left, right) =>
      SOURCE_PRIORITY[left] - SOURCE_PRIORITY[right] ||
      counts[right] - counts[left] ||
      left.localeCompare(right),
  );
  return present[0] ?? 'description_extract';
}

function isProperSubset(tokens: readonly string[], supersetTokens: readonly string[]): boolean {
  if (tokens.length >= supersetTokens.length) {
    return false;
  }
  const superset = new Set(supersetTokens);
  return tokens.every((token) => superset.has(token));
}

/**
 * Deterministically extracts 1–4 word keyword phrase candidates from listing
 * and product text.
 *
 * Title phrases carry the strongest source weight, then categories, then
 * descriptions. Repeated phrases add confidence, candidates are deduplicated
 * by their normalized key, pure subsets of equally or more frequent phrases
 * are dropped, and no text produces no candidates.
 */
export function extractKeywordCandidates(
  input: KeywordCandidateInput,
  options: ExtractKeywordCandidatesOptions = {},
): KeywordCandidate[] {
  const limit =
    options.limit === undefined || !Number.isFinite(options.limit)
      ? DEFAULT_CANDIDATE_LIMIT
      : Math.max(0, Math.trunc(options.limit));
  if (limit === 0) {
    return [];
  }

  const texts = collectInputTexts(input);
  const accumulators = new Map<string, CandidateAccumulator>();
  for (const sourceKind of ['title_extract', 'category_extract', 'description_extract'] as const) {
    for (const text of texts[sourceKind]) {
      if (text.trim().length === 0) {
        continue;
      }
      const category = sourceKind === 'category_extract';
      for (const tokens of textSegments(text, category)) {
        addNgrams(accumulators, tokens, sourceKind);
      }
    }
  }

  const scored: Array<
    CandidateAccumulator & {
      sourceKind: KeywordCandidateSourceKind;
      confidence: number;
      term: string;
    }
  > = [];
  for (const accumulator of accumulators.values()) {
    const sourceKind = dominantSource(accumulator.counts);
    const base = SOURCE_BASE_CONFIDENCE[sourceKind];
    const occurrenceBonus = Math.min(0.2, 0.05 * (accumulator.totalCount - 1));
    const lengthBonus = Math.min(0.05, 0.01 * (accumulator.tokens.length - 1));
    scored.push({
      ...accumulator,
      sourceKind,
      confidence: roundConfidence(base + occurrenceBonus + lengthBonus),
      term: accumulator.tokens.join(' '),
    });
  }

  const retained = scored.filter((candidate) => {
    for (const other of scored) {
      if (other === candidate) continue;
      if (
        other.totalCount >= candidate.totalCount &&
        isProperSubset(candidate.tokens, other.tokens)
      ) {
        return false;
      }
    }
    return true;
  });

  retained.sort(
    (left, right) =>
      right.confidence - left.confidence ||
      right.tokens.length - left.tokens.length ||
      left.term.localeCompare(right.term),
  );

  const seen = new Set<string>();
  const results: KeywordCandidate[] = [];
  for (const candidate of retained) {
    const key = normalizeKeywordKey(candidate.term);
    if (key.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push({
      term: candidate.term,
      sourceKind: candidate.sourceKind,
      confidence: candidate.confidence,
    });
    if (results.length >= limit) {
      break;
    }
  }
  return results;
}
