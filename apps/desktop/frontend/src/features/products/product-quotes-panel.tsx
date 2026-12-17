import type { SupplierQuote } from '@openscout/contracts';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { SourcingService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { SupplierQuoteTable } from '../sourcing/supplier-quote-table';

export interface ProductQuotesPanelProps {
  productId: string;
  /** Called when the user applies a quote to the product profit calculator. */
  onUseQuote?: ((quote: SupplierQuote) => void) | undefined;
}

/**
 * Supplier quotes linked to one product. The table is read-only here; quotes
 * are created and edited on the sourcing page. When a callback is supplied the
 * row also offers "use quote" so the calculator can take over its price.
 */
export function ProductQuotesPanel({ productId, onUseQuote }: ProductQuotesPanelProps) {
  const t = useT();
  const query = useBindingQuery(['sourcing', 'getQuotes', { productId }], () =>
    SourcingService.GetQuotes({ productId }),
  );
  const quotes: readonly SupplierQuote[] = Array.isArray(query.data)
    ? (query.data as unknown as SupplierQuote[])
    : [];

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
        {...(onUseQuote === undefined ? {} : { onUseQuote })}
      />
    </section>
  );
}
