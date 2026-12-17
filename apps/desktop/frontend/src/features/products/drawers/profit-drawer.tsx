import { buttonVariants } from '@openscout/ui/components/button';

import { EmptyState } from '../../../components/empty-state';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { ProfitService } from '../../../lib/bindings';
import { useT } from '../../../i18n';
import { formatMargin } from '../format';

export function ProfitDrawer({ productId }: { productId: string }) {
  const t = useT();
  const input = { productId, limit: 20 };
  const query = useBindingQuery(['profit', 'listScenarios', input], () =>
    ProfitService.ListScenarios(input),
  );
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
  const scenarios = Array.isArray(query.data) ? query.data : [];
  if (scenarios.length === 0) {
    return (
      <EmptyState
        title={t('products.drawer.profit.empty.title')}
        description={t('products.drawer.profit.empty.description')}
        action={
          <a
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            href={`#/products/${productId}?tab=profit`}
          >
            {t('products.drawer.profit.goMeasure')}
          </a>
        }
      />
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {scenarios.map((scenario) => (
        <li key={scenario.id} className="rounded-md border border-border p-3">
          <p className="font-medium">{scenario.name}</p>
          <dl className="mt-2 grid grid-cols-2 gap-1 text-xs">
            <dt className="text-muted-foreground">{t('products.drawer.profit.margin')}</dt>
            <dd className="text-right tabular-nums">{formatMargin(scenario.result.netMargin)}</dd>
            <dt className="text-muted-foreground">{t('products.drawer.profit.price')}</dt>
            <dd className="text-right tabular-nums">
              {scenario.input.costs.currency} {scenario.input.sellingPrice.toFixed(2)} ×{' '}
              {scenario.input.quantity}
            </dd>
            <dt className="text-muted-foreground">{t('products.drawer.profit.cost')}</dt>
            <dd className="text-right tabular-nums">
              {scenario.input.costs.currency} {scenario.result.totalVariableCost.toFixed(2)}
            </dd>
            <dt className="text-muted-foreground">{t('products.drawer.profit.breakEven')}</dt>
            <dd className="text-right tabular-nums">{scenario.result.breakEvenPrice.toFixed(2)}</dd>
          </dl>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('products.drawer.profit.savedAt')}: {new Date(scenario.createdAt).toLocaleString()}
          </p>
        </li>
      ))}
    </ul>
  );
}
