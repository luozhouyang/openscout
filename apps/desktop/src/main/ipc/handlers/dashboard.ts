import type { DashboardSummary } from '@openscout/contracts';

/**
 * Dashboard aggregation. Until the analysis pipeline exists the IPC contract
 * must still answer: the honest response is `available: false` with empty
 * collections and a warning, never invented counts.
 */
export interface DashboardService {
  getSummary(): DashboardSummary | Promise<DashboardSummary>;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return value;
}

/** Immutable baseline. Callers receive a fresh copy so they cannot mutate it. */
export const EMPTY_DASHBOARD_SUMMARY: DashboardSummary = deepFreeze({
  available: false,
  counts: {
    platforms: 0,
    listings: 0,
    sellers: 0,
    reviews: 0,
    opportunities: 0,
    researchTasks: 0,
  },
  recentTasks: [],
  topOpportunities: [],
  warnings: ['Dashboard aggregation is not available yet.'],
});

export function createEmptyDashboardSummary(): DashboardSummary {
  return {
    ...EMPTY_DASHBOARD_SUMMARY,
    counts: { ...EMPTY_DASHBOARD_SUMMARY.counts },
    recentTasks: [...EMPTY_DASHBOARD_SUMMARY.recentTasks],
    topOpportunities: [...EMPTY_DASHBOARD_SUMMARY.topOpportunities],
    warnings: [...EMPTY_DASHBOARD_SUMMARY.warnings],
  };
}

export async function getDashboardSummary(
  service: DashboardService | undefined,
): Promise<DashboardSummary> {
  if (service === undefined) {
    return createEmptyDashboardSummary();
  }
  return service.getSummary();
}
