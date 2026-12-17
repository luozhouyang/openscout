import type { ProductCustomerAnalysis } from '@openscout/contracts';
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
  CUSTOMER_WARNING_CODES,
  formatConfidence,
} from './analysis-ui';

export interface CustomerTabProps {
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
 * Customer analysis (§15.3) backed by `products.getCustomerAnalysis`.
 *
 * Segments come only from the product's own evidence-backed reviews and
 * confirmed keywords. Competitor reviews are never borrowed, so no own reviews
 * means an honest empty state instead of a synthesized persona.
 */
export function CustomerTab({ productId, marketId }: CustomerTabProps) {
  const t = useT();
  const query = useBindingQuery(['products', 'getCustomerAnalysis', { productId, marketId }], () =>
    ProductsService.GetCustomerAnalysis({ productId, marketId }),
  );
  const data: ProductCustomerAnalysis | undefined = query.data as unknown as
    | ProductCustomerAnalysis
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
          title={t('products.detail.analysis.customer.empty.title')}
          description={t('products.detail.analysis.customer.empty.description')}
        />
      );
    }

    const countryDistribution = data.countryDistribution ?? [];
    const socialThemes = data.socialThemes ?? [];
    const hasData =
      data.segments.length > 0 ||
      data.painPoints.length > 0 ||
      data.motivations.length > 0 ||
      countryDistribution.length > 0 ||
      socialThemes.length > 0;

    return (
      <>
        <AnalysisWarnings warnings={data.warnings} relevantCodes={CUSTOMER_WARNING_CODES} />
        {data.evidenceSource === undefined ? null : (
          <p className="text-xs text-muted-foreground">
            {t('products.detail.analysis.customer.source.label')}:{' '}
            {t(`products.detail.analysis.customer.source.${data.evidenceSource}`)}
          </p>
        )}
        {!hasData ? (
          <EmptyState
            title={t('products.detail.analysis.customer.empty.title')}
            description={t('products.detail.analysis.customer.empty.description')}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <AnalysisMetricCard
                label={t('products.detail.analysis.customer.segmentsCount')}
                value={String(data.segments.length)}
                detail={t('products.detail.analysis.customer.segmentsCountDetail')}
              />
              <AnalysisMetricCard
                label={t('products.detail.analysis.customer.confidence')}
                value={formatConfidence(data.confidence)}
                detail={t('products.detail.analysis.customer.confidenceDetail')}
              />
            </div>

            <Card size="sm">
              <CardHeader>
                <CardTitle role="heading" aria-level={2}>
                  {t('products.detail.analysis.customer.segments.title')}
                </CardTitle>
                <CardDescription>
                  {t('products.detail.analysis.customer.segments.description')}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {data.segments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t('products.detail.analysis.customer.segments.empty')}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {data.segments.map((segment) => (
                      <li
                        key={segment.name}
                        className="flex flex-col gap-1 border-b border-border pb-2 last:border-0 last:pb-0"
                      >
                        <span className="font-medium text-foreground">{segment.name}</span>
                        {segment.description === undefined ? null : (
                          <p className="text-sm text-muted-foreground">{segment.description}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.customer.countries.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.customer.countries.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {countryDistribution.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t('products.detail.analysis.customer.countries.empty')}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-2 text-sm">
                      {countryDistribution.map((entry) => (
                        <li
                          key={entry.country}
                          className="flex items-center justify-between border-b border-border pb-2 last:border-0 last:pb-0"
                        >
                          <span className="font-medium text-foreground">{entry.country}</span>
                          <span className="tabular-nums text-muted-foreground">
                            {t('products.detail.analysis.customer.countries.count', {
                              count: entry.count,
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              {socialThemes.length > 0 ? (
                <Card size="sm">
                  <CardHeader>
                    <CardTitle role="heading" aria-level={2}>
                      {t('products.detail.analysis.customer.socialThemes.title')}
                    </CardTitle>
                    <CardDescription>
                      {t('products.detail.analysis.customer.socialThemes.description')}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2">
                    <ul className="flex flex-col gap-2 text-sm">
                      {socialThemes.map((entry, index) => (
                        <li
                          key={`${index}:${entry.theme}`}
                          className="flex items-center justify-between border-b border-border pb-2 last:border-0 last:pb-0"
                        >
                          <span className="font-medium text-foreground">{entry.theme}</span>
                          <span className="tabular-nums text-muted-foreground">
                            {t('products.detail.analysis.customer.socialThemes.count', {
                              count: entry.count,
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      {t('products.detail.analysis.customer.socialThemes.sourceNote')}
                    </p>
                  </CardContent>
                </Card>
              ) : null}

              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.customer.painPoints.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.customer.painPoints.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TextList
                    items={data.painPoints}
                    empty={t('products.detail.analysis.customer.painPoints.empty')}
                  />
                </CardContent>
              </Card>

              <Card size="sm">
                <CardHeader>
                  <CardTitle role="heading" aria-level={2}>
                    {t('products.detail.analysis.customer.motivations.title')}
                  </CardTitle>
                  <CardDescription>
                    {t('products.detail.analysis.customer.motivations.description')}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TextList
                    items={data.motivations}
                    empty={t('products.detail.analysis.customer.motivations.empty')}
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
