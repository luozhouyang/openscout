import type { SupplierQuote } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import { DeleteConfirmation } from './delete-confirmation';

/** Quotes older than this are surfaced as stale in the sourcing table. */
export const QUOTE_STALE_AFTER_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1_000;

export function formatQuoteVerifiedAt(value: string | undefined): string | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
}

/**
 * A quote without a verification date cannot be confirmed as current, so it is
 * treated as stale rather than silently trusted.
 */
export function isQuoteStale(quote: SupplierQuote, now: Date = new Date()): boolean {
  if (quote.verifiedAt === undefined) {
    return true;
  }
  const verifiedAt = new Date(quote.verifiedAt);
  if (Number.isNaN(verifiedAt.getTime())) {
    return true;
  }
  return now.getTime() - verifiedAt.getTime() > QUOTE_STALE_AFTER_DAYS * DAY_MS;
}

export function formatQuotePrice(quote: SupplierQuote): string {
  return `${quote.currency} ${quote.unitPrice.toFixed(2)}`;
}

export interface SupplierQuoteTableProps {
  quotes: readonly SupplierQuote[];
  isLoading?: boolean | undefined;
  /** Human-readable, already-redacted error text. */
  error?: string | null | undefined;
  /** Injectable clock for deterministic staleness in tests and previews. */
  now?: Date | undefined;
  onEdit?: ((quote: SupplierQuote) => void) | undefined;
  onDelete?: ((quote: SupplierQuote) => void) | undefined;
  /** Hands the selected quote to a profit calculator as purchase-cost provenance. */
  onUseQuote?: ((quote: SupplierQuote) => void) | undefined;
  /** True while the quote being deleted is in flight. */
  deletingQuoteId?: string | undefined;
}

/**
 * Supplier quote table.
 *
 * It shows only quotes returned by `sourcing.getQuotes` and flags any quote
 * whose verification date is missing or older than the stale window, so an old
 * price is never presented as current.
 */
export function SupplierQuoteTable({
  quotes,
  isLoading,
  error,
  now,
  onEdit,
  onDelete,
  onUseQuote,
  deletingQuoteId,
}: SupplierQuoteTableProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('sourcing.load.loadingQuotes')} rows={2} />;
  }

  if (error !== undefined && error !== null) {
    return <EmptyState title={t('sourcing.load.quotesUnavailable')} description={error} />;
  }

  if (quotes.length === 0) {
    return (
      <EmptyState
        title={t('sourcing.load.noQuotesTitle')}
        description={t('sourcing.load.noQuotesDescription')}
      />
    );
  }

  const clock = now ?? new Date();
  const hasActions = onEdit !== undefined || onDelete !== undefined || onUseQuote !== undefined;

  return (
    <Table aria-label={t('sourcing.quote.table.label')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('sourcing.quote.table.supplier')}</TableHead>
          <TableHead>{t('sourcing.quote.table.unitPrice')}</TableHead>
          <TableHead>{t('sourcing.quote.table.moq')}</TableHead>
          <TableHead>{t('sourcing.quote.table.leadTime')}</TableHead>
          <TableHead>{t('sourcing.quote.table.sourceUrl')}</TableHead>
          <TableHead>{t('sourcing.quote.table.verifiedAt')}</TableHead>
          <TableHead>{t('sourcing.quote.table.freshness')}</TableHead>
          {hasActions ? <TableHead>{t('sourcing.quote.table.actions')}</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {quotes.map((quote) => {
          const stale = isQuoteStale(quote, clock);
          const verifiedAt = formatQuoteVerifiedAt(quote.verifiedAt);
          return (
            <TableRow key={quote.id}>
              <TableCell className="font-mono text-xs">{quote.supplierId}</TableCell>
              <TableCell>{formatQuotePrice(quote)}</TableCell>
              <TableCell>{quote.minimumOrderQuantity.toLocaleString()}</TableCell>
              <TableCell>
                {quote.leadTimeDays === undefined
                  ? t('sourcing.common.notStated')
                  : t(quote.leadTimeDays === 1 ? 'sourcing.common.day' : 'sourcing.common.days', {
                      count: quote.leadTimeDays,
                    })}
              </TableCell>
              <TableCell>
                {quote.sourceUrl === undefined ? (
                  t('sourcing.quote.table.notProvided')
                ) : (
                  <a
                    className="underline underline-offset-3"
                    href={quote.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {quote.sourceUrl}
                  </a>
                )}
              </TableCell>
              <TableCell>{verifiedAt ?? t('sourcing.quote.table.notVerified')}</TableCell>
              <TableCell>
                <Badge variant={stale ? 'destructive' : 'outline'}>
                  {stale ? t('sourcing.quote.table.stale') : t('sourcing.quote.table.current')}
                </Badge>
              </TableCell>
              {hasActions ? (
                <TableCell>
                  <div className="flex flex-wrap items-center gap-2">
                    {onUseQuote === undefined ? null : (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t('sourcing.quote.table.useQuoteAria', {
                          supplier: quote.supplierId,
                        })}
                        onClick={() => onUseQuote(quote)}
                      >
                        {t('sourcing.quote.table.useQuote')}
                      </Button>
                    )}
                    {onEdit === undefined ? null : (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t('sourcing.quote.form.editAria', {
                          supplier: quote.supplierId,
                        })}
                        onClick={() => onEdit(quote)}
                      >
                        {t('sourcing.actions.edit')}
                      </Button>
                    )}
                    {onDelete === undefined ? null : (
                      <DeleteConfirmation
                        ariaLabel={t('sourcing.quote.form.deleteAria', {
                          supplier: quote.supplierId,
                        })}
                        prompt={t('sourcing.quote.form.deletePrompt')}
                        disabled={deletingQuoteId === quote.id}
                        onConfirm={() => onDelete(quote)}
                      />
                    )}
                  </div>
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
