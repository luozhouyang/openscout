import type { DashboardSummary, Opportunity, ResearchTask } from '@openscout/contracts';

export interface DashboardService {
  getSummary(): DashboardSummary | Promise<DashboardSummary>;
}

export interface DashboardServiceDeps {
  platforms: { list(): readonly unknown[] };
  listings: { list(): readonly unknown[] };
  sellers: { list(): readonly unknown[] };
  reviews: { count(): number };
  opportunities: { list(query?: { limit?: number }): Opportunity[] };
  research: { listTasks(limit?: number): ResearchTask[] };
}

const OPPORTUNITY_SCAN_LIMIT = 200;
const LIST_LIMIT = 5;
const DASHBOARD_WARNINGS = [
  'Dashboard counts come from locally persisted data, not platform-wide totals.',
  'Growing niches, competition changes and profitable opportunities are unavailable until trend, competition-history and profit integration are complete.',
];

function compareTopOpportunities(left: Opportunity, right: Opportunity): number {
  const leftScore = left.score ?? Number.NEGATIVE_INFINITY;
  const rightScore = right.score ?? Number.NEGATIVE_INFINITY;
  if (leftScore !== rightScore) return rightScore - leftScore;
  if (left.createdAt !== right.createdAt) return right.createdAt.localeCompare(left.createdAt);
  return left.id.localeCompare(right.id);
}

function compareNewOpportunities(left: Opportunity, right: Opportunity): number {
  if (left.createdAt !== right.createdAt) return right.createdAt.localeCompare(left.createdAt);
  return left.id.localeCompare(right.id);
}

function compareRecentTasks(left: ResearchTask, right: ResearchTask): number {
  if (left.createdAt !== right.createdAt) return right.createdAt.localeCompare(left.createdAt);
  return left.id.localeCompare(right.id);
}

export class DashboardService {
  constructor(private readonly deps: DashboardServiceDeps) {}

  getSummary(): DashboardSummary {
    const opportunities = this.deps.opportunities.list({ limit: OPPORTUNITY_SCAN_LIMIT });
    const tasks = this.deps.research.listTasks(OPPORTUNITY_SCAN_LIMIT);
    const topOpportunities = [...opportunities].sort(compareTopOpportunities).slice(0, LIST_LIMIT);
    const newOpportunities = [...opportunities].sort(compareNewOpportunities).slice(0, LIST_LIMIT);
    const recentTasks = [...tasks].sort(compareRecentTasks).slice(0, LIST_LIMIT);
    return {
      available: true,
      counts: {
        platforms: this.deps.platforms.list().length,
        listings: this.deps.listings.list().length,
        sellers: this.deps.sellers.list().length,
        reviews: this.deps.reviews.count(),
        opportunities: opportunities.length,
        researchTasks: tasks.length,
      },
      recentTasks,
      topOpportunities,
      newOpportunities,
      warnings: [...DASHBOARD_WARNINGS],
    };
  }
}

export function createDashboardService(deps: DashboardServiceDeps): DashboardService {
  return new DashboardService(deps);
}
