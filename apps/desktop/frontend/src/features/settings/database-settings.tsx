import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Separator } from '@openscout/ui/components/separator';
import { Skeleton } from '@openscout/ui/components/skeleton';
import type { DatabaseBackupResult } from '@openscout/contracts';
import { CircleAlert, CircleCheck, DatabaseZap } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { DatabaseService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

interface ActionError {
  code?: string;
  message: string;
}

function toActionError(error: unknown, fallback: string): ActionError {
  if (isBindingError(error)) {
    return {
      code: error.code,
      message: error.message === '' ? error.code : error.message,
    };
  }
  if (error instanceof Error && error.message !== '') {
    const code = (error as { code?: unknown }).code;
    return {
      ...(typeof code === 'string' ? { code } : {}),
      message: error.message,
    };
  }
  return { message: fallback };
}

/** Human-readable byte size; keeps small values exact and rounds large ones. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const unit = units[exponent] ?? 'B';
  const value = bytes / 1024 ** exponent;
  const rounded = value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${unit}`;
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[9rem_1fr] sm:items-start">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function DatabaseSettings() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['database', 'getInfo'], () =>
    DatabaseService.GetInfo(),
  );
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backupResult, setBackupResult] = useState<DatabaseBackupResult | undefined>(undefined);
  const [backupError, setBackupError] = useState<ActionError | undefined>(undefined);

  const backupNow = (): void => {
    setIsBackingUp(true);
    setBackupError(undefined);
    setBackupResult(undefined);
    void (async () => {
      try {
        const result = await DatabaseService.Backup({});
        setBackupResult(result);
      } catch (caught) {
        setBackupError(toActionError(caught, t('settings.database.backups.errorFallback')));
      } finally {
        setIsBackingUp(false);
      }
    })();
  };

  return (
    <PageShell>
      <PageHeader
        title={t('settings.database.title')}
        description={t('settings.database.description')}
        actions={
          data === undefined ? null : (
            <Badge variant={data.walMode ? 'default' : 'secondary'}>
              {data.walMode
                ? t('settings.database.wal.enabled')
                : t('settings.database.wal.disabled')}
            </Badge>
          )
        }
      />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.database.error.title')}</AlertTitle>
          <AlertDescription>
            <p>{error.message}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void refetch();
              }}
            >
              {t('settings.database.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <Skeleton className="h-56 w-full rounded-xl" />
      ) : data === undefined ? null : (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('settings.database.store.title')}</CardTitle>
            <CardDescription>{t('settings.database.store.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-3">
              <InfoRow label={t('settings.database.field.path')}>
                <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-xs">
                  {data.path}
                </code>
              </InfoRow>
              <Separator />
              <InfoRow label={t('settings.database.field.size')}>
                {formatBytes(data.sizeBytes)}
              </InfoRow>
              <InfoRow label={t('settings.database.field.journalMode')}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={data.walMode ? 'default' : 'secondary'}>
                    {data.walMode
                      ? t('settings.database.wal.enabled')
                      : t('settings.database.wal.disabled')}
                  </Badge>
                  <span className="text-sm text-muted-foreground">
                    {data.walMode
                      ? t('settings.database.wal.detailEnabled')
                      : t('settings.database.wal.detailDisabled')}
                  </span>
                </div>
              </InfoRow>
              <InfoRow label={t('settings.database.field.schemaVersion')}>
                <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-xs">
                  {data.schemaVersion}
                </code>
              </InfoRow>
            </dl>
          </CardContent>
        </Card>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('settings.database.backups.title')}</CardTitle>
          <CardDescription>{t('settings.database.backups.description')}</CardDescription>
          <CardAction>
            <Button size="sm" disabled={isBackingUp} onClick={backupNow}>
              {isBackingUp
                ? t('settings.database.backups.running')
                : t('settings.database.backups.action')}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {backupError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>
                {backupError.code ?? t('settings.database.backups.errorTitle')}
              </AlertTitle>
              <AlertDescription>{backupError.message}</AlertDescription>
            </Alert>
          )}

          {backupResult === undefined ? (
            <div className="flex items-start gap-2 text-sm text-muted-foreground">
              <DatabaseZap aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <p>{t('settings.database.backups.none')}</p>
            </div>
          ) : (
            <Alert>
              <CircleCheck />
              <AlertTitle>{t('settings.database.backups.created')}</AlertTitle>
              <AlertDescription>
                <code className="mt-1 block break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                  {backupResult.filePath}
                </code>
                <p className="mt-2">
                  {formatBytes(backupResult.sizeBytes)} ·{' '}
                  <time dateTime={backupResult.createdAt}>
                    {formatTimestamp(backupResult.createdAt)}
                  </time>
                </p>
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </PageShell>
  );
}
