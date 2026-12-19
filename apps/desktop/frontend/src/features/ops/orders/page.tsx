import type {
  OpsLinkSupplierInput,
  OpsOrder,
  OpsOrderSupplierLink,
  OpsSupplier,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { Textarea } from '@openscout/ui/components/textarea';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT, type TranslateFunction } from '../../../i18n';
import { OpsOrdersService, OpsSuppliersService } from '../../../lib/bindings';
import { fetchAllConnections, fetchPlatformCatalog, platformOptions } from '../shared/connections';
import { formatMinor, minorToInputValue } from '../shared/format';
import { OpsPagination, useCursorPager } from '../shared/pagination';

const STATUS_OPTIONS = [
  'pending',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

export interface OrdersHashQuery {
  connectionId?: string;
  externalOrderId?: string;
}

/**
 * Parse connectionId/externalOrderId from a hash route such as
 * #/ops/orders?connectionId=conn-1&externalOrderId=EXT-1001.
 */
export function readOrdersHashQuery(hash: string): OrdersHashQuery | undefined {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryIndex = withoutHash.indexOf('?');
  const pathPart = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const trimmedPath = pathPart.replace(/\/+$/, '');
  if (trimmedPath !== '/ops/orders') {
    return undefined;
  }
  if (queryIndex === -1) {
    return {};
  }
  const params = new URLSearchParams(withoutHash.slice(queryIndex + 1));
  const connectionId = params.get('connectionId')?.trim();
  const externalOrderId = params.get('externalOrderId')?.trim();
  return {
    ...(connectionId !== undefined && connectionId !== '' ? { connectionId } : {}),
    ...(externalOrderId !== undefined && externalOrderId !== '' ? { externalOrderId } : {}),
  };
}

function toErrorMessage(caught: unknown, fallback: string): string {
  const raw =
    caught instanceof Error
      ? caught.message
      : typeof caught === 'string'
        ? caught
        : typeof caught === 'object' && caught !== null && 'message' in caught
          ? (caught as { message?: unknown }).message
          : undefined;
  return (typeof raw === 'string' ? redactFailureReason(raw) : undefined) ?? fallback;
}

function statusLabel(status: string, t: TranslateFunction): string {
  const trimmed = status.trim();
  if (trimmed === '') {
    return t('opsOrders.detail.notProvided');
  }
  const key = 'opsOrders.status.' + trimmed.toLowerCase();
  const translated = t(key);
  return translated === key ? trimmed : translated;
}

/** Convert a date input value (YYYY-MM-DD) to an RFC3339 UTC start-of-day timestamp. */
export function toSinceRfc3339(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed + 'T00:00:00Z';
}

function parseAmountToMinor(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [wholePart = '0', fractionPart = ''] = trimmed.split('.');
  const minor = Number(wholePart) * 100 + Number(fractionPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  return minor;
}

function linkKey(connectionId: string, externalOrderId: string): string {
  return connectionId + '\u0000' + externalOrderId;
}

function logisticsHref(connectionId: string, externalOrderId: string): string {
  return (
    '#/ops/logistics?connectionId=' +
    encodeURIComponent(connectionId) +
    '&externalOrderId=' +
    encodeURIComponent(externalOrderId)
  );
}

interface SupplierLinkFormProps {
  connectionId: string;
  externalOrderId: string;
  orderCurrency: string;
  link: OpsOrderSupplierLink | null;
  suppliers: readonly OpsSupplier[];
  onSaved: (link: OpsOrderSupplierLink, supplierName: string) => void;
}

function SupplierLinkForm({
  connectionId,
  externalOrderId,
  orderCurrency,
  link,
  suppliers,
  onSaved,
}: SupplierLinkFormProps) {
  const t = useT();
  const linkedCostMinor = link?.purchaseCostMinor ?? null;
  const [supplierId, setSupplierId] = useState(link?.supplierId ?? '');
  const [purchaseStatus, setPurchaseStatus] = useState(link?.purchaseStatus ?? 'pending');
  const [purchaseCost, setPurchaseCost] = useState(
    linkedCostMinor === null ? '' : minorToInputValue(linkedCostMinor),
  );
  const [clearCost, setClearCost] = useState(false);
  const [currency, setCurrency] = useState(link?.currency || orderCurrency || '');
  const [note, setNote] = useState(link?.note ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);
    if (supplierId.trim() === '') {
      setFormError(t('opsOrders.detail.linkSelectSupplier'));
      return;
    }
    let costMinor: number | null;
    if (clearCost) {
      costMinor = null;
    } else if (purchaseCost.trim() === '') {
      // Leaving the input blank keeps the previously linked cost; only the
      // explicit Clear cost action sends null to clear it.
      costMinor = linkedCostMinor;
    } else {
      const parsed = parseAmountToMinor(purchaseCost);
      if (parsed === null) {
        setFormError(t('opsOrders.detail.purchaseCostInvalid'));
        return;
      }
      costMinor = parsed;
    }
    const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
    const input: OpsLinkSupplierInput = {
      connectionId,
      externalOrderId,
      supplierId: supplierId.trim(),
      purchaseStatus: purchaseStatus.trim(),
      purchaseCostMinor: costMinor,
      currency: currency.trim(),
      note: note.trim(),
    };
    setSubmitting(true);
    try {
      const saved = await OpsSuppliersService.LinkOrderSupplier(input);
      onSaved(saved, selectedSupplier?.name ?? saved.supplierId ?? supplierId);
    } catch (caught) {
      setFormError(toErrorMessage(caught, t('opsOrders.detail.linkErrorFallback')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {suppliers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('opsOrders.detail.supplierEmpty')}</p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          id="ops-order-supplier"
          label={t('opsOrders.detail.supplierSelect')}
          value={supplierId}
          placeholder={t('opsOrders.detail.supplierPlaceholder')}
          disabled={suppliers.length === 0 || submitting}
          options={suppliers.map((supplier) => ({
            value: supplier.id,
            label: supplier.name,
          }))}
          onValueChange={setSupplierId}
        />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ops-order-purchase-status">{t('opsOrders.detail.purchaseStatus')}</Label>
          <Input
            id="ops-order-purchase-status"
            value={purchaseStatus}
            placeholder={t('opsOrders.detail.purchaseStatusPlaceholder')}
            autoComplete="off"
            onChange={(event) => setPurchaseStatus(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ops-order-purchase-cost">{t('opsOrders.detail.purchaseCost')}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="ops-order-purchase-cost"
              inputMode="decimal"
              value={purchaseCost}
              placeholder={t('opsOrders.detail.purchaseCostPlaceholder')}
              autoComplete="off"
              onChange={(event) => {
                setPurchaseCost(event.target.value);
                setClearCost(false);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setPurchaseCost('');
                setClearCost(true);
              }}
            >
              {t('opsOrders.detail.clearCost')}
            </Button>
          </div>
          {clearCost && linkedCostMinor !== null ? (
            <p className="text-xs text-destructive">{t('opsOrders.detail.clearCostHint')}</p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ops-order-currency">{t('opsOrders.detail.currency')}</Label>
          <Input
            id="ops-order-currency"
            value={currency}
            placeholder={t('opsOrders.detail.currencyPlaceholder')}
            autoComplete="off"
            onChange={(event) => setCurrency(event.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ops-order-link-note">{t('opsOrders.detail.note')}</Label>
        <Textarea
          id="ops-order-link-note"
          value={note}
          placeholder={t('opsOrders.detail.notePlaceholder')}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      {formError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsOrders.detail.linkErrorTitle')}</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={submitting || suppliers.length === 0}>
          {submitting ? t('opsOrders.detail.linking') : t('opsOrders.detail.linkSave')}
        </Button>
      </div>
    </form>
  );
}

interface OrderDetailProps {
  connectionId: string;
  externalOrderId: string;
  enabled: boolean;
  localLink: OpsOrderSupplierLink | null | undefined;
  onSupplierLinkSaved: (link: OpsOrderSupplierLink) => void;
  onClose: () => void;
}

function OrderDetail({
  connectionId,
  externalOrderId,
  enabled,
  localLink,
  onSupplierLinkSaved,
  onClose,
}: OrderDetailProps) {
  const t = useT();
  const [savedNotice, setSavedNotice] = useState<{ supplier: string } | undefined>(undefined);
  const detailQuery = useBindingQuery(
    ['ops', 'orders', 'detail', connectionId, externalOrderId],
    () => OpsOrdersService.GetOrder({ connectionId, externalOrderId }),
    { gcTime: 0, staleTime: 0, enabled },
  );
  const linkQuery = useBindingQuery(
    ['ops', 'orders', 'supplier-link', connectionId, externalOrderId],
    () => OpsSuppliersService.GetOrderSupplierLink({ connectionId, externalOrderId }),
    { staleTime: 0 },
  );
  const suppliersQuery = useBindingQuery(
    ['ops', 'suppliers', 'list', { limit: 100 }],
    () => OpsSuppliersService.ListSuppliers({ limit: 100 }),
    { staleTime: 30_000 },
  );
  const suppliers = suppliersQuery.data?.suppliers ?? [];
  const link = localLink !== undefined ? localLink : (linkQuery.data ?? null);
  const detail = detailQuery.data;
  const suppliersError = suppliersQuery.error
    ? toErrorMessage(suppliersQuery.error, t('opsOrders.loadErrorFallback'))
    : undefined;
  const linkedSupplier =
    link === null ? undefined : suppliers.find((supplier) => supplier.id === link.supplierId);

  const handleSaved = (saved: OpsOrderSupplierLink, supplierName: string): void => {
    onSupplierLinkSaved(saved);
    setSavedNotice({ supplier: supplierName });
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('opsOrders.detail.title')}</CardTitle>
          <CardDescription>{externalOrderId}</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={logisticsHref(connectionId, externalOrderId)}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            {t('opsOrders.detail.logisticsLink')}
          </a>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('opsOrders.detail.close')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {detailQuery.isLoading && detail === undefined ? (
          <LoadingState label={t('opsOrders.detail.loading')} rows={3} />
        ) : detailQuery.error ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('opsOrders.detail.loadErrorTitle')}</AlertTitle>
            <AlertDescription>
              <p>{toErrorMessage(detailQuery.error, t('opsOrders.detail.loadErrorFallback'))}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => {
                  void detailQuery.refetch();
                }}
              >
                {t('opsOrders.detail.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : detail === undefined ? null : (
          <OrderDetailContent order={detail} />
        )}

        <section aria-labelledby="ops-order-supplier-heading" className="flex flex-col gap-3">
          <h3 id="ops-order-supplier-heading" className="text-base font-medium">
            {t('opsOrders.detail.supplierSection')}
          </h3>
          <p className="text-sm text-muted-foreground">
            {t('opsOrders.detail.localOverlayNotice')}
          </p>
          {savedNotice === undefined ? null : (
            <Alert>
              <CircleCheck />
              <AlertTitle>{t('opsOrders.detail.linkSavedTitle')}</AlertTitle>
              <AlertDescription>
                {t('opsOrders.detail.linkSaved', {
                  orderId: externalOrderId,
                  supplier: savedNotice.supplier,
                })}
              </AlertDescription>
            </Alert>
          )}
          {localLink === undefined && linkQuery.isLoading ? (
            <LoadingState label={t('opsOrders.detail.linkLoading')} rows={1} />
          ) : localLink === undefined && linkQuery.error ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsOrders.detail.linkLoadErrorTitle')}</AlertTitle>
              <AlertDescription>
                <p>
                  {toErrorMessage(linkQuery.error, t('opsOrders.detail.linkLoadErrorFallback'))}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    void linkQuery.refetch();
                  }}
                >
                  {t('opsOrders.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {link === null ? (
                <p className="text-sm text-muted-foreground">
                  {t('opsOrders.detail.noSupplierLink')}
                </p>
              ) : (
                <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-3">
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedSupplier')}
                    </dt>
                    <dd className="text-sm">
                      {linkedSupplier?.name ??
                        (link.supplierId || t('opsOrders.detail.notProvided'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedStatus')}
                    </dt>
                    <dd className="text-sm">
                      {link.purchaseStatus || t('opsOrders.detail.notProvided')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedCost')}
                    </dt>
                    <dd className="text-sm">
                      {link.purchaseCostMinor === undefined || link.purchaseCostMinor === null
                        ? t('opsOrders.detail.notProvided')
                        : formatMinor(
                            link.purchaseCostMinor,
                            link.currency || detail?.currency || '',
                          )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedCurrency')}
                    </dt>
                    <dd className="text-sm">
                      {link.currency || t('opsOrders.detail.notProvided')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedNote')}
                    </dt>
                    <dd className="text-sm">{link.note || t('opsOrders.detail.notProvided')}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsOrders.detail.linkedUpdatedAt')}
                    </dt>
                    <dd className="text-sm">
                      {link.updatedAt || t('opsOrders.detail.notProvided')}
                    </dd>
                  </div>
                </dl>
              )}
              {suppliersQuery.isLoading && suppliersQuery.data === undefined ? (
                <LoadingState label={t('opsOrders.detail.suppliersLoading')} rows={1} />
              ) : suppliersError !== undefined ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsOrders.detail.supplierUnavailable')}</AlertTitle>
                  <AlertDescription>
                    <p>{suppliersError}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      onClick={() => {
                        void suppliersQuery.refetch();
                      }}
                    >
                      {t('opsOrders.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : (
                <SupplierLinkForm
                  key={(link?.updatedAt ?? 'new') + ':' + (link?.supplierId ?? 'none')}
                  connectionId={connectionId}
                  externalOrderId={externalOrderId}
                  orderCurrency={detail?.currency ?? ''}
                  link={link}
                  suppliers={suppliers}
                  onSaved={handleSaved}
                />
              )}
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

function OrderDetailContent({ order }: { order: OpsOrder }) {
  const t = useT();
  const items = order.items ?? [];
  const address = order.shippingAddress;
  const addressRows: ReadonlyArray<{ label: string; value: string | undefined }> = [
    { label: t('opsOrders.detail.addressName'), value: address?.name },
    { label: t('opsOrders.detail.addressLine1'), value: address?.line1 },
    { label: t('opsOrders.detail.addressLine2'), value: address?.line2 },
    { label: t('opsOrders.detail.addressCity'), value: address?.city },
    { label: t('opsOrders.detail.addressState'), value: address?.state },
    { label: t('opsOrders.detail.addressPostalCode'), value: address?.postalCode },
    { label: t('opsOrders.detail.addressCountry'), value: address?.country },
  ];

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.externalOrderId')}</dt>
          <dd className="text-sm">{order.externalOrderId}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.status')}</dt>
          <dd className="text-sm">
            <Badge variant="secondary">{statusLabel(order.status, t)}</Badge>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.buyer')}</dt>
          <dd className="text-sm">{order.buyerName || t('opsOrders.detail.notProvided')}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.placedAt')}</dt>
          <dd className="text-sm">{order.placedAt || t('opsOrders.detail.notProvided')}</dd>
        </div>
      </dl>
      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.subtotal')}</dt>
          <dd className="text-sm">{formatMinor(order.subtotalMinor, order.currency)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.shipping')}</dt>
          <dd className="text-sm">{formatMinor(order.shippingMinor, order.currency)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.tax')}</dt>
          <dd className="text-sm">{formatMinor(order.taxMinor, order.currency)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.total')}</dt>
          <dd className="text-sm font-medium">{formatMinor(order.totalMinor, order.currency)}</dd>
        </div>
      </dl>

      <section aria-labelledby="ops-order-items-heading" className="flex flex-col gap-2">
        <h3 id="ops-order-items-heading" className="text-base font-medium">
          {t('opsOrders.detail.itemsTitle')}
        </h3>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('opsOrders.detail.itemsEmpty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label={t('opsOrders.detail.itemsTitle')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('opsOrders.detail.itemTitle')}</TableHead>
                  <TableHead>{t('opsOrders.detail.externalLineId')}</TableHead>
                  <TableHead>{t('opsOrders.detail.identifiers')}</TableHead>
                  <TableHead>{t('opsOrders.detail.itemQuantity')}</TableHead>
                  <TableHead>{t('opsOrders.detail.itemUnitPrice')}</TableHead>
                  <TableHead>{t('opsOrders.detail.itemLineTotal')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, index) => {
                  const itemCurrency = item.currency || order.currency;
                  const identifiers = item.identifiers ?? [];
                  return (
                    <TableRow key={item.externalLineId || String(index)}>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <span className="font-medium">{item.title}</span>
                          <span className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.itemSku')}:{' '}
                            {item.sellerSku || t('opsOrders.detail.skuUnknown')}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.externalListingId')}:{' '}
                            {item.externalListingId || t('opsOrders.detail.notProvided')}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.externalItemId')}:{' '}
                            {item.externalItemId || t('opsOrders.detail.notProvided')}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {item.externalLineId || t('opsOrders.detail.notProvided')}
                      </TableCell>
                      <TableCell>
                        {identifiers.length === 0 ? (
                          <span className="text-muted-foreground">
                            {t('opsOrders.detail.identifiersEmpty')}
                          </span>
                        ) : (
                          <ul className="flex flex-col gap-1">
                            {identifiers.map((identifier, identifierIndex) => (
                              <li
                                key={
                                  identifier.type + ':' + identifier.value + ':' + identifierIndex
                                }
                              >
                                {identifier.type}: {identifier.value}
                              </li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                      <TableCell>{item.quantity}</TableCell>
                      <TableCell>{formatMinor(item.unitPriceMinor, itemCurrency)}</TableCell>
                      <TableCell>
                        {formatMinor(item.unitPriceMinor * item.quantity, itemCurrency)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section aria-labelledby="ops-order-shipping-heading" className="flex flex-col gap-2">
        <h3 id="ops-order-shipping-heading" className="text-base font-medium">
          {t('opsOrders.detail.shippingTitle')}
        </h3>
        {address === undefined || address === null ? (
          <p className="text-sm text-muted-foreground">{t('opsOrders.detail.shippingHidden')}</p>
        ) : (
          <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-3">
            {addressRows.map((row) => (
              <div key={row.label}>
                <dt className="text-xs text-muted-foreground">{row.label}</dt>
                <dd className="text-sm">{row.value || t('opsOrders.detail.notProvided')}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </div>
  );
}

export function OrdersPage() {
  const t = useT();
  const initialHashQuery =
    typeof window === 'undefined' ? undefined : readOrdersHashQuery(window.location.hash);
  const [platformFilter, setPlatformFilter] = useState('');
  const [selectedConnectionId, setSelectedConnectionId] = useState(
    initialHashQuery?.connectionId ?? '',
  );
  const [selectedOrderId, setSelectedOrderId] = useState<string | undefined>(
    initialHashQuery?.externalOrderId,
  );
  const [status, setStatus] = useState('');
  const [since, setSince] = useState('');
  const [search, setSearch] = useState('');
  const [localLinks, setLocalLinks] = useState<Record<string, OpsOrderSupplierLink | null>>({});
  const pager = useCursorPager();

  useEffect(() => {
    const syncFromHash = () => {
      const parsed = readOrdersHashQuery(window.location.hash);
      if (parsed === undefined) {
        return;
      }
      if (parsed.connectionId !== undefined) {
        setSelectedConnectionId(parsed.connectionId);
        setPlatformFilter('');
        setStatus('');
        setSince('');
        setSearch('');
        pager.reset();
      }
      setSelectedOrderId(parsed.externalOrderId);
    };
    window.addEventListener('hashchange', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
    };
  }, [pager.reset]);

  const catalogQuery = useBindingQuery(['ops', 'orders', 'catalog'], () => fetchPlatformCatalog(), {
    staleTime: 60_000,
  });
  const catalog = catalogQuery.data ?? [];
  const connectionsQuery = useBindingQuery(
    ['ops', 'stores', 'connections'],
    () => fetchAllConnections(),
    { staleTime: 30_000 },
  );
  const connectionsLoaded = connectionsQuery.data !== undefined;
  const connections = connectionsQuery.data ?? [];
  const visibleConnections = useMemo(
    () =>
      platformFilter === ''
        ? connections
        : connections.filter((connection) => (connection.platform ?? '').trim() === platformFilter),
    [connections, platformFilter],
  );

  useEffect(() => {
    if (!connectionsLoaded || visibleConnections.length === 0) {
      return;
    }
    setSelectedConnectionId((current) => {
      if (current !== '') {
        return current;
      }
      return visibleConnections[0]?.id ?? '';
    });
  }, [connectionsLoaded, visibleConnections]);

  useEffect(() => {
    if (!connectionsLoaded || selectedConnectionId === '') {
      return;
    }
    if (!visibleConnections.some((connection) => connection.id === selectedConnectionId)) {
      setSelectedOrderId(undefined);
    }
  }, [connectionsLoaded, visibleConnections, selectedConnectionId]);

  const activeConnection =
    selectedConnectionId !== ''
      ? visibleConnections.find((connection) => connection.id === selectedConnectionId)
      : connectionsLoaded
        ? visibleConnections[0]
        : undefined;
  const invalidConnectionId =
    connectionsLoaded && selectedConnectionId !== '' && activeConnection === undefined;
  const ordersRead = activeConnection?.capabilities?.ordersRead === true;
  const ordersDetail = activeConnection?.capabilities?.ordersDetail === true;
  const connectionId = activeConnection?.id ?? '';
  const trimmedQuery = search.trim();
  const sinceValue = toSinceRfc3339(since);
  const listEnabled = connectionsLoaded && activeConnection !== undefined && ordersRead;
  const ordersQuery = useQuery({
    queryKey: [
      'ops',
      'orders',
      'list',
      connectionId,
      status,
      sinceValue ?? '',
      pager.cursor ?? '',
      pager.pageSize,
    ],
    queryFn: () =>
      OpsOrdersService.ListOrders({
        connectionId,
        limit: pager.pageSize,
        ...(status !== '' ? { status } : {}),
        ...(sinceValue !== undefined ? { since: sinceValue } : {}),
        ...(pager.cursor !== undefined ? { cursor: pager.cursor } : {}),
      }),
    enabled: listEnabled,
  });
  const loadedOrders = ordersQuery.data?.orders ?? [];
  const nextCursor = (ordersQuery.data?.nextCursor ?? '').trim();
  const orders =
    trimmedQuery === ''
      ? loadedOrders
      : loadedOrders.filter((order) => {
          const haystack = [
            order.externalOrderId,
            order.buyerName,
            order.status,
            statusLabel(order.status, t),
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(trimmedQuery.toLowerCase());
        });
  const connectionsError = connectionsQuery.error
    ? toErrorMessage(connectionsQuery.error, t('opsOrders.connections.loadErrorFallback'))
    : undefined;
  const ordersError = ordersQuery.error
    ? toErrorMessage(ordersQuery.error, t('opsOrders.loadErrorFallback'))
    : undefined;

  const updateHashForConnection = (nextConnectionId: string, externalOrderId?: string) => {
    if (typeof window === 'undefined') {
      return;
    }
    if (nextConnectionId === '') {
      window.history.replaceState(null, '', '#/ops/orders');
      return;
    }
    const params = new URLSearchParams();
    params.set('connectionId', nextConnectionId);
    if (externalOrderId !== undefined && externalOrderId !== '') {
      params.set('externalOrderId', externalOrderId);
    }
    window.history.replaceState(null, '', '#/ops/orders?' + params.toString());
  };

  const resetOrderView = () => {
    setSelectedOrderId(undefined);
    setStatus('');
    setSince('');
    setSearch('');
    pager.reset();
  };

  const handlePlatformChange = (nextPlatform: string) => {
    const nextVisible =
      nextPlatform === ''
        ? connections
        : connections.filter((connection) => (connection.platform ?? '').trim() === nextPlatform);
    const nextConnectionId = nextVisible.some(
      (connection) => connection.id === selectedConnectionId,
    )
      ? selectedConnectionId
      : (nextVisible[0]?.id ?? '');
    setPlatformFilter(nextPlatform);
    setSelectedConnectionId(nextConnectionId);
    resetOrderView();
    updateHashForConnection(nextConnectionId);
  };

  const handleConnectionChange = (nextConnectionId: string) => {
    setSelectedConnectionId(nextConnectionId);
    resetOrderView();
    updateHashForConnection(nextConnectionId);
  };

  const handleStatusChange = (nextStatus: string) => {
    setStatus(nextStatus);
    pager.reset();
  };

  const handleSinceChange = (nextSince: string) => {
    setSince(nextSince);
    pager.reset();
  };

  const clearHashOrderSelection = () => {
    setSelectedOrderId(undefined);
    if (connectionId !== '') {
      updateHashForConnection(connectionId);
    }
  };

  const handlePreviousPage = () => {
    clearHashOrderSelection();
    pager.goPrevious();
  };

  const handleNextPage = () => {
    if (nextCursor === '') {
      return;
    }
    clearHashOrderSelection();
    pager.goNext(nextCursor);
  };

  const handlePageSizeChange = (nextPageSize: number) => {
    clearHashOrderSelection();
    pager.setPageSize(nextPageSize);
  };

  const handleRefresh = () => {
    if (selectedOrderId !== undefined && connectionId !== '') {
      updateHashForConnection(connectionId);
    }
    setSelectedOrderId(undefined);
    if (pager.cursor !== undefined) {
      pager.reset();
      return;
    }
    void ordersQuery.refetch();
  };

  const handleSelectOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    if (connectionId !== '') {
      updateHashForConnection(connectionId, orderId);
    }
  };

  const handleCloseDetail = () => {
    setSelectedOrderId(undefined);
    if (connectionId !== '') {
      updateHashForConnection(connectionId);
    }
  };

  const detailOrderId =
    selectedOrderId !== undefined && selectedOrderId.trim() !== '' ? selectedOrderId : undefined;
  const currentLinkKey =
    connectionId !== '' && detailOrderId !== undefined
      ? linkKey(connectionId, detailOrderId)
      : undefined;

  return (
    <PageShell>
      <PageHeader
        title={t('opsOrders.title')}
        description={t('opsOrders.description')}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!ordersRead || ordersQuery.isFetching}
            onClick={handleRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            {t('opsOrders.refresh')}
          </Button>
        }
      />
      {connectionsQuery.isLoading && connectionsQuery.data === undefined ? (
        <LoadingState label={t('opsOrders.connections.loading')} rows={2} />
      ) : (
        <>
          {connectionsError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsOrders.connections.loadErrorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{connectionsError}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    void connectionsQuery.refetch();
                  }}
                >
                  {t('opsOrders.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {connections.length === 0 ? (
            connectionsError === undefined ? (
              <EmptyState
                title={t('opsOrders.connections.emptyTitle')}
                description={t('opsOrders.connections.emptyDescription')}
                action={
                  <a
                    href="#/ops/stores"
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  >
                    {t('opsOrders.connections.goStores')}
                  </a>
                }
              />
            ) : null
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <SelectField
                  id="ops-orders-platform"
                  label={t('opsOrders.connections.platformLabel')}
                  value={platformFilter}
                  className="min-w-44"
                  options={[
                    { value: '', label: t('opsOrders.connections.allPlatforms') },
                    ...platformOptions(catalog, connections),
                  ]}
                  onValueChange={handlePlatformChange}
                />
                <SelectField
                  id="ops-orders-connection"
                  label={t('opsOrders.connections.label')}
                  value={activeConnection?.id ?? ''}
                  placeholder={t('opsOrders.connections.placeholder')}
                  className="min-w-56"
                  options={visibleConnections.map((connection) => ({
                    value: connection.id,
                    label: connection.shopName.trim() !== '' ? connection.shopName : connection.id,
                  }))}
                  onValueChange={handleConnectionChange}
                />
                {ordersRead ? (
                  <>
                    <SelectField
                      id="ops-orders-status"
                      label={t('opsOrders.filters.status')}
                      value={status}
                      className="min-w-44"
                      options={[
                        { value: '', label: t('opsOrders.filters.allStatuses') },
                        ...STATUS_OPTIONS.map((option) => ({
                          value: option,
                          label: statusLabel(option, t),
                        })),
                      ]}
                      onValueChange={handleStatusChange}
                    />
                    <div className="flex min-w-44 flex-col gap-1.5">
                      <Label htmlFor="ops-orders-since">{t('opsOrders.filters.sinceLabel')}</Label>
                      <Input
                        id="ops-orders-since"
                        type="date"
                        value={since}
                        onChange={(event) => handleSinceChange(event.target.value)}
                      />
                    </div>
                    <div className="flex min-w-56 flex-1 flex-col gap-1.5">
                      <Label htmlFor="ops-orders-search">
                        {t('opsOrders.filters.searchLabel')}
                      </Label>
                      <Input
                        id="ops-orders-search"
                        type="search"
                        value={search}
                        placeholder={t('opsOrders.filters.searchPlaceholder')}
                        autoComplete="off"
                        onChange={(event) => setSearch(event.target.value)}
                      />
                      <p className="text-xs text-muted-foreground">
                        {t('opsOrders.filters.searchScopeNote')}
                      </p>
                    </div>
                  </>
                ) : null}
              </div>

              {activeConnection === undefined ? (
                visibleConnections.length === 0 ? (
                  <EmptyState
                    title={t('opsOrders.connections.noConnectionsForPlatform')}
                    action={
                      <a
                        href="#/ops/stores"
                        className={buttonVariants({ variant: 'outline', size: 'sm' })}
                      >
                        {t('opsOrders.connections.goStores')}
                      </a>
                    }
                  />
                ) : invalidConnectionId ? (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <AlertTitle>{t('opsOrders.connections.invalidTitle')}</AlertTitle>
                    <AlertDescription>
                      {t('opsOrders.connections.invalidDescription', {
                        connectionId: selectedConnectionId,
                      })}
                    </AlertDescription>
                  </Alert>
                ) : null
              ) : !ordersRead ? (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>{t('opsOrders.capability.title')}</AlertTitle>
                  <AlertDescription>{t('opsOrders.capability.description')}</AlertDescription>
                </Alert>
              ) : (
                <>
                  {!ordersDetail ? (
                    <Alert>
                      <CircleAlert />
                      <AlertTitle>{t('opsOrders.capability.detailTitle')}</AlertTitle>
                      <AlertDescription>
                        {t('opsOrders.capability.detailDescription')}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {ordersQuery.isLoading ? (
                    <LoadingState label={t('opsOrders.loading')} rows={4} />
                  ) : null}
                  {!ordersQuery.isLoading && ordersError !== undefined ? (
                    <Alert variant="destructive">
                      <CircleAlert />
                      <AlertTitle>{t('opsOrders.loadErrorTitle')}</AlertTitle>
                      <AlertDescription>
                        <p>{ordersError}</p>
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-3"
                          onClick={() => {
                            void ordersQuery.refetch();
                          }}
                        >
                          {t('opsOrders.retry')}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {!ordersQuery.isLoading && ordersError === undefined && orders.length === 0 ? (
                    <EmptyState
                      title={t('opsOrders.empty')}
                      description={t('opsOrders.emptyDescription')}
                    />
                  ) : null}
                  {!ordersQuery.isLoading && ordersError === undefined && orders.length > 0 ? (
                    <Card>
                      <CardContent className="px-0">
                        <Table aria-label={t('opsOrders.table.caption')}>
                          <TableHeader>
                            <TableRow>
                              <TableHead>{t('opsOrders.table.externalOrderId')}</TableHead>
                              <TableHead>{t('opsOrders.table.status')}</TableHead>
                              <TableHead>{t('opsOrders.table.total')}</TableHead>
                              <TableHead>{t('opsOrders.table.buyer')}</TableHead>
                              <TableHead>{t('opsOrders.table.placedAt')}</TableHead>
                              <TableHead>{t('opsOrders.table.actions')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {orders.map((order) => (
                              <TableRow key={order.externalOrderId}>
                                <TableCell>{order.externalOrderId}</TableCell>
                                <TableCell>
                                  <Badge variant="secondary">{statusLabel(order.status, t)}</Badge>
                                </TableCell>
                                <TableCell>
                                  {formatMinor(order.totalMinor, order.currency)}
                                </TableCell>
                                <TableCell>{order.buyerName}</TableCell>
                                <TableCell>{order.placedAt}</TableCell>
                                <TableCell>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    aria-label={t('opsOrders.table.viewAria', {
                                      orderId: order.externalOrderId,
                                    })}
                                    disabled={!ordersDetail}
                                    title={
                                      ordersDetail
                                        ? undefined
                                        : t('opsOrders.capability.detailTitle')
                                    }
                                    onClick={() => handleSelectOrder(order.externalOrderId)}
                                  >
                                    {t('opsOrders.table.view')}
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  ) : null}
                  {listEnabled ? (
                    <div className="rounded-lg border border-border p-3">
                      <OpsPagination
                        page={pager.page}
                        pageSize={pager.pageSize}
                        hasPrevious={pager.canGoPrevious}
                        hasNext={nextCursor !== ''}
                        onPrevious={handlePreviousPage}
                        onNext={handleNextPage}
                        onPageSizeChange={handlePageSizeChange}
                      />
                    </div>
                  ) : null}

                  {activeConnection !== undefined &&
                  ordersDetail &&
                  detailOrderId !== undefined &&
                  currentLinkKey !== undefined ? (
                    <OrderDetail
                      key={connectionId + ':' + detailOrderId}
                      connectionId={connectionId}
                      externalOrderId={detailOrderId}
                      enabled={ordersRead && ordersDetail}
                      localLink={localLinks[currentLinkKey]}
                      onSupplierLinkSaved={(savedLink) => {
                        setLocalLinks((previous) => ({
                          ...previous,
                          [currentLinkKey]: savedLink,
                        }));
                      }}
                      onClose={handleCloseDetail}
                    />
                  ) : null}
                </>
              )}
            </>
          )}
        </>
      )}
    </PageShell>
  );
}
