/**
 * Evidence-first customer segmentation.
 *
 * Implements §11.2. Every field is derived from an input signal with an
 * evidence reference; when a signal is missing, the field stays empty (or
 * `priceSensitivity` stays `unknown`) instead of being guessed. Age, income and
 * gender are never inferred because the spec forbids inferring demographics
 * from attention/scenario evidence.
 */

import type { CustomerSegment } from '@product-scout/contracts';

import { normalizeCountry } from './countries.ts';
import type { ReviewTheme } from './themes.ts';

export type { CustomerSegment } from '@product-scout/contracts';

export interface CountrySignal {
  country: string;
  count: number;
  evidenceIds: string[];
}

export type KeywordSignalKind = 'interest' | 'scenario' | 'motivation' | 'pain_point';

export interface KeywordSignal {
  keyword: string;
  count: number;
  evidenceIds: string[];
  /** Generic keyword signals are treated as interests; other fields need an explicit kind. */
  kind?: KeywordSignalKind;
}

export type PriceSensitivity = 'low' | 'medium' | 'high';

export interface PriceSignal {
  priceSensitivity: PriceSensitivity;
  count: number;
  evidenceIds: string[];
}

export interface CustomerAnalysisInput {
  countrySignals: readonly CountrySignal[];
  reviewThemes: readonly ReviewTheme[];
  keywordSignals: readonly KeywordSignal[];
  /**
   * Optional convenience union supplied by the caller. Signal-level evidence is
   * authoritative: this list never gates or pads the emitted evidence ids.
   */
  evidenceIds: readonly string[];
  priceSignals?: readonly PriceSignal[];
  maxCountries?: number;
  maxItems?: number;
}

export type CustomerAnalysisWarningCode =
  | 'country-signals-missing'
  | 'country-signals-malformed'
  | 'country-signals-without-evidence'
  | 'review-themes-missing'
  | 'review-themes-malformed'
  | 'review-themes-without-evidence'
  | 'keyword-signals-malformed'
  | 'keyword-signals-without-evidence'
  | 'price-signals-malformed'
  | 'price-signals-without-evidence'
  | 'price-signals-inconclusive'
  | 'no-evidence-backed-segment';

export interface CustomerAnalysisWarning {
  code: CustomerAnalysisWarningCode;
  message: string;
}

export interface CustomerAnalysisResult {
  segments: CustomerSegment[];
  warnings: CustomerAnalysisWarning[];
}

type LabelSource = 'country' | 'theme' | 'keyword' | 'price';

interface RankedLabel {
  label: string;
  count: number;
  evidenceIds: Set<string>;
  source: LabelSource;
}

interface UsableCountry extends RankedLabel {
  source: 'country';
}

interface UsableTheme extends RankedLabel {
  source: 'theme';
  sentiment: ReviewTheme['sentiment'];
}

interface UsableKeyword extends RankedLabel {
  source: 'keyword';
  kind: KeywordSignalKind;
}

interface UsablePrice extends RankedLabel {
  source: 'price';
  value: PriceSensitivity;
}

interface Collection<T> {
  items: T[];
  malformed: number;
  unsourced: number;
}

const KEYWORD_KINDS: readonly KeywordSignalKind[] = [
  'interest',
  'scenario',
  'motivation',
  'pain_point',
];

const SENTIMENTS: readonly ReviewTheme['sentiment'][] = [
  'positive',
  'negative',
  'neutral',
  'mixed',
];

function isPositiveCount(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function normalizeEvidenceIds(ids: readonly string[] | undefined): Set<string> {
  const result = new Set<string>();
  for (const id of ids ?? []) {
    if (typeof id === 'string' && id.trim().length > 0) {
      result.add(id.trim());
    }
  }
  return result;
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ');
}

function labelKey(label: string): string {
  return label.toLowerCase();
}

function positiveLimit(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

function isKeywordKind(value: string | undefined): value is KeywordSignalKind {
  return value !== undefined && (KEYWORD_KINDS as readonly string[]).includes(value);
}

function isSentiment(value: string): value is ReviewTheme['sentiment'] {
  return (SENTIMENTS as readonly string[]).includes(value);
}

function collectCountries(signals: readonly CountrySignal[]): Collection<UsableCountry> {
  const result: Collection<UsableCountry> = { items: [], malformed: 0, unsourced: 0 };
  const byCountry = new Map<string, UsableCountry>();

  for (const signal of signals) {
    const country = normalizeCountry(signal.country);
    if (!isPositiveCount(signal.count) || country === undefined) {
      result.malformed += 1;
      continue;
    }
    const evidenceIds = normalizeEvidenceIds(signal.evidenceIds);
    if (evidenceIds.size === 0) {
      result.unsourced += 1;
      continue;
    }
    const key = labelKey(country);
    const existing = byCountry.get(key);
    if (existing) {
      existing.count += signal.count;
      for (const id of evidenceIds) {
        existing.evidenceIds.add(id);
      }
    } else {
      byCountry.set(key, {
        label: country,
        count: signal.count,
        evidenceIds,
        source: 'country',
      });
    }
  }

  result.items = [...byCountry.values()].sort(
    (left, right) => right.count - left.count || (left.label < right.label ? -1 : 1),
  );
  return result;
}

function collectThemes(themes: readonly ReviewTheme[]): Collection<UsableTheme> {
  const result: Collection<UsableTheme> = { items: [], malformed: 0, unsourced: 0 };
  const byTheme = new Map<string, UsableTheme>();

  for (const theme of themes) {
    const label = normalizeLabel(theme.theme ?? '');
    if (label.length === 0 || !isPositiveCount(theme.count) || !isSentiment(theme.sentiment)) {
      result.malformed += 1;
      continue;
    }
    const evidenceIds = normalizeEvidenceIds(theme.evidenceIds);
    if (evidenceIds.size === 0) {
      result.unsourced += 1;
      continue;
    }
    const key = labelKey(label);
    const existing = byTheme.get(key);
    if (existing) {
      existing.count += theme.count;
      existing.sentiment = existing.sentiment === theme.sentiment ? existing.sentiment : 'mixed';
      for (const id of evidenceIds) {
        existing.evidenceIds.add(id);
      }
    } else {
      byTheme.set(key, {
        label,
        count: theme.count,
        evidenceIds,
        source: 'theme',
        sentiment: theme.sentiment,
      });
    }
  }

  result.items = [...byTheme.values()].sort(
    (left, right) => right.count - left.count || (left.label < right.label ? -1 : 1),
  );
  return result;
}

function collectKeywords(signals: readonly KeywordSignal[]): Collection<UsableKeyword> {
  const result: Collection<UsableKeyword> = { items: [], malformed: 0, unsourced: 0 };
  const byKeyword = new Map<string, UsableKeyword>();

  for (const signal of signals) {
    const label = normalizeLabel(signal.keyword ?? '');
    if (
      label.length === 0 ||
      !isPositiveCount(signal.count) ||
      (signal.kind !== undefined && !isKeywordKind(signal.kind))
    ) {
      result.malformed += 1;
      continue;
    }
    const evidenceIds = normalizeEvidenceIds(signal.evidenceIds);
    if (evidenceIds.size === 0) {
      result.unsourced += 1;
      continue;
    }
    const kind = signal.kind ?? 'interest';
    const key = `${kind}:${labelKey(label)}`;
    const existing = byKeyword.get(key);
    if (existing) {
      existing.count += signal.count;
      for (const id of evidenceIds) {
        existing.evidenceIds.add(id);
      }
    } else {
      byKeyword.set(key, {
        label,
        count: signal.count,
        evidenceIds,
        source: 'keyword',
        kind,
      });
    }
  }

  result.items = [...byKeyword.values()].sort(
    (left, right) => right.count - left.count || (left.label < right.label ? -1 : 1),
  );
  return result;
}

function collectPrices(signals: readonly PriceSignal[]): Collection<UsablePrice> {
  const result: Collection<UsablePrice> = { items: [], malformed: 0, unsourced: 0 };
  const byValue = new Map<PriceSensitivity, UsablePrice>();

  for (const signal of signals) {
    const value = signal.priceSensitivity;
    if (
      (value !== 'low' && value !== 'medium' && value !== 'high') ||
      !isPositiveCount(signal.count)
    ) {
      result.malformed += 1;
      continue;
    }
    const evidenceIds = normalizeEvidenceIds(signal.evidenceIds);
    if (evidenceIds.size === 0) {
      result.unsourced += 1;
      continue;
    }
    const existing = byValue.get(value);
    if (existing) {
      existing.count += signal.count;
      for (const id of evidenceIds) {
        existing.evidenceIds.add(id);
      }
    } else {
      byValue.set(value, {
        label: value,
        count: signal.count,
        evidenceIds,
        source: 'price',
        value,
      });
    }
  }

  result.items = [...byValue.values()].sort((left, right) => right.count - left.count);
  return result;
}

function resolvePriceSensitivity(prices: readonly UsablePrice[]): PriceSensitivity | 'unknown' {
  const first = prices[0];
  const second = prices[1];
  if (!first) {
    return 'unknown';
  }
  if (second && second.count === first.count) {
    return 'unknown';
  }
  return first.value;
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function ratio(volume: number, target: number): number {
  if (volume <= 0) {
    return 0;
  }
  return Math.min(1, volume / target);
}

function computeConfidence(
  countryVolume: number,
  themeVolume: number,
  keywordVolume: number,
  evidenceCount: number,
  hasPrice: boolean,
): number {
  const confidence =
    0.3 * ratio(countryVolume, 50) +
    0.25 * ratio(themeVolume, 40) +
    0.15 * ratio(keywordVolume, 30) +
    (hasPrice ? 0.1 : 0) +
    0.2 * ratio(evidenceCount, 5);
  return Math.round(Math.min(0.95, confidence) * 100) / 100;
}

/**
 * Deduplicates and truncates labels. The limit is checked before pushing, so a
 * limit of zero emits nothing.
 */
function selectLabels(labels: readonly RankedLabel[], limit: number): RankedLabel[] {
  const seen = new Set<string>();
  const result: RankedLabel[] = [];
  for (const label of labels) {
    if (result.length >= limit) {
      break;
    }
    const key = labelKey(label.label);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(label);
  }
  return result;
}

function collectEvidence(labels: readonly RankedLabel[]): string[] {
  const evidence = new Set<string>();
  for (const label of labels) {
    for (const id of label.evidenceIds) {
      evidence.add(id);
    }
  }
  return [...evidence].sort();
}

function volumeOf(labels: readonly RankedLabel[], source: LabelSource): number {
  return labels
    .filter((label) => label.source === source)
    .reduce((total, label) => total + label.count, 0);
}

/**
 * Analyzes customer segments. Returns only evidence-backed segments; an empty
 * list means there is not enough sourced data to describe an audience.
 */
export function analyzeCustomerSegmentsDetailed(
  input: CustomerAnalysisInput,
): CustomerAnalysisResult {
  const warnings: CustomerAnalysisWarning[] = [];

  const countries = collectCountries(input.countrySignals);
  if (input.countrySignals.length === 0) {
    warnings.push({
      code: 'country-signals-missing',
      message: 'No sourced country signals were provided; target countries were not inferred.',
    });
  } else {
    if (countries.malformed > 0) {
      warnings.push({
        code: 'country-signals-malformed',
        message: 'Country signals with invalid counts or placeholder countries were ignored.',
      });
    }
    if (countries.unsourced > 0) {
      warnings.push({
        code: 'country-signals-without-evidence',
        message: 'Country signals carried no evidence ids and were ignored.',
      });
    }
  }

  const themes = collectThemes(input.reviewThemes);
  if (input.reviewThemes.length === 0) {
    warnings.push({
      code: 'review-themes-missing',
      message: 'No review themes were provided; interests, pain points and motivations stay empty.',
    });
  } else {
    if (themes.malformed > 0) {
      warnings.push({
        code: 'review-themes-malformed',
        message: 'Review themes with invalid counts or unknown sentiment were ignored.',
      });
    }
    if (themes.unsourced > 0) {
      warnings.push({
        code: 'review-themes-without-evidence',
        message: 'Review themes carried no evidence ids and were ignored.',
      });
    }
  }

  const keywords = collectKeywords(input.keywordSignals);
  if (keywords.malformed > 0) {
    warnings.push({
      code: 'keyword-signals-malformed',
      message: 'Keyword signals with invalid counts or unknown kinds were ignored.',
    });
  }
  if (keywords.unsourced > 0) {
    warnings.push({
      code: 'keyword-signals-without-evidence',
      message: 'Keyword signals carried no evidence ids and were ignored.',
    });
  }

  const priceSignals = input.priceSignals ?? [];
  const prices = collectPrices(priceSignals);
  if (prices.malformed > 0) {
    warnings.push({
      code: 'price-signals-malformed',
      message: 'Price signals with invalid counts or sensitivity values were ignored.',
    });
  }
  if (prices.unsourced > 0) {
    warnings.push({
      code: 'price-signals-without-evidence',
      message: 'Price signals carried no evidence ids and were ignored.',
    });
  }

  const priceSensitivity = resolvePriceSensitivity(prices.items);
  if (prices.items.length > 0 && priceSensitivity === 'unknown') {
    warnings.push({
      code: 'price-signals-inconclusive',
      message: 'Price signals disagreed with equal weight; price sensitivity stays unknown.',
    });
  }

  const maxCountries = positiveLimit(input.maxCountries, 10);
  const maxItems = positiveLimit(input.maxItems, 10);

  const positiveThemes = themes.items.filter((theme) => theme.sentiment === 'positive');
  const negativeThemes = themes.items.filter((theme) => theme.sentiment === 'negative');
  const interestKeywords = keywords.items.filter((keyword) => keyword.kind === 'interest');
  const scenarioKeywords = keywords.items.filter((keyword) => keyword.kind === 'scenario');
  const motivationKeywords = keywords.items.filter((keyword) => keyword.kind === 'motivation');
  const painKeywords = keywords.items.filter((keyword) => keyword.kind === 'pain_point');

  const selectedCountries = selectLabels(countries.items, maxCountries);
  const selectedInterests = selectLabels([...positiveThemes, ...interestKeywords], maxItems);
  const selectedScenarios = selectLabels(scenarioKeywords, maxItems);
  const selectedMotivations = selectLabels(motivationKeywords, maxItems);
  const selectedPainPoints = selectLabels([...negativeThemes, ...painKeywords], maxItems);
  const selectedPrices =
    priceSensitivity === 'unknown'
      ? []
      : prices.items.filter((price) => price.value === priceSensitivity);

  const targetCountries = selectedCountries.map((country) => country.label);
  const interests = selectedInterests.map((label) => label.label);
  const purchaseScenarios = selectedScenarios.map((label) => label.label);
  const purchaseMotivations = selectedMotivations.map((label) => label.label);
  const painPoints = selectedPainPoints.map((label) => label.label);

  const hasDescriptor =
    targetCountries.length > 0 ||
    interests.length > 0 ||
    purchaseScenarios.length > 0 ||
    purchaseMotivations.length > 0 ||
    painPoints.length > 0 ||
    priceSensitivity !== 'unknown';

  if (!hasDescriptor) {
    warnings.push({
      code: 'no-evidence-backed-segment',
      message: 'No evidence-backed customer signals were available; no segment was created.',
    });
    return { segments: [], warnings };
  }

  // Only labels that actually reached an emitted field contribute evidence,
  // volumes and confidence. Neutral/mixed themes, truncated labels and
  // inconclusive price evidence are excluded.
  const contributingLabels: RankedLabel[] = [
    ...selectedCountries,
    ...selectedInterests,
    ...selectedScenarios,
    ...selectedMotivations,
    ...selectedPainPoints,
    ...selectedPrices,
  ];
  const evidenceIds = collectEvidence(contributingLabels);
  const hasReviewEvidence = [...selectedInterests, ...selectedPainPoints].some(
    (label) => label.source === 'theme',
  );

  const name =
    targetCountries.length > 0
      ? `Customers in ${targetCountries.join(', ')}`
      : hasReviewEvidence
        ? 'Review-driven customer segment'
        : 'Evidence-backed customer segment';

  const segment: CustomerSegment = {
    id: `customer-segment-${stableHash(`${name}|${evidenceIds.join(',')}`)}`,
    name,
    targetCountries,
    interests,
    purchaseScenarios,
    purchaseMotivations,
    painPoints,
    priceSensitivity,
    evidenceIds,
    confidence: computeConfidence(
      volumeOf(contributingLabels, 'country'),
      volumeOf(contributingLabels, 'theme'),
      volumeOf(contributingLabels, 'keyword'),
      evidenceIds.length,
      priceSensitivity !== 'unknown',
    ),
  };

  return { segments: [segment], warnings };
}

/**
 * Produces evidence-backed customer segments per §11.2. Demographic fields are
 * intentionally absent: without evidence they are omitted rather than inferred.
 */
export function analyzeCustomerSegments(input: CustomerAnalysisInput): CustomerSegment[] {
  return analyzeCustomerSegmentsDetailed(input).segments;
}
