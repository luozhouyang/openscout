import type {
  TrackedProduct,
  TrackingCadence,
  TrackingDelta,
  TrackingErrorCode,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { ImageOff } from 'lucide-react';
import { useState } from 'react';

import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { ProductsService, TrackingService } from '../../lib/bindings';

import { MISSING_VALUE, formatDate, formatMargin } from '../products/format';
import { TrackingNextActions } from './tracking-next-actions';

const ERROR_KEYS: Record<TrackingErrorCode, string> = {
  tracking_extension_disconnected: 'tracking.errors.extensionDisconnected',
  tracking_refresh_task_interrupted: 'tracking.errors.taskInterrupted',
  tracking_refresh_task_missing: 'tracking.errors.taskMissing',
  tracking_refresh_start_failed: 'tracking.errors.startFailed',
};

/** Translate a known stable tracking code; unknown legacy text is shown as-is. */
export function trackingErrorKey(code: string): string | undefined {
  return ERROR_KEYS[code as TrackingErrorCode];
}

function platformLabel(platformId: string): string {
  return platformId.length === 0 ? platformId : platformId[0]!.toUpperCase() + platformId.slice(1);
}

function priceText(item: TrackedProduct): string {
  const observation = item.latestObservation;
  if (observation?.price === undefined) return MISSING_VALUE;
  const currency = observation.currency === undefined ? '' : `${observation.currency} `;
  return `${currency}${observation.price.toFixed(2)}`;
}

function signed(value: number, digits = 0): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
}

function priceDelta(price: NonNullable<TrackingDelta['price']>): string {
  const sign = price.delta > 0 ? '+' : '-';
  return `${sign}${price.currency} ${Math.abs(price.delta).toFixed(2)}`;
}

function DeltaBadges({ delta }: { delta: TrackingDelta | undefined }) {
  if (delta === undefined) return null;
  const parts: string[] = [];
  if (delta.price !== undefined && delta.price.delta !== 0) {
    parts.push(priceDelta(delta.price));
  }
  if (delta.reviewCount !== undefined && delta.reviewCount.delta !== 0) {
    parts.push(signed(delta.reviewCount.delta));
  }
  if (delta.rating !== undefined && delta.rating.delta !== 0) {
    parts.push(signed(delta.rating.delta, 1));
  }
  if (parts.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {parts.map((part) => (
        <Badge key={part} variant="secondary" className="tabular-nums">
          {part}
        </Badge>
      ))}
    </div>
  );
}

function ProductThumbnail({ url }: { url: string | undefined }) {
  const [failed, setFailed] = useState(false);
  if (url === undefined || failed) {
    return (
      <span
        className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <ImageOff className="size-4" />
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-9 shrink-0 rounded-md border border-border object-cover"
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

export interface TrackingTableProps {
  items: readonly TrackedProduct[];
  onChanged: () => void;
  onRefresh?: ((productId: string) => void) | undefined;
  refreshingId?: string | undefined;
  total?: number | undefined;
  limit?: number | undefined;
  onLoadMore?: (() => void) | undefined;
}

/**
 * Tracked-product table. Every value comes from the persisted read model; the
 * primary listing is named explicitly because refreshes target only it.
 */
export function TrackingTable({
  items,
  onChanged,
  onRefresh,
  refreshingId,
  total,
  limit,
  onLoadMore,
}: TrackingTableProps) {
  const t = useT();
  const [pendingId, setPendingId] = useState<string | undefined>(undefined);
  const [feedback, setFeedback] = useState<
    { productId: string; decision: 'pursue' | 'undecided' } | undefined
  >(undefined);
  const [actionError, setActionError] = useState<
    { productId: string; decision: 'pursue' | 'undecided'; message: string } | undefined
  >(undefined);
  const [pendingCadence, setPendingCadence] = useState<
    { productId: string; cadence: TrackingCadence } | undefined
  >(undefined);
  const [cadencePendingId, setCadencePendingId] = useState<string | undefined>(undefined);
  const [cadenceError, setCadenceError] = useState<
    { productId: string; message: string } | undefined
  >(undefined);

  const changeDecision = async (
    productId: string,
    decision: 'pursue' | 'undecided',
  ): Promise<void> => {
    setPendingId(productId);
    setActionError(undefined);
    setFeedback(undefined);
    try {
      await ProductsService.UpdateProduct({ id: productId, decision });
      setFeedback({ productId, decision });
      onChanged();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : undefined;
      const message = redactFailureReason(raw) ?? t('tracking.error.fallback');
      setActionError({ productId, decision, message });
    } finally {
      setPendingId(undefined);
    }
  };

  const updateCadence = async (productId: string, cadence: TrackingCadence): Promise<void> => {
    setCadencePendingId(productId);
    setCadenceError(undefined);
    try {
      await TrackingService.UpdateSettings({ productId, cadence });
      setPendingCadence(undefined);
      onChanged();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : undefined;
      setCadenceError({
        productId,
        message: redactFailureReason(raw) ?? t('tracking.error.fallback'),
      });
    } finally {
      setCadencePendingId(undefined);
    }
  };

  const changeCadence = (item: TrackedProduct, next: TrackingCadence): void => {
    if (next === item.tracking.cadence) return;
    if (item.tracking.cadence === 'manual' && next !== 'manual') {
      setPendingCadence({ productId: item.productId, cadence: next });
      return;
    }
    void updateCadence(item.productId, next);
  };

  const errorLabel = (code: string): string => {
    const key = trackingErrorKey(code);
    return key === undefined ? code : t(key);
  };

  const canLoadMore =
    total !== undefined && total > items.length && onLoadMore !== undefined && (limit ?? 0) < 200;
  const capReached = total !== undefined && total > items.length && (limit ?? 0) >= 200;

  return (
    <div className="flex flex-col gap-3">
      {feedback === undefined ? null : (
        <Alert>
          <AlertTitle>
            {feedback.decision === 'pursue'
              ? t('tracking.feedback.advanced')
              : t('tracking.feedback.removed')}
          </AlertTitle>
          {feedback.decision === 'pursue' ? (
            <AlertDescription>
              <a className="underline underline-offset-3" href="#/tracking?stage=pursue">
                {t('tracking.feedback.openTracking')}
              </a>
            </AlertDescription>
          ) : null}
        </Alert>
      )}
      {cadenceError === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{t('tracking.cadence.updateError')}</AlertTitle>
          <AlertDescription>{cadenceError.message}</AlertDescription>
        </Alert>
      )}
      {pendingCadence === undefined ? null : (
        <Alert>
          <AlertTitle>{t('tracking.cadence.confirmTitle')}</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>{t('tracking.cadence.confirmDescription')}</span>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="xs"
                onClick={() => {
                  void updateCadence(pendingCadence.productId, pendingCadence.cadence);
                }}
              >
                {t('tracking.cadence.confirm')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  setPendingCadence(undefined);
                }}
              >
                {t('tracking.cadence.cancel')}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{t('products.actions.error.title')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{t('tracking.feedback.actionError', { message: actionError.message })}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                void changeDecision(actionError.productId, actionError.decision);
              }}
            >
              {t('tracking.feedback.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('tracking.columns.product')}</TableHead>
              <TableHead>{t('tracking.columns.stage')}</TableHead>
              <TableHead>{t('tracking.columns.latestPrice')}</TableHead>
              <TableHead>{t('tracking.columns.change')}</TableHead>
              <TableHead>{t('tracking.columns.opportunity')}</TableHead>
              <TableHead>{t('tracking.columns.margin')}</TableHead>
              <TableHead>{t('tracking.columns.lastRefresh')}</TableHead>
              <TableHead>{t('tracking.columns.nextRefresh')}</TableHead>
              <TableHead>{t('tracking.columns.nextAction')}</TableHead>
              <TableHead>{t('tracking.columns.cadence')}</TableHead>
              <TableHead>{t('tracking.columns.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const running = item.tracking.lastRefreshStatus === 'running';
              const refreshing = refreshingId === item.productId;
              const pending = pendingId === item.productId;
              const primary = item.primaryListing;
              const showFirstObservation =
                item.observationCount === 1 && item.latestObservation !== undefined;
              return (
                <TableRow key={item.productId}>
                  <TableCell className="min-w-64 whitespace-normal">
                    <div className="flex items-start gap-2">
                      <ProductThumbnail url={item.thumbnailUrl} />
                      <div className="flex min-w-0 flex-col gap-1">
                        <a
                          href={`#/products/${item.productId}`}
                          className="truncate font-medium text-foreground hover:underline"
                        >
                          {item.name}
                        </a>
                        <div className="flex flex-wrap gap-1">
                          {item.platforms.map((platform) => (
                            <Badge key={platform} variant="outline">
                              {platform}
                            </Badge>
                          ))}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {primary === undefined ? (
                            MISSING_VALUE
                          ) : (
                            <>
                              <span className="sr-only">
                                {t('tracking.primaryListing.label')}:{' '}
                              </span>
                              {primary.title} · {platformLabel(primary.platformId)}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={item.decision === 'pursue' ? 'default' : 'outline'}>
                      {t(`tracking.decision.${item.decision}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{priceText(item)}</TableCell>
                  <TableCell className="min-w-32 whitespace-normal">
                    {showFirstObservation ? (
                      <span className="text-xs text-muted-foreground">
                        {t('tracking.value.firstObservation')}
                      </span>
                    ) : (
                      <DeltaBadges delta={item.delta} />
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {item.opportunityScore === undefined
                      ? t('tracking.value.unrated')
                      : Math.round(item.opportunityScore)}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatMargin(item.profitMargin, t('tracking.value.unmeasured'))}
                  </TableCell>
                  <TableCell className="min-w-36 whitespace-normal">
                    <div className="flex flex-col gap-1">
                      <span>
                        {formatDate(item.tracking.lastRefreshAt, t('tracking.value.never'))}
                      </span>
                      {item.tracking.lastRefreshError === undefined ? null : (
                        <span className="text-xs text-destructive">
                          {errorLabel(item.tracking.lastRefreshError)}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {item.tracking.nextRefreshAt === undefined
                      ? item.tracking.cadence === 'manual'
                        ? t('tracking.value.manual')
                        : t('tracking.value.notScheduled')
                      : formatDate(item.tracking.nextRefreshAt)}
                  </TableCell>
                  <TableCell>
                    <Select
                      value={item.tracking.cadence}
                      onValueChange={(value) => {
                        changeCadence(item, value as TrackingCadence);
                      }}
                    >
                      <SelectTrigger
                        className="h-7 w-28"
                        aria-label={t('tracking.cadence.label')}
                        disabled={cadencePendingId === item.productId}
                      >
                        <SelectValue>
                          {(selected) => {
                            const value = String(selected);
                            return value === 'manual' || value === 'daily' || value === 'weekly'
                              ? t(`tracking.cadence.${value}`)
                              : value;
                          }}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="manual">{t('tracking.cadence.manual')}</SelectItem>
                        <SelectItem value="daily">{t('tracking.cadence.daily')}</SelectItem>
                        <SelectItem value="weekly">{t('tracking.cadence.weekly')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="min-w-44 whitespace-normal">
                    <TrackingNextActions
                      productId={item.productId}
                      actions={item.nextActions ?? []}
                      disabled={running || refreshing}
                      onRefresh={() => {
                        if (running || refreshing) return;
                        onRefresh?.(item.productId);
                      }}
                    />
                  </TableCell>
                  <TableCell className="min-w-48 whitespace-normal">
                    <div className="flex flex-wrap items-center gap-1">
                      <a
                        className={buttonVariants({ variant: 'ghost', size: 'xs' })}
                        href={`#/products/${item.productId}`}
                      >
                        {t('tracking.action.open')}
                      </a>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={running || refreshing || onRefresh === undefined}
                        onClick={() => {
                          onRefresh?.(item.productId);
                        }}
                      >
                        {running || refreshing
                          ? t('tracking.action.refreshing')
                          : t('tracking.action.refresh')}
                      </Button>
                      {item.decision === 'watch' ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={pending}
                          onClick={() => {
                            void changeDecision(item.productId, 'pursue');
                          }}
                        >
                          {t('tracking.action.advance')}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={pending}
                          onClick={() => {
                            void changeDecision(item.productId, 'undecided');
                          }}
                        >
                          {t('tracking.action.remove')}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {canLoadMore ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              onLoadMore?.();
            }}
          >
            {t('tracking.loadMore')}
          </Button>
        </div>
      ) : null}
      {capReached ? (
        <p className="text-center text-xs text-muted-foreground">{t('tracking.loadMoreCap')}</p>
      ) : null}
    </div>
  );
}
