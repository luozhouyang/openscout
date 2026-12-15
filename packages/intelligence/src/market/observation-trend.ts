export interface ObservationTrendPoint {
  listingId: string;
  observedAt: string;
  reviewCount?: number | undefined;
  evidenceId?: string | undefined;
}

export interface ObservationTrendInput {
  period: { start: string; end: string };
  observations: readonly ObservationTrendPoint[];
}

export interface ObservationTrendMetric {
  value: number;
  confidence: number;
  evidenceIds: string[];
  method: string;
}

export interface ObservationTrendResult {
  status: 'ok' | 'partial' | 'insufficient_data';
  observationPoints: number;
  reviewVelocity?: ObservationTrendMetric | undefined;
  reviewGrowthRate?: ObservationTrendMetric | undefined;
  warnings: string[];
  evidenceIds: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const METHOD = 'listing_observation_proxy';

function uniqueStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function computeObservationTrend(input: ObservationTrendInput): ObservationTrendResult {
  const start = Date.parse(input.period.start);
  const end = Date.parse(input.period.end);
  const warnings: string[] = [];

  const inPeriod = input.observations.filter((point) => {
    const timestamp = Date.parse(point.observedAt);
    return Number.isFinite(timestamp) && timestamp >= start && timestamp <= end;
  });
  const timestamps = new Set(inPeriod.map((point) => Date.parse(point.observedAt)));
  const observationPoints = timestamps.size;

  if (observationPoints < 2) {
    warnings.push('at least two distinct observation timestamps are required for observed growth');
    return {
      status: 'insufficient_data',
      observationPoints,
      warnings,
      evidenceIds: [],
    };
  }

  const byListing = new Map<string, ObservationTrendPoint[]>();
  for (const point of inPeriod) {
    const list = byListing.get(point.listingId) ?? [];
    list.push(point);
    byListing.set(point.listingId, list);
  }

  const firstSum: number[] = [];
  const lastSum: number[] = [];
  const firstEvidence: string[] = [];
  const lastEvidence: string[] = [];
  const allTimes: number[] = [];
  let listingsWithReviewPoints = 0;
  let listingsWithEvidencePairs = 0;
  let noEvidenceCount = 0;

  for (const points of byListing.values()) {
    const rated = points.filter(
      (point) =>
        point.reviewCount !== undefined &&
        Number.isFinite(point.reviewCount) &&
        point.reviewCount >= 0,
    );
    if (rated.length === 0) continue;
    listingsWithReviewPoints += 1;
    const sorted = [...rated].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    if (Date.parse(first.observedAt) === Date.parse(last.observedAt)) continue;
    if (first.evidenceId === undefined || last.evidenceId === undefined) {
      noEvidenceCount += 1;
      continue;
    }
    listingsWithEvidencePairs += 1;
    firstSum.push(first.reviewCount!);
    lastSum.push(last.reviewCount!);
    firstEvidence.push(first.evidenceId);
    lastEvidence.push(last.evidenceId);
    allTimes.push(Date.parse(first.observedAt), Date.parse(last.observedAt));
  }

  if (noEvidenceCount > 0) {
    warnings.push(
      `${noEvidenceCount} listing(s) were skipped because their observation pair lacks evidence`,
    );
  }
  if (listingsWithEvidencePairs === 0 || firstSum.length === 0) {
    warnings.push('no listing has two evidence-backed review-count observations in the period');
    return { status: 'insufficient_data', observationPoints, warnings, evidenceIds: [] };
  }

  const minTime = Math.min(...allTimes);
  const maxTime = Math.max(...allTimes);
  const days = (maxTime - minTime) / DAY_MS;
  if (days <= 0) {
    warnings.push('observation span must be positive');
    return { status: 'insufficient_data', observationPoints, warnings, evidenceIds: [] };
  }
  const totalFirst = firstSum.reduce((sum, value) => sum + value, 0);
  const totalLast = lastSum.reduce((sum, value) => sum + value, 0);
  const delta = totalLast - totalFirst;
  const confidence = Math.min(1, listingsWithEvidencePairs / Math.max(1, listingsWithReviewPoints));
  const evidenceIds = uniqueStrings([...firstEvidence, ...lastEvidence]);
  const reviewVelocity: ObservationTrendMetric = {
    value: delta / days,
    confidence,
    evidenceIds,
    method: METHOD,
  };
  const reviewGrowthRate: ObservationTrendMetric | undefined =
    totalFirst > 0
      ? { value: delta / totalFirst, confidence, evidenceIds, method: METHOD }
      : undefined;
  if (reviewGrowthRate === undefined) {
    warnings.push('review growth rate is unavailable because the baseline review count is zero');
  }

  return {
    status: reviewGrowthRate === undefined ? 'partial' : 'ok',
    observationPoints,
    reviewVelocity,
    ...(reviewGrowthRate === undefined ? {} : { reviewGrowthRate }),
    warnings,
    evidenceIds,
  };
}
