import type {
  OpsConnection,
  OpsFulfillmentResult,
  OpsQuote,
  OpsQuoteRequestInput,
  OpsQuoteResult,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { Textarea } from '@openscout/ui/components/textarea';
import { CircleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsLogisticsService, OpsOrdersService } from '../../../lib/bindings';
import { isBindingError } from '../../../lib/errors';
import { fetchAllConnections } from '../shared/connections';
import { formatMinor } from '../shared/format';

type Translator = ReturnType<typeof useT>;

interface ErrorDisplay {
  code?: string;
  message: string;
  retryable: boolean;
}

interface LogisticsHashContext {
  connectionId: string;
  externalOrderId: string;
}

type QuoteJsonField = 'originJson' | 'destinationJson' | 'dimensionsJson' | 'requirementsJson';
type QuoteErrorField = 'weightGrams' | QuoteJsonField;

interface FulfillmentErrors {
  carrier?: string;
  trackingNumber?: string;
}

function errorDetails(error: unknown, fallback: string): ErrorDisplay {
  let code: string | undefined;
  let rawMessage: string | undefined;
  let retryable = false;

  if (isBindingError(error)) {
    code = error.code;
    retryable = error.retryable;
    rawMessage = error.message;
  } else if (typeof error === 'object' && error !== null) {
    const record = error as {
      code?: unknown;
      message?: unknown;
      retryable?: unknown;
    };
    if (typeof record.code === 'string' && record.code.trim() !== '') {
      code = record.code.trim();
    }
    if (typeof record.retryable === 'boolean') {
      retryable = record.retryable;
    }
    if (error instanceof Error) {
      rawMessage = error.message;
    } else if (typeof record.message === 'string') {
      rawMessage = record.message;
    }
  } else if (typeof error === 'string') {
    rawMessage = error;
  }

  const redacted = rawMessage === undefined ? undefined : redactFailureReason(rawMessage);
  return {
    ...(code === undefined ? {} : { code }),
    message: redacted !== undefined && redacted.trim() !== '' ? redacted : fallback,
    retryable,
  };
}

function redactedText(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (trimmed === '') {
    return '';
  }
  return redactFailureReason(trimmed) ?? '';
}

/** Parse connectionId and externalOrderId from the hash route query string. */
export function readLogisticsContextFromHash(hash: string): LogisticsHashContext {
  const queryStart = hash.indexOf('?');
  if (queryStart < 0) {
    return { connectionId: '', externalOrderId: '' };
  }
  const params = new URLSearchParams(hash.slice(queryStart + 1));
  return {
    connectionId: (params.get('connectionId') ?? '').trim(),
    externalOrderId: (params.get('externalOrderId') ?? '').trim(),
  };
}

function currentHashContext(): LogisticsHashContext {
  if (typeof window === 'undefined') {
    return { connectionId: '', externalOrderId: '' };
  }
  return readLogisticsContextFromHash(window.location.hash);
}

/** A quote is expired when status is expired, validUntil is empty/invalid, or validUntil <= now. */
export function isQuoteExpired(
  quote: Pick<OpsQuote, 'validUntil' | 'status'>,
  now: number = Date.now(),
): boolean {
  if ((quote.status ?? '').trim().toLowerCase() === 'expired') {
    return true;
  }
  const raw = (quote.validUntil ?? '').trim();
  if (raw === '') {
    return true;
  }
  const timestamp = Date.parse(raw);
  return Number.isNaN(timestamp) || timestamp <= now;
}

export function isFailedQuote(quote: Pick<OpsQuote, 'status'>): boolean {
  return (quote.status ?? '').trim().toLowerCase() === 'failed';
}

/** Successful quotes ascending by totalMinor, failed quotes last. */
export function sortQuotes(quotes: readonly OpsQuote[]): OpsQuote[] {
  return [...quotes].sort((left, right) => {
    const leftFailed = isFailedQuote(left);
    const rightFailed = isFailedQuote(right);
    if (leftFailed !== rightFailed) {
      return leftFailed ? 1 : -1;
    }
    if (leftFailed) {
      return 0;
    }
    const leftTotal = Number.isFinite(left.totalMinor) ? left.totalMinor : Number.MAX_SAFE_INTEGER;
    const rightTotal = Number.isFinite(right.totalMinor)
      ? right.totalMinor
      : Number.MAX_SAFE_INTEGER;
    return leftTotal - rightTotal;
  });
}

export function formatBreakdownJson(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') {
    return '—';
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

function formatEta(quote: OpsQuote): string {
  const min = quote.etaMinDays;
  const max = quote.etaMaxDays;
  if (min === null || min === undefined) {
    if (max === null || max === undefined) {
      return '—';
    }
    return String(max);
  }
  if (max === null || max === undefined) {
    return String(min);
  }
  return `${min}-${max}`;
}

function connectionLabel(connection: OpsConnection): string {
  const shopName = connection.shopName?.trim() ?? '';
  if (shopName !== '') {
    return shopName;
  }
  const shopExternalId = connection.shopExternalId?.trim() ?? '';
  if (shopExternalId !== '') {
    return shopExternalId;
  }
  return connection.id;
}

function formatQuoteTotal(quote: OpsQuote, failed: boolean): string | null {
  if (failed) {
    return null;
  }
  if (typeof quote.totalMinor !== 'number' || !Number.isFinite(quote.totalMinor)) {
    return null;
  }
  return formatMinor(quote.totalMinor, quote.currency);
}

function quoteStatusLabel(quote: OpsQuote, t: Translator): string {
  const status = (quote.status ?? '').trim();
  if (status === '') {
    return t('opsLogistics.quotes.notAvailable');
  }
  const normalized = status.toLowerCase();
  const key = 'opsLogistics.quotes.status.' + normalized;
  const translated = t(key);
  if (translated !== key) {
    return translated;
  }
  if (normalized === 'failed') {
    return t('opsLogistics.quotes.failed');
  }
  return status;
}

export function LogisticsPage() {
  const t = useT();
  const [hashContext, setHashContext] = useState<LogisticsHashContext>(() => currentHashContext());
  const [selectedConnectionId, setSelectedConnectionId] = useState(
    () => currentHashContext().connectionId,
  );

  useEffect(() => {
    const handleHashChange = () => {
      const next = readLogisticsContextFromHash(window.location.hash);
      setHashContext(next);
      setSelectedConnectionId(next.connectionId);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const connectionsQuery = useBindingQuery(['ops', 'logistics', 'connections'], () =>
    fetchAllConnections(),
  );
  const connections = connectionsQuery.data ?? [];
  const activeConnectionId = selectedConnectionId;
  const externalOrderId = hashContext.externalOrderId;
  const activeConnection = connections.find((connection) => connection.id === activeConnectionId);
  const fulfillmentWrite = activeConnection?.capabilities?.fulfillmentWrite === true;
  const ordersRead = activeConnection?.capabilities?.ordersRead === true;
  const ordersDetail = activeConnection?.capabilities?.ordersDetail === true;
  const contextKey = activeConnectionId + '\u0000' + externalOrderId;
  const hasFulfillmentContext = activeConnectionId !== '' && externalOrderId !== '';

  const [weightGrams, setWeightGrams] = useState('');
  const [originJson, setOriginJson] = useState('');
  const [destinationJson, setDestinationJson] = useState('');
  const [dimensionsJson, setDimensionsJson] = useState('');
  const [requirementsJson, setRequirementsJson] = useState('');
  const [quoteErrors, setQuoteErrors] = useState<Partial<Record<QuoteErrorField, string>>>({});
  const [quoteSubmitting, setQuoteSubmitting] = useState(false);
  const [quoteError, setQuoteError] = useState<ErrorDisplay | null>(null);
  const [quoteResult, setQuoteResult] = useState<OpsQuoteResult | null>(null);
  const [selectedQuoteId, setSelectedQuoteId] = useState('');

  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [fulfillmentErrors, setFulfillmentErrors] = useState<FulfillmentErrors>({});
  const [pushSubmitting, setPushSubmitting] = useState(false);
  const [pushError, setPushError] = useState<ErrorDisplay | null>(null);
  const [pushResult, setPushResult] = useState<OpsFulfillmentResult | null>(null);

  const contextKeyRef = useRef(contextKey);
  const quoteSeqRef = useRef(0);
  const pushSeqRef = useRef(0);
  const contextInitializedRef = useRef(false);

  useEffect(() => {
    contextKeyRef.current = contextKey;
    quoteSeqRef.current += 1;
    pushSeqRef.current += 1;
    if (!contextInitializedRef.current) {
      contextInitializedRef.current = true;
      return;
    }
    setWeightGrams('');
    setOriginJson('');
    setDestinationJson('');
    setDimensionsJson('');
    setRequirementsJson('');
    setQuoteErrors({});
    setQuoteSubmitting(false);
    setQuoteError(null);
    setQuoteResult(null);
    setSelectedQuoteId('');
    setCarrier('');
    setTrackingNumber('');
    setFulfillmentErrors({});
    setPushSubmitting(false);
    setPushError(null);
    setPushResult(null);
  }, [contextKey]);

  const canPush = hasFulfillmentContext && fulfillmentWrite;
  const orderSummaryEnabled =
    hasFulfillmentContext && activeConnection !== undefined && ordersRead && ordersDetail;
  const orderSummaryQuery = useBindingQuery(
    ['ops', 'logistics', 'order-summary', activeConnectionId, externalOrderId],
    () =>
      OpsOrdersService.GetOrder({
        connectionId: activeConnectionId,
        externalOrderId,
      }),
    { enabled: orderSummaryEnabled, gcTime: 0, staleTime: 0 },
  );
  const orderSummary = orderSummaryQuery.data;

  const quotes = useMemo(() => sortQuotes(quoteResult?.quotes ?? []), [quoteResult]);
  const selectedQuote = quotes.find((quote) => quote.id === selectedQuoteId) ?? null;
  const selectedExpired =
    selectedQuote !== null && !isFailedQuote(selectedQuote) && isQuoteExpired(selectedQuote);

  const handleConnectionChange = (nextConnectionId: string) => {
    setSelectedConnectionId(nextConnectionId);
    setHashContext({ connectionId: nextConnectionId, externalOrderId: '' });
    if (typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams();
    if (nextConnectionId !== '') {
      params.set('connectionId', nextConnectionId);
    }
    const query = params.toString();
    window.history.replaceState(null, '', '#/ops/logistics' + (query === '' ? '' : '?' + query));
  };

  const handleQuoteSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextErrors: Partial<Record<QuoteErrorField, string>> = {};
    const trimmedWeight = weightGrams.trim();
    if (!/^\d+$/.test(trimmedWeight) || Number(trimmedWeight) <= 0) {
      nextErrors.weightGrams = t('opsLogistics.quoteRequest.weightInvalid');
    }

    const jsonFields: Array<[QuoteJsonField, string]> = [
      ['originJson', originJson],
      ['destinationJson', destinationJson],
      ['dimensionsJson', dimensionsJson],
      ['requirementsJson', requirementsJson],
    ];
    const parsedJson: Partial<Record<QuoteJsonField, string>> = {};
    for (const [field, value] of jsonFields) {
      const trimmed = value.trim();
      if (trimmed === '') {
        continue;
      }
      try {
        JSON.parse(trimmed);
        parsedJson[field] = trimmed;
      } catch {
        nextErrors[field] = t('opsLogistics.quoteRequest.jsonInvalid');
      }
    }

    setQuoteErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const payload: OpsQuoteRequestInput = { weightGrams: Number(trimmedWeight) };
    if (activeConnectionId !== '') {
      payload.connectionId = activeConnectionId;
    }
    if (externalOrderId !== '') {
      payload.externalOrderId = externalOrderId;
    }
    for (const [field] of jsonFields) {
      const value = parsedJson[field];
      if (value !== undefined) {
        payload[field] = value;
      }
    }

    const requestContextKey = contextKey;
    const requestSeq = quoteSeqRef.current + 1;
    quoteSeqRef.current = requestSeq;
    setQuoteSubmitting(true);
    setQuoteError(null);
    setQuoteResult(null);
    setSelectedQuoteId('');
    setPushResult(null);
    setPushError(null);
    try {
      const result = await OpsLogisticsService.CreateQuoteRequest(payload);
      if (contextKeyRef.current !== requestContextKey || quoteSeqRef.current !== requestSeq) {
        return;
      }
      setQuoteResult(result);
    } catch (error) {
      if (contextKeyRef.current !== requestContextKey || quoteSeqRef.current !== requestSeq) {
        return;
      }
      setQuoteError(errorDetails(error, t('opsLogistics.quoteRequest.errorFallback')));
    } finally {
      if (contextKeyRef.current === requestContextKey && quoteSeqRef.current === requestSeq) {
        setQuoteSubmitting(false);
      }
    }
  };

  const handleSelectQuote = (quote: OpsQuote) => {
    if (isFailedQuote(quote) || isQuoteExpired(quote)) {
      return;
    }
    setSelectedQuoteId(quote.id);
    const carrierName = (quote.carrierName ?? '').trim();
    if (carrierName !== '') {
      setCarrier(carrierName);
      setFulfillmentErrors((previous) => {
        const next = { ...previous };
        delete next.carrier;
        return next;
      });
    }
    setPushResult(null);
    setPushError(null);
  };

  const handlePushFulfillment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canPush || !fulfillmentWrite) {
      return;
    }
    if (
      selectedQuote !== null &&
      !isFailedQuote(selectedQuote) &&
      isQuoteExpired(selectedQuote, Date.now())
    ) {
      setPushError({ message: t('opsLogistics.fulfillment.quoteExpired'), retryable: false });
      return;
    }

    const trimmedCarrier = carrier.trim();
    const trimmedTracking = trackingNumber.trim();
    const nextErrors: FulfillmentErrors = {};
    if (trimmedCarrier === '') {
      nextErrors.carrier = t('opsLogistics.fulfillment.carrierRequired');
    }
    if (trimmedTracking === '') {
      nextErrors.trackingNumber = t('opsLogistics.fulfillment.trackingRequired');
    }
    setFulfillmentErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const requestContextKey = contextKey;
    const requestSeq = pushSeqRef.current + 1;
    pushSeqRef.current = requestSeq;
    setPushSubmitting(true);
    setPushError(null);
    setPushResult(null);
    try {
      const result = await OpsLogisticsService.PushFulfillment({
        connectionId: activeConnectionId,
        externalOrderId,
        carrier: trimmedCarrier,
        trackingNumber: trimmedTracking,
      });
      if (contextKeyRef.current !== requestContextKey || pushSeqRef.current !== requestSeq) {
        return;
      }
      setPushResult(result);
    } catch (error) {
      if (contextKeyRef.current !== requestContextKey || pushSeqRef.current !== requestSeq) {
        return;
      }
      setPushError(errorDetails(error, t('opsLogistics.fulfillment.errorFallback')));
    } finally {
      if (contextKeyRef.current === requestContextKey && pushSeqRef.current === requestSeq) {
        setPushSubmitting(false);
      }
    }
  };

  const connectionsError = connectionsQuery.isError
    ? errorDetails(connectionsQuery.error, t('opsLogistics.connections.errorFallback'))
    : null;

  const missingContextMessage =
    activeConnectionId === ''
      ? externalOrderId !== ''
        ? t('opsLogistics.fulfillment.missingConnection')
        : t('opsLogistics.fulfillment.missingContext')
      : externalOrderId === ''
        ? t('opsLogistics.fulfillment.missingOrder')
        : '';

  const selectedQuotePrice =
    selectedQuote === null ? '' : (formatQuoteTotal(selectedQuote, false) ?? '');

  const quoteRequest = quoteResult?.request;
  const orderSummaryError = orderSummaryQuery.error
    ? errorDetails(orderSummaryQuery.error, t('opsLogistics.orderSummary.errorFallback'))
    : null;
  const orderSummaryItems = orderSummary?.items ?? [];
  const orderSummaryAddress = orderSummary?.shippingAddress;

  return (
    <PageShell>
      <PageHeader title={t('opsLogistics.title')} description={t('opsLogistics.description')} />
      <p className="text-sm text-muted-foreground">{t('opsLogistics.liveNote')}</p>

      <section aria-labelledby="ops-logistics-order-heading" className="flex flex-col gap-3">
        <h2 id="ops-logistics-order-heading" className="text-lg font-semibold">
          {t('opsLogistics.order.title')}
        </h2>
        <Alert>
          <AlertDescription>
            <p>
              {externalOrderId !== ''
                ? t('opsLogistics.order.current', { externalOrderId })
                : t('opsLogistics.order.none')}
            </p>
            <p>
              {activeConnectionId !== ''
                ? t('opsLogistics.order.connection', { connectionId: activeConnectionId })
                : t('opsLogistics.order.connectionNone')}
            </p>
          </AlertDescription>
        </Alert>
        {hasFulfillmentContext ? (
          <Card>
            <CardHeader>
              <CardTitle>{t('opsLogistics.orderSummary.title')}</CardTitle>
              <CardDescription>{t('opsLogistics.orderSummary.description')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {activeConnection === undefined ? (
                connectionsQuery.isLoading || connectionsQuery.data === undefined ? (
                  <LoadingState label={t('opsLogistics.orderSummary.loading')} rows={2} />
                ) : (
                  <Alert>
                    <CircleAlert />
                    <AlertTitle>{t('opsLogistics.orderSummary.unavailableTitle')}</AlertTitle>
                    <AlertDescription>
                      {t('opsLogistics.orderSummary.unavailableDescription')}
                    </AlertDescription>
                  </Alert>
                )
              ) : !ordersRead || !ordersDetail ? (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>{t('opsLogistics.orderSummary.unavailableTitle')}</AlertTitle>
                  <AlertDescription>
                    {t('opsLogistics.orderSummary.unavailableDescription')}
                  </AlertDescription>
                </Alert>
              ) : orderSummaryQuery.isLoading && orderSummary === undefined ? (
                <LoadingState label={t('opsLogistics.orderSummary.loading')} rows={2} />
              ) : orderSummaryError !== null ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsLogistics.orderSummary.errorTitle')}</AlertTitle>
                  <AlertDescription>
                    <p>{orderSummaryError.message}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={orderSummaryQuery.isFetching}
                      onClick={() => void orderSummaryQuery.refetch()}
                    >
                      {t('opsLogistics.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : orderSummary === undefined ? null : (
                <div className="flex flex-col gap-4">
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {t('opsLogistics.orderSummary.externalOrderId')}
                      </dt>
                      <dd className="text-sm font-medium">{orderSummary.externalOrderId}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {t('opsOrders.detail.buyer')}
                      </dt>
                      <dd className="text-sm">
                        {orderSummary.buyerName || t('opsLogistics.quotes.notAvailable')}
                      </dd>
                    </div>
                  </dl>
                  <section
                    aria-labelledby="ops-logistics-order-items-heading"
                    className="flex flex-col gap-2"
                  >
                    <h3 id="ops-logistics-order-items-heading" className="text-sm font-medium">
                      {t('opsLogistics.orderSummary.itemsTitle')}
                    </h3>
                    {orderSummaryItems.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {t('opsLogistics.orderSummary.itemsEmpty')}
                      </p>
                    ) : (
                      <ul className="flex flex-col gap-2">
                        {orderSummaryItems.map((item, index) => (
                          <li
                            key={item.externalLineId || String(index)}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                          >
                            <span className="font-medium">{item.title}</span>
                            <span className="text-muted-foreground">
                              {t('opsLogistics.orderSummary.itemQuantity', {
                                quantity: item.quantity,
                              })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section
                    aria-labelledby="ops-logistics-order-address-heading"
                    className="flex flex-col gap-2"
                  >
                    <h3 id="ops-logistics-order-address-heading" className="text-sm font-medium">
                      {t('opsLogistics.orderSummary.addressTitle')}
                    </h3>
                    {orderSummaryAddress === undefined || orderSummaryAddress === null ? (
                      <p className="text-sm text-muted-foreground">
                        {t('opsLogistics.orderSummary.addressEmpty')}
                      </p>
                    ) : (
                      <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-3">
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressName')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.name || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressLine1')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.line1 || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressLine2')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.line2 || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressCity')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.city || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressState')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.state || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressPostalCode')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.postalCode || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            {t('opsOrders.detail.addressCountry')}
                          </dt>
                          <dd className="text-sm">{orderSummaryAddress.country || '—'}</dd>
                        </div>
                      </dl>
                    )}
                  </section>
                </div>
              )}
            </CardContent>
          </Card>
        ) : null}
      </section>

      <section aria-labelledby="ops-logistics-connections-heading" className="flex flex-col gap-3">
        <h2 id="ops-logistics-connections-heading" className="text-lg font-semibold">
          {t('opsLogistics.connections.title')}
        </h2>
        {connectionsQuery.isLoading && connectionsQuery.data === undefined ? (
          <LoadingState label={t('opsLogistics.connections.loading')} rows={1} />
        ) : connectionsError !== null ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>
              {connectionsError.code ?? t('opsLogistics.connections.errorTitle')}
            </AlertTitle>
            <AlertDescription>
              <p>{connectionsError.message}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={connectionsQuery.isFetching}
                onClick={() => void connectionsQuery.refetch()}
              >
                {t('opsLogistics.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : connections.length === 0 ? (
          <EmptyState
            title={t('opsLogistics.connections.emptyTitle')}
            description={t('opsLogistics.connections.emptyDescription')}
            action={
              <a href="#/ops/stores" className="text-sm font-medium underline underline-offset-4">
                {t('opsLogistics.connections.goToStores')}
              </a>
            }
          />
        ) : (
          <SelectField
            id="ops-logistics-connection"
            label={t('opsLogistics.connections.label')}
            className="max-w-md"
            value={selectedConnectionId}
            placeholder={t('opsLogistics.connections.placeholder')}
            options={connections.map((connection) => ({
              value: connection.id,
              label: connectionLabel(connection),
            }))}
            onValueChange={handleConnectionChange}
          />
        )}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>{t('opsLogistics.quoteRequest.title')}</CardTitle>
          <CardDescription>{t('opsLogistics.quoteRequest.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => void handleQuoteSubmit(event)}
            noValidate
          >
            <div className="flex flex-col gap-1.5 max-w-xs">
              <Label htmlFor="ops-logistics-weight">
                {t('opsLogistics.quoteRequest.weightLabel')}
              </Label>
              <Input
                id="ops-logistics-weight"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder={t('opsLogistics.quoteRequest.weightPlaceholder')}
                value={weightGrams}
                onChange={(event) => setWeightGrams(event.target.value)}
                aria-invalid={quoteErrors.weightGrams === undefined ? undefined : true}
                aria-describedby={
                  quoteErrors.weightGrams === undefined ? undefined : 'ops-logistics-weight-error'
                }
              />
              {quoteErrors.weightGrams === undefined ? null : (
                <p
                  id="ops-logistics-weight-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {quoteErrors.weightGrams}
                </p>
              )}
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              {(
                [
                  [
                    'originJson',
                    'ops-logistics-origin-json',
                    'opsLogistics.quoteRequest.originLabel',
                    originJson,
                    setOriginJson,
                  ],
                  [
                    'destinationJson',
                    'ops-logistics-destination-json',
                    'opsLogistics.quoteRequest.destinationLabel',
                    destinationJson,
                    setDestinationJson,
                  ],
                  [
                    'dimensionsJson',
                    'ops-logistics-dimensions-json',
                    'opsLogistics.quoteRequest.dimensionsLabel',
                    dimensionsJson,
                    setDimensionsJson,
                  ],
                  [
                    'requirementsJson',
                    'ops-logistics-requirements-json',
                    'opsLogistics.quoteRequest.requirementsLabel',
                    requirementsJson,
                    setRequirementsJson,
                  ],
                ] as const
              ).map(([field, id, labelKey, value, setValue]) => (
                <div key={field} className="flex flex-col gap-1.5">
                  <Label htmlFor={id}>{t(labelKey)}</Label>
                  <Textarea
                    id={id}
                    rows={2}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    aria-invalid={quoteErrors[field] === undefined ? undefined : true}
                    aria-describedby={quoteErrors[field] === undefined ? undefined : `${id}-error`}
                  />
                  {quoteErrors[field] === undefined ? null : (
                    <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
                      {quoteErrors[field]}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div>
              <Button type="submit" disabled={quoteSubmitting}>
                {quoteSubmitting
                  ? t('opsLogistics.quoteRequest.submitting')
                  : t('opsLogistics.quoteRequest.submit')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('opsLogistics.quotes.title')}</CardTitle>
          <CardDescription>{t('opsLogistics.quotes.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {quoteSubmitting ? (
            <LoadingState label={t('opsLogistics.quoteRequest.submitting')} rows={2} />
          ) : quoteError !== null ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>
                {quoteError.code ?? t('opsLogistics.quoteRequest.errorFallback')}
              </AlertTitle>
              <AlertDescription>
                <p>{quoteError.message}</p>
              </AlertDescription>
            </Alert>
          ) : quoteResult === null ? (
            <p className="text-sm text-muted-foreground">{t('opsLogistics.quotes.notRequested')}</p>
          ) : (
            <>
              {quoteRequest ? (
                <dl
                  aria-label={t('opsLogistics.quotes.requestTitle')}
                  className="grid gap-3 sm:grid-cols-2"
                >
                  <div className="rounded-lg border border-border p-3">
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.quotes.requestedAt')}
                    </dt>
                    <dd className="text-sm font-medium">
                      {(quoteRequest.requestedAt ?? '').trim() !== ''
                        ? quoteRequest.requestedAt
                        : t('opsLogistics.quotes.notAvailable')}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.quotes.weightRequested')}
                    </dt>
                    <dd className="text-sm font-medium tabular-nums">{quoteRequest.weightGrams}</dd>
                  </div>
                </dl>
              ) : null}

              {quotes.length === 0 ? (
                <EmptyState
                  title={t('opsLogistics.quotes.emptyTitle')}
                  description={t('opsLogistics.quotes.emptyDescription')}
                />
              ) : (
                <ul aria-label={t('opsLogistics.quotes.title')} className="flex flex-col gap-3">
                  {quotes.map((quote) => {
                    const failed = isFailedQuote(quote);
                    const expired = !failed && isQuoteExpired(quote);
                    const statusIsExpired = (quote.status ?? '').trim().toLowerCase() === 'expired';
                    const isSelected = quote.id === selectedQuoteId;
                    const totalText = formatQuoteTotal(quote, failed);
                    const warningText = redactedText(quote.warning);
                    const etaText = formatEta(quote);
                    const validUntilText = (quote.validUntil ?? '').trim();
                    const statusText = quoteStatusLabel(quote, t);
                    const breakdownText = formatBreakdownJson(quote.breakdownJson);
                    return (
                      <li
                        key={quote.id}
                        data-testid={`quote-row-${quote.id}`}
                        className="flex flex-col gap-3 rounded-lg border border-border p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-semibold">
                                {quote.carrierName?.trim() !== ''
                                  ? quote.carrierName
                                  : t('opsLogistics.quotes.notProvided')}
                              </span>
                              <Badge variant={failed ? 'destructive' : 'outline'}>
                                {statusText}
                              </Badge>
                              {expired && !statusIsExpired ? (
                                <Badge variant="destructive">
                                  {t('opsLogistics.quotes.expired')}
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              <span>
                                {t('opsLogistics.quotes.provider')}：{quote.provider?.trim() || '—'}
                              </span>
                              <span>
                                {t('opsLogistics.quotes.service')}：
                                {quote.serviceCode?.trim() || '—'}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="text-base font-semibold tabular-nums">
                              {totalText ?? t('opsLogistics.quotes.notAvailable')}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant={isSelected ? 'default' : 'outline'}
                              disabled={failed || expired}
                              aria-pressed={isSelected}
                              onClick={() => handleSelectQuote(quote)}
                            >
                              {isSelected
                                ? t('opsLogistics.quotes.selected')
                                : t('opsLogistics.quotes.select')}
                            </Button>
                          </div>
                        </div>

                        <dl className="grid gap-2 text-sm sm:grid-cols-3">
                          <div>
                            <dt className="text-xs text-muted-foreground">
                              {t('opsLogistics.quotes.eta')}
                            </dt>
                            <dd>
                              {etaText === '—'
                                ? t('opsLogistics.quotes.notAvailable')
                                : `${etaText} ${t('opsLogistics.quotes.days')}`}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-xs text-muted-foreground">
                              {t('opsLogistics.quotes.validUntil')}
                            </dt>
                            <dd>
                              {validUntilText === ''
                                ? t('opsLogistics.quotes.notAvailable')
                                : validUntilText}
                            </dd>
                          </div>
                        </dl>

                        {expired ? (
                          <p className="text-xs text-destructive">
                            {t('opsLogistics.quotes.expiredHint')}
                          </p>
                        ) : null}

                        {warningText !== '' || failed ? (
                          <div className="flex flex-col gap-1 text-sm">
                            <span className="text-xs text-muted-foreground">
                              {t('opsLogistics.quotes.warning')}
                            </span>
                            <p className="text-destructive">
                              {warningText !== ''
                                ? warningText
                                : t('opsLogistics.quotes.failedReason')}
                            </p>
                          </div>
                        ) : null}

                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-muted-foreground">
                            {t('opsLogistics.quotes.breakdown')}
                          </span>
                          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                            {breakdownText}
                          </pre>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('opsLogistics.fulfillment.title')}</CardTitle>
          <CardDescription>{t('opsLogistics.fulfillment.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {t('opsLogistics.fulfillment.platformNote')}
          </p>

          {selectedQuote !== null ? (
            <p className="text-sm font-medium">
              {t('opsLogistics.fulfillment.selectedQuote', {
                carrier: selectedQuote.carrierName?.trim() || '—',
                service: selectedQuote.serviceCode?.trim() || '—',
                price: selectedQuotePrice,
              })}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('opsLogistics.fulfillment.noQuoteSelected')}
            </p>
          )}

          {!canPush ? (
            <Alert>
              <CircleAlert />
              <AlertTitle>
                {hasFulfillmentContext
                  ? t('opsLogistics.fulfillment.capabilityTitle')
                  : t('opsLogistics.fulfillment.missingContextTitle')}
              </AlertTitle>
              <AlertDescription>
                {hasFulfillmentContext
                  ? t('opsLogistics.fulfillment.capabilityDescription')
                  : missingContextMessage}
              </AlertDescription>
            </Alert>
          ) : null}

          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => void handlePushFulfillment(event)}
            noValidate
          >
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-logistics-carrier">
                  {t('opsLogistics.fulfillment.carrier')}
                </Label>
                <Input
                  id="ops-logistics-carrier"
                  placeholder={t('opsLogistics.fulfillment.carrierPlaceholder')}
                  value={carrier}
                  disabled={!canPush || pushSubmitting}
                  onChange={(event) => setCarrier(event.target.value)}
                  aria-invalid={fulfillmentErrors.carrier === undefined ? undefined : true}
                  aria-describedby={
                    fulfillmentErrors.carrier === undefined
                      ? undefined
                      : 'ops-logistics-carrier-error'
                  }
                />
                {fulfillmentErrors.carrier === undefined ? null : (
                  <p
                    id="ops-logistics-carrier-error"
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {fulfillmentErrors.carrier}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-logistics-tracking">
                  {t('opsLogistics.fulfillment.trackingNumber')}
                </Label>
                <Input
                  id="ops-logistics-tracking"
                  placeholder={t('opsLogistics.fulfillment.trackingPlaceholder')}
                  value={trackingNumber}
                  disabled={!canPush || pushSubmitting}
                  onChange={(event) => setTrackingNumber(event.target.value)}
                  aria-invalid={fulfillmentErrors.trackingNumber === undefined ? undefined : true}
                  aria-describedby={
                    fulfillmentErrors.trackingNumber === undefined
                      ? undefined
                      : 'ops-logistics-tracking-error'
                  }
                />
                {fulfillmentErrors.trackingNumber === undefined ? null : (
                  <p
                    id="ops-logistics-tracking-error"
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {fulfillmentErrors.trackingNumber}
                  </p>
                )}
              </div>
            </div>

            <div>
              <Button type="submit" disabled={!canPush || pushSubmitting || selectedExpired}>
                {pushSubmitting
                  ? t('opsLogistics.fulfillment.pushing')
                  : t('opsLogistics.fulfillment.push')}
              </Button>
            </div>
          </form>

          {pushError !== null ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{pushError.code ?? t('opsLogistics.fulfillment.errorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{pushError.message}</p>
                <p className="mt-2">{t('opsLogistics.fulfillment.retryHint')}</p>
              </AlertDescription>
            </Alert>
          ) : null}

          {pushResult !== null ? (
            <Alert>
              <AlertDescription>
                <p className="font-medium text-foreground">
                  {t('opsLogistics.fulfillment.successTitle')}
                </p>
                <p>{t('opsLogistics.fulfillment.successDescription')}</p>
                <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.fulfillment.synced')}
                    </dt>
                    <dd>{String(pushResult.synced)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.fulfillment.externalOrderId')}
                    </dt>
                    <dd>{pushResult.externalOrderId}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.fulfillment.carrierResult')}
                    </dt>
                    <dd>{pushResult.carrier}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.fulfillment.trackingResult')}
                    </dt>
                    <dd>{pushResult.trackingNumber}</dd>
                  </div>
                </dl>
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>
    </PageShell>
  );
}
