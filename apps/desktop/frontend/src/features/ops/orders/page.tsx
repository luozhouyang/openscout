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
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT, type TranslateFunction } from '../../../i18n';
import { OpsOrdersService, OpsSuppliersService } from '../../../lib/bindings';
import { formatMinor, minorToInputValue } from '../shared/format';

const STATUS_OPTIONS = [
  'pending',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

interface OrderItem {
  id: string;
  title: string;
  sku?: string | null;
  quantity: number;
  unitPriceMinor: number;
}

interface Order {
  id: string;
  externalOrderId: string;
  status: string;
  currency: string;
  subtotalMinor?: number;
  shippingMinor?: number;
  taxMinor?: number;
  totalMinor: number;
  buyerName: string;
  shippingAddressJson?: string;
  placedAt: string;
  items?: OrderItem[];
  supplierLink?: OrderSupplierLink | null;
}

interface Supplier {
  id: string;
  name: string;
}

interface OrderSupplierLink {
  orderId: string;
  supplierId: string;
  purchaseStatus: string;
  purchaseCostMinor?: number | null;
  currency?: string;
  note?: string;
  updatedAt?: string;
}

interface SaveSupplierLinkInput {
  orderId: string;
  supplierId: string;
  purchaseStatus: string;
  purchaseCostMinor?: number;
  currency?: string;
  note?: string;
}

/** Parse an order id from a `#/ops/orders/:id` hash route. */
export function readOrderIdFromHash(hash: string): string | undefined {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const path = withoutQuery.replace(/\/+$/, '');
  const match = /^\/ops\/orders\/([^/]+)$/.exec(path);
  if (match?.[1] === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Parses an optional decimal amount string into exact minor units. */
function parseAmountToMinor(value: string): number | undefined | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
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

function redactErrorMessage(caught: unknown, fallback: string): string {
  const raw =
    caught instanceof Error ? caught.message : typeof caught === 'string' ? caught : undefined;
  return redactFailureReason(raw) ?? fallback;
}

function statusLabel(status: string, t: TranslateFunction): string {
  if (status.trim() === '') {
    return t('opsOrders.detail.notProvided');
  }
  const key = `opsOrders.status.${status.trim().toLowerCase()}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickAddressString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return undefined;
}

type ShippingSummary = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'summary'; text: string };

/**
 * Builds a deliberately limited shipping summary. Raw street lines, phone
 * numbers, emails and the rest of the stored JSON are never rendered.
 */
function summarizeShippingAddress(raw: string | undefined): ShippingSummary {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') {
    return { kind: 'empty' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: 'invalid' };
  }
  if (!isRecord(parsed)) {
    return { kind: 'invalid' };
  }
  const source = isRecord(parsed.address)
    ? parsed.address
    : isRecord(parsed.shippingAddress)
      ? parsed.shippingAddress
      : parsed;
  const parts = [
    pickAddressString(source, ['city', 'town', 'locality']),
    pickAddressString(source, ['state', 'province', 'region']),
    pickAddressString(source, ['country', 'countryCode', 'country_code']),
  ].filter((part): part is string => part !== undefined);
  if (parts.length === 0) {
    return { kind: 'empty' };
  }
  return { kind: 'summary', text: parts.join(', ') };
}

interface SupplierLinkFormProps {
  order: Order;
  suppliers: readonly Supplier[];
  suppliersLoading: boolean;
  suppliersError: string | undefined;
  onRetrySuppliers: () => void;
  linked: OrderSupplierLink | undefined;
  onLinked: (link: OrderSupplierLink, supplierName: string) => void;
}

function SupplierLinkForm({
  order,
  suppliers,
  suppliersLoading,
  suppliersError,
  onRetrySuppliers,
  linked,
  onLinked,
}: SupplierLinkFormProps) {
  const t = useT();
  const linkedCostMinor =
    typeof linked?.purchaseCostMinor === 'number' && Number.isFinite(linked.purchaseCostMinor)
      ? Math.trunc(linked.purchaseCostMinor)
      : undefined;
  const [supplierId, setSupplierId] = useState(linked?.supplierId ?? '');
  const [purchaseStatus, setPurchaseStatus] = useState(linked?.purchaseStatus || 'pending');
  const [purchaseCost, setPurchaseCost] = useState(
    linkedCostMinor === undefined ? '' : minorToInputValue(linkedCostMinor),
  );
  const [clearCost, setClearCost] = useState(false);
  const [currency, setCurrency] = useState(linked?.currency || order.currency || '');
  const [note, setNote] = useState(linked?.note ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const linkedSupplier =
    linked === undefined
      ? undefined
      : suppliers.find((supplier) => supplier.id === linked.supplierId);
  const linkedSupplierLabel =
    linkedSupplier?.name ??
    (linked === undefined ? undefined : linked.supplierId || t('opsOrders.detail.notProvided'));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);
    if (supplierId.trim() === '') {
      setFormError(t('opsOrders.detail.linkSelectSupplier'));
      return;
    }
    let costMinor: number | undefined | null;
    if (clearCost) {
      costMinor = undefined;
    } else if (purchaseCost.trim() === '') {
      costMinor = linkedCostMinor;
    } else {
      costMinor = parseAmountToMinor(purchaseCost);
      if (costMinor === null) {
        setFormError(t('opsOrders.detail.purchaseCostInvalid'));
        return;
      }
      if (costMinor === undefined) {
        costMinor = linkedCostMinor;
      }
    }
    const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
    const input: SaveSupplierLinkInput = {
      orderId: order.id,
      supplierId,
      purchaseStatus: purchaseStatus.trim(),
      ...(costMinor === undefined ? {} : { purchaseCostMinor: costMinor }),
      ...(currency.trim() === '' ? {} : { currency: currency.trim() }),
      ...(note.trim() === '' ? {} : { note: note.trim() }),
    };
    setSubmitting(true);
    try {
      const saved = (await OpsSuppliersService.LinkOrderSupplier(input)) as OrderSupplierLink;
      onLinked(saved, selectedSupplier?.name ?? supplierId);
    } catch (caught) {
      setFormError(redactErrorMessage(caught, t('opsOrders.detail.linkErrorFallback')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-labelledby="ops-order-supplier-heading" className="flex flex-col gap-3">
      <h3 id="ops-order-supplier-heading" className="text-base font-medium">
        {t('opsOrders.detail.supplierSection')}
      </h3>

      {suppliersError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsOrders.detail.supplierUnavailable')}</AlertTitle>
          <AlertDescription>
            <p>{suppliersError}</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={onRetrySuppliers}>
              {t('opsOrders.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {linked === undefined ? (
        <p className="text-sm text-muted-foreground">{t('opsOrders.detail.noSupplierLink')}</p>
      ) : (
        <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">
              {t('opsOrders.detail.linkedSupplier')}
            </dt>
            <dd className="text-sm">{linkedSupplierLabel}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.linkedStatus')}</dt>
            <dd className="text-sm">
              {linked.purchaseStatus || t('opsOrders.detail.notProvided')}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.linkedCost')}</dt>
            <dd className="text-sm">
              {linked.purchaseCostMinor === undefined || linked.purchaseCostMinor === null
                ? t('opsOrders.detail.notProvided')
                : formatMinor(linked.purchaseCostMinor, linked.currency || order.currency)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              {t('opsOrders.detail.linkedCurrency')}
            </dt>
            <dd className="text-sm">{linked.currency || t('opsOrders.detail.notProvided')}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.linkedNote')}</dt>
            <dd className="text-sm">{linked.note || t('opsOrders.detail.notProvided')}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              {t('opsOrders.detail.linkedUpdatedAt')}
            </dt>
            <dd className="text-sm">{linked.updatedAt || t('opsOrders.detail.notProvided')}</dd>
          </div>
        </dl>
      )}

      {suppliersLoading ? (
        <LoadingState label={t('opsOrders.detail.suppliersLoading')} rows={1} />
      ) : (
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
          {suppliers.length === 0 && suppliersError === undefined ? (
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
              <Label htmlFor="ops-order-purchase-status">
                {t('opsOrders.detail.purchaseStatus')}
              </Label>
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
                  onClick={() => {
                    setPurchaseCost('');
                    setClearCost(true);
                  }}
                >
                  {t('opsOrders.detail.clearCost')}
                </Button>
              </div>
              {clearCost && linkedCostMinor !== undefined ? (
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
      )}
    </section>
  );
}

export function OrdersPage() {
  const t = useT();
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState<string | undefined>(() =>
    typeof window === 'undefined' ? undefined : readOrderIdFromHash(window.location.hash),
  );
  const [links, setLinks] = useState<Record<string, OrderSupplierLink>>({});

  useEffect(() => {
    const syncSelectedOrder = () => {
      const deepLinkedId = readOrderIdFromHash(window.location.hash);
      if (deepLinkedId !== undefined) {
        setSelectedOrderId(deepLinkedId);
        setLinkNotice(undefined);
      }
    };
    window.addEventListener('hashchange', syncSelectedOrder);
    return () => {
      window.removeEventListener('hashchange', syncSelectedOrder);
    };
  }, []);
  const [linkNotice, setLinkNotice] = useState<
    { orderId: string; supplierName: string } | undefined
  >(undefined);

  const trimmedQuery = query.trim();
  const ordersInput: { status?: string; query?: string; limit: number; offset: number } = {
    ...(status === '' ? {} : { status }),
    ...(trimmedQuery === '' ? {} : { query: trimmedQuery }),
    limit: 100,
    offset: 0,
  };
  const ordersQuery = useBindingQuery(['ops', 'orders', 'list', ordersInput], () =>
    OpsOrdersService.ListOrders(ordersInput),
  );
  const suppliersQuery = useBindingQuery(['ops', 'suppliers', 'list', { limit: 100 }], () =>
    OpsSuppliersService.ListSuppliers({ limit: 100 }),
  );

  const detailId = selectedOrderId;
  const detailQuery = useBindingQuery(
    ['ops', 'orders', 'detail', detailId ?? ''],
    () => OpsOrdersService.GetOrder({ id: detailId ?? '' }),
    { enabled: detailId !== undefined },
  );

  const orders = (ordersQuery.data?.orders ?? []) as unknown as Order[];
  const suppliers = (suppliersQuery.data?.suppliers ?? []) as unknown as Supplier[];
  const detailOrder =
    detailId === undefined ? undefined : (detailQuery.data as unknown as Order | undefined);

  useEffect(() => {
    if (detailOrder === undefined) {
      return;
    }
    const incoming = detailOrder.supplierLink;
    if (incoming === undefined || incoming === null) {
      return;
    }
    setLinks((current) => {
      const existing = current[detailOrder.id];
      if (existing === incoming) {
        return current;
      }
      if (existing !== undefined && existing.updatedAt && incoming.updatedAt) {
        const existingMs = Date.parse(existing.updatedAt);
        const incomingMs = Date.parse(incoming.updatedAt);
        if (!Number.isNaN(existingMs) && !Number.isNaN(incomingMs) && incomingMs < existingMs) {
          return current;
        }
      }
      return { ...current, [detailOrder.id]: incoming };
    });
  }, [detailOrder]);

  const ordersErrorMessage =
    ordersQuery.error === null || ordersQuery.error === undefined
      ? undefined
      : (redactFailureReason(ordersQuery.error.message) ?? t('opsOrders.loadErrorFallback'));
  const suppliersErrorMessage =
    suppliersQuery.error === null || suppliersQuery.error === undefined
      ? undefined
      : (redactFailureReason(suppliersQuery.error.message) ??
        t('opsOrders.detail.supplierUnavailable'));
  const detailErrorMessage =
    detailQuery.error === null || detailQuery.error === undefined
      ? undefined
      : (redactFailureReason(detailQuery.error.message) ?? t('opsOrders.detail.loadErrorFallback'));

  const selectOrder = (orderId: string): void => {
    setSelectedOrderId(orderId);
    setLinkNotice(undefined);
  };

  return (
    <PageShell>
      <PageHeader title={t('opsOrders.title')} description={t('opsOrders.description')} />

      <section aria-labelledby="ops-orders-list-heading" className="flex flex-col gap-3">
        <h2 id="ops-orders-list-heading" className="text-lg font-semibold">
          {t('opsOrders.table.caption')}
        </h2>

        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            id="ops-orders-status-filter"
            label={t('opsOrders.filters.status')}
            className="w-52"
            value={status}
            options={[
              { value: '', label: t('opsOrders.filters.allStatuses') },
              ...STATUS_OPTIONS.map((option) => ({
                value: option,
                label: t(`opsOrders.status.${option}`),
              })),
            ]}
            onValueChange={setStatus}
          />
          <div className="flex min-w-56 flex-1 flex-col gap-1.5 sm:max-w-sm">
            <Label htmlFor="ops-orders-search">{t('opsOrders.filters.searchLabel')}</Label>
            <Input
              id="ops-orders-search"
              type="search"
              value={query}
              placeholder={t('opsOrders.filters.searchPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>

        {ordersQuery.isLoading && ordersQuery.data === undefined ? (
          <LoadingState label={t('opsOrders.loading')} rows={4} />
        ) : (
          <>
            {ordersErrorMessage === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('opsOrders.loadErrorTitle')}</AlertTitle>
                <AlertDescription>
                  <p>{ordersErrorMessage}</p>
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
            )}

            {orders.length === 0 ? (
              ordersErrorMessage === undefined ? (
                <EmptyState
                  title={t('opsOrders.empty')}
                  description={t('opsOrders.emptyDescription')}
                />
              ) : null
            ) : (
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
                      {orders.map((order) => {
                        const selected = selectedOrderId === order.id;
                        return (
                          <TableRow
                            key={order.id}
                            data-state={selected ? 'selected' : undefined}
                            className="cursor-pointer"
                            onClick={() => selectOrder(order.id)}
                          >
                            <TableCell>{order.externalOrderId}</TableCell>
                            <TableCell>
                              <Badge variant="outline">{statusLabel(order.status, t)}</Badge>
                            </TableCell>
                            <TableCell>{formatMinor(order.totalMinor, order.currency)}</TableCell>
                            <TableCell>
                              {order.buyerName || t('opsOrders.detail.notProvided')}
                            </TableCell>
                            <TableCell>
                              {order.placedAt || t('opsOrders.detail.notProvided')}
                            </TableCell>
                            <TableCell>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                aria-label={t('opsOrders.table.viewAria', {
                                  orderId: order.externalOrderId,
                                })}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  selectOrder(order.id);
                                }}
                              >
                                {t('opsOrders.table.view')}
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>{t('opsOrders.detail.title')}</CardTitle>
          {selectedOrderId === undefined ? (
            <CardDescription>{t('opsOrders.detail.empty')}</CardDescription>
          ) : detailOrder === undefined ? null : (
            <CardDescription>{detailOrder.externalOrderId}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {selectedOrderId === undefined ? null : detailQuery.isLoading &&
            detailQuery.data === undefined ? (
            <LoadingState label={t('opsOrders.detail.loading')} rows={4} />
          ) : detailErrorMessage !== undefined ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsOrders.detail.loadErrorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{detailErrorMessage}</p>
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
          ) : detailOrder === undefined ? null : (
            <>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <a
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  href={`#/ops/logistics?orderId=${encodeURIComponent(detailOrder.id)}`}
                >
                  {t('opsOrders.detail.logisticsLink')}
                </a>
              </div>

              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t('opsOrders.detail.externalOrderId')}
                  </dt>
                  <dd className="text-sm">{detailOrder.externalOrderId}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.status')}</dt>
                  <dd className="text-sm">{statusLabel(detailOrder.status, t)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.buyer')}</dt>
                  <dd className="text-sm">
                    {detailOrder.buyerName || t('opsOrders.detail.notProvided')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t('opsOrders.detail.placedAt')}
                  </dt>
                  <dd className="text-sm">
                    {detailOrder.placedAt || t('opsOrders.detail.notProvided')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t('opsOrders.detail.subtotal')}
                  </dt>
                  <dd className="text-sm">
                    {formatMinor(detailOrder.subtotalMinor, detailOrder.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t('opsOrders.detail.shipping')}
                  </dt>
                  <dd className="text-sm">
                    {formatMinor(detailOrder.shippingMinor, detailOrder.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.tax')}</dt>
                  <dd className="text-sm">
                    {formatMinor(detailOrder.taxMinor, detailOrder.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('opsOrders.detail.total')}</dt>
                  <dd className="text-sm font-medium">
                    {formatMinor(detailOrder.totalMinor, detailOrder.currency)}
                  </dd>
                </div>
              </dl>

              <section aria-labelledby="ops-order-items-heading" className="flex flex-col gap-3">
                <h3 id="ops-order-items-heading" className="text-base font-medium">
                  {t('opsOrders.detail.itemsTitle')}
                </h3>
                {(detailOrder.items ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t('opsOrders.detail.itemsEmpty')}
                  </p>
                ) : (
                  <Table aria-label={t('opsOrders.detail.itemsTitle')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('opsOrders.detail.itemTitle')}</TableHead>
                        <TableHead>{t('opsOrders.detail.itemSku')}</TableHead>
                        <TableHead>{t('opsOrders.detail.itemQuantity')}</TableHead>
                        <TableHead>{t('opsOrders.detail.itemUnitPrice')}</TableHead>
                        <TableHead>{t('opsOrders.detail.itemLineTotal')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(detailOrder.items ?? []).map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>{item.title}</TableCell>
                          <TableCell>
                            {item.sku && item.sku.trim() !== ''
                              ? item.sku
                              : t('opsOrders.detail.skuUnknown')}
                          </TableCell>
                          <TableCell>{item.quantity}</TableCell>
                          <TableCell>
                            {formatMinor(item.unitPriceMinor, detailOrder.currency)}
                          </TableCell>
                          <TableCell>
                            {formatMinor(item.quantity * item.unitPriceMinor, detailOrder.currency)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </section>

              <section aria-labelledby="ops-order-shipping-heading" className="flex flex-col gap-2">
                <h3 id="ops-order-shipping-heading" className="text-base font-medium">
                  {t('opsOrders.detail.shippingTitle')}
                </h3>
                {(() => {
                  const summary = summarizeShippingAddress(detailOrder.shippingAddressJson);
                  if (summary.kind === 'summary') {
                    return <p className="text-sm">{summary.text}</p>;
                  }
                  return (
                    <p className="text-sm text-muted-foreground">
                      {summary.kind === 'invalid'
                        ? t('opsOrders.detail.shippingInvalid')
                        : t('opsOrders.detail.shippingHidden')}
                    </p>
                  );
                })()}
              </section>

              {linkNotice !== undefined && linkNotice.orderId === detailOrder.id ? (
                <Alert>
                  <CircleCheck />
                  <AlertTitle>{t('opsOrders.detail.linkSavedTitle')}</AlertTitle>
                  <AlertDescription>
                    {t('opsOrders.detail.linkSaved', {
                      orderId: detailOrder.externalOrderId,
                      supplier: linkNotice.supplierName,
                    })}
                  </AlertDescription>
                </Alert>
              ) : null}

              <SupplierLinkForm
                key={detailOrder.id}
                order={detailOrder}
                suppliers={suppliers}
                suppliersLoading={suppliersQuery.isLoading && suppliersQuery.data === undefined}
                suppliersError={suppliersErrorMessage}
                onRetrySuppliers={() => {
                  void suppliersQuery.refetch();
                }}
                linked={links[detailOrder.id] ?? detailOrder.supplierLink ?? undefined}
                onLinked={(link, supplierName) => {
                  setLinks((current) => ({ ...current, [detailOrder.id]: link }));
                  setLinkNotice({ orderId: detailOrder.id, supplierName });
                }}
              />
            </>
          )}
        </CardContent>
      </Card>
    </PageShell>
  );
}
