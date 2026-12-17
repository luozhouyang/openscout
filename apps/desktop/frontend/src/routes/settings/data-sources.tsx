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
import { Skeleton } from '@openscout/ui/components/skeleton';
import type { DataSource, DataSourceUpsert } from '@openscout/contracts';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { DataSourceForm, summarizeConfig } from '../../features/settings/data-source-settings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { DataSourcesService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

type FormMode = { kind: 'create' } | { kind: 'edit'; sourceId: string };

type Notice =
  | { kind: 'saved'; name: string }
  | { kind: 'deleted'; name: string }
  | { kind: 'delete-missing'; name: string }
  | { kind: 'delete-error'; message: string };

/** True when a refetched list no longer contains the given id. */
function isRowGone<T extends { id: string }>(result: unknown, id: string): boolean {
  const rows = (result as { data?: T[] } | undefined)?.data;
  return !(Array.isArray(rows) && rows.some((row) => row.id === id));
}

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

function DataSourceCard({
  source,
  confirmingDelete,
  deleting,
  deleteDisabled,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  source: DataSource;
  confirmingDelete: boolean;
  deleting: boolean;
  deleteDisabled: boolean;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const t = useT();
  const hasConfig = Object.keys(source.config).length > 0;

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{source.name}</CardTitle>
          <Badge variant="outline">{source.sourceType}</Badge>
          <Badge variant={source.enabled ? 'default' : 'secondary'}>
            {source.enabled
              ? t('settings.dataSources.card.enabled')
              : t('settings.dataSources.card.disabled')}
          </Badge>
        </div>
        <CardDescription>
          {t('settings.dataSources.card.configLabel')}{' '}
          {hasConfig ? (
            <code className="break-all font-mono text-xs text-foreground">
              {summarizeConfig(source.config)}
            </code>
          ) : (
            <span>{t('settings.dataSources.card.emptyConfig')}</span>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {confirmingDelete ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('settings.dataSources.delete.confirmTitle')}</AlertTitle>
            <AlertDescription>
              <p>{t('settings.dataSources.delete.confirmDescription', { name: source.name })}</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  aria-label={t('settings.dataSources.delete.cancelLabel', { name: source.name })}
                  onClick={onCancelDelete}
                >
                  {t('settings.dataSources.delete.cancel')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={deleting}
                  aria-label={t('settings.dataSources.delete.confirmLabel', { name: source.name })}
                  onClick={onConfirmDelete}
                >
                  {deleting
                    ? t('settings.dataSources.delete.deleting')
                    : t('settings.dataSources.delete.confirm')}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-label={t('settings.dataSources.card.editLabel', { name: source.name })}
          onClick={onEdit}
        >
          {t('settings.dataSources.card.edit')}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          aria-label={t('settings.dataSources.card.deleteLabel', { name: source.name })}
          disabled={deleteDisabled || deleting}
          onClick={onRequestDelete}
        >
          {t('settings.dataSources.card.delete')}
        </Button>
      </CardFooter>
    </Card>
  );
}

export function DataSourcesSettingsPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['dataSources', 'list'], () =>
    DataSourcesService.ListDataSources(),
  );
  const [formMode, setFormMode] = useState<FormMode | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | undefined>(undefined);
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);

  const sources = (data ?? []) as DataSource[];
  const enabledCount = sources.filter((source) => source.enabled).length;
  const editingSource =
    formMode?.kind === 'edit'
      ? sources.find((source) => source.id === formMode.sourceId)
      : undefined;

  const closeForm = (): void => {
    setFormMode(undefined);
  };

  const handleSave = async (input: DataSourceUpsert): Promise<void> => {
    setSaving(true);
    setNotice(undefined);
    try {
      const saved = await DataSourcesService.SaveDataSource(
        input as Parameters<typeof DataSourcesService.SaveDataSource>[0],
      );
      setFormMode(undefined);
      setNotice({ kind: 'saved', name: saved.name });
      try {
        await refetch();
      } catch {
        // The source is already persisted; the query reports list errors itself.
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (source: DataSource): Promise<void> => {
    setDeletingId(source.id);
    setNotice(undefined);
    try {
      const result = await DataSourcesService.DeleteDataSource({ id: source.id });
      setConfirmDeleteId(undefined);
      // Always refetch: the row must disappear whether the store reported a
      // delete or the source was already gone.
      let gone = false;
      try {
        gone = isRowGone<DataSource>(await refetch(), source.id);
      } catch {
        // The mutation was accepted; the query reports list errors itself.
      }
      if (result.deleted) {
        setNotice({ kind: 'deleted', name: source.name });
      } else if (gone) {
        setNotice({ kind: 'delete-missing', name: source.name });
      } else {
        setNotice({
          kind: 'delete-error',
          message: t('settings.dataSources.delete.failedFallback'),
        });
      }
    } catch (caught) {
      setNotice({
        kind: 'delete-error',
        message: describeError(caught, t('settings.dataSources.delete.failedFallback')),
      });
    } finally {
      setDeletingId(undefined);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('settings.dataSources.title')}
        description={t('settings.dataSources.description')}
        actions={
          <>
            {sources.length === 0 ? null : (
              <Badge variant="outline">
                {t('settings.dataSources.page.enabledCount', {
                  enabled: enabledCount,
                  total: sources.length,
                })}
              </Badge>
            )}
            <Button
              size="sm"
              disabled={saving}
              onClick={() => {
                setNotice(undefined);
                setFormMode({ kind: 'create' });
              }}
            >
              {t('settings.dataSources.page.add')}
            </Button>
          </>
        }
      />

      {notice === undefined ? null : (
        <Alert variant={notice.kind === 'delete-error' ? 'destructive' : 'default'}>
          {notice.kind === 'delete-error' ? <CircleAlert /> : <CircleCheck />}
          <AlertTitle>
            {notice.kind === 'saved'
              ? t('settings.dataSources.notice.savedTitle')
              : notice.kind === 'deleted'
                ? t('settings.dataSources.notice.deletedTitle')
                : notice.kind === 'delete-missing'
                  ? t('settings.dataSources.notice.deleteMissingTitle')
                  : t('settings.dataSources.notice.deleteFailedTitle')}
          </AlertTitle>
          <AlertDescription>
            {notice.kind === 'saved'
              ? t('settings.dataSources.notice.saved', { name: notice.name })
              : notice.kind === 'deleted'
                ? t('settings.dataSources.notice.deleted', { name: notice.name })
                : notice.kind === 'delete-missing'
                  ? t('settings.dataSources.notice.deleteMissing', { name: notice.name })
                  : notice.message}
          </AlertDescription>
        </Alert>
      )}

      {formMode === undefined ? null : (
        <DataSourceForm
          key={formMode.kind === 'edit' ? formMode.sourceId : 'new-data-source'}
          {...(editingSource === undefined ? {} : { source: editingSource })}
          submitting={saving}
          onSave={handleSave}
          onCancel={closeForm}
        />
      )}

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.dataSources.error.title')}</AlertTitle>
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
              {t('settings.dataSources.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.dataSources.loading.label')}
          className="h-40 w-full rounded-xl"
        />
      ) : data !== undefined && sources.length === 0 ? (
        <EmptyState
          title={t('settings.dataSources.empty.title')}
          description={t('settings.dataSources.empty.description')}
          action={
            <Button
              size="sm"
              disabled={saving}
              onClick={() => {
                setNotice(undefined);
                setFormMode({ kind: 'create' });
              }}
            >
              {t('settings.dataSources.empty.action')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {sources.map((source) => (
            <DataSourceCard
              key={source.id}
              source={source}
              confirmingDelete={confirmDeleteId === source.id}
              deleting={deletingId === source.id}
              deleteDisabled={deletingId !== undefined && deletingId !== source.id}
              onEdit={() => {
                setNotice(undefined);
                setFormMode({ kind: 'edit', sourceId: source.id });
              }}
              onRequestDelete={() => {
                setNotice(undefined);
                setConfirmDeleteId(source.id);
              }}
              onCancelDelete={() => {
                setConfirmDeleteId(undefined);
              }}
              onConfirmDelete={() => {
                void handleDelete(source);
              }}
            />
          ))}
        </div>
      )}
    </PageShell>
  );
}
