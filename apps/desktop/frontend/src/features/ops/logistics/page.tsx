import type {
  OpsCreateQuoteRequestInput,
  OpsLogisticsState,
  OpsQuote,
  OpsQuoteResult,
  OpsSaveShipmentInput,
  OpsSelectQuoteInput,
  OpsShipment,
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
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useT } from '../../../i18n';
import { OpsLogisticsService } from '../../../lib/bindings';
import { formatMinor } from '../shared/format';

type Translator = ReturnType<typeof useT>;

interface ActionError {
  code?: string;
  message: string;
}

type NoticeKind = 'quoteSelected' | 'shipmentSaved' | 'pushSuccess';

interface Notice {
  kind: NoticeKind;
  params?: Record<string, string>;
}

function toActionError(error: unknown, t: Translator, fallbackKey: string): ActionError {
  const fallback = t(fallbackKey);
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof error === 'object' && error !== null && 'message' in error
          ? (error as { message?: unknown }).message
          : undefined;
  const redacted = typeof raw === 'string' ? redactFailureReason(raw) : undefined;
  const message = redacted !== undefined && redacted !== '' ? redacted : fallback;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    message,
  };
}

/** Parse the orderId query parameter out of the hash route. */
export function readOrderIdFromHash(hash: string): string | undefined {
  const queryIndex = hash.indexOf('?');
  if (queryIndex === -1) {
    return undefined;
  }
  const params = new URLSearchParams(hash.slice(queryIndex + 1));
  const orderId = params.get('orderId')?.trim();
  return orderId === undefined || orderId === '' ? undefined : orderId;
}

export function formatMinorMoney(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string {
  return formatMinor(minor, currency);
}

function formatBreakdown(raw: string | undefined): string {
  const text = raw?.trim() ?? '';
  if (text === '') {
    return '—';
  }
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function formatEta(quote: OpsQuote, t: Translator): string {
  const min = quote.etaMinDays ?? null;
  const max = quote.etaMaxDays ?? null;
  if (min === null && max === null) {
    return t('opsLogistics.quotes.notProvided');
  }
  return `${min ?? '—'}-${max ?? '—'} ${t('opsLogistics.quotes.days')}`;
}

/** An expired quote cannot be selected and must trigger a fresh quote request. */
export function isQuoteExpired(quote: OpsQuote, nowMs: number): boolean {
  if (quote.status === 'expired') {
    return true;
  }
  const raw = (quote.validUntil ?? '').trim();
  if (raw === '') {
    return true;
  }
  const validUntilMs = Date.parse(raw);
  if (Number.isNaN(validUntilMs)) {
    return true;
  }
  return validUntilMs <= nowMs;
}

/**
 * Ops logistics page: reads orderId from the hash, requests shipping quotes,
 * compares snapshots, selects one quote, persists carrier/tracking details, and
 * pushes fulfillment to the platform without hiding failures or faking data.
 */
export function LogisticsPage() {
  const t = useT();
  const [orderId, setOrderId] = useState<string | undefined>(() =>
    typeof window === 'undefined' ? undefined : readOrderIdFromHash(window.location.hash),
  );

  const [weightGrams, setWeightGrams] = useState('');
  const [originJson, setOriginJson] = useState('');
  const [destinationJson, setDestinationJson] = useState('');
  const [dimensionsJson, setDimensionsJson] = useState('');
  const [requirementsJson, setRequirementsJson] = useState('');
  const [quoteFormError, setQuoteFormError] = useState<string | undefined>(undefined);
  const [creatingQuote, setCreatingQuote] = useState(false);

  const [quoteResult, setQuoteResult] = useState<OpsQuoteResult | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [selectingQuoteId, setSelectingQuoteId] = useState<string | undefined>(undefined);

  const [restoreLoading, setRestoreLoading] = useState(false);
  const [restoreError, setRestoreError] = useState<ActionError | undefined>(undefined);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const mutationVersionRef = useRef(0);

  const [shipment, setShipment] = useState<OpsShipment | undefined>(undefined);
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [savingShipment, setSavingShipment] = useState(false);
  const [pushingShipment, setPushingShipment] = useState(false);

  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [actionError, setActionError] = useState<ActionError | undefined>(undefined);

  useEffect(() => {
    const syncOrderId = () => {
      setOrderId(readOrderIdFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', syncOrderId);
    syncOrderId();
    return () => {
      window.removeEventListener('hashchange', syncOrderId);
    };
  }, []);

  useEffect(() => {
    mutationVersionRef.current = 0;
    setQuoteResult(undefined);
    setShipment(undefined);
    setCarrier('');
    setTrackingNumber('');
    setNotice(undefined);
    setActionError(undefined);
    setQuoteFormError(undefined);
    setRestoreError(undefined);
  }, [orderId]);

  useEffect(() => {
    if (orderId === undefined) {
      setRestoreLoading(false);
      setRestoreError(undefined);
      return;
    }
    let cancelled = false;
    const startMutationVersion = mutationVersionRef.current;
    setRestoreLoading(true);
    setRestoreError(undefined);
    void OpsLogisticsService.GetLogisticsState({ id: orderId })
      .then((state) => {
        if (cancelled || mutationVersionRef.current !== startMutationVersion) {
          return;
        }
        const restored = state as OpsLogisticsState | null | undefined;
        if (restored === null || restored === undefined) {
          return;
        }
        const restoredRequest = restored.request ?? undefined;
        const restoredQuotes = restored.quotes ?? undefined;
        if (
          restoredRequest !== undefined ||
          (restoredQuotes !== undefined && restoredQuotes.length > 0)
        ) {
          setQuoteResult((current) =>
            current === undefined
              ? { request: restored.request ?? null, quotes: restored.quotes ?? null }
              : current,
          );
        }
        if (restored.shipment !== undefined && restored.shipment !== null) {
          setShipment((current) => current ?? restored.shipment ?? undefined);
        }
      })
      .catch((caught: unknown) => {
        if (cancelled || mutationVersionRef.current !== startMutationVersion) {
          return;
        }
        setRestoreError(toActionError(caught, t, 'opsLogistics.error'));
      })
      .finally(() => {
        if (!cancelled) {
          setRestoreLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- translator identity is stable per locale
  }, [orderId, restoreAttempt]);

  useEffect(() => {
    if (shipment === undefined) {
      return;
    }
    setCarrier(shipment.carrier ?? '');
    setTrackingNumber(shipment.trackingNumber ?? '');
  }, [shipment?.id, shipment?.carrier, shipment?.trackingNumber]);

  const request = quoteResult?.request ?? undefined;
  const rawQuotes = quoteResult?.quotes ?? [];
  const quotes = [...rawQuotes].sort((left, right) => {
    const leftFailed = left.status === 'failed';
    const rightFailed = right.status === 'failed';
    if (leftFailed !== rightFailed) {
      return leftFailed ? 1 : -1;
    }
    if (!leftFailed) {
      const diff = (left.totalMinor ?? 0) - (right.totalMinor ?? 0);
      if (diff !== 0) {
        return diff;
      }
    }
    return left.id.localeCompare(right.id);
  });
  const nowMs = Date.now();

  if (orderId === undefined) {
    return (
      <PageShell>
        <PageHeader title={t('opsLogistics.title')} description={t('opsLogistics.description')} />
        <EmptyState
          title={t('opsLogistics.missingOrder.title')}
          description={t('opsLogistics.missingOrder.description')}
        />
      </PageShell>
    );
  }

  const markLocalMutation = (): void => {
    mutationVersionRef.current += 1;
    setRestoreLoading(false);
  };

  const handleCreateQuoteRequest = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setQuoteFormError(undefined);
    setActionError(undefined);
    setNotice(undefined);

    const trimmedWeight = weightGrams.trim();
    const parsedWeight = Number(trimmedWeight);
    if (
      trimmedWeight === '' ||
      !/^\d+$/.test(trimmedWeight) ||
      !Number.isSafeInteger(parsedWeight) ||
      parsedWeight <= 0
    ) {
      setQuoteFormError(t('opsLogistics.quoteRequest.weightInvalid'));
      return;
    }

    const input: OpsCreateQuoteRequestInput = {
      orderId,
      weightGrams: parsedWeight,
    };
    const trimmedOrigin = originJson.trim();
    if (trimmedOrigin !== '') {
      input.originJson = trimmedOrigin;
    }
    const trimmedDestination = destinationJson.trim();
    if (trimmedDestination !== '') {
      input.destinationJson = trimmedDestination;
    }
    const trimmedDimensions = dimensionsJson.trim();
    if (trimmedDimensions !== '') {
      input.dimensionsJson = trimmedDimensions;
    }
    const trimmedRequirements = requirementsJson.trim();
    if (trimmedRequirements !== '') {
      input.requirementsJson = trimmedRequirements;
    }

    markLocalMutation();
    setCreatingQuote(true);
    try {
      const result = await OpsLogisticsService.CreateQuoteRequest(input);
      setQuoteResult(result ?? undefined);
    } catch (caught) {
      setActionError(toActionError(caught, t, 'opsLogistics.error.quoteRequest'));
    } finally {
      setCreatingQuote(false);
    }
  };

  const handleRefreshQuotes = async (): Promise<void> => {
    const requestId = request?.id;
    if (requestId === undefined || requestId === '') {
      return;
    }
    markLocalMutation();
    setRefreshing(true);
    setActionError(undefined);
    setNotice(undefined);
    try {
      const result = await OpsLogisticsService.ListQuotes({ id: requestId });
      if (result) {
        setQuoteResult(result);
      }
    } catch (caught) {
      setActionError(toActionError(caught, t, 'opsLogistics.error.refreshQuotes'));
    } finally {
      setRefreshing(false);
    }
  };

  const handleSelectQuote = async (quote: OpsQuote): Promise<void> => {
    if (isQuoteExpired(quote, Date.now()) || quote.status === 'failed') {
      return;
    }
    markLocalMutation();
    setSelectingQuoteId(quote.id);
    setActionError(undefined);
    setNotice(undefined);
    const input: OpsSelectQuoteInput = { orderId, quoteId: quote.id };
    try {
      const selected = await OpsLogisticsService.SelectQuote(input);
      if (selected) {
        setShipment(selected);
        setCarrier(selected.carrier ?? '');
        setTrackingNumber(selected.trackingNumber ?? '');
        setNotice({ kind: 'quoteSelected' });
      }
    } catch (caught) {
      setActionError(toActionError(caught, t, 'opsLogistics.error.selectQuote'));
    } finally {
      setSelectingQuoteId(undefined);
    }
  };

  const handleSaveShipment = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setActionError(undefined);
    setNotice(undefined);
    const input: OpsSaveShipmentInput = {
      orderId,
      carrier: carrier.trim(),
      trackingNumber: trackingNumber.trim(),
    };
    const quoteId = shipment?.quoteId?.trim() ?? '';
    if (quoteId !== '') {
      input.quoteId = quoteId;
    }
    const status = shipment?.status?.trim() ?? '';
    if (status !== '') {
      input.status = status;
    }
    const shippedAt = shipment?.shippedAt?.trim() ?? '';
    if (shippedAt !== '') {
      input.shippedAt = shippedAt;
    }

    markLocalMutation();
    setSavingShipment(true);
    try {
      const saved = await OpsLogisticsService.SaveShipment(input);
      if (saved) {
        setShipment(saved);
        setCarrier(saved.carrier ?? input.carrier ?? '');
        setTrackingNumber(saved.trackingNumber ?? input.trackingNumber ?? '');
        setNotice({ kind: 'shipmentSaved' });
      }
    } catch (caught) {
      setActionError(toActionError(caught, t, 'opsLogistics.error.saveShipment'));
    } finally {
      setSavingShipment(false);
    }
  };

  const handlePushShipment = async (): Promise<void> => {
    if (shipment === undefined) {
      return;
    }
    markLocalMutation();
    setPushingShipment(true);
    setActionError(undefined);
    setNotice(undefined);
    try {
      const pushed = await OpsLogisticsService.PushShipment({ id: shipment.id });
      if (pushed) {
        setShipment(pushed);
        const syncStatus = pushed.externalSyncStatus?.trim() ?? '';
        setNotice({
          kind: 'pushSuccess',
          params: { status: syncStatus === '' ? t('opsLogistics.quotes.notProvided') : syncStatus },
        });
      }
    } catch (caught) {
      // Keep the local shipment record intact; the error is surfaced verbatim
      // (after redaction) so the user can retry without duplicate shipments.
      setActionError(toActionError(caught, t, 'opsLogistics.error.pushShipment'));
    } finally {
      setPushingShipment(false);
    }
  };

  return (
    <PageShell>
      <PageHeader title={t('opsLogistics.title')} description={t('opsLogistics.description')} />

      {notice === undefined ? null : (
        <Alert>
          <CircleCheck />
          <AlertTitle>{t(`opsLogistics.notice.${notice.kind}Title`)}</AlertTitle>
          <AlertDescription>
            {t(`opsLogistics.notice.${notice.kind}`, notice.params)}
          </AlertDescription>
        </Alert>
      )}

      {restoreLoading ? <LoadingState label={t('opsLogistics.loading')} rows={2} /> : null}

      {restoreError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{restoreError.code ?? t('opsLogistics.error')}</AlertTitle>
          <AlertDescription>
            <p>{restoreError.message}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => setRestoreAttempt((attempt) => attempt + 1)}
            >
              {t('opsLogistics.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{actionError.code ?? t('opsLogistics.error.actionTitle')}</AlertTitle>
          <AlertDescription>{actionError.message}</AlertDescription>
        </Alert>
      )}

      <section
        aria-labelledby="ops-logistics-quote-request-heading"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ops-logistics-quote-request-heading" className="text-lg font-semibold">
            {t('opsLogistics.quoteRequest.title')}
          </h2>
          <span className="text-xs text-muted-foreground">
            {t('opsLogistics.request.orderId')}: {orderId}
          </span>
        </div>
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('opsLogistics.quoteRequest.title')}</CardTitle>
            <CardDescription>{t('opsLogistics.quoteRequest.description')}</CardDescription>
          </CardHeader>
          <form onSubmit={(event) => void handleCreateQuoteRequest(event)}>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-logistics-weight">
                    {t('opsLogistics.quoteRequest.weightLabel')}
                  </Label>
                  <Input
                    id="ops-logistics-weight"
                    inputMode="numeric"
                    value={weightGrams}
                    placeholder={t('opsLogistics.quoteRequest.weightPlaceholder')}
                    aria-invalid={quoteFormError === undefined ? undefined : true}
                    onChange={(event) => setWeightGrams(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-logistics-origin">
                    {t('opsLogistics.quoteRequest.originLabel')}
                  </Label>
                  <Textarea
                    id="ops-logistics-origin"
                    value={originJson}
                    onChange={(event) => setOriginJson(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-logistics-destination">
                    {t('opsLogistics.quoteRequest.destinationLabel')}
                  </Label>
                  <Textarea
                    id="ops-logistics-destination"
                    value={destinationJson}
                    onChange={(event) => setDestinationJson(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-logistics-dimensions">
                    {t('opsLogistics.quoteRequest.dimensionsLabel')}
                  </Label>
                  <Textarea
                    id="ops-logistics-dimensions"
                    value={dimensionsJson}
                    onChange={(event) => setDimensionsJson(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="ops-logistics-requirements">
                    {t('opsLogistics.quoteRequest.requirementsLabel')}
                  </Label>
                  <Textarea
                    id="ops-logistics-requirements"
                    value={requirementsJson}
                    onChange={(event) => setRequirementsJson(event.target.value)}
                  />
                </div>
              </div>
              {quoteFormError === undefined ? null : (
                <p role="alert" className="text-sm text-destructive">
                  {quoteFormError}
                </p>
              )}
              <div className="flex justify-end">
                <Button type="submit" disabled={creatingQuote}>
                  {creatingQuote
                    ? t('opsLogistics.quoteRequest.submitting')
                    : t('opsLogistics.quoteRequest.submit')}
                </Button>
              </div>
            </CardContent>
          </form>
        </Card>
      </section>

      <section aria-labelledby="ops-logistics-request-heading" className="flex flex-col gap-3">
        <h2 id="ops-logistics-request-heading" className="text-lg font-semibold">
          {t('opsLogistics.request.title')}
        </h2>
        {request === undefined ? (
          <p className="text-sm text-muted-foreground">{t('opsLogistics.request.none')}</p>
        ) : (
          <Card size="sm">
            <CardContent>
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{t('opsLogistics.request.id')}</dt>
                  <dd className="break-words font-mono text-xs">{request.id}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.request.orderId')}
                  </dt>
                  <dd className="break-words font-mono text-xs">{request.orderId}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.request.status')}
                  </dt>
                  <dd className="text-sm">
                    {request.status || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.request.weight')}
                  </dt>
                  <dd className="text-sm">{request.weightGrams}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.request.requestedAt')}
                  </dt>
                  <dd className="break-words text-sm">
                    {request.requestedAt || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>
        )}
      </section>

      <section aria-labelledby="ops-logistics-quotes-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ops-logistics-quotes-heading" className="text-lg font-semibold">
            {t('opsLogistics.quotes.title')}
          </h2>
          <Button
            variant="outline"
            size="sm"
            disabled={request === undefined || refreshing}
            onClick={() => void handleRefreshQuotes()}
          >
            {refreshing ? t('opsLogistics.quotes.refreshing') : t('opsLogistics.quotes.refresh')}
          </Button>
        </div>

        {quoteResult === undefined ? (
          <EmptyState
            title={t('opsLogistics.quotes.notRequestedTitle')}
            description={t('opsLogistics.quotes.notRequestedDescription')}
          />
        ) : quotes.length === 0 ? (
          <EmptyState
            title={t('opsLogistics.quotes.emptyTitle')}
            description={t('opsLogistics.quotes.emptyDescription')}
          />
        ) : (
          <Table aria-label={t('opsLogistics.quotes.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('opsLogistics.quotes.provider')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.carrier')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.service')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.total')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.eta')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.breakdown')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.validUntil')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.status')}</TableHead>
                <TableHead>{t('opsLogistics.quotes.action')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {quotes.map((quote) => {
                const expired = isQuoteExpired(quote, nowMs);
                const failed = quote.status === 'failed';
                const selectDisabled = expired || failed || selectingQuoteId !== undefined;
                return (
                  <TableRow
                    key={quote.id}
                    data-quote-id={quote.id}
                    data-expired={expired ? 'true' : undefined}
                  >
                    <TableCell className="font-medium">{quote.provider}</TableCell>
                    <TableCell>{quote.carrierName}</TableCell>
                    <TableCell className="font-mono text-xs">{quote.serviceCode}</TableCell>
                    <TableCell className="tabular-nums">
                      {failed ? (
                        <span className="text-xs text-destructive">
                          {quote.warning?.trim() || t('opsLogistics.quotes.failedReason')}
                        </span>
                      ) : (
                        formatMinorMoney(quote.totalMinor, quote.currency)
                      )}
                    </TableCell>
                    <TableCell>{formatEta(quote, t)}</TableCell>
                    <TableCell>
                      <pre className="max-w-xs overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs">
                        {formatBreakdown(quote.breakdownJson)}
                      </pre>
                    </TableCell>
                    <TableCell className="text-xs">
                      {quote.validUntil || t('opsLogistics.quotes.notProvided')}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant={expired || failed ? 'destructive' : 'outline'}>
                          {quote.status || t('opsLogistics.quotes.notProvided')}
                        </Badge>
                        {expired ? (
                          <Badge variant="destructive">{t('opsLogistics.quotes.expired')}</Badge>
                        ) : null}
                        {failed && !expired ? (
                          <Badge variant="destructive">{t('opsLogistics.quotes.failed')}</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        disabled={selectDisabled}
                        aria-label={t('opsLogistics.quotes.selectNamed', {
                          carrier:
                            quote.carrierName?.trim() || t('opsLogistics.quotes.notProvided'),
                          service:
                            quote.serviceCode?.trim() || t('opsLogistics.quotes.notProvided'),
                        })}
                        onClick={() => void handleSelectQuote(quote)}
                      >
                        {selectingQuoteId === quote.id
                          ? t('opsLogistics.quotes.selecting')
                          : t('opsLogistics.quotes.select')}
                      </Button>
                      {expired ? (
                        <p className="mt-1 max-w-48 text-xs text-destructive">
                          {t('opsLogistics.quotes.expiredHint')}
                        </p>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section aria-labelledby="ops-logistics-shipment-heading" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="ops-logistics-shipment-heading" className="text-lg font-semibold">
            {t('opsLogistics.shipment.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('opsLogistics.shipment.description')}</p>
        </div>
        <Card size="sm">
          <CardContent>
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => void handleSaveShipment(event)}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-shipment-carrier">{t('opsLogistics.shipment.carrier')}</Label>
                  <Input
                    id="ops-shipment-carrier"
                    value={carrier}
                    autoComplete="off"
                    onChange={(event) => setCarrier(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-shipment-tracking">
                    {t('opsLogistics.shipment.trackingNumber')}
                  </Label>
                  <Input
                    id="ops-shipment-tracking"
                    value={trackingNumber}
                    autoComplete="off"
                    onChange={(event) => setTrackingNumber(event.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="submit" disabled={savingShipment}>
                  {savingShipment
                    ? t('opsLogistics.shipment.saving')
                    : t('opsLogistics.shipment.save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={shipment === undefined || pushingShipment}
                  onClick={() => void handlePushShipment()}
                >
                  {pushingShipment
                    ? t('opsLogistics.shipment.pushing')
                    : t('opsLogistics.shipment.push')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {shipment === undefined ? (
          <p className="text-sm text-muted-foreground">{t('opsLogistics.shipment.none')}</p>
        ) : (
          <Card size="sm">
            <CardContent>
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{t('opsLogistics.shipment.id')}</dt>
                  <dd className="break-words font-mono text-xs">{shipment.id}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.orderId')}
                  </dt>
                  <dd className="break-words font-mono text-xs">{shipment.orderId}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.quoteId')}
                  </dt>
                  <dd className="break-words font-mono text-xs">
                    {shipment.quoteId || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.carrier')}
                  </dt>
                  <dd className="text-sm">
                    {shipment.carrier || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.trackingNumber')}
                  </dt>
                  <dd className="break-words font-mono text-xs">
                    {shipment.trackingNumber || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.status')}
                  </dt>
                  <dd className="text-sm">
                    {shipment.status || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.shippedAt')}
                  </dt>
                  <dd className="text-sm">
                    {shipment.shippedAt || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('opsLogistics.shipment.externalSyncStatus')}
                  </dt>
                  <dd className="text-sm">
                    {shipment.externalSyncStatus || t('opsLogistics.quotes.notProvided')}
                  </dd>
                </div>
                {shipment.lastError !== undefined && shipment.lastError !== '' ? (
                  <div className="min-w-0 sm:col-span-2 lg:col-span-3">
                    <dt className="text-xs text-muted-foreground">
                      {t('opsLogistics.shipment.lastError')}
                    </dt>
                    <dd className="break-words text-sm text-destructive">{shipment.lastError}</dd>
                  </div>
                ) : null}
              </dl>
            </CardContent>
          </Card>
        )}
      </section>
    </PageShell>
  );
}
