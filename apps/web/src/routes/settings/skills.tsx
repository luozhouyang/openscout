import { apiClient } from '../../lib/api-client';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@openscout/ui/components/card';
import { Skeleton } from '@openscout/ui/components/skeleton';
import type { Skill } from '@openscout/contracts';
import { CircleAlert, RefreshCw, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { Switch } from '@openscout/ui/components/switch';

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

function SkillRow({
  skill,
  pending,
  onToggle,
}: {
  skill: Skill;
  pending: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  const t = useT();
  const shadowed = skill.shadowedBy !== undefined;
  const sourceLabel =
    skill.source === 'builtin'
      ? t('settings.skills.source.builtin')
      : t('settings.skills.source.global');

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{skill.name}</CardTitle>
          <Badge variant="outline">{sourceLabel}</Badge>
          {shadowed ? <Badge variant="secondary">{t('settings.skills.shadowed')}</Badge> : null}
          <div className="ml-auto flex items-center gap-2">
            <Switch
              aria-label={skill.name}
              checked={skill.enabled}
              disabled={shadowed || skill.id === undefined || pending}
              onCheckedChange={(checked) => {
                onToggle(checked);
              }}
            />
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{skill.description}</p>
        {skill.path === undefined ? null : (
          <code className="block break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs text-foreground">
            {skill.path}
          </code>
        )}
      </CardContent>
    </Card>
  );
}

export function SkillsSettingsPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useApiQuery('skills.list');
  const [refreshing, setRefreshing] = useState(false);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    setActionError(undefined);
    try {
      await apiClient.skills.refresh(undefined);
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.skills.error.title')));
    } finally {
      setRefreshing(false);
    }
  };

  const toggle = async (skill: Skill, enabled: boolean): Promise<void> => {
    if (skill.id === undefined) {
      return;
    }
    const id = skill.id;
    setActionError(undefined);
    setPendingIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    try {
      await apiClient.skills.setEnabled({ id, enabled });
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.skills.error.title')));
    } finally {
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const skills = data ?? [];

  return (
    <PageShell>
      <PageHeader
        title={t('settings.skills.title')}
        description={t('settings.skills.description')}
        actions={
          <Button size="sm" variant="outline" disabled={refreshing} onClick={() => void refresh()}>
            <RefreshCw aria-hidden="true" />
            {t('settings.skills.refresh')}
          </Button>
        }
      />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.skills.error.title')}</AlertTitle>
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
              {t('settings.skills.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.skills.error.title')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.skills.title')}
          className="h-32 w-full rounded-xl"
        />
      ) : data !== undefined && skills.length === 0 ? (
        <EmptyState
          icon={Sparkles}
          title={t('settings.skills.empty.title')}
          description={t('settings.skills.empty.description')}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {skills.map((skill) => (
            <SkillRow
              key={skill.id ?? `${skill.source}:${skill.name}`}
              skill={skill}
              pending={skill.id !== undefined && pendingIds.has(skill.id)}
              onToggle={(enabled) => {
                void toggle(skill, enabled);
              }}
            />
          ))}
        </div>
      )}
    </PageShell>
  );
}
