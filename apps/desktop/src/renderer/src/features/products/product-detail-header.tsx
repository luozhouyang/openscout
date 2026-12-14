import type { ProductDecision, ProductRecord, ProductStatus } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button, buttonVariants } from '@product-scout/ui/components/button';
import { ArrowLeft, CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

const STATUSES: readonly ProductStatus[] = ['provisional', 'confirmed', 'archived'];
const DECISIONS: readonly ProductDecision[] = ['undecided', 'watch', 'pursue', 'reject'];

const selectClassName =
  'h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

export interface ProductDetailHeaderProps {
  product: ProductRecord;
  /** Called after the product record changes so the page can refetch. */
  onChanged?: (() => void) | undefined;
}

/**
 * Product detail header: canonical name, review status and decision, archive
 * and the merge entry point. Name, description and notes are edited in the
 * overview card, which shares the same `products.update` channel.
 */
export function ProductDetailHeader({ product, onChanged }: ProductDetailHeaderProps) {
  const t = useT();
  const [pending, setPending] = useState<'status' | 'decision' | 'archive' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [archived, setArchived] = useState(false);
  // Archived products are read-only; the service rejects every update.
  const readOnly = product.status === 'archived';

  const update = (
    kind: 'status' | 'decision',
    input: { status: ProductStatus } | { decision: ProductDecision },
  ): void => {
    setPending(kind);
    setError(undefined);
    void (async () => {
      try {
        await invokeIpc('products.update', { id: product.id, ...input });
        onChanged?.();
      } catch (cause) {
        const fallback = t('products.detail.header.saveError');
        setError(
          redactFailureReason(cause instanceof Error ? cause.message : undefined) ?? fallback,
        );
      } finally {
        setPending(undefined);
      }
    })();
  };

  const archive = (): void => {
    setPending('archive');
    setError(undefined);
    void (async () => {
      try {
        await invokeIpc('products.archive', { id: product.id });
        setArchived(true);
        onChanged?.();
      } catch (cause) {
        const fallback = t('products.detail.header.archiveError');
        setError(
          redactFailureReason(cause instanceof Error ? cause.message : undefined) ?? fallback,
        );
      } finally {
        setPending(undefined);
      }
    })();
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={product.canonicalName}
        titleClassName="line-clamp-2 break-words"
        eyebrow={t(`products.status.${product.status}`)}
        leading={
          <a
            className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
            href="#/products"
            aria-label={t('products.detail.back')}
          >
            <ArrowLeft aria-hidden="true" />
          </a>
        }
        actions={
          <>
            {readOnly ? (
              <span
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                aria-disabled="true"
                title={t('products.detail.header.mergeHint')}
              >
                {t('products.detail.header.merge')}
              </span>
            ) : (
              <a
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                href="#/products"
                title={t('products.detail.header.mergeHint')}
              >
                {t('products.detail.header.merge')}
              </a>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending === 'archive' || readOnly}
              onClick={archive}
            >
              {pending === 'archive'
                ? t('products.detail.header.archiving')
                : t('products.detail.header.archive')}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs text-muted-foreground" htmlFor="product-status">
            {t('products.detail.header.status')}
          </label>
          <select
            id="product-status"
            className={selectClassName}
            value={product.status}
            disabled={readOnly || pending === 'status'}
            onChange={(event) => {
              update('status', { status: event.target.value as ProductStatus });
            }}
          >
            {STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`products.status.${status}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs text-muted-foreground" htmlFor="product-decision">
            {t('products.detail.header.decision')}
          </label>
          <select
            id="product-decision"
            className={selectClassName}
            value={product.decision}
            disabled={readOnly || pending === 'decision'}
            onChange={(event) => {
              update('decision', { decision: event.target.value as ProductDecision });
            }}
          >
            {DECISIONS.map((decision) => (
              <option key={decision} value={decision}>
                {t(`products.decision.${decision}`)}
              </option>
            ))}
          </select>
        </div>
        <p className="max-w-md text-xs text-muted-foreground">
          {t('products.detail.header.statusHelp')}
        </p>
        <p className="max-w-md text-xs text-muted-foreground">
          {t('products.detail.header.decisionHelp')}
        </p>
        <p className="max-w-md text-xs text-muted-foreground">
          {t('products.detail.header.mergeHint')}
        </p>
      </div>

      {archived ? (
        <Alert>
          <AlertTitle>{t('products.detail.header.archived')}</AlertTitle>
        </Alert>
      ) : null}

      {error === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('products.detail.header.saveError')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
