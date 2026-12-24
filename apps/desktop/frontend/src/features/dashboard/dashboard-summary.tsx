import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type { DashboardCounts, Opportunity, ResearchTask } from '@openscout/contracts';
import {
  Activity,
  Boxes,
  ChartNoAxesCombined,
  CircleAlert,
  Compass,
  Database,
  FlaskConical,
  Plug,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { useT } from '../../i18n';

export interface DashboardNamedItem {
  id: string;
  name: string;
  description?: string;
}

export interface DashboardCollectionStatus {
  connected?: boolean;
  pendingTasks: number;
  activeTasks?: number;
}

/**
 * Dashboard view model. The IPC contract owns `available`, `counts`,
 * `recentTasks`, `topOpportunities` and `warnings`; the additional sections are
 * optional because the aggregation service may not expose them yet. Missing
 * data always renders an empty state — never a zero-valued metric.
 */
export interface DashboardSummaryData {
  available: boolean;
  counts?: DashboardCounts;
  recentTasks?: readonly ResearchTask[];
  topOpportunities?: readonly Opportunity[];
  newOpportunities?: readonly Opportunity[];
  growingNiches?: readonly DashboardNamedItem[];
  competitionChanges?: readonly DashboardNamedItem[];
  profitableOpportunities?: readonly Opportunity[];
  collectionStatus?: DashboardCollectionStatus;
  warnings?: readonly string[];
}

interface SummaryCardProps {
  title: string;
  description: string;
  icon: LucideIcon;
  children: ReactNode;
  className?: string;
}

function SummaryCard({ title, description, icon: Icon, children, className }: SummaryCardProps) {
  return (
    <Card size="sm" className={className ?? 'min-h-40'}>
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <Icon aria-hidden="true" className="size-4" />
          </span>
          <CardTitle role="heading" aria-level={2}>
            {title}
          </CardTitle>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">{children}</CardContent>
    </Card>
  );
}

function EmptyMessage({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function KpiCard({
  label,
  value,
  icon: Icon,
  emphasized = false,
}: {
  label: string;
  value: number | undefined;
  icon: LucideIcon;
  emphasized?: boolean;
}) {
  return (
    <Card size="sm" className={emphasized ? 'bg-card shadow-xs' : undefined}>
      <CardContent className="flex items-center justify-between gap-3 py-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
            {value === undefined ? <span className="text-muted-foreground">—</span> : value}
          </p>
        </div>
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon aria-hidden="true" className="size-4" />
        </span>
      </CardContent>
    </Card>
  );
}

function ResearchTaskList({ tasks }: { tasks: readonly ResearchTask[] }) {
  const t = useT();
  if (tasks.length === 0) {
    return <EmptyMessage>{t('common.dashboard.cards.recentResearch.empty')}</EmptyMessage>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {tasks.slice(0, 4).map((task) => (
        <li key={task.id} className="flex items-center justify-between gap-3 text-sm">
          <span className="truncate font-medium text-foreground">{task.name}</span>
          <Badge variant="secondary">{task.status}</Badge>
        </li>
      ))}
    </ul>
  );
}

function OpportunityList({
  items,
  emptyMessage,
}: {
  items: readonly Opportunity[];
  emptyMessage: string;
}) {
  const t = useT();
  if (items.length === 0) {
    return <EmptyMessage>{emptyMessage}</EmptyMessage>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.slice(0, 4).map((item) => (
        <li key={item.id} className="flex items-center justify-between gap-3 text-sm">
          <span className="truncate font-medium text-foreground">{item.name}</span>
          {item.score === undefined ? null : (
            <Badge variant="outline">{t('common.dashboard.score', { score: item.score })}</Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

function NamedItemList({
  items,
  emptyMessage,
}: {
  items: readonly DashboardNamedItem[];
  emptyMessage: string;
}) {
  if (items.length === 0) {
    return <EmptyMessage>{emptyMessage}</EmptyMessage>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.slice(0, 4).map((item) => (
        <li key={item.id} className="truncate text-sm font-medium text-foreground">
          {item.name}
        </li>
      ))}
    </ul>
  );
}

function CollectionTaskCounts({ status }: { status: DashboardCollectionStatus }) {
  const t = useT();
  return (
    <>
      {status.pendingTasks > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('common.dashboard.collection.pending', { count: status.pendingTasks })}
        </p>
      ) : null}
      {status.activeTasks !== undefined && status.activeTasks > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('common.dashboard.collection.active', { count: status.activeTasks })}
        </p>
      ) : null}
    </>
  );
}

function CollectionStatus({ status }: { status: DashboardCollectionStatus | undefined }) {
  const t = useT();
  if (status === undefined) {
    return <EmptyMessage>{t('common.dashboard.collection.unavailable')}</EmptyMessage>;
  }
  if (status.connected === undefined) {
    return (
      <div className="flex flex-col gap-1">
        <EmptyMessage>{t('common.dashboard.collection.connectionUnavailable')}</EmptyMessage>
        <CollectionTaskCounts status={status} />
        <a
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          href="#/listings"
        >
          {t('common.dashboard.collection.viewResults')}
        </a>
      </div>
    );
  }
  if (!status.connected) {
    return (
      <div className="flex flex-col gap-1">
        <EmptyMessage>{t('common.dashboard.collection.disconnected')}</EmptyMessage>
        <CollectionTaskCounts status={status} />
        <a
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          href="#/settings/extension"
        >
          {t('common.dashboard.collection.configureExtension')}
        </a>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <span aria-hidden="true" className="size-2 rounded-full bg-success" />
        {t('common.dashboard.collection.connected')}
      </p>
      <CollectionTaskCounts status={status} />
      <a
        className="text-sm font-medium text-primary underline-offset-4 hover:underline"
        href="#/listings"
      >
        {t('common.dashboard.collection.viewResults')}
      </a>
    </div>
  );
}

const PRIMARY_COUNTS: ReadonlyArray<{
  key: keyof DashboardCounts;
  icon: LucideIcon;
}> = [
  { key: 'products', icon: Boxes },
  { key: 'listings', icon: Database },
  { key: 'opportunities', icon: Compass },
  { key: 'researchTasks', icon: Activity },
];

const SECONDARY_COUNTS: ReadonlyArray<keyof DashboardCounts> = [
  'platforms',
  'sellers',
  'reviews',
  'provisionalProducts',
  'pendingMerges',
  'watchProducts',
  'pursueProducts',
];

/** Top-of-page KPI strip backed exclusively by `dashboard.getSummary`. */
export function DashboardKpis({ summary }: { summary: DashboardSummaryData }) {
  const t = useT();
  const counts = summary.counts;
  return (
    <section aria-labelledby="dashboard-counts-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="dashboard-counts-title" className="text-base font-semibold text-foreground">
            {t('common.dashboard.counts.title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('common.dashboard.counts.description')}
          </p>
        </div>
      </div>
      {counts === undefined ? (
        <Card size="sm">
          <CardContent className="py-3">
            <EmptyMessage>{t('common.dashboard.counts.unavailable')}</EmptyMessage>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {PRIMARY_COUNTS.map(({ key, icon }) => (
              <KpiCard
                key={key}
                label={t(`common.dashboard.counts.${key}`)}
                value={counts[key]}
                icon={icon}
                emphasized
              />
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {SECONDARY_COUNTS.map((key) => (
              <div
                key={key}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
              >
                <span className="text-xs text-muted-foreground">
                  {t(`common.dashboard.counts.${key}`)}
                </span>
                <span className="text-sm font-semibold tabular-nums text-foreground">
                  {counts[key] === undefined ? '—' : counts[key]}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** Activity, opportunity signals and collection status below the KPI strip. */
export function DashboardActivity({ summary }: { summary: DashboardSummaryData }) {
  const t = useT();
  const newOpportunities = summary.newOpportunities ?? summary.topOpportunities ?? [];
  const warnings = summary.warnings ?? [];
  const hasNewOpportunities = summary.newOpportunities !== undefined;

  return (
    <div className="flex flex-col gap-4">
      {warnings.length > 0 ? (
        <Alert variant={summary.available ? 'default' : 'destructive'}>
          <CircleAlert />
          <AlertTitle>
            {summary.available
              ? t('common.dashboard.warnings.dataQuality')
              : t('common.dashboard.warnings.unavailable')}
          </AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {warnings.map((warning, index) => (
                <li key={`${index}:${warning}`}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <SummaryCard
          title={t('common.dashboard.cards.recentResearch.title')}
          description={t('common.dashboard.cards.recentResearch.description')}
          icon={FlaskConical}
        >
          <ResearchTaskList tasks={summary.recentTasks ?? []} />
        </SummaryCard>

        <SummaryCard
          title={
            hasNewOpportunities
              ? t('common.dashboard.cards.newOpportunities.title')
              : t('common.dashboard.cards.topOpportunities.title')
          }
          description={
            hasNewOpportunities
              ? t('common.dashboard.cards.newOpportunities.description')
              : t('common.dashboard.cards.topOpportunities.description')
          }
          icon={Compass}
        >
          <OpportunityList
            items={newOpportunities}
            emptyMessage={t('common.dashboard.cards.opportunities.empty')}
          />
        </SummaryCard>

        <SummaryCard
          title={t('common.dashboard.cards.collection.title')}
          description={t('common.dashboard.cards.collection.description')}
          icon={summary.collectionStatus?.connected === true ? Activity : Plug}
        >
          <CollectionStatus status={summary.collectionStatus} />
        </SummaryCard>

        <SummaryCard
          title={t('common.dashboard.cards.niches.title')}
          description={t('common.dashboard.cards.niches.description')}
          icon={TrendingUp}
        >
          <NamedItemList
            items={summary.growingNiches ?? []}
            emptyMessage={t('common.dashboard.cards.niches.empty')}
          />
        </SummaryCard>

        <SummaryCard
          title={t('common.dashboard.cards.competition.title')}
          description={t('common.dashboard.cards.competition.description')}
          icon={ChartNoAxesCombined}
        >
          <NamedItemList
            items={summary.competitionChanges ?? []}
            emptyMessage={t('common.dashboard.cards.competition.empty')}
          />
        </SummaryCard>

        <SummaryCard
          title={t('common.dashboard.cards.profit.title')}
          description={t('common.dashboard.cards.profit.description')}
          icon={Sparkles}
        >
          <OpportunityList
            items={summary.profitableOpportunities ?? []}
            emptyMessage={t('common.dashboard.cards.profit.empty')}
          />
        </SummaryCard>
      </div>
    </div>
  );
}
