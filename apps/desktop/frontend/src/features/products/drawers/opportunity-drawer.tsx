import { buttonVariants } from '@openscout/ui/components/button';

import { EmptyState } from '../../../components/empty-state';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { ProductsService } from '../../../lib/bindings';
import { useT } from '../../../i18n';

const ORIGIN_KEY: Record<string, string> = {
  inherited: 'products.drawer.opportunity.origin.inherited',
  derived: 'products.drawer.opportunity.origin.derived',
  manual: 'products.drawer.opportunity.origin.manual',
  promoted: 'products.drawer.opportunity.origin.promoted',
};

const STATUS_KEY: Record<string, string> = {
  candidate: 'products.drawer.opportunity.status.candidate',
  validated: 'products.drawer.opportunity.status.validated',
  promoted: 'products.drawer.opportunity.status.promoted',
  archived: 'products.drawer.opportunity.status.archived',
  rejected: 'products.drawer.opportunity.status.rejected',
};

export function OpportunityDrawer({ productId }: { productId: string }) {
  const t = useT();
  const query = useBindingQuery(['products', 'get', { id: productId }], () =>
    ProductsService.GetProduct({ id: productId }),
  );
  const data = query.data;
  if (query.isLoading) {
    return <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>;
  }
  if (query.error !== null && query.error !== undefined) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('products.drawer.error')}
      </p>
    );
  }
  if (data === undefined) {
    return null;
  }
  const opportunities = data.opportunities ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-xs text-muted-foreground">{t('products.drawer.opportunity.score')}</p>
        <p className="text-2xl font-semibold tabular-nums">
          {data.summary.opportunityScore === undefined ? (
            <span title={t('products.score.unratedTitle')} className="text-muted-foreground">
              {t('products.score.unrated')}
            </span>
          ) : (
            data.summary.opportunityScore
          )}
        </p>
      </div>
      {opportunities.length === 0 ? (
        <EmptyState
          title={t('products.drawer.opportunity.empty.title')}
          description={t('products.drawer.opportunity.empty.description')}
          action={
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href="#/discovery/opportunities"
            >
              {t('products.drawer.opportunity.goDiscover')}
            </a>
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {opportunities.map((opportunity) => {
            const statusKey = STATUS_KEY[opportunity.status];
            return (
              <li key={opportunity.opportunityId} className="rounded-md border border-border p-3">
                <p className="font-medium">{opportunity.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t('products.drawer.opportunity.linkScore')}:{' '}
                  {opportunity.score === undefined
                    ? t('products.detail.overview.opportunities.unrated')
                    : opportunity.score}{' '}
                  · {statusKey === undefined ? opportunity.status : t(statusKey)} ·{' '}
                  {t(ORIGIN_KEY[opportunity.origin] ?? opportunity.origin)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
