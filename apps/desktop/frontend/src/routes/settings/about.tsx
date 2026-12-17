import type { UpdateStatus } from '@openscout/contracts';
import { EXTENSION_STORE_URL } from '@openscout/contracts';
import { Browser } from '@wailsio/runtime';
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
import { ExternalLink, RefreshCw, RotateCw } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useUpdateStatus } from '../../features/updates/use-update-status';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { ExtensionService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

const STATE_KEYS: Record<UpdateStatus['state'], string> = {
  disabled: 'settings.update.state.disabled',
  idle: 'settings.update.state.idle',
  checking: 'settings.update.state.checking',
  'up-to-date': 'settings.update.state.upToDate',
  available: 'settings.update.state.available',
  downloading: 'settings.update.state.downloading',
  downloaded: 'settings.update.state.downloaded',
  error: 'settings.update.state.error',
};

function errorMessage(error: unknown): string {
  if (isBindingError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function AboutSettingsPage() {
  const t = useT();
  const { status, error, pending, check, install, openReleasePage } = useUpdateStatus();
  const extension = useBindingQuery(['extension', 'getStatus'], () => ExtensionService.GetStatus());
  const [storePending, setStorePending] = useState(false);
  const [storeError, setStoreError] = useState<string | undefined>();

  const extensionStatus = extension.data;
  const state = status?.state ?? 'idle';

  const openStore = async (): Promise<void> => {
    setStorePending(true);
    setStoreError(undefined);
    try {
      const result = await ExtensionService.OpenStorePage();
      if (result.ok) {
        Browser.OpenURL(EXTENSION_STORE_URL);
      }
    } catch (caught) {
      setStoreError(errorMessage(caught));
    } finally {
      setStorePending(false);
    }
  };

  return (
    <PageShell>
      <PageHeader title={t('settings.about.title')} description={t('settings.about.description')} />

      <div className="flex flex-col gap-4">
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('settings.about.appTitle')}</CardTitle>
            <CardDescription>{t('settings.about.appDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                {t('settings.about.currentVersion', {
                  version: status?.currentVersion ?? '—',
                })}
              </span>
              <Badge variant={state === 'error' ? 'destructive' : 'secondary'}>
                {t(STATE_KEYS[state])}
              </Badge>
              {status?.availableVersion === undefined ? null : (
                <Badge variant="outline">{status.availableVersion}</Badge>
              )}
              {status?.channel === undefined ? null : (
                <Badge variant="outline">
                  {t('settings.about.channel', { channel: status.channel })}
                </Badge>
              )}
            </div>

            {status?.checkedAt === undefined ? null : (
              <p className="text-sm text-muted-foreground">
                {t('settings.about.checkedAt', {
                  time: new Date(status.checkedAt).toLocaleString(),
                })}
              </p>
            )}

            {status?.progress === undefined ? null : (
              <p className="text-sm text-muted-foreground">
                {t('settings.about.progress', {
                  percent: Math.round(status.progress.percent),
                })}
              </p>
            )}

            {error === undefined ? null : (
              <Alert variant="destructive">
                <AlertTitle>{t('settings.about.actionError')}</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {status?.error === undefined ? null : (
              <Alert variant="destructive">
                <AlertTitle>{t('settings.about.updateError')}</AlertTitle>
                <AlertDescription>
                  {t(`settings.update.error.${status.error.kind}`)}
                </AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void check()}
                disabled={pending || state === 'disabled'}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                {t('settings.about.check')}
              </Button>
              {status?.state === 'downloaded' && status.installable ? (
                <Button size="sm" onClick={() => void install()} disabled={pending}>
                  <RotateCw className="size-4" aria-hidden="true" />
                  {t('settings.about.install')}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void openReleasePage()}
                disabled={pending}
              >
                <ExternalLink className="size-4" aria-hidden="true" />
                {t('settings.about.releasePage')}
              </Button>
            </div>

            {status?.disabledReason === undefined ? null : (
              <p className="text-sm text-muted-foreground">
                {t(`settings.update.disabled.${status.disabledReason}`)}
              </p>
            )}
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('settings.about.extensionTitle')}</CardTitle>
            <CardDescription>{t('settings.about.extensionDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {t('settings.about.extensionVersion', {
                  version: extensionStatus?.extensionVersion ?? '—',
                })}
              </span>
              {extensionStatus?.recommendedVersion === undefined ? null : (
                <Badge variant="outline">
                  {t('settings.about.recommendedVersion', {
                    version: extensionStatus.recommendedVersion,
                  })}
                </Badge>
              )}
            </div>

            {extensionStatus?.updateRecommended ? (
              <>
                <p className="text-muted-foreground">{t('settings.about.extensionOutdated')}</p>
                <div>
                  <Button size="sm" onClick={() => void openStore()} disabled={storePending}>
                    <ExternalLink className="size-4" aria-hidden="true" />
                    {t('settings.about.openStore')}
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-muted-foreground">{t('settings.about.extensionCurrent')}</p>
            )}

            {storeError === undefined ? null : (
              <Alert variant="destructive">
                <AlertTitle>{t('settings.about.actionError')}</AlertTitle>
                <AlertDescription>{storeError}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
