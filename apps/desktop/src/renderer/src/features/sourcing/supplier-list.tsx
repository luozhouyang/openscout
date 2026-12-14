import type { Supplier } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT, type TranslateFunction } from '../../i18n';
import { DeleteConfirmation } from './delete-confirmation';

type SupplierVerificationStatus = Supplier['verificationStatus'];

const VERIFICATION_VARIANTS: Record<
  SupplierVerificationStatus,
  'secondary' | 'outline' | 'destructive'
> = {
  verified: 'secondary',
  unverified: 'outline',
  stale: 'destructive',
};

export function supplierVerificationKey(status: SupplierVerificationStatus): string {
  return `sourcing.supplier.verification.${status}`;
}

export function supplierVerificationLabel(
  status: SupplierVerificationStatus,
  t: TranslateFunction,
): string {
  return t(supplierVerificationKey(status));
}

export interface SupplierListProps {
  suppliers: readonly Supplier[];
  isLoading?: boolean | undefined;
  /** Human-readable, already-redacted error text. */
  error?: string | null | undefined;
  onEdit?: ((supplier: Supplier) => void) | undefined;
  onDelete?: ((supplier: Supplier) => void) | undefined;
  /** True while the supplier being deleted is in flight. */
  deletingSupplierId?: string | undefined;
}

function optionalText(value: string | undefined, notStated: string): string {
  return value === undefined || value.trim() === '' ? notStated : value;
}

function optionalCount(value: number | undefined, notStated: string): string {
  return value === undefined ? notStated : value.toLocaleString();
}

function formatLeadTime(
  value: number | undefined,
  t: TranslateFunction,
  notStated: string,
): string {
  if (value === undefined) {
    return notStated;
  }
  return t(value === 1 ? 'sourcing.common.day' : 'sourcing.common.days', { count: value });
}

function supplierNote(supplier: Supplier): string | undefined {
  const note = supplier.metadata.note;
  return typeof note === 'string' && note.trim() !== '' ? note : undefined;
}

/**
 * Supplier list for the sourcing workspace.
 *
 * It renders only suppliers returned by `sourcing.listSuppliers`; missing
 * optional fields are shown as "not stated" and an empty response stays an
 * explicit empty state instead of a synthesized supplier.
 */
export function SupplierList({
  suppliers,
  isLoading,
  error,
  onEdit,
  onDelete,
  deletingSupplierId,
}: SupplierListProps) {
  const t = useT();

  if (isLoading === true) {
    return <LoadingState label={t('sourcing.load.loadingSuppliers')} rows={3} />;
  }

  if (error !== undefined && error !== null) {
    return <EmptyState title={t('sourcing.load.suppliersUnavailable')} description={error} />;
  }

  if (suppliers.length === 0) {
    return (
      <EmptyState
        title={t('sourcing.load.noSuppliersTitle')}
        description={t('sourcing.load.noSuppliersDescription')}
      />
    );
  }

  const notStated = t('sourcing.common.notStated');

  return (
    <ul aria-label={t('sourcing.supplier.listLabel')} className="flex flex-col gap-3">
      {suppliers.map((supplier) => {
        const note = supplierNote(supplier);
        return (
          <li key={supplier.id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{supplier.name}</span>
              <Badge variant={VERIFICATION_VARIANTS[supplier.verificationStatus]}>
                {supplierVerificationLabel(supplier.verificationStatus, t)}
              </Badge>
              {onEdit === undefined && onDelete === undefined ? null : (
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {onEdit === undefined ? null : (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t('sourcing.supplier.form.editAria', { name: supplier.name })}
                      onClick={() => onEdit(supplier)}
                    >
                      {t('sourcing.actions.edit')}
                    </Button>
                  )}
                  {onDelete === undefined ? null : (
                    <DeleteConfirmation
                      ariaLabel={t('sourcing.supplier.form.deleteAria', {
                        name: supplier.name,
                      })}
                      prompt={t('sourcing.supplier.form.deletePrompt', { name: supplier.name })}
                      disabled={deletingSupplierId === supplier.id}
                      onConfirm={() => onDelete(supplier)}
                    />
                  )}
                </div>
              )}
            </div>

            <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  {t('sourcing.supplier.form.platform')}
                </dt>
                <dd className="truncate text-sm">{optionalText(supplier.platform, notStated)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  {t('sourcing.supplier.form.country')}
                </dt>
                <dd className="truncate text-sm">{optionalText(supplier.country, notStated)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  {t('sourcing.supplier.form.contact')}
                </dt>
                <dd className="truncate text-sm">{optionalText(supplier.contact, notStated)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t('sourcing.supplier.form.moq')}</dt>
                <dd className="truncate text-sm">
                  {optionalCount(supplier.minimumOrderQuantity, notStated)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  {t('sourcing.supplier.form.leadTime')}
                </dt>
                <dd className="truncate text-sm">
                  {formatLeadTime(supplier.leadTimeDays, t, notStated)}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2 xl:col-span-3">
                <dt className="text-xs text-muted-foreground">{t('sourcing.supplier.form.url')}</dt>
                <dd className="truncate text-sm">
                  {supplier.url === undefined ? (
                    notStated
                  ) : (
                    <a
                      className="underline underline-offset-3"
                      href={supplier.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {supplier.url}
                    </a>
                  )}
                </dd>
              </div>
              {note === undefined ? null : (
                <div className="min-w-0 sm:col-span-2 xl:col-span-4">
                  <dt className="text-xs text-muted-foreground">
                    {t('sourcing.supplier.form.note')}
                  </dt>
                  <dd className="text-sm break-words">{note}</dd>
                </div>
              )}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
