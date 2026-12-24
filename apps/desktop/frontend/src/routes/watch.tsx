import type {
  WatchCadence,
  WatchCheckResult,
  WatchEvent,
  WatchListResult,
  WatchTarget,
  WatchTargetType,
} from '@openscout/contracts';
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
import { CircleAlert, Eye } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { SelectField } from '../components/select-field';
import { redactFailureReason } from '../components/task-diagnostics';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { MarketWatchService } from '../lib/bindings';

const TARGET_TYPES: readonly WatchTargetType[] = [
  'product',
  'listing',
  'keyword',
  'niche',
  'seller',
];
const CADENCES: readonly WatchCadence[] = ['manual', 'daily', 'weekly'];

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : undefined;
  return redactFailureReason(raw) ?? fallback;
}

function formatDate(value: string | undefined, fallback: string): string {
  if (value === undefined || value.trim() === '') return fallback;
  return value.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function statusVariant(status: string): 'secondary' | 'destructive' | 'outline' {
  if (status === 'ok') return 'secondary';
  if (status === 'error') return 'destructive';
  return 'outline';
}

/** Market watch workspace backed by persisted watch targets and change events. */
export function MarketWatchPage() {
  const t = useT();
  const [targetType, setTargetType] = useState<WatchTargetType>('product');
  const [targetId, setTargetId] = useState('');
  const [cadence, setCadence] = useState<WatchCadence>('manual');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | undefined>(undefined);
  const [checkingAll, setCheckingAll] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const targetsQuery = useBindingQuery(['watch', 'list', { limit: 100 }], () =>
    MarketWatchService.ListWatchTargets({ limit: 100 }),
  );
  const eventsQuery = useBindingQuery(['watch', 'events', { limit: 50 }], () =>
    MarketWatchService.ListWatchEvents({ limit: 50 }),
  );
  const targetsResult = targetsQuery.data as unknown as WatchListResult | undefined;
  const targets = targetsResult?.items ?? [];
  const events = (eventsQuery.data ?? []) as unknown as WatchEvent[];

  const refresh = async (): Promise<void> => {
    try {
      await Promise.all([targetsQuery.refetch(), eventsQuery.refetch()]);
    } catch {
      // Queries expose their own errors.
    }
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const id = targetId.trim();
    if (id === '') {
      setActionError(t('watch.create.targetIdRequired'));
      return;
    }
    setCreating(true);
    setNotice(undefined);
    setActionError(undefined);
    try {
      await MarketWatchService.CreateWatchTarget({ targetType, targetId: id, cadence });
      setTargetId('');
      setNotice(t('watch.create.add'));
      await refresh();
    } catch (caught) {
      setActionError(errorMessage(caught, t('watch.create.error')));
    } finally {
      setCreating(false);
    }
  };

  const handleCheck = async (target: WatchTarget): Promise<void> => {
    setBusyId(target.id);
    setNotice(undefined);
    setActionError(undefined);
    try {
      const result = (await MarketWatchService.CheckWatchTarget({
        id: target.id,
      })) as unknown as WatchCheckResult;
      setNotice(
        result.changed
          ? `${t('watch.targets.statusChanged')}: ${result.events.length}`
          : t('watch.targets.statusOk'),
      );
      await refresh();
    } catch (caught) {
      setActionError(
        t('watch.actions.error', {
          message: errorMessage(caught, t('watch.create.error')),
        }),
      );
    } finally {
      setBusyId(undefined);
    }
  };

  const handleUpdate = async (
    target: WatchTarget,
    next: { cadence?: string; status?: string },
  ): Promise<void> => {
    setBusyId(target.id);
    setNotice(undefined);
    setActionError(undefined);
    try {
      await MarketWatchService.UpdateWatchTarget({
        id: target.id,
        ...(next.cadence === undefined ? {} : { cadence: next.cadence }),
        ...(next.status === undefined ? {} : { status: next.status }),
      } as Parameters<typeof MarketWatchService.UpdateWatchTarget>[0]);
      await refresh();
    } catch (caught) {
      setActionError(
        t('watch.actions.error', {
          message: errorMessage(caught, t('watch.create.error')),
        }),
      );
    } finally {
      setBusyId(undefined);
    }
  };

  const handleDelete = async (target: WatchTarget): Promise<void> => {
    setBusyId(target.id);
    setNotice(undefined);
    setActionError(undefined);
    try {
      await MarketWatchService.DeleteWatchTarget({ id: target.id });
      await refresh();
    } catch (caught) {
      setActionError(
        t('watch.actions.error', {
          message: errorMessage(caught, t('watch.create.error')),
        }),
      );
    } finally {
      setBusyId(undefined);
    }
  };

  const handleCheckAll = async (): Promise<void> => {
    setCheckingAll(true);
    setNotice(undefined);
    setActionError(undefined);
    try {
      const result = await MarketWatchService.CheckAllWatchTargets();
      setNotice(
        t('watch.check.allDone', {
          checked: result.checked,
          changed: result.changed,
        }),
      );
      await refresh();
    } catch (caught) {
      setActionError(
        t('watch.actions.error', {
          message: errorMessage(caught, t('watch.create.error')),
        }),
      );
    } finally {
      setCheckingAll(false);
    }
  };

  const fieldLabel = (field: string | undefined): string => {
    if (field === undefined) return '';
    const key = `watch.field.${field}`;
    const localized = t(key);
    return localized === key ? field : localized;
  };

  return (
    <PageShell>
      <PageHeader
        title={t('watch.page.title')}
        description={t('watch.page.description')}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checkingAll}
            onClick={() => {
              void handleCheckAll();
            }}
          >
            <Eye aria-hidden="true" />
            {checkingAll ? t('watch.targets.checking') : t('watch.check.all')}
          </Button>
        }
      />

      {notice === undefined ? null : (
        <Alert>
          <AlertTitle>{notice}</AlertTitle>
        </Alert>
      )}
      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('watch.actions.errorTitle')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('watch.create.title')}</CardTitle>
          <CardDescription>{t('watch.create.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void handleCreate(e)}>
            <SelectField
              id="watch-target-type"
              className="w-40"
              label={t('watch.create.type')}
              value={targetType}
              options={TARGET_TYPES.map((value) => ({
                value,
                label: t(`watch.targetType.${value}`),
              }))}
              onValueChange={(value) => setTargetType(value as WatchTargetType)}
            />
            <div className="flex min-w-56 flex-1 flex-col gap-1.5">
              <Label htmlFor="watch-target-id">{t('watch.create.targetId')}</Label>
              <Input
                id="watch-target-id"
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                placeholder="id"
              />
            </div>
            <SelectField
              id="watch-cadence"
              className="w-36"
              label={t('watch.create.cadence')}
              value={cadence}
              options={CADENCES.map((value) => ({
                value,
                label: t(`watch.cadence.${value}`),
              }))}
              onValueChange={(value) => setCadence(value as WatchCadence)}
            />
            <Button type="submit" size="sm" disabled={creating}>
              {creating ? t('watch.create.adding') : t('watch.create.add')}
            </Button>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="watch-targets-heading" className="flex flex-col gap-3">
        <h2 id="watch-targets-heading" className="text-lg font-semibold">
          {t('watch.targets.title')}
        </h2>
        {targetsQuery.isLoading && targetsResult === undefined ? (
          <LoadingState label={t('watch.targets.loadError')} rows={4} />
        ) : targetsQuery.error !== null && targetsQuery.error !== undefined ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('watch.targets.loadError')}</AlertTitle>
            <AlertDescription>
              {errorMessage(targetsQuery.error, t('watch.targets.loadError'))}
            </AlertDescription>
          </Alert>
        ) : targets.length === 0 ? (
          <EmptyState
            title={t('watch.targets.empty')}
            description={t('watch.targets.emptyDescription')}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table aria-label={t('watch.targets.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('watch.targets.label')}</TableHead>
                  <TableHead>{t('watch.targets.type')}</TableHead>
                  <TableHead>{t('watch.targets.status')}</TableHead>
                  <TableHead>{t('watch.targets.cadence')}</TableHead>
                  <TableHead>{t('watch.targets.lastChecked')}</TableHead>
                  <TableHead>{t('watch.targets.nextCheck')}</TableHead>
                  <TableHead className="text-right">{t('watch.targets.events')}</TableHead>
                  <TableHead>{t('watch.targets.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {targets.map((target) => {
                  const busy = busyId === target.id;
                  return (
                    <TableRow key={target.id}>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium">{target.label}</span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {target.targetId}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>{t(`watch.targetType.${target.targetType}`)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={target.status === 'active' ? 'secondary' : 'outline'}>
                            {t(`watch.targets.${target.status}`)}
                          </Badge>
                          {target.lastCheckStatus === undefined ? null : (
                            <Badge variant={statusVariant(target.lastCheckStatus)}>
                              {target.lastCheckStatus === 'ok'
                                ? t('watch.targets.statusOk')
                                : target.lastCheckStatus === 'changed'
                                  ? t('watch.targets.statusChanged')
                                  : t('watch.targets.statusError')}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <select
                          className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                          value={target.cadence}
                          disabled={busy}
                          onChange={(event) => {
                            void handleUpdate(target, { cadence: event.target.value });
                          }}
                        >
                          {CADENCES.map((value) => (
                            <option key={value} value={value}>
                              {t(`watch.cadence.${value}`)}
                            </option>
                          ))}
                        </select>
                      </TableCell>
                      <TableCell>
                        {formatDate(target.lastCheckedAt, t('watch.targets.never'))}
                      </TableCell>
                      <TableCell>
                        {formatDate(target.nextCheckAt, t('watch.targets.notScheduled'))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{target.eventCount}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleCheck(target)}
                          >
                            {busy ? t('watch.targets.checking') : t('watch.targets.check')}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void handleUpdate(target, {
                                status: target.status === 'active' ? 'paused' : 'active',
                              })
                            }
                          >
                            {target.status === 'active'
                              ? t('watch.targets.pause')
                              : t('watch.targets.resume')}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void handleDelete(target)}
                          >
                            {t('watch.targets.delete')}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section aria-labelledby="watch-events-heading" className="flex flex-col gap-3">
        <h2 id="watch-events-heading" className="text-lg font-semibold">
          {t('watch.events.title')}
        </h2>
        {eventsQuery.error !== null && eventsQuery.error !== undefined ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('watch.events.loadError')}</AlertTitle>
            <AlertDescription>
              {errorMessage(eventsQuery.error, t('watch.events.loadError'))}
            </AlertDescription>
          </Alert>
        ) : events.length === 0 ? (
          <EmptyState title={t('watch.events.empty')} />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table aria-label={t('watch.events.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('watch.events.time')}</TableHead>
                  <TableHead>{t('watch.events.field')}</TableHead>
                  <TableHead>{t('watch.events.previous')}</TableHead>
                  <TableHead>{t('watch.events.current')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(event.createdAt, '')}
                    </TableCell>
                    <TableCell>{fieldLabel(event.field)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {event.previousValue ?? 'unavailable'}
                    </TableCell>
                    <TableCell>{event.currentValue ?? 'unavailable'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </PageShell>
  );
}
