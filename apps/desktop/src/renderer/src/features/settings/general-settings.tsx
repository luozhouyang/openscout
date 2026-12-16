import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Skeleton } from '@product-scout/ui/components/skeleton';
import { Switch } from '@product-scout/ui/components/switch';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { invokeIpc, isIpcClientError } from '../../lib/ipc';

function describeError(error: unknown, fallback: string): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

/**
 * Desktop window behaviour. The main process owns the actual close handling;
 * this page only persists the preference that the close handler reads.
 */
export function GeneralSettings() {
  const t = useT();
  const { data, error, isLoading, refetch } = useIpcQuery('settings.getWindow');
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const loadFailed = error !== null && error !== undefined;
  const closeToTray = data?.closeToTray ?? true;
  // Nothing stored has been read yet (loading or failed), so the switch must
  // not pretend to show a real preference nor accept a toggle.
  const switchDisabled = pending || data === undefined || loadFailed;

  const setCloseToTray = async (enabled: boolean): Promise<void> => {
    setPending(true);
    setActionError(undefined);
    try {
      await invokeIpc('settings.updateWindow', { closeToTray: enabled });
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.general.error.update')));
    } finally {
      setPending(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('settings.general.title')}
        description={t('settings.general.description')}
      />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.general.error.loadTitle')}</AlertTitle>
          <AlertDescription>
            <p>{error.message}</p>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="mt-3 h-auto p-0"
              onClick={() => {
                void refetch();
              }}
            >
              {t('settings.general.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.general.error.title')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.general.title')}
          className="h-32 w-full rounded-xl"
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.general.closeToTray.title')}</CardTitle>
            <CardDescription>{t('settings.general.closeToTray.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch
                aria-label={t('settings.general.closeToTray.label')}
                checked={closeToTray}
                disabled={switchDisabled}
                className="mt-0.5"
                onCheckedChange={(checked) => {
                  void setCloseToTray(checked);
                }}
              />
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">
                  {t('settings.general.closeToTray.label')}
                </span>
                <span className="text-sm text-muted-foreground">
                  {t('settings.general.closeToTray.hint')}
                </span>
              </span>
            </label>
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}
