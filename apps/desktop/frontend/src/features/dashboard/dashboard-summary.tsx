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
  ChartNoAxesCombined,
  CircleAlert,
  Compass,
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

interface DashboardSummaryProps {
  summary: DashboardSummaryData;
}

interface SummaryCardProps {
  title: string;
  description: string;
  icon: LucideIcon;
  children: ReactNode;
}

function SummaryCard({ title, description, icon: Icon, children }: SummaryCardProps) {
  return (
    <Card size="sm" className="min-h-40">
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

function CountsGrid({ counts }: { counts: DashboardCounts | undefined }) {
  const t = useT();
  if (counts === undefined) {
    return <EmptyMessage>{t('common.dashboard.counts.unavailable')}</EmptyMessage>;
  }
  const entries: ReadonlyArray<[string, number | undefined]> = [
    ['products', counts.products],
    ['listings', counts.listings],
    ['opportunities', counts.opportunities],
    ['collectionTasks', counts.researchTasks],
    ['platforms', counts.platforms],
    ['sellers', counts.sellers],
    ['reviews', counts.reviews],
    ['provisionalProducts', counts.provisionalProducts],
    ['pendingMerges', counts.pendingMerges],
    ['watchProducts', counts.watchProducts],
    ['pursueProducts', counts.pursueProducts],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3">
      {entries.map(([key, value]) => (
        <div
          key={key}
          className={key === 'products' || key === 'listings' ? 'col-span-2' : undefined}
        >
          <dt className="text-xs text-muted-foreground">{t(`common.dashboard.counts.${key}`)}</dt>
          <dd className="text-lg font-semibold text-foreground">
            {value === undefined ? (
              <span className="text-sm font-normal text-muted-foreground">—</span>
            ) : (
              value
            )}
          </dd>
        </div>
      ))}
    </dl>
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

/** Six-section dashboard surface. All values come from the IPC payload. */
export function DashboardSummary({ summary }: DashboardSummaryProps) {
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

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <SummaryCard
          title={t('common.dashboard.counts.title')}
          description={t('common.dashboard.counts.description')}
          icon={ChartNoAxesCombined}
        >
          <CountsGrid counts={summary.counts} />
        </SummaryCard>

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

        <SummaryCard
          title={t('common.dashboard.cards.collection.title')}
          description={t('common.dashboard.cards.collection.description')}
          icon={summary.collectionStatus?.connected === true ? Activity : Plug}
        >
          <CollectionStatus status={summary.collectionStatus} />
        </SummaryCard>
      </div>
    </div>
  );
}
