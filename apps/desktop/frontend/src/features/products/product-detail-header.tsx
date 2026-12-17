import { ProductsService } from '../../lib/bindings';
import type { ProductDecision, ProductRecord, ProductStatus } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { ArrowLeft, CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { SelectField } from '../../components/select-field';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';

const STATUSES: readonly ProductStatus[] = ['provisional', 'confirmed', 'archived'];
const DECISIONS: readonly ProductDecision[] = ['undecided', 'watch', 'pursue', 'reject'];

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
        await ProductsService.UpdateProduct({ id: product.id, ...input });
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
        await ProductsService.ArchiveProduct({ id: product.id });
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
            {product.decision === 'watch' || product.decision === 'pursue' ? (
              <a
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                href={`#/tracking?stage=${product.decision}`}
              >
                {t('products.detail.header.openTracking')}
              </a>
            ) : null}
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

      <div className="flex flex-wrap items-start gap-4">
        <SelectField
          id="product-status"
          label={t('products.detail.header.status')}
          value={product.status}
          disabled={readOnly || pending === 'status'}
          className="w-56"
          options={STATUSES.map((status) => ({
            value: status,
            label: t(`products.status.${status}`),
          }))}
          onValueChange={(status) => {
            update('status', { status: status as ProductStatus });
          }}
          hint={t('products.detail.header.statusHelp')}
          hintId="product-status-help"
        />
        <SelectField
          id="product-decision"
          label={t('products.detail.header.decision')}
          value={product.decision}
          disabled={readOnly || pending === 'decision'}
          className="w-56"
          options={DECISIONS.map((decision) => ({
            value: decision,
            label: t(`products.decision.${decision}`),
          }))}
          onValueChange={(decision) => {
            update('decision', { decision: decision as ProductDecision });
          }}
          hint={t('products.detail.header.decisionHelp')}
          hintId="product-decision-help"
        />
        <p className="max-w-md pt-6 text-xs text-muted-foreground">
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
