import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import type {
  OpportunityDetail,
  OpportunityDimension,
  OpportunityScore,
} from '@product-scout/contracts';
import type { ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { useT } from '../../i18n';
import { OpportunityCard } from './opportunity-card';

const DEFAULT_MISSING_LABEL = '数据不足';

const DIMENSION_KEYS: Record<OpportunityDimension, string> = {
  demand: 'discovery.dimension.demand',
  growth: 'discovery.dimension.growth',
  competition: 'discovery.dimension.competition',
  profitability: 'discovery.dimension.profitability',
  entryFeasibility: 'discovery.dimension.entryFeasibility',
};

const ALL_DIMENSIONS: readonly OpportunityDimension[] = [
  'demand',
  'growth',
  'competition',
  'profitability',
  'entryFeasibility',
];

const SCORE_STATUS_KEYS: Record<OpportunityScore['status'], string> = {
  scored: 'discovery.score.status.scored',
  low_confidence: 'discovery.score.status.lowConfidence',
  insufficient_data: 'discovery.score.status.insufficientData',
};

function formatScore(
  score: number | undefined,
  status: OpportunityScore['status'] | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (status === 'insufficient_data' || score === undefined) {
    return missingLabel;
  }
  return `${Math.round(score)}`;
}

function formatPercent(
  value: number | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return missingLabel;
  }
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(percent)}%`;
}

function ScoreBadge({ value, missing }: { value: string; missing: boolean }) {
  return <Badge variant={missing ? 'outline' : 'secondary'}>{value}</Badge>;
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

function EvidenceButton({
  dimension,
  evidence,
  onEvidence,
}: {
  dimension: OpportunityDimension;
  evidence: OpportunityDetail['evidence'];
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  const label = t(DIMENSION_KEYS[dimension]);
  const linked = evidence.filter((entry) => entry.dimension === dimension);

  if (linked.length === 0) {
    return (
      <Button
        variant="outline"
        size="xs"
        disabled
        aria-label={t('discovery.tabs.evidence.noneLinkedAria', { label })}
        title={t('discovery.tabs.evidence.noneLinkedTitle', { label })}
      >
        {t('discovery.tabs.evidence.button')}
      </Button>
    );
  }

  return (
    <span className="flex flex-wrap gap-1">
      {linked.map((entry) => (
        <Button
          key={`${entry.evidenceId}:${entry.dimension}`}
          variant="outline"
          size="xs"
          disabled={onEvidence === undefined}
          aria-label={t('discovery.tabs.evidence.forAria', {
            label,
            id: entry.evidenceId,
          })}
          title={t('discovery.tabs.evidence.weight', { weight: formatPercent(entry.weight) })}
          onClick={() => {
            onEvidence?.(entry.evidenceId);
          }}
        >
          {t('discovery.tabs.evidence.button')}
        </Button>
      ))}
    </span>
  );
}

const MISSING_HINT_KEYS: Partial<Record<OpportunityDimension, string>> = {
  demand: 'discovery.tabs.missingHint.demand',
  entryFeasibility: 'discovery.tabs.missingHint.entryFeasibility',
};

function DimensionList({
  dimensions,
  score,
  evidence,
  assessments,
  onEvidence,
}: {
  dimensions: readonly OpportunityDimension[];
  score: OpportunityScore | undefined;
  evidence: OpportunityDetail['evidence'];
  assessments?: OpportunityDetail['dimensionAssessments'];
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  const missingLabel = t('discovery.score.missing');
  return (
    <ul className="flex flex-col gap-2" aria-label={t('discovery.tabs.dimensions.aria')}>
      {dimensions.map((dimension) => {
        const dimensionScore = score?.dimensions[dimension];
        const missing = dimensionScore === undefined;
        const value = formatScore(dimensionScore, undefined, missingLabel);
        const assessment = assessments?.find((entry) => entry.dimension === dimension);
        const explanation = score?.explanations?.[dimension];
        const hintKey = MISSING_HINT_KEYS[dimension];
        return (
          <li
            key={dimension}
            className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">
                {t(DIMENSION_KEYS[dimension])}
              </span>
              <span className="flex items-center gap-2">
                <ScoreBadge value={value} missing={missing} />
                <EvidenceButton dimension={dimension} evidence={evidence} onEvidence={onEvidence} />
              </span>
            </div>
            {assessment === undefined ? null : (
              <p className="text-xs text-muted-foreground">
                {t('discovery.tabs.dimension.method', { method: assessment.method })}
              </p>
            )}
            {explanation === undefined || explanation === '' ? null : (
              <p className="text-xs text-muted-foreground">{explanation}</p>
            )}
            {missing && hintKey !== undefined ? (
              <p className="text-xs text-muted-foreground">{t(hintKey)}</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function TabCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

function OverviewTab({
  detail,
  onEvidence,
}: {
  detail: OpportunityDetail;
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  const missingLabel = t('discovery.score.missing');
  const score = detail.score;

  return (
    <div className="flex flex-col gap-4">
      <OpportunityCard opportunity={detail.opportunity} score={score} />
      <TabCard
        title={t('discovery.overview.title')}
        description={t('discovery.overview.description')}
      >
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Metric label={t('discovery.overview.totalScore')}>
            <ScoreBadge
              value={formatScore(score?.totalScore, score?.status, missingLabel)}
              missing={
                score === undefined ||
                score.status === 'insufficient_data' ||
                score.totalScore === undefined
              }
            />
          </Metric>
          <Metric label={t('discovery.overview.coverage')}>
            {formatPercent(score?.coverage, missingLabel)}
          </Metric>
          <Metric label={t('discovery.overview.confidence')}>
            {formatPercent(score?.evidenceConfidence, missingLabel)}
          </Metric>
          <Metric label={t('discovery.overview.scoreStatus')}>
            {score === undefined ? missingLabel : t(SCORE_STATUS_KEYS[score.status])}
          </Metric>
          <Metric label={t('discovery.overview.scoreVersion')}>
            {score?.scoreVersion ?? missingLabel}
          </Metric>
          <Metric label={t('discovery.overview.opportunityId')}>
            <span className="font-mono text-xs">{detail.opportunity.id}</span>
          </Metric>
        </dl>

        <section
          aria-label={t('discovery.overview.missingData.aria')}
          className="flex flex-col gap-1"
        >
          <h3 className="text-xs font-medium text-muted-foreground uppercase">
            {t('discovery.overview.missingData')}
          </h3>
          {score === undefined ? (
            <p className="text-sm text-muted-foreground">{t('discovery.overview.noScore')}</p>
          ) : score.missingData.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('discovery.overview.noMissingData')}</p>
          ) : (
            <ul className="flex flex-wrap gap-1">
              {score.missingData.map((item) => (
                <li key={item}>
                  <Badge variant="outline">{item}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-label={t('discovery.overview.dimensions.aria')}
          className="flex flex-col gap-2"
        >
          <h3 className="text-xs font-medium text-muted-foreground uppercase">
            {t('discovery.overview.dimensions')}
          </h3>
          <DimensionList
            dimensions={ALL_DIMENSIONS}
            score={score}
            evidence={detail.evidence}
            assessments={detail.dimensionAssessments}
            onEvidence={onEvidence}
          />
        </section>
      </TabCard>
    </div>
  );
}

function CustomerTab({ detail }: { detail: OpportunityDetail }) {
  const t = useT();
  return (
    <TabCard
      title={t('discovery.customer.title')}
      description={t('discovery.customer.description')}
    >
      <section
        aria-label={t('discovery.customer.targetMarkets.aria')}
        className="flex flex-col gap-1"
      >
        <h3 className="text-xs font-medium text-muted-foreground uppercase">
          {t('discovery.customer.targetMarkets')}
        </h3>
        {detail.opportunity.targetMarkets.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('discovery.customer.noTargetMarkets')}</p>
        ) : (
          <ul className="flex flex-wrap gap-1">
            {detail.opportunity.targetMarkets.map((market) => (
              <li key={market}>
                <Badge variant="outline">{market}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
      <EmptyState
        title={t('discovery.customer.empty.title')}
        description={t('discovery.customer.empty.description')}
        className="border-0 px-0 py-4"
      />
    </TabCard>
  );
}

function MarketTab({
  detail,
  onEvidence,
}: {
  detail: OpportunityDetail;
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  return (
    <TabCard title={t('discovery.market.title')} description={t('discovery.market.description')}>
      <DimensionList
        dimensions={['demand', 'growth']}
        score={detail.score}
        evidence={detail.evidence}
        assessments={detail.dimensionAssessments}
        onEvidence={onEvidence}
      />
      <EmptyState
        title={t('discovery.market.empty.title')}
        description={t('discovery.market.empty.description')}
        className="border-0 px-0 py-4"
      />
    </TabCard>
  );
}

function CompetitionTab({
  detail,
  onEvidence,
}: {
  detail: OpportunityDetail;
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  return (
    <TabCard
      title={t('discovery.competition.title')}
      description={t('discovery.competition.description')}
    >
      <DimensionList
        dimensions={['competition']}
        score={detail.score}
        evidence={detail.evidence}
        assessments={detail.dimensionAssessments}
        onEvidence={onEvidence}
      />
      <EmptyState
        title={t('discovery.competition.empty.title')}
        description={t('discovery.competition.empty.description')}
        className="border-0 px-0 py-4"
      />
    </TabCard>
  );
}

function ProfitabilityTab({
  detail,
  onEvidence,
}: {
  detail: OpportunityDetail;
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  return (
    <TabCard
      title={t('discovery.profitability.title')}
      description={t('discovery.profitability.description')}
    >
      <DimensionList
        dimensions={['profitability']}
        score={detail.score}
        evidence={detail.evidence}
        assessments={detail.dimensionAssessments}
        onEvidence={onEvidence}
      />
      <EmptyState
        title={t('discovery.profitability.empty.title')}
        description={t('discovery.profitability.empty.description')}
        className="border-0 px-0 py-4"
      />
      <a
        href="#/profit"
        className="w-fit text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        {t('discovery.profitability.openCalculator')}
      </a>
    </TabCard>
  );
}

function EntryStrategyTab({
  detail,
  onEvidence,
}: {
  detail: OpportunityDetail;
  onEvidence: ((evidenceId: string) => void) | undefined;
}) {
  const t = useT();
  return (
    <TabCard
      title={t('discovery.entryStrategy.title')}
      description={t('discovery.entryStrategy.description')}
    >
      <DimensionList
        dimensions={['entryFeasibility']}
        score={detail.score}
        evidence={detail.evidence}
        assessments={detail.dimensionAssessments}
        onEvidence={onEvidence}
      />
      <EmptyState
        title={t('discovery.entryStrategy.empty.title')}
        description={t('discovery.entryStrategy.empty.description')}
        className="border-0 px-0 py-4"
      />
      <a
        href="#/research"
        className="w-fit text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        {t('discovery.entryStrategy.planResearch')}
      </a>
    </TabCard>
  );
}

export interface OpportunityTabsProps {
  detail: OpportunityDetail;
  /** Opens the evidence drawer for a persisted evidence id. */
  onEvidence?: ((evidenceId: string) => void) | undefined;
}

/**
 * Six-tab opportunity detail (§15.5).
 *
 * Every tab renders only what `opportunities.get` returns: the opportunity, its
 * score dimensions and evidence links. Sections whose data is not persisted
 * show an explicit “No persisted … data” state instead of fabricated metrics.
 */
export function OpportunityTabs({ detail, onEvidence }: OpportunityTabsProps) {
  const t = useT();
  return (
    <Tabs defaultValue="overview" className="gap-4">
      <TabsList variant="line" aria-label={t('discovery.tabs.aria')}>
        <TabsTrigger value="overview">{t('discovery.tabs.overview')}</TabsTrigger>
        <TabsTrigger value="customer">{t('discovery.tabs.customer')}</TabsTrigger>
        <TabsTrigger value="market">{t('discovery.tabs.market')}</TabsTrigger>
        <TabsTrigger value="competition">{t('discovery.tabs.competition')}</TabsTrigger>
        <TabsTrigger value="profitability">{t('discovery.tabs.profitability')}</TabsTrigger>
        <TabsTrigger value="entry-strategy">{t('discovery.tabs.entryStrategy')}</TabsTrigger>
      </TabsList>

      <TabsContent value="overview">
        <OverviewTab detail={detail} onEvidence={onEvidence} />
      </TabsContent>
      <TabsContent value="customer">
        <CustomerTab detail={detail} />
      </TabsContent>
      <TabsContent value="market">
        <MarketTab detail={detail} onEvidence={onEvidence} />
      </TabsContent>
      <TabsContent value="competition">
        <CompetitionTab detail={detail} onEvidence={onEvidence} />
      </TabsContent>
      <TabsContent value="profitability">
        <ProfitabilityTab detail={detail} onEvidence={onEvidence} />
      </TabsContent>
      <TabsContent value="entry-strategy">
        <EntryStrategyTab detail={detail} onEvidence={onEvidence} />
      </TabsContent>
    </Tabs>
  );
}
