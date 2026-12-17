import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Skeleton } from '@openscout/ui/components/skeleton';
import { Switch } from '@openscout/ui/components/switch';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { SystemService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

export function GeneralSettings() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['autostart', 'get'], () =>
    SystemService.GetAutostart(),
  );
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const loadFailed = error !== null && error !== undefined;
  const supported = data?.supported ?? false;
  const enabled = data?.enabled ?? false;
  const switchDisabled = pending || data === undefined || loadFailed || !supported;

  const setAutoStart = async (next: boolean): Promise<void> => {
    setPending(true);
    setActionError(undefined);
    try {
      await SystemService.SetAutostart({ enabled: next });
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
            <CardTitle>{t('settings.general.autostart.title')}</CardTitle>
            <CardDescription>{t('settings.general.autostart.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch
                aria-label={t('settings.general.autostart.label')}
                checked={enabled}
                disabled={switchDisabled}
                className="mt-0.5"
                onCheckedChange={(checked) => {
                  void setAutoStart(checked);
                }}
              />
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">{t('settings.general.autostart.label')}</span>
                <span className="text-sm text-muted-foreground">
                  {data !== undefined && !supported
                    ? t('settings.general.autostart.unsupported')
                    : t('settings.general.autostart.hint')}
                </span>
              </span>
            </label>
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}
