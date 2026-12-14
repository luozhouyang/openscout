import type { CustomerAnalysis as CustomerAnalysisData } from '@product-scout/contracts';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Badge } from '@product-scout/ui/components/badge';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import {
  MarketMetricCard,
  MarketWarnings,
  type MarketViewError,
  formatConfidence,
  marketErrorTitle,
} from './market-charts';

export interface CustomerAnalysisProps {
  analysis?: CustomerAnalysisData | undefined;
  isLoading?: boolean | undefined;
  error?: MarketViewError | null | undefined;
}

function TextList({ items, emptyMessage }: { items: readonly string[]; emptyMessage: string }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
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
 * Customer analysis surface (§15.1/§15.5).
 *
 * Segments, pain points and motivations come from `market.getCustomer`. An
 * empty payload is a real empty state: no review-backed customer data exists
 * yet, so no generic personas are synthesized.
 */
export function CustomerAnalysis({ analysis, isLoading, error }: CustomerAnalysisProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('market.customer.loading')} rows={2} />;
  }

  if (error !== undefined && error !== null) {
    return (
      <EmptyState
        title={marketErrorTitle(error, t('market.customer.subject'), t)}
        description={error.message}
      />
    );
  }

  if (analysis === undefined) {
    return (
      <EmptyState
        title={t('market.customer.empty.title')}
        description={t('market.customer.empty.description')}
      />
    );
  }

  const hasReviewBackedData =
    analysis.segments.length > 0 ||
    analysis.painPoints.length > 0 ||
    analysis.motivations.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <MarketWarnings warnings={analysis.warnings} />

      {!hasReviewBackedData ? (
        <EmptyState
          title={t('market.customer.noData.title')}
          description={t('market.customer.noData.description')}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card size="sm" className="lg:col-span-2">
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                {t('market.customer.segments.title')}
              </CardTitle>
              <CardDescription>{t('market.customer.segments.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              {analysis.segments.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('market.customer.segments.empty')}
                </p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {analysis.segments.map((segment) => (
                    <li
                      key={segment.name}
                      className="flex flex-col gap-1 border-b border-border pb-3 last:border-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{segment.name}</span>
                        {segment.share === undefined ? (
                          <Badge variant="outline">
                            {t('market.customer.segments.shareUnavailable')}
                          </Badge>
                        ) : (
                          <Badge variant="secondary">
                            {t('market.customer.segments.share', {
                              share: formatConfidence(segment.share),
                            })}
                          </Badge>
                        )}
                      </div>
                      {segment.description === undefined ? null : (
                        <p className="text-sm text-muted-foreground">{segment.description}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <MarketMetricCard
            label={t('market.metric.confidence')}
            value={formatConfidence(analysis.confidence)}
            detail={t('market.customer.confidence.detail')}
          />

          <Card size="sm">
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                {t('market.customer.painPoints.title')}
              </CardTitle>
              <CardDescription>{t('market.customer.painPoints.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              <TextList
                items={analysis.painPoints}
                emptyMessage={t('market.customer.painPoints.empty')}
              />
            </CardContent>
          </Card>

          <Card size="sm" className="lg:col-span-2">
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                {t('market.customer.motivations.title')}
              </CardTitle>
              <CardDescription>{t('market.customer.motivations.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              <TextList
                items={analysis.motivations}
                emptyMessage={t('market.customer.motivations.empty')}
              />
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
