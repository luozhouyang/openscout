import { apiClient } from '../../lib/api-client';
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
import { Skeleton } from '@openscout/ui/components/skeleton';
import { Switch } from '@openscout/ui/components/switch';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT } from '../../i18n';
import { isIpcClientError } from '../../lib/ipc';

function describeError(error: unknown, fallback: string): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

export function AgentSettingsPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useApiQuery('settings.getToolset');
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const toolset = data?.toolset ?? 'core';
  const isFull = toolset === 'full';

  const setFull = async (full: boolean): Promise<void> => {
    setPending(true);
    setActionError(undefined);
    try {
      await apiClient.settings.updateToolset({ toolset: full ? 'full' : 'core' });
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.agent.error.update')));
    } finally {
      setPending(false);
    }
  };

  return (
    <PageShell>
      <PageHeader title={t('settings.agent.title')} description={t('settings.agent.description')} />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.agent.error.title')}</AlertTitle>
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
              {t('settings.agent.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.agent.error.title')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.agent.title')}
          className="h-32 w-full rounded-xl"
        />
      ) : (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{t('settings.agent.toolset.title')}</CardTitle>
              <Badge variant="outline">
                {isFull
                  ? t('settings.agent.toolset.fullBadge')
                  : t('settings.agent.toolset.coreBadge')}
              </Badge>
            </div>
            <CardDescription>{t('settings.agent.toolset.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch
                aria-label={t('settings.agent.toolset.full')}
                checked={isFull}
                disabled={pending}
                className="mt-0.5"
                onCheckedChange={(checked) => {
                  void setFull(checked);
                }}
              />
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">{t('settings.agent.toolset.full')}</span>
                <span className="text-sm text-muted-foreground">
                  {t('settings.agent.toolset.fullDescription')}
                </span>
              </span>
            </label>
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}
