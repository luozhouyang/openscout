import type { ProductSuggestion } from '@product-scout/contracts';

/** A persisted keyword as the suggestion ranker needs it. */
export interface KeywordSuggestionCandidate {
  id: string;
  term: string;
  normalizedTerm: string;
}

export interface KeywordSuggestionInput {
  /** Titles of the product's own listings. */
  titles: readonly string[];
  /** Persisted keywords to rank against the titles. */
  keywords: readonly KeywordSuggestionCandidate[];
  /** Keywords already linked to the product; never suggested again. */
  existingKeywordIds: readonly string[];
  limit?: number | undefined;
}

/** A listing as the competitor ranker needs it. */
export interface CompetitorSuggestionCandidate {
  id: string;
  title: string;
}

export interface CompetitorSuggestionInput {
  /** Listings already owned by the product. */
  ownListingIds: readonly string[];
  /** Titles of the product's own listings, combined into one token set. */
  ownTitles: readonly string[];
  /** Listings retrieved from the match-candidate query. */
  candidates: readonly CompetitorSuggestionCandidate[];
  /** Listings already linked to the product; never suggested again. */
  existingListingIds: readonly string[];
  limit?: number | undefined;
}

const DEFAULT_LIMIT = 10;

/**
 * Lowercased alphanumeric tokens of a title or keyword.
 *
 * Single characters are dropped: they carry no discriminating power and would
 * make unrelated titles look similar.
 */
export function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 1);
}

function tokenSet(values: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const value of values) {
    for (const token of tokens(value)) {
      set.add(token);
    }
  }
  return set;
}

/**
 * Suggests keywords whose every token appears in at least one listing title.
 *
 * A keyword is only suggested from persisted data; no keyword is invented. The
 * confidence grows with the share of titles the keyword matches and always
 * stays within 0–1, matching the contract's confidence scale.
 */
export function suggestKeywordLinks(input: KeywordSuggestionInput): ProductSuggestion[] {
  if (input.titles.length === 0 || input.keywords.length === 0) {
    return [];
  }

  const titleTokenSets = input.titles.map((title) => new Set(tokens(title)));
  const existing = new Set(input.existingKeywordIds);
  const suggestions: Array<ProductSuggestion & { confidence: number }> = [];

  for (const keyword of input.keywords) {
    if (existing.has(keyword.id)) {
      continue;
    }
    const keywordTokens = [...new Set(tokens(keyword.term))];
    if (keywordTokens.length === 0) {
      continue;
    }

    const matchedTitles = titleTokenSets.filter((titleTokens) =>
      keywordTokens.every((token) => titleTokens.has(token)),
    ).length;
    if (matchedTitles === 0) {
      continue;
    }

    const confidence = confidenceOf((matchedTitles / input.titles.length) * 0.8 + 0.2);
    suggestions.push({ id: keyword.id, label: keyword.term, confidence });
  }

  return suggestions
    .sort(
      (left, right) =>
        right.confidence - left.confidence || compareText(left.id, right.id),
    )
    .slice(0, limitOf(input.limit))
    .map((suggestion) => ({
      id: suggestion.id,
      label: suggestion.label,
      confidence: suggestion.confidence,
    }));
}

/**
 * Suggests competitor listings ranked by title-token Jaccard similarity to the
 * product's own titles.
 *
 * Candidates with no shared token are not suggestions, own and already-linked
 * listings are excluded, and an empty candidate set yields an empty list.
 */
export function suggestCompetitorLinks(input: CompetitorSuggestionInput): ProductSuggestion[] {
  if (input.ownTitles.length === 0 || input.candidates.length === 0) {
    return [];
  }

  const ownTokens = tokenSet(input.ownTitles);
  if (ownTokens.size === 0) {
    return [];
  }

  const excluded = new Set([...input.ownListingIds, ...input.existingListingIds]);
  const suggestions: Array<ProductSuggestion & { confidence: number }> = [];

  for (const candidate of input.candidates) {
    if (excluded.has(candidate.id)) {
      continue;
    }
    const candidateTokens = tokenSet([candidate.title]);
    if (candidateTokens.size === 0) {
      continue;
    }

    let intersection = 0;
    for (const token of candidateTokens) {
      if (ownTokens.has(token)) {
        intersection += 1;
      }
    }
    if (intersection === 0) {
      continue;
    }

    const union = ownTokens.size + candidateTokens.size - intersection;
    suggestions.push({
      id: candidate.id,
      label: candidate.title,
      confidence: confidenceOf(intersection / union),
    });
  }

  return suggestions
    .sort(
      (left, right) =>
        right.confidence - left.confidence || compareText(left.id, right.id),
    )
    .slice(0, limitOf(input.limit))
    .map((suggestion) => ({
      id: suggestion.id,
      label: suggestion.label,
      confidence: suggestion.confidence,
    }));
}

/** Rounds a computed confidence to four decimals and clamps it to 0–1. */
function confidenceOf(value: number): number {
  return Math.min(1, Math.round(value * 10000) / 10000);
}

function limitOf(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_LIMIT;
  }
  return Math.max(0, Math.trunc(limit));
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}
