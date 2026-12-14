import type { ExtensionStatus } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { CircleAlert, Settings2 } from 'lucide-react';

import { useIpcEvent } from '../../hooks/use-ipc-event';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { formatCollectionDate } from './format';

type ExtensionState = 'loading' | 'connected' | 'pending' | 'pairedOffline' | 'notPaired';

/**
 * Map the channel status to copy that matches what the contract actually
 * reports: `installed` means "paired" (the pre-WebSocket field name), so the
 * card never claims whether the browser has the extension installed.
 */
function extensionState(status: ExtensionStatus | undefined): ExtensionState {
  if (status === undefined) {
    return 'loading';
  }
  if (status.connected) {
    return 'connected';
  }
  if (status.auth === 'pending') {
    return 'pending';
  }
  return status.installed ? 'pairedOffline' : 'notPaired';
}

/**
 * Browser-extension state for the e-commerce tab.
 *
 * E-commerce collection is executed by the extension in the user's own
 * browser, so this card reports the real channel state instead of offering a
 * fake "start" toggle. It refreshes on `extension.statusChanged`.
 */
export function ExtensionStatusCard() {
  const t = useT();
  const query = useIpcQuery('extension.getStatus');
  const { refetch } = query;

  useIpcEvent('extension.statusChanged', () => {
    void refetch();
  });

  const status = query.data;
  const errorText =
    query.error === null || query.error === undefined ? undefined : t('collection.extension.error');

  const state = extensionState(status);
  const label =
    state === 'loading' ? t('collection.extension.loading') : t(`collection.extension.${state}`);

  const lastSeen = formatCollectionDate(status?.lastSeenAt);

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t('collection.extension.title')}
          {status === undefined ? null : (
            <Badge variant={status.connected ? 'secondary' : 'outline'}>{label}</Badge>
          )}
        </CardTitle>
        <CardDescription>{t('collection.extension.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {errorText === undefined ? null : (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('collection.extension.title')}</AlertTitle>
            <AlertDescription>{errorText}</AlertDescription>
          </Alert>
        )}

        {status === undefined ? (
          <p className="text-xs text-muted-foreground">{label}</p>
        ) : (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {status.extensionVersion === undefined ? null : (
              <span>{t('collection.extension.version', { version: status.extensionVersion })}</span>
            )}
            {lastSeen === undefined ? null : (
              <span>{t('collection.extension.lastSeen', { date: lastSeen })}</span>
            )}
          </p>
        )}

        <p className="text-xs text-muted-foreground">{t('collection.extension.hint')}</p>

        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            render={<a href="#/settings/extension" />}
          >
            <Settings2 aria-hidden="true" />
            {t('collection.extension.manage')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
