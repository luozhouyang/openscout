import type {
  TrendConsensus,
  TrendConsensusSignal,
  TrendDirection,
} from '@product-scout/contracts';
import { classifyTrend } from '@product-scout/intelligence';

export function directionFromPoints(
  points: readonly { at: string; value: number }[],
): 'rising' | 'stable' | 'declining' | 'unknown' {
  const valid = points.filter(
    (point) => Number.isFinite(point.value) && Number.isFinite(Date.parse(point.at)),
  );
  if (valid.length < 2) return 'unknown';
  return classifyTrend(valid.map((point) => ({ observedAt: point.at, value: point.value })));
}

export function resolveCommonTimeWindow(
  spans: readonly { earliest: string; latest: string }[],
): { from: string; to: string } | undefined {
  const valid = spans.filter(
    (span) =>
      Number.isFinite(Date.parse(span.earliest)) && Number.isFinite(Date.parse(span.latest)),
  );
  if (valid.length === 0) return undefined;
  const fromMs = Math.max(...valid.map((span) => Date.parse(span.earliest)));
  const toMs = Math.min(...valid.map((span) => Date.parse(span.latest)));
  if (fromMs > toMs) return undefined;
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

export function computeTrendConsensus(input: {
  keywordId: string;
  keyword: string;
  signals: readonly TrendConsensusSignal[];
}): TrendConsensus {
  const warnings: string[] = [];
  const votesBySource = new Map<string, Set<string>>();
  for (const signal of input.signals) {
    if (signal.direction === 'unknown') continue;
    const set = votesBySource.get(signal.sourceId) ?? new Set<string>();
    set.add(signal.direction);
    votesBySource.set(signal.sourceId, set);
  }
  const votes: string[] = [];
  for (const [sourceId, directions] of [...votesBySource].sort(([a], [b]) => a.localeCompare(b))) {
    if (directions.size === 1) votes.push([...directions][0]!);
    else warnings.push(`source_direction_conflict:${sourceId}`);
  }
  const evidenceIds = [...new Set(input.signals.flatMap((signal) => signal.evidenceIds))];
  const sourceCount = new Set(input.signals.map((signal) => signal.sourceId)).size;
  const base = {
    keywordId: input.keywordId,
    keyword: input.keyword,
    sourceCount,
    signals: [...input.signals],
    evidenceIds,
  };
  if (votes.length < 2) {
    return {
      ...base,
      direction: 'unknown',
      agreement: 'insufficient_data',
      warnings: [...warnings, 'insufficient_directional_sources'],
    };
  }
  const counts = new Map<string, number>();
  for (const vote of votes) counts.set(vote, (counts.get(vote) ?? 0) + 1);
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const [topDirection, topCount] = sorted[0]!;
  const majority = topCount > votes.length / 2;
  if (topCount === votes.length) {
    return { ...base, direction: topDirection as TrendDirection, agreement: 'unanimous', warnings };
  }
  if (majority) {
    return { ...base, direction: topDirection as TrendDirection, agreement: 'majority', warnings };
  }
  return {
    ...base,
    direction: 'mixed',
    agreement: 'mixed',
    warnings: [...warnings, 'no_strict_majority'],
  };
}
