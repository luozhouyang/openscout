import type {
  ResearchArtifact,
  ResearchContext,
  ResearchCoverage,
  ResearchGap,
} from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';

import { useT, type TranslateFunction } from '../../../i18n';
import { ArtifactCard } from './artifact-card';

function coverageRows(
  coverage: ResearchCoverage,
  t: TranslateFunction,
): Array<readonly [string, string]> {
  return [
    [
      t('research.cards.context.metric.listings'),
      t('research.cards.context.listings', {
        count: coverage.listings,
      }),
    ],
    [
      t('research.cards.context.metric.priced'),
      t('research.cards.context.priced', {
        percent: Math.round(coverage.priced * 100),
      }),
    ],
    [
      t('research.cards.context.metric.sellers'),
      t('research.cards.context.sellers', {
        count: coverage.sellers,
      }),
    ],
    [
      t('research.cards.context.metric.observations'),
      t('research.cards.context.observations', { count: coverage.observationPoints }),
    ],
    [
      t('research.cards.context.metric.reviews'),
      t('research.cards.context.reviews', {
        count: coverage.reviews,
      }),
    ],
  ];
}

export interface ResearchContextCardProps {
  context: ResearchContext;
  /** Requests one gap's next action; the route turns it into a composer draft. */
  onFillGap?: ((gap: ResearchGap) => void) | undefined;
  onViewArtifact?: ((artifact: ResearchArtifact) => void) | undefined;
  onRecomputeArtifact?: ((artifact: ResearchArtifact) => void) | undefined;
}

/**
 * The research blackboard as an inline card: coverage, unknowns, gaps with a
 * one-click follow-up, artifacts and budget. Every value comes from
 * `research.getSummary`/`get_research_context`; nothing is inferred locally.
 */
export function ResearchContextCard({
  context,
  onFillGap,
  onViewArtifact,
  onRecomputeArtifact,
}: ResearchContextCardProps) {
  const t = useT();
  const { coverage, unknowns, gaps, artifacts, budget } = context;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('research.cards.context.title')}</CardTitle>
        <CardDescription className="min-w-0 truncate">{context.research.objective}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">
            {t('research.cards.context.coverage')}
          </h4>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
            {coverageRows(coverage, t).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="truncate text-sm">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">
            {t('research.cards.context.unknowns')}
          </h4>
          {unknowns.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('research.cards.context.unknownsEmpty')}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {unknowns.map((unknown) => (
                <li key={unknown}>
                  <Badge variant="outline">{unknown}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">
            {t('research.cards.context.gaps')}
          </h4>
          {gaps.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('research.cards.context.gapsEmpty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {gaps.map((gap) => (
                <li
                  key={gap.code}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2"
                >
                  <span className="min-w-0">
                    <span className="block font-mono text-xs text-muted-foreground">
                      {gap.code}
                    </span>
                    <span className="block text-sm">{gap.message}</span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={onFillGap === undefined}
                    onClick={() => {
                      onFillGap?.(gap);
                    }}
                  >
                    {t('research.cards.context.fillGap')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {artifacts.length === 0 ? null : (
          <section className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium text-muted-foreground">
              {t('research.cards.context.artifacts')}
            </h4>
            <div className="flex flex-col gap-2">
              {artifacts.map((artifact) => (
                <ArtifactCard
                  key={artifact.id}
                  artifact={artifact}
                  onViewDetails={onViewArtifact}
                  onRecompute={onRecomputeArtifact}
                />
              ))}
            </div>
          </section>
        )}

        <p className="text-xs text-muted-foreground">
          {t('research.cards.context.budget', {
            calls: budget.toolCalls,
            collections: budget.collections,
            seconds: Math.round(budget.elapsedMs / 1_000),
          })}
        </p>
      </CardContent>
    </Card>
  );
}
