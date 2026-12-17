import type { ProductCompetitionAnalysis } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type { ReactNode } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { ProductsService } from '../../../lib/bindings';
import { useT } from '../../../i18n';
import {
  AnalysisEvidence,
  AnalysisMetricCard,
  AnalysisScopeNote,
  AnalysisWarnings,
  COMPETITION_WARNING_CODES,
  PriceDistribution,
  formatConfidence,
  formatCount,
} from './analysis-ui';

export interface CompetitionTabProps {
  productId: string;
  marketId: string;
}

function TextList({ items, empty }: { items: readonly string[]; empty: string }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4 text-sm">
      {items.map((item, index) => (
        <li key={`${index}:${item}`}>{item}</li>
      ))}
    </ul>
  );
}

/**
 * Competition analysis (§15.3) backed by `products.getCompetitionAnalysis`.
 *
 * Only confirmed competitor links are analyzed by the service. Concentration
 * is always labelled review concentration because review volume is not a
 * sales-market share.
 */
export function CompetitionTab({ productId, marketId }: CompetitionTabProps) {
  const t = useT();
  const query = useBindingQuery(
    ['products', 'getCompetitionAnalysis', { productId, marketId }],
    () => ProductsService.GetCompetitionAnalysis({ productId, marketId }),
  );
  const data: ProductCompetitionAnalysis | undefined = query.data as unknown as
    | ProductCompetitionAnalysis
    | undefined;

  const body = (): ReactNode => {
    if (query.isLoading && data === undefined) {
      return <LoadingState label={t('products.detail.analysis.loading')} rows={2} />;
    }
    if (query.error !== null && query.error !== undefined) {
      return (
        <EmptyState
          title={t('products.detail.analysis.loadError')}
          description={
            redactFailureReason(query.error.message) ??
            t('products.detail.analysis.loadErrorFallback')
          }
        />
      );
    }
    if (data === undefined) {
      return (
        <EmptyState
          title={t('products.detail.analysis.competition.empty.title')}
          description={t('products.detail.analysis.competition.empty.description')}
        />
      );
    }

    const empty =
      data.status === 'insufficient_data' ||
      (data.competitorCount === 0 && data.topProducts.length === 0);

    return (
      <>
        <AnalysisWarnings warnings={data.warnings} relevantCodes={COMPETITION_WARNING_CODES} />
        {empty ? (
          <EmptyState
            title={t('products.detail.analysis.competition.empty.title')}
            description={t('products.detail.analysis.competition.empty.description')}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">
                {t('products.detail.analysis.competition.source.label')}
              </span>
              <Badge variant="outline">
                {t(`products.detail.analysis.competition.source.${data.competitorSource}`)}
              </Badge>
            </div>

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <AnalysisMetricCard
                label={t('products.detail.analysis.competition.count')}
                value={formatCount(data.competitorCount)}
                detail={t('products.detail.analysis.competition.countDetail')}
              />
              {data.sellerCount === undefined ? null : (
                <AnalysisMetricCard
                  label={t('products.detail.analysis.competition.sellers')}
                  value={formatCount(data.sellerCount)}
                  detail={t('products.detail.analysis.competition.sellersDetail')}
                />
              )}
              <AnalysisMetricCard
                label={t('products.detail.analysis.competition.confidence')}
                value={formatConfidence(data.confidence)}
                detail={t('products.detail.analysis.competition.confidenceDetail')}
              />
              {data.concentrationHhi === undefined ? null : (
                <AnalysisMetricCard
                  label={t('products.detail.analysis.competition.concentration.label')}
                  value={data.concentrationHhi.toFixed(3)}
                  detail={t('products.detail.analysis.competition.concentration.detail')}
                />
              )}
            </div>

            {data.concentrationHhi === undefined || data.topShare === undefined ? null : (
              <p className="text-xs leading-5 text-muted-foreground">
                {t('products.detail.analysis.competition.concentration.note', {
                  share: formatConfidence(data.topShare),
                })}
              </p>
            )}

            {data.priceDistribution === undefined ? null : (
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.price.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.price.competitionDescription', {
                      currency: data.priceDistribution.currency,
                    })}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <PriceDistribution distribution={data.priceDistribution} />
                </CardContent>
              </Card>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.competition.topProducts.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.competition.topProducts.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TextList
                    items={data.topProducts}
                    empty={t('products.detail.analysis.competition.topProducts.empty')}
                  />
                </CardContent>
              </Card>

              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.competition.topSellers.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.competition.topSellers.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TextList
                    items={data.topSellers}
                    empty={t('products.detail.analysis.competition.topSellers.empty')}
                  />
                </CardContent>
              </Card>

              <Card size="sm" className="lg:col-span-2">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.competition.differentiation.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.competition.differentiation.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TextList
                    items={data.differentiationOpportunities}
                    empty={t('products.detail.analysis.competition.differentiation.empty')}
                  />
                </CardContent>
              </Card>
            </div>
          </div>
        )}
        <AnalysisEvidence evidenceIds={data.evidenceIds} />
      </>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <AnalysisScopeNote />
      {body()}
    </div>
  );
}
