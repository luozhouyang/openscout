import type { ProductSummary } from '@product-scout/contracts';

import { useT } from '../../../i18n';

export function PriceDrawer({ product }: { product: ProductSummary }) {
  const t = useT();
  if (product.priceRanges.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('products.drawer.price.empty')}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {product.priceRanges.map((range) => (
        <li
          key={range.currency}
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
