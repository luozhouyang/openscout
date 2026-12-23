import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Switch } from '@openscout/ui/components/switch';
import type {
  IntegrationCacheStats,
  IntegrationConnection,
  IntegrationProvider,
} from '@openscout/contracts';
import { useState } from 'react';

import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { IntegrationsService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';
import { formatBytes, formatSavedUsd } from './integration-filters';

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) return error.message === '' ? error.code : error.message;
  if (error instanceof Error && error.message !== '') return error.message;
  return fallback;
}

interface ConnectionCardProps {
  connection: IntegrationConnection;
  provider?: IntegrationProvider | undefined;
  onEdit: () => void;
  onDeleted: (label: string) => Promise<void> | void;
  onChanged: () => Promise<void> | void;
}

export function ConnectionCard({
  connection,
  provider,
  onEdit,
  onDeleted,
  onChanged,
}: ConnectionCardProps) {
  const t = useT();
  const usesCredentials =
    (provider?.auth.fields.length ?? 0) > 1 || provider?.auth.type === 'credentials';
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const statsQuery = useBindingQuery(['integrations', 'cacheStats', connection.id], () =>
    IntegrationsService.GetIntegrationCacheStats({ connectionId: connection.id }),
  );
  const stats = statsQuery.data as IntegrationCacheStats | undefined;

  const runAction = async (
    action: string,
    fn: () => Promise<unknown>,
    successMessage?: string,
  ): Promise<void> => {
    setBusy(action);
    setNotice(undefined);
    try {
      await fn();
      if (successMessage !== undefined) setNotice(successMessage);
      await onChanged();
    } catch (error) {
      setNotice(describeError(error, t('integrations.error.fallback')));
    } finally {
      setBusy(undefined);
    }
  };

  const handleTest = async (): Promise<void> => {
    setTesting(true);
    setNotice(undefined);
    try {
      const result = await IntegrationsService.TestIntegrationConnection({
        connectionId: connection.id,
        ...(provider === undefined ? {} : { providerId: provider.id }),
      });
      setNotice(
        result.ok
          ? t('integrations.connection.testOk', { latency: result.latencyMs ?? 0 })
          : t('integrations.connection.testFailed', {
              error: result.error ?? t('integrations.error.fallback'),
            }),
      );
      await onChanged();
    } catch (error) {
      setNotice(describeError(error, t('integrations.error.fallback')));
    } finally {
      setTesting(false);
    }
  };

  const handleClearCache = async (): Promise<void> => {
    setBusy('cache');
    try {
      await IntegrationsService.ClearIntegrationCache({ connectionId: connection.id });
      await statsQuery.refetch();
    } catch (error) {
      setNotice(describeError(error, t('integrations.error.fallback')));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{connection.label}</CardTitle>
          {provider === undefined ? null : <Badge variant="outline">{provider.name}</Badge>}
          <Badge variant={connection.enabled ? 'default' : 'secondary'}>
            {connection.enabled
              ? t('integrations.connection.enabled')
              : t('integrations.connection.disabled')}
          </Badge>
          <Badge variant="outline">
            {connection.cacheEnabled
              ? t('integrations.connection.cacheOn')
              : t('integrations.connection.cacheOff')}
          </Badge>
        </div>
        <CardDescription>
          {connection.hasApiKey
            ? t(
                usesCredentials
                  ? 'integrations.connection.credentialsConfigured'
                  : 'integrations.connection.keyConfigured',
              )
            : t(
                usesCredentials
                  ? 'integrations.connection.credentialsMissing'
                  : 'integrations.connection.keyMissing',
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {provider === undefined ? null : (
          <div className="flex flex-wrap gap-1.5">
            {provider.categories.map((category) => (
              <Badge key={category} variant="outline">
                {t(`integrations.category.${category}`)}
              </Badge>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>{t('integrations.connection.toggleCache')}</span>
          <Switch
            aria-label={t('integrations.connection.toggleCache')}
            checked={connection.cacheEnabled}
            onCheckedChange={(checked) =>
              void runAction('cacheToggle', () =>
                IntegrationsService.SetIntegrationCacheEnabled({
                  id: connection.id,
                  enabled: checked,
                }),
              )
            }
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {stats === undefined
            ? ''
            : t('integrations.connection.cacheStats', {
                entries: stats.entries,
                size: formatBytes(stats.totalBytes),
                saved: formatSavedUsd(stats.savedUsd),
              })}
        </p>
        {notice === undefined ? null : (
          <Alert>
            <AlertTitle>{t('integrations.notice.errorTitle')}</AlertTitle>
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {confirmingDelete ? (
          <Alert variant="destructive">
            <AlertTitle>{t('integrations.connection.deleteConfirmTitle')}</AlertTitle>
            <AlertDescription>
              {t('integrations.connection.deleteConfirmDescription', { name: connection.label })}
            </AlertDescription>
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setConfirmingDelete(false)}
              >
                {t('integrations.connection.deleteCancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy === 'delete'}
                onClick={() =>
                  void runAction('delete', async () => {
                    await IntegrationsService.DeleteIntegrationConnection({ id: connection.id });
                    await onDeleted(connection.label);
                  })
                }
              >
                {busy === 'delete'
                  ? t('integrations.connection.deleting')
                  : t('integrations.connection.deleteConfirm')}
              </Button>
            </div>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void handleTest()}
          disabled={testing}
        >
          {testing ? t('integrations.connection.testing') : t('integrations.connection.test')}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onEdit}>
          {t('integrations.connection.edit')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy === 'toggle'}
          onClick={() =>
            void runAction('toggle', () =>
              IntegrationsService.SetIntegrationConnectionEnabled({
                id: connection.id,
                enabled: !connection.enabled,
              }),
            )
          }
        >
          {connection.enabled
            ? t('integrations.connection.disable')
            : t('integrations.connection.enable')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy === 'cache'}
          onClick={() => void handleClearCache()}
        >
          {busy === 'cache'
            ? t('integrations.connection.cacheClearing')
            : t('integrations.connection.cacheClear')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          onClick={() => setConfirmingDelete(true)}
        >
          {t('integrations.connection.delete')}
        </Button>
      </CardFooter>
    </Card>
  );
}
