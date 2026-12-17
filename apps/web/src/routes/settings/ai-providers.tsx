import { apiClient } from '../../lib/api-client';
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
import type {
  AiProvider,
  AiProviderKind,
  AiProviderUpsert,
  AiTestProviderResult,
} from '@openscout/contracts';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useRef, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { Checkbox } from '@openscout/ui/components/checkbox';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { AiProviderForm } from '../../features/settings/ai-provider-form';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT, type TranslateFunction } from '../../i18n';
import { isIpcClientError } from '../../lib/ipc';

type FormMode = { kind: 'create' } | { kind: 'edit'; providerId: string };

type TestState =
  | { status: 'running' }
  | { status: 'ok'; latencyMs?: number }
  | { status: 'error'; message: string };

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

const KIND_KEYS: Record<AiProviderKind, string> = {
  openai: 'settingsProviders.kind.openai',
  anthropic: 'settingsProviders.kind.anthropic',
  opencode: 'settingsProviders.kind.opencode',
  openai_compatible: 'settingsProviders.kind.openaiCompatible',
  ollama: 'settingsProviders.kind.ollama',
};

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
 * Defense in depth: the backend already redacts provider errors, but a
 * malformed provider response must never put a key on screen.
 */
function redactSecrets(message: string): string {
  return message
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***')
    .replace(/([?&](?:api[_-]?key|key|token)=)[^&\s]+/gi, '$1***');
}

function testFailureMessage(result: AiTestProviderResult, t: TranslateFunction): string {
  const error = result.error?.trim() ?? '';
  return redactSecrets(error === '' ? t('settingsProviders.test.noResponse') : error);
}

function TestResult({ state }: { state: TestState | undefined }) {
  const t = useT();
  if (state === undefined || state.status === 'running') {
    return null;
  }
  if (state.status === 'ok') {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground">
        <CircleCheck aria-hidden="true" className="size-4 text-primary" />
        {state.latencyMs === undefined
          ? t('settingsProviders.test.connected')
          : t('settingsProviders.test.connectedIn', { latency: state.latencyMs })}
      </p>
    );
  }
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertTitle>{t('settingsProviders.test.failedTitle')}</AlertTitle>
      <AlertDescription>{state.message}</AlertDescription>
    </Alert>
  );
}

function ProviderCard({
  provider,
  testState,
  confirmingDelete,
  deleting,
  deleteDisabled,
  onEdit,
  onTest,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  provider: AiProvider;
  testState: TestState | undefined;
  confirmingDelete: boolean;
  deleting: boolean;
  deleteDisabled: boolean;
  onEdit: () => void;
  onTest: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const t = useT();
  const testing = testState?.status === 'running';

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{provider.name}</CardTitle>
          <Badge variant="outline">{t(KIND_KEYS[provider.kind])}</Badge>
          <Badge variant={provider.enabled ? 'default' : 'secondary'}>
            {provider.enabled
              ? t('settingsProviders.card.enabled')
              : t('settingsProviders.card.disabled')}
          </Badge>
          <Badge variant={provider.hasApiKey ? 'default' : 'secondary'}>
            {provider.hasApiKey
              ? t('settingsProviders.card.keyConfigured')
              : t('settingsProviders.card.keyMissing')}
          </Badge>
        </div>
        <CardDescription>
          {t('settingsProviders.card.modelLabel')}{' '}
          <code className="font-mono text-xs text-foreground">{provider.model}</code>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t('settingsProviders.card.baseUrlLabel')}{' '}
          {provider.baseUrl === undefined ? (
            t('settingsProviders.card.providerDefault')
          ) : (
            <code className="break-all font-mono text-xs text-foreground">{provider.baseUrl}</code>
          )}
        </p>
        <TestResult state={testState} />
        {confirmingDelete ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('settingsProviders.delete.confirmTitle')}</AlertTitle>
            <AlertDescription>
              <p>{t('settingsProviders.delete.confirmDescription', { name: provider.name })}</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  aria-label={t('settingsProviders.delete.cancelLabel', { name: provider.name })}
                  onClick={onCancelDelete}
                >
                  {t('settingsProviders.delete.cancel')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={deleting}
                  aria-label={t('settingsProviders.delete.confirmLabel', { name: provider.name })}
                  onClick={onConfirmDelete}
                >
                  {deleting
                    ? t('settingsProviders.delete.deleting')
                    : t('settingsProviders.delete.confirm')}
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
          aria-label={t('settingsProviders.card.editLabel', { name: provider.name })}
          onClick={onEdit}
        >
          {t('settingsProviders.card.edit')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={t('settingsProviders.card.testLabel', { name: provider.name })}
          disabled={testing}
          onClick={onTest}
        >
          {testing ? t('settingsProviders.card.testing') : t('settingsProviders.card.test')}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          aria-label={t('settingsProviders.card.deleteLabel', { name: provider.name })}
          disabled={deleteDisabled || deleting}
          onClick={onRequestDelete}
        >
          {t('settingsProviders.card.delete')}
        </Button>
      </CardFooter>
    </Card>
  );
}

export function AiProvidersSettingsPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useApiQuery('ai.listProviders');
  const [formMode, setFormMode] = useState<FormMode | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | undefined>(undefined);
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
  const [testStates, setTestStates] = useState<Record<string, TestState>>({});
  /** Per-provider test run counter; bumping it discards in-flight results. */
  const testSequences = useRef<Record<string, number>>({});

  const providers = data ?? [];
  const editingProvider =
    formMode?.kind === 'edit'
      ? providers.find((provider) => provider.id === formMode.providerId)
      : undefined;

  const closeForm = (): void => {
    setFormMode(undefined);
  };

  const clearTestState = (providerId: string): void => {
    testSequences.current[providerId] = (testSequences.current[providerId] ?? 0) + 1;
    setTestStates((previous) => {
      if (!(providerId in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[providerId];
      return next;
    });
  };

  const handleSave = async (input: AiProviderUpsert): Promise<void> => {
    setSaving(true);
    setNotice(undefined);
    try {
      const saved = await apiClient.ai.saveProvider(input);
      // The saved configuration invalidates any result from an earlier test.
      clearTestState(saved.id);
      setFormMode(undefined);
      setNotice({ kind: 'saved', name: saved.name });
      try {
        await refetch();
      } catch {
        // The provider is already persisted; the query reports list errors itself.
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (provider: AiProvider): Promise<void> => {
    setDeletingId(provider.id);
    setNotice(undefined);
    try {
      const result = await apiClient.ai.deleteProvider({ providerId: provider.id });
      clearTestState(provider.id);
      setConfirmDeleteId(undefined);
      // Always refetch: the row must disappear whether the store reported a
      // delete or the metadata was already gone.
      let gone = false;
      try {
        gone = isRowGone<AiProvider>(await refetch(), provider.id);
      } catch {
        // The mutation was accepted; the query reports list errors itself.
      }
      if (result.deleted) {
        setNotice({ kind: 'deleted', name: provider.name });
      } else if (gone) {
        setNotice({ kind: 'delete-missing', name: provider.name });
      } else {
        setNotice({
          kind: 'delete-error',
          message: t('settingsProviders.delete.failedFallback'),
        });
      }
    } catch (caught) {
      setNotice({
        kind: 'delete-error',
        message: redactSecrets(describeError(caught, t('settingsProviders.delete.failedFallback'))),
      });
    } finally {
      setDeletingId(undefined);
    }
  };

  const handleTest = async (provider: AiProvider): Promise<void> => {
    const sequence = (testSequences.current[provider.id] ?? 0) + 1;
    testSequences.current[provider.id] = sequence;
    setTestStates((previous) => ({ ...previous, [provider.id]: { status: 'running' } }));
    try {
      const result = await apiClient.ai.testProvider({ providerId: provider.id });
      if (testSequences.current[provider.id] !== sequence) {
        return;
      }
      setTestStates((previous) => ({
        ...previous,
        [provider.id]: result.ok
          ? {
              status: 'ok',
              ...(result.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
            }
          : { status: 'error', message: testFailureMessage(result, t) },
      }));
    } catch (caught) {
      if (testSequences.current[provider.id] !== sequence) {
        return;
      }
      setTestStates((previous) => ({
        ...previous,
        [provider.id]: {
          status: 'error',
          message: redactSecrets(describeError(caught, t('settingsProviders.test.failedFallback'))),
        },
      }));
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('settingsProviders.page.title')}
        description={t('settingsProviders.page.description')}
        actions={
          <Button
            size="sm"
            disabled={saving}
            onClick={() => {
              setNotice(undefined);
              setFormMode({ kind: 'create' });
            }}
          >
            {t('settingsProviders.page.addProvider')}
          </Button>
        }
      />

      {notice === undefined ? null : (
        <Alert variant={notice.kind === 'delete-error' ? 'destructive' : 'default'}>
          {notice.kind === 'delete-error' ? <CircleAlert /> : <CircleCheck />}
          <AlertTitle>
            {notice.kind === 'saved'
              ? t('settingsProviders.notice.savedTitle')
              : notice.kind === 'deleted'
                ? t('settingsProviders.notice.deletedTitle')
                : notice.kind === 'delete-missing'
                  ? t('settingsProviders.notice.deleteMissingTitle')
                  : t('settingsProviders.notice.deleteFailedTitle')}
          </AlertTitle>
          <AlertDescription>
            {notice.kind === 'saved'
              ? t('settingsProviders.notice.saved', { name: notice.name })
              : notice.kind === 'deleted'
                ? t('settingsProviders.notice.deleted', { name: notice.name })
                : notice.kind === 'delete-missing'
                  ? t('settingsProviders.notice.deleteMissing', { name: notice.name })
                  : notice.message}
          </AlertDescription>
        </Alert>
      )}

      {formMode === undefined ? null : (
        <AiProviderForm
          key={formMode.kind === 'edit' ? formMode.providerId : 'new-provider'}
          {...(editingProvider === undefined ? {} : { provider: editingProvider })}
          submitting={saving}
          onSave={handleSave}
          onCancel={closeForm}
        />
      )}

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settingsProviders.error.listTitle')}</AlertTitle>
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
              {t('settingsProviders.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settingsProviders.loading.label')}
          className="h-40 w-full rounded-xl"
        />
      ) : data !== undefined && providers.length === 0 ? (
        <EmptyState
          title={t('settingsProviders.empty.title')}
          description={t('settingsProviders.empty.description')}
          action={
            <Button
              size="sm"
              disabled={saving}
              onClick={() => {
                setNotice(undefined);
                setFormMode({ kind: 'create' });
              }}
            >
              {t('settingsProviders.empty.action')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              testState={testStates[provider.id]}
              confirmingDelete={confirmDeleteId === provider.id}
              deleting={deletingId === provider.id}
              deleteDisabled={deletingId !== undefined && deletingId !== provider.id}
              onEdit={() => {
                setNotice(undefined);
                setFormMode({ kind: 'edit', providerId: provider.id });
              }}
              onTest={() => {
                void handleTest(provider);
              }}
              onRequestDelete={() => {
                setNotice(undefined);
                setConfirmDeleteId(provider.id);
              }}
              onCancelDelete={() => {
                setConfirmDeleteId(undefined);
              }}
              onConfirmDelete={() => {
                void handleDelete(provider);
              }}
            />
          ))}
        </div>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('settingsProviders.data.title')}</CardTitle>
          <CardDescription>{t('settingsProviders.data.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">{t('settingsProviders.data.unavailable')}</p>
          <fieldset disabled className="flex flex-col gap-2 opacity-60">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox disabled />
              {t('settingsProviders.data.shareUsage')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox disabled />
              {t('settingsProviders.data.shareDiagnostics')}
            </label>
          </fieldset>
        </CardContent>
      </Card>
    </PageShell>
  );
}
