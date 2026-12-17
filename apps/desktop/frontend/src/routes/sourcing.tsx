import type {
  Supplier,
  SupplierQuote,
  SupplierQuoteUpsert,
  SupplierUpsert,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { SelectField } from '../components/select-field';
import { redactFailureReason } from '../components/task-diagnostics';
import { QuoteForm } from '../features/sourcing/quote-form';
import { SupplierForm } from '../features/sourcing/supplier-form';
import { SupplierList } from '../features/sourcing/supplier-list';
import { SupplierQuoteTable } from '../features/sourcing/supplier-quote-table';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { SourcingService } from '../lib/bindings';
import { isBindingError } from '../lib/errors';

type SupplierFormMode = { kind: 'create' } | { kind: 'edit'; supplierId: string };
type QuoteFormMode = { kind: 'create' } | { kind: 'edit'; quoteId: string };

type NoticeKind =
  | 'supplierSaved'
  | 'supplierDeleted'
  | 'supplierMissing'
  | 'quoteSaved'
  | 'quoteDeleted'
  | 'quoteMissing';

interface Notice {
  kind: NoticeKind;
  params: Record<string, string>;
}

/** True when a refetched list no longer contains the given id. */
function isRowGone<T extends { id: string }>(result: unknown, id: string): boolean {
  const rows = (result as { data?: T[] } | undefined)?.data;
  return !(Array.isArray(rows) && rows.some((row) => row.id === id));
}

interface ActionError {
  code?: string;
  message: string;
}

type Translator = ReturnType<typeof useT>;

function errorCode(error: Error | null | undefined): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function toActionError(error: unknown, t: Translator, fallbackKey: string): ActionError {
  const rawMessage =
    isBindingError(error) || error instanceof Error ? error.message : t(fallbackKey);
  const message = redactFailureReason(rawMessage) ?? t(fallbackKey);

  if (isBindingError(error)) {
    return { code: error.code, message };
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    message,
  };
}

/**
 * Sourcing route (§15.6).
 *
 * Suppliers come from `sourcing.listSuppliers` and quotes from
 * `sourcing.getQuotes`; the page never fabricates a supplier or quote. Both
 * channels fail independently, so the first error is surfaced with its code
 * and a retry that refetches both queries. Suppliers and quotes are created,
 * edited and deleted through their CRUD channels, and every mutation refetches
 * the affected list so the page always reflects stored data.
 */
export function SourcingPage() {
  const t = useT();
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | undefined>(undefined);
  const suppliersInput = { limit: 100 };
  const suppliersQuery = useBindingQuery(['sourcing', 'listSuppliers', suppliersInput], () =>
    SourcingService.ListSuppliers(suppliersInput),
  );
  const quotesInput = selectedSupplierId === undefined ? {} : { supplierId: selectedSupplierId };
  const quotesQuery = useBindingQuery(['sourcing', 'getQuotes', quotesInput], () =>
    SourcingService.GetQuotes(quotesInput),
  );

  const [supplierFormMode, setSupplierFormMode] = useState<SupplierFormMode | undefined>(undefined);
  const [quoteFormMode, setQuoteFormMode] = useState<QuoteFormMode | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [deletingSupplierId, setDeletingSupplierId] = useState<string | undefined>(undefined);
  const [deletingQuoteId, setDeletingQuoteId] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [actionError, setActionError] = useState<ActionError | undefined>(undefined);

  const suppliers = (suppliersQuery.data ?? []) as Supplier[];
  const quotes = (quotesQuery.data ?? []) as SupplierQuote[];
  const error = suppliersQuery.error ?? quotesQuery.error;
  const unavailable = error !== null && error !== undefined;
  const code = errorCode(error);
  const errorText =
    error === null || error === undefined
      ? t('sourcing.load.errorFallback')
      : (redactFailureReason(error.message) ?? t('sourcing.load.errorFallback'));

  const selectedSupplier =
    selectedSupplierId === undefined
      ? undefined
      : suppliers.find((supplier) => supplier.id === selectedSupplierId);

  const editingSupplier =
    supplierFormMode?.kind === 'edit'
      ? suppliers.find((supplier) => supplier.id === supplierFormMode.supplierId)
      : undefined;
  const editingQuote =
    quoteFormMode?.kind === 'edit'
      ? quotes.find((quote) => quote.id === quoteFormMode.quoteId)
      : undefined;

  const refetchSuppliers = async (): Promise<void> => {
    try {
      await suppliersQuery.refetch();
    } catch {
      // The mutation already succeeded; the query reports its own list errors.
    }
  };

  const refetchQuotes = async (): Promise<void> => {
    try {
      await quotesQuery.refetch();
    } catch {
      // The mutation already succeeded; the query reports its own list errors.
    }
  };

  const handleSaveSupplier = async (input: SupplierUpsert): Promise<void> => {
    setSaving(true);
    setNotice(undefined);
    setActionError(undefined);
    try {
      const saved = await SourcingService.SaveSupplier(
        input as Parameters<typeof SourcingService.SaveSupplier>[0],
      );
      setSupplierFormMode(undefined);
      setNotice({ kind: 'supplierSaved', params: { name: saved.name } });
      await refetchSuppliers();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveQuote = async (input: SupplierQuoteUpsert): Promise<void> => {
    setSaving(true);
    setNotice(undefined);
    setActionError(undefined);
    try {
      await SourcingService.SaveQuote(input as Parameters<typeof SourcingService.SaveQuote>[0]);
      setQuoteFormMode(undefined);
      setNotice({ kind: 'quoteSaved', params: {} });
      await refetchQuotes();
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSupplier = (supplier: Supplier): void => {
    setDeletingSupplierId(supplier.id);
    setActionError(undefined);
    setNotice(undefined);
    void (async () => {
      try {
        const result = await SourcingService.DeleteSupplier({ id: supplier.id });
        if (selectedSupplierId === supplier.id) {
          setSelectedSupplierId(undefined);
        }
        // Always refetch both lists: the supplier row must disappear whether
        // the store reported a delete or the supplier was already gone.
        let gone = false;
        try {
          gone = isRowGone<Supplier>(await suppliersQuery.refetch(), supplier.id);
        } catch {
          // The mutation was accepted; the query reports its own list errors.
        }
        await refetchQuotes();
        if (result.deleted) {
          setNotice({ kind: 'supplierDeleted', params: { name: supplier.name } });
        } else if (gone) {
          setNotice({ kind: 'supplierMissing', params: { name: supplier.name } });
        } else {
          setActionError({ message: t('sourcing.error.deleteSupplier') });
        }
      } catch (caught) {
        setActionError(toActionError(caught, t, 'sourcing.error.deleteSupplier'));
      } finally {
        setDeletingSupplierId(undefined);
      }
    })();
  };

  const handleDeleteQuote = (quote: SupplierQuote): void => {
    setDeletingQuoteId(quote.id);
    setActionError(undefined);
    setNotice(undefined);
    void (async () => {
      try {
        const result = await SourcingService.DeleteQuote({ id: quote.id });
        // Always refetch: the quote row must disappear whether the store
        // reported a delete or the quote was already gone.
        let gone = false;
        try {
          gone = isRowGone<SupplierQuote>(await quotesQuery.refetch(), quote.id);
        } catch {
          // The mutation was accepted; the query reports its own list errors.
        }
        if (result.deleted) {
          setNotice({ kind: 'quoteDeleted', params: {} });
        } else if (gone) {
          setNotice({ kind: 'quoteMissing', params: {} });
        } else {
          setActionError({ message: t('sourcing.error.deleteQuote') });
        }
      } catch (caught) {
        setActionError(toActionError(caught, t, 'sourcing.error.deleteQuote'));
      } finally {
        setDeletingQuoteId(undefined);
      }
    })();
  };

  return (
    <PageShell>
      <PageHeader title={t('sourcing.title')} description={t('sourcing.description')} />

      {notice === undefined ? null : (
        <Alert>
          <CircleCheck />
          <AlertTitle>{t(`sourcing.notice.${notice.kind}Title`)}</AlertTitle>
          <AlertDescription>{t(`sourcing.notice.${notice.kind}`, notice.params)}</AlertDescription>
        </Alert>
      )}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{actionError.code ?? t('sourcing.error.actionTitle')}</AlertTitle>
          <AlertDescription>{actionError.message}</AlertDescription>
        </Alert>
      )}

      {unavailable ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>
            {code === 'NOT_IMPLEMENTED'
              ? t('sourcing.load.notImplementedTitle')
              : t('sourcing.load.errorTitle')}
          </AlertTitle>
          <AlertDescription>
            <p>{errorText}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void suppliersQuery.refetch();
                void quotesQuery.refetch();
              }}
            >
              {t('sourcing.actions.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <section aria-labelledby="sourcing-suppliers-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="sourcing-suppliers-heading" className="text-lg font-semibold">
                {t('sourcing.section.suppliers')}
              </h2>
              <Button
                size="sm"
                onClick={() => {
                  setNotice(undefined);
                  setActionError(undefined);
                  setSupplierFormMode({ kind: 'create' });
                }}
              >
                {t('sourcing.actions.addSupplier')}
              </Button>
            </div>

            {supplierFormMode === undefined ||
            (supplierFormMode.kind === 'edit' && editingSupplier === undefined) ? null : (
              <SupplierForm
                key={
                  supplierFormMode.kind === 'edit' ? supplierFormMode.supplierId : 'new-supplier'
                }
                {...(editingSupplier === undefined ? {} : { supplier: editingSupplier })}
                submitting={saving}
                onSave={handleSaveSupplier}
                onCancel={() => setSupplierFormMode(undefined)}
              />
            )}

            <SupplierList
              suppliers={suppliers}
              isLoading={suppliersQuery.isLoading && suppliersQuery.data === undefined}
              deletingSupplierId={deletingSupplierId}
              onEdit={(supplier) => {
                setNotice(undefined);
                setActionError(undefined);
                setSupplierFormMode({ kind: 'edit', supplierId: supplier.id });
              }}
              onDelete={handleDeleteSupplier}
            />
          </section>

          <section aria-labelledby="sourcing-quotes-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <h2 id="sourcing-quotes-heading" className="text-lg font-semibold">
                {t('sourcing.section.quotes')}
              </h2>
              <div className="flex flex-wrap items-end gap-2">
                {suppliers.length === 0 ? null : (
                  <SelectField
                    id="sourcing-supplier-filter"
                    label={t('sourcing.quote.form.filterLabel')}
                    className="w-52"
                    value={selectedSupplierId ?? ''}
                    options={[
                      { value: '', label: t('sourcing.quote.form.allSuppliers') },
                      ...suppliers.map((supplier) => ({
                        value: supplier.id,
                        label: supplier.name,
                      })),
                    ]}
                    onValueChange={(value) => {
                      setSelectedSupplierId(value === '' ? undefined : value);
                      setQuoteFormMode(undefined);
                    }}
                  />
                )}
                <Button
                  disabled={selectedSupplier === undefined || saving}
                  onClick={() => {
                    setNotice(undefined);
                    setActionError(undefined);
                    setQuoteFormMode({ kind: 'create' });
                  }}
                >
                  {t('sourcing.actions.addQuote')}
                </Button>
              </div>
            </div>

            {selectedSupplier === undefined ? (
              <p className="text-sm text-muted-foreground">{t('sourcing.quote.form.addHint')}</p>
            ) : null}

            {quoteFormMode === undefined ||
            (quoteFormMode.kind === 'edit' && editingQuote === undefined) ? null : (
              <QuoteForm
                key={quoteFormMode.kind === 'edit' ? quoteFormMode.quoteId : 'new-quote'}
                suppliers={suppliers}
                {...(editingQuote === undefined ? {} : { quote: editingQuote })}
                initialSupplierId={selectedSupplierId}
                submitting={saving}
                onSave={handleSaveQuote}
                onCancel={() => setQuoteFormMode(undefined)}
              />
            )}

            <SupplierQuoteTable
              quotes={quotes}
              isLoading={quotesQuery.isLoading && quotesQuery.data === undefined}
              deletingQuoteId={deletingQuoteId}
              onEdit={(quote) => {
                setNotice(undefined);
                setActionError(undefined);
                setQuoteFormMode({ kind: 'edit', quoteId: quote.id });
              }}
              onDelete={handleDeleteQuote}
            />
          </section>
        </>
      )}
    </PageShell>
  );
}
