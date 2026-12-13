import type { SupplierQuote } from '@product-scout/contracts';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { SupplierQuoteTable } from '../sourcing/supplier-quote-table';

export interface ProductQuotesPanelProps {
  productId: string;
}

/**
 * Supplier quotes linked to one product. The table is read-only here; quotes
 * are created and edited on the sourcing page.
 */
export function ProductQuotesPanel({ productId }: ProductQuotesPanelProps) {
  const t = useT();
  const query = useIpcQuery('sourcing.getQuotes', { productId });
  const quotes: readonly SupplierQuote[] = Array.isArray(query.data) ? query.data : [];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium text-foreground">
            {t('products.detail.quotes.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('products.detail.quotes.description')}</p>
        </div>
        <a className="text-sm underline underline-offset-3" href="#/suppliers">
          {t('products.detail.quotes.link')}
        </a>
      </div>

      <SupplierQuoteTable
        quotes={quotes}
        isLoading={query.isLoading}
        error={query.error?.message ?? null}
      />
    </section>
  );
}
