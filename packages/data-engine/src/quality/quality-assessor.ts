import type { DataQuality, EvidenceSourceType } from '@openscout/contracts';

/**
 * Per-record quality assessment.
 *
 * Completeness only answers "do we have the required fields?". It must not be
 * used as a proxy for confidence in derived figures (sales estimates, market
 * size, consumer personas), so confidence is computed independently from
 * field-level confidences and the sales-estimate confidence.
 *
 * Empty and blank records must never receive a high confidence: a field only
 * contributes to confidence when it is present *and* non-blank.
 */

export interface QualityAssessmentInput {
  requiredFields: string[];
  presentFields: string[];
  /** Present fields whose value is blank; they are treated as missing. */
  blankFields?: string[];
  fieldConfidences?: Record<string, number>;
  /** Undefined means no sales estimate exists (never assume one is reliable). */
  salesEstimateConfidence?: number | undefined;
  /** Timestamp of the most recent direct observation. */
  lastUpdatedAt?: string;
  /** Reference time for freshness; defaults to now. */
  now?: string;
  sourceType?: EvidenceSourceType;
}

const SOURCE_RELIABILITY: Record<EvidenceSourceType, number> = {
  official: 1,
  marketplace: 0.9,
  third_party: 0.7,
  user_provided: 0.8,
  estimated: 0.5,
  inferred: 0.35,
};

const UNKNOWN_SOURCE_RELIABILITY = 0.5;
const UNKNOWN_FRESHNESS = 0.5;
const FRESHNESS_WINDOW_DAYS = 90;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function computeFreshness(input: QualityAssessmentInput, warnings: string[]): number {
  if (input.lastUpdatedAt === undefined) {
    // Unknown age is not the same as fresh data.
    warnings.push('freshness unknown');
    return UNKNOWN_FRESHNESS;
  }

  const updated = Date.parse(input.lastUpdatedAt);
  if (!Number.isFinite(updated)) {
    warnings.push('invalid freshness timestamp');
    return 0;
  }

  const now = input.now === undefined ? Date.now() : Date.parse(input.now);
  const ageDays = (now - updated) / (24 * 60 * 60 * 1000);

  if (ageDays > FRESHNESS_WINDOW_DAYS) {
    warnings.push('data older than 90 days');
  }

  return clamp01(1 - ageDays / FRESHNESS_WINDOW_DAYS);
}

function computeFieldScore(
  presentFields: string[],
  fieldConfidences: Record<string, number>,
): number {
  if (presentFields.length === 0) {
    // No usable data means no evidence of quality, not perfect quality.
    return 0;
  }

  let total = 0;
  for (const field of presentFields) {
    total += clamp01(fieldConfidences[field] ?? 0.5);
  }

  return total / presentFields.length;
}

export function assessQuality(input: QualityAssessmentInput): DataQuality {
  const warnings: string[] = [];

  const required = input.requiredFields;
  const blank = new Set(input.blankFields ?? []);
  const usable = new Set(
    input.presentFields.filter((field) => !blank.has(field) && field.trim().length > 0),
  );

  for (const field of required) {
    if (blank.has(field)) {
      warnings.push(`blank required field: ${field}`);
    } else if (!usable.has(field)) {
      warnings.push(`missing required field: ${field}`);
    }
  }

  const presentRequired = required.filter((field) => usable.has(field));
  const completeness =
    required.length === 0 ? 1 : clamp01(presentRequired.length / required.length);

  const freshness = computeFreshness(input, warnings);

  const sourceReliability =
    input.sourceType === undefined
      ? UNKNOWN_SOURCE_RELIABILITY
      : SOURCE_RELIABILITY[input.sourceType];

  const usableFields = [...usable];
  const fieldScore = computeFieldScore(usableFields, input.fieldConfidences ?? {});

  let confidence: number;
  if (input.salesEstimateConfidence === undefined) {
    warnings.push('sales estimate unavailable');
    // Sales is a key decision signal; never let field completeness imply that
    // it is reliable. A missing estimate caps overall confidence.
    confidence = fieldScore * 0.65;
  } else {
    if (input.salesEstimateConfidence < 0.5) {
      warnings.push('low-confidence sales estimate');
    }
    confidence = fieldScore * (0.65 + 0.35 * clamp01(input.salesEstimateConfidence));
  }

  // Incomplete required data cannot be fully trusted either.
  if (required.length > 0) {
    confidence *= completeness;
  }

  return {
    completeness,
    freshness,
    sourceReliability,
    confidence: clamp01(confidence),
    warnings,
  };
}
