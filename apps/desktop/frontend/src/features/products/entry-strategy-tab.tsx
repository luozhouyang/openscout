import type { ProductEntryStrategy } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@openscout/ui/components/card';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { ProductsService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { EvidenceButton } from '../evidence/evidence-button';

export function EntryStrategyTab({ productId, marketId }: { productId: string; marketId: string }) {
  const t = useT();
  const query = useBindingQuery(['products', 'getEntryStrategy', { productId, marketId }], () =>
    ProductsService.GetEntryStrategy({ productId, marketId }),
  );
  const data: ProductEntryStrategy | undefined = query.data as unknown as
    | ProductEntryStrategy
    | undefined;

  if (query.isLoading && data === undefined) {
    return <LoadingState label={t('products.detail.entry.loading')} rows={3} />;
  }
  if (query.error !== null && query.error !== undefined) {
    return (
      <EmptyState title={t('products.detail.entry.loadError')} description={query.error.message} />
    );
  }
  if (data === undefined) {
    return (
      <EmptyState
        title={t('products.detail.entry.empty')}
        description={t('products.detail.entry.emptyDescription')}
      />
    );
  }

  if (data.status === 'conditional' || data.strategy === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <Alert>
          <AlertTitle>{t('products.detail.entry.conditionalTitle')}</AlertTitle>
          <AlertDescription>
            <p>{t('products.detail.entry.conditionalDescription')}</p>
            <ul className="mt-2 list-disc pl-4">
              {data.missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
              {data.warnings.map((item, index) => (
                <li key={`w-${index}`}>{item}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
        {data.evidenceIds.length > 0 ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>{t('products.detail.entry.evidence.title')}</CardTitle>
            </CardHeader>
            <CardContent>
              <EvidenceButton
                ariaLabel={t('products.detail.entry.evidence.title')}
                items={data.evidenceIds.map((evidenceId) => ({ evidenceId }))}
              />
            </CardContent>
          </Card>
        ) : null}
      </div>
    );
  }

  const { strategy } = data;
  const pricing = strategy.pricingStrategy;
  const rangeMin =
    pricing.minimumPrice === undefined ? '—' : `${pricing.currency} ${pricing.minimumPrice}`;
  const rangeMax =
    pricing.maximumPrice === undefined ? '—' : `${pricing.currency} ${pricing.maximumPrice}`;

  return (
    <div className="flex flex-col gap-4">
      {data.missing.length > 0 ? (
        <Alert>
          <AlertTitle>{t('products.detail.entry.gapsTitle')}</AlertTitle>
          <AlertDescription>{data.missing.join(' · ')}</AlertDescription>
        </Alert>
      ) : null}
      {data.warnings.length > 0 ? (
        <Alert>
          <AlertTitle>{t('products.detail.entry.warnings.title')}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {data.warnings.map((item, index) => (
                <li key={`w-${index}`}>{item}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.entry.pricing.title')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-1 text-sm">
          <p className="text-lg font-semibold">
            {pricing.currency} {pricing.targetPrice}
          </p>
          {pricing.minimumPrice !== undefined || pricing.maximumPrice !== undefined ? (
            <p className="text-muted-foreground">
              {t('products.detail.entry.pricing.range', { min: rangeMin, max: rangeMax })}
            </p>
          ) : null}
          {pricing.rationale === undefined ? null : (
            <p className="text-muted-foreground">{pricing.rationale}</p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.concepts.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {strategy.productConcepts.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('products.detail.entry.concepts.empty')}
              </p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {strategy.productConcepts.map((concept) => (
                  <li key={concept.name}>
                    <span className="font-medium">{concept.name}</span> — {concept.description}
                    {concept.differentiation === undefined ? null : (
                      <p className="text-muted-foreground">{concept.differentiation}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.differentiation.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {strategy.differentiationStrategies.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('products.detail.entry.differentiation.empty')}
              </p>
            ) : (
              <ul className="list-disc pl-4 text-sm">
                {strategy.differentiationStrategies.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.sourcing.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {strategy.sourcingRecommendations.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('products.detail.entry.sourcing.empty')}
              </p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {strategy.sourcingRecommendations.map((item) => (
                  <li key={`${item.supplierId}-${item.quoteId ?? ''}`}>
                    <span className="font-mono text-xs">{item.supplierId}</span> — {item.rationale}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.listing.title')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1 text-sm">
            <p className="text-muted-foreground">
              {t('products.detail.entry.listing.titleTemplate')}:{' '}
              {strategy.listingStrategy.titleTemplate ?? t('products.detail.entry.listing.noTitle')}
            </p>
            <p className="text-muted-foreground">{strategy.listingStrategy.keywords.join(', ')}</p>
            <ul className="list-disc pl-4">
              {strategy.listingStrategy.descriptionPoints.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.marketing.title')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1 text-sm">
            {[
              ...strategy.marketingStrategy.channels,
              ...strategy.marketingStrategy.messaging,
              ...strategy.marketingStrategy.launchPlan,
            ].length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('products.detail.entry.marketing.empty')}
              </p>
            ) : (
              <ul className="list-disc pl-4">
                {[
                  ...strategy.marketingStrategy.channels,
                  ...strategy.marketingStrategy.messaging,
                  ...strategy.marketingStrategy.launchPlan,
                ].map((item, index) => (
                  <li key={`${index}-${item}`}>{item}</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.entry.risks.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          {strategy.risks.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('products.detail.entry.risks.empty')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {strategy.risks.map((risk, index) => (
                <li key={`${risk.category}-${index}`}>
                  <span className="font-medium">{risk.category}</span> ({risk.severity}) —{' '}
                  {risk.description}
                </li>
              ))}
            </ul>
          )}
          {strategy.actionPlan.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {t('products.detail.entry.actionPlan.empty')}
            </p>
          ) : (
            <ul className="mt-3 flex flex-col gap-1 text-sm">
              {strategy.actionPlan.map((action) => (
                <li key={action.id}>
                  {action.title} · {action.status}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {data.evidenceIds.length > 0 ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.entry.evidence.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            <EvidenceButton
              ariaLabel={t('products.detail.entry.evidence.title')}
              items={data.evidenceIds.map((evidenceId) => ({ evidenceId }))}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
