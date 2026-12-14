import type { ProductSummary } from '@product-scout/contracts';

import { EmptyState } from '../../../components/empty-state';
import { useT } from '../../../i18n';

export function PriceDrawer({ product }: { product: ProductSummary }) {
  const t = useT();
  if (product.priceRanges.length === 0) {
    return <EmptyState title={t('products.drawer.price.empty')} />;
  }
  return (
    <ul className="flex flex-col gap-2">
      {product.priceRanges.map((range, index) => (
        <li
          key={`${range.currency}-${index}`}
          className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm"
        >
          <span className="tabular-nums">
            {`${range.currency} ${range.min.toFixed(2)} – ${range.max.toFixed(2)}`}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('products.drawer.price.count', { count: range.count })}
          </span>
        </li>
      ))}
    </ul>
  );
}
