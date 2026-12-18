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
import { Checkbox } from '@openscout/ui/components/checkbox';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { Skeleton } from '@openscout/ui/components/skeleton';
import type {
  AiProvider,
  AiProviderKind,
  AiProviderUpsert,
  AiTestProviderResult,
} from '@openscout/contracts';
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { SelectField } from '../../components/select-field';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { AIProviderService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

type FormMode = { kind: 'create' } | { kind: 'edit'; providerId: string };

type Notice = { kind: 'saved' | 'deleted' | 'error'; name?: string; message?: string };

const PROVIDER_KINDS: readonly AiProviderKind[] = [
  'openai',
  'anthropic',
  'opencode',
  'openai_compatible',
  'ollama',
];

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

function AiProviderForm({
  provider,
  submitting,
  onSave,
  onCancel,
}: {
  provider?: AiProvider;
  submitting: boolean;
  onSave: (input: AiProviderUpsert) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(provider?.name ?? '');
  const [kind, setKind] = useState<AiProviderKind>(
    (provider?.kind as AiProviderKind | undefined) ?? 'openai',
  );
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [model, setModel] = useState(provider?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);
    const trimmedName = name.trim();
    const trimmedModel = model.trim();
    const trimmedBaseUrl = baseUrl.trim();
    const trimmedKey = apiKey.trim();
    if (trimmedName === '') {
      setFormError(t('settings.aiProviders.form.nameRequired'));
      return;
    }
    if (kind.trim() === '') {
      setFormError(t('settings.aiProviders.form.kindRequired'));
      return;
    }
    if (trimmedModel === '') {
      setFormError(t('settings.aiProviders.form.modelRequired'));
      return;
    }
    const input: AiProviderUpsert = {
      ...(provider === undefined ? {} : { id: provider.id }),
      name: trimmedName,
      kind,
      ...(trimmedBaseUrl === '' ? {} : { baseUrl: trimmedBaseUrl }),
      model: trimmedModel,
      ...(trimmedKey === '' ? {} : { apiKey: trimmedKey }),
      enabled,
    };
    try {
      await onSave(input);
    } catch (error) {
      setFormError(describeError(error, t('settings.aiProviders.form.saveFailed')));
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {provider === undefined
            ? t('settings.aiProviders.form.createTitle')
            : t('settings.aiProviders.form.editTitle', { name: provider.name })}
        </CardTitle>
        <CardDescription>
          {provider === undefined
            ? t('settings.aiProviders.form.createDescription')
            : t('settings.aiProviders.form.editDescription')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-name">{t('settings.aiProviders.form.name')}</Label>
              <Input
                id="ai-provider-name"
                value={name}
                placeholder={t('settings.aiProviders.form.namePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <SelectField
              id="ai-provider-kind"
              label={t('settings.aiProviders.form.kind')}
              value={kind}
              onValueChange={(value) => {
                setKind(value as AiProviderKind);
              }}
              options={PROVIDER_KINDS.map((value) => ({
                value,
                label: t(`settings.aiProviders.form.kind.${value}`),
              }))}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-base-url">{t('settings.aiProviders.form.baseUrl')}</Label>
              <Input
                id="ai-provider-base-url"
                value={baseUrl}
                placeholder={t('settings.aiProviders.form.baseUrlPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-model">{t('settings.aiProviders.form.model')}</Label>
              <Input
                id="ai-provider-model"
                value={model}
                placeholder={t('settings.aiProviders.form.modelPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setModel(event.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ai-provider-api-key">{t('settings.aiProviders.form.apiKey')}</Label>
            <Input
              id="ai-provider-api-key"
              type="password"
              value={apiKey}
              placeholder={
                provider?.hasApiKey === true
                  ? t('settings.aiProviders.form.apiKeyEditPlaceholder')
                  : t('settings.aiProviders.form.apiKeyPlaceholder')
              }
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t('settings.aiProviders.form.apiKeyHint')}
            </p>
          </div>
          <label
            className="flex cursor-pointer items-center gap-2 text-sm font-medium"
            htmlFor="ai-provider-enabled"
          >
            <Checkbox
              id="ai-provider-enabled"
              checked={enabled}
              onCheckedChange={(checked) => {
                setEnabled(checked);
              }}
            />
            {t('settings.aiProviders.form.enabled')}
          </label>
          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('settings.aiProviders.form.errorTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting}
            onClick={onCancel}
          >
            {t('settings.aiProviders.form.cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting
              ? t('settings.aiProviders.form.saving')
              : t('settings.aiProviders.form.save')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

export function AiProvidersSettingsPage() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['aiProviders', 'list'], () =>
    AIProviderService.ListProviders(),
  );
  const [formMode, setFormMode] = useState<FormMode | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [testingId, setTestingId] = useState<string | undefined>(undefined);
  const [testResults, setTestResults] = useState<Record<string, AiTestProviderResult>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | undefined>(undefined);
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);

  const providers = (data ?? []) as unknown as AiProvider[];
  const enabledCount = providers.filter((provider) => provider.enabled).length;
  const editingProvider =
    formMode?.kind === 'edit'
      ? providers.find((provider) => provider.id === formMode.providerId)
      : undefined;

  const closeForm = (): void => {
    setFormMode(undefined);
  };

  const handleSave = async (input: AiProviderUpsert): Promise<void> => {
    setSaving(true);
    setNotice(undefined);
    try {
      const saved = await AIProviderService.SaveProvider(
        input as unknown as Parameters<typeof AIProviderService.SaveProvider>[0],
      );
      setFormMode(undefined);
      setNotice({ kind: 'saved', name: (saved as unknown as AiProvider).name });
      try {
        await refetch();
      } catch {
        // The provider is persisted; the query reports list errors itself.
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (provider: AiProvider): Promise<void> => {
    setTestingId(provider.id);
    setTestResults((previous) => {
      const next = { ...previous };
      delete next[provider.id];
      return next;
    });
    try {
      const result = (await AIProviderService.TestProvider({
        providerId: provider.id,
      })) as unknown as AiTestProviderResult;
      setTestResults((previous) => ({ ...previous, [provider.id]: result }));
    } catch (caught) {
      setTestResults((previous) => ({
        ...previous,
        [provider.id]: {
          ok: false,
          error: describeError(caught, t('settings.aiProviders.card.testFailed')),
        },
      }));
    } finally {
      setTestingId(undefined);
    }
  };

  const handleDelete = async (provider: AiProvider): Promise<void> => {
    setDeletingId(provider.id);
    setNotice(undefined);
    try {
      await AIProviderService.DeleteProvider({ providerId: provider.id });
      setConfirmDeleteId(undefined);
      setNotice({ kind: 'deleted', name: provider.name });
      try {
        await refetch();
      } catch {
        // The provider is deleted; the query reports list errors itself.
      }
    } catch (caught) {
      setNotice({
        kind: 'error',
        message: describeError(caught, t('settings.aiProviders.delete.failedFallback')),
      });
    } finally {
      setDeletingId(undefined);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('settings.aiProviders.title')}
        description={t('settings.aiProviders.description')}
        actions={
          <>
            {providers.length === 0 ? null : (
              <Badge variant="outline">
                {t('settings.aiProviders.page.enabledCount', {
                  enabled: enabledCount,
                  total: providers.length,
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
              {t('settings.aiProviders.page.add')}
            </Button>
          </>
        }
      />

      {notice === undefined ? null : (
        <Alert variant={notice.kind === 'error' ? 'destructive' : 'default'}>
          {notice.kind === 'error' ? <CircleAlert /> : <CircleCheck />}
          <AlertTitle>
            {notice.kind === 'saved'
              ? t('settings.aiProviders.notice.savedTitle')
              : notice.kind === 'deleted'
                ? t('settings.aiProviders.notice.deletedTitle')
                : t('settings.aiProviders.notice.errorTitle')}
          </AlertTitle>
          <AlertDescription>
            {notice.kind === 'saved'
              ? t('settings.aiProviders.notice.saved', { name: notice.name ?? '' })
              : notice.kind === 'deleted'
                ? t('settings.aiProviders.notice.deleted', { name: notice.name ?? '' })
                : (notice.message ?? '')}
          </AlertDescription>
        </Alert>
      )}

      {formMode === undefined ? null : (
        <AiProviderForm
          key={formMode.kind === 'edit' ? formMode.providerId : 'new-ai-provider'}
          {...(editingProvider === undefined ? {} : { provider: editingProvider })}
          submitting={saving}
          onSave={handleSave}
          onCancel={closeForm}
        />
      )}

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.aiProviders.error.title')}</AlertTitle>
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
              {t('settings.aiProviders.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.aiProviders.loading.label')}
          className="h-40 w-full rounded-xl"
        />
      ) : data !== undefined && providers.length === 0 ? (
        <EmptyState
          title={t('settings.aiProviders.empty.title')}
          description={t('settings.aiProviders.empty.description')}
          action={
            <Button
              size="sm"
              disabled={saving}
              onClick={() => {
                setNotice(undefined);
                setFormMode({ kind: 'create' });
              }}
            >
              {t('settings.aiProviders.empty.action')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {providers.map((provider) => {
            const testResult = testResults[provider.id];
            const testing = testingId === provider.id;
            return (
              <Card key={provider.id} size="sm">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>{provider.name}</CardTitle>
                    <Badge variant="outline">{provider.kind}</Badge>
                    <Badge variant={provider.enabled ? 'default' : 'secondary'}>
                      {provider.enabled
                        ? t('settings.aiProviders.card.enabled')
                        : t('settings.aiProviders.card.disabled')}
                    </Badge>
                    <Badge variant={provider.hasApiKey ? 'outline' : 'secondary'}>
                      {provider.hasApiKey
                        ? t('settings.aiProviders.card.keyConfigured')
                        : t('settings.aiProviders.card.keyMissing')}
                    </Badge>
                  </div>
                  <CardDescription>
                    <span>
                      {t('settings.aiProviders.card.model')}:{' '}
                      <code className="font-mono text-xs text-foreground">{provider.model}</code>
                    </span>
                    {provider.baseUrl === undefined ? null : (
                      <>
                        {' · '}
                        <span>
                          {t('settings.aiProviders.card.baseUrl')}:{' '}
                          <code className="font-mono text-xs text-foreground">
                            {provider.baseUrl}
                          </code>
                        </span>
                      </>
                    )}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {confirmDeleteId === provider.id ? (
                    <Alert variant="destructive">
                      <CircleAlert />
                      <AlertTitle>{t('settings.aiProviders.delete.confirmTitle')}</AlertTitle>
                      <AlertDescription>
                        <p>
                          {t('settings.aiProviders.delete.confirmDescription', {
                            name: provider.name,
                          })}
                        </p>
                        <div className="mt-3 flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={deletingId === provider.id}
                            onClick={() => setConfirmDeleteId(undefined)}
                          >
                            {t('settings.aiProviders.delete.cancel')}
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={deletingId === provider.id}
                            onClick={() => void handleDelete(provider)}
                          >
                            {deletingId === provider.id
                              ? t('settings.aiProviders.delete.deleting')
                              : t('settings.aiProviders.delete.confirm')}
                          </Button>
                        </div>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {testResult === undefined ? null : (
                    <Alert variant={testResult.ok ? 'default' : 'destructive'}>
                      {testResult.ok ? <CircleCheck /> : <CircleAlert />}
                      <AlertDescription>
                        {testResult.ok
                          ? t('settings.aiProviders.card.testOk', {
                              latency:
                                testResult.latencyMs === undefined
                                  ? ''
                                  : t('settings.aiProviders.card.testLatency', {
                                      latency: testResult.latencyMs,
                                    }),
                            })
                          : `${t('settings.aiProviders.card.testFailed')}${testResult.error === undefined || testResult.error === '' ? '' : `: ${testResult.error}`}`}
                      </AlertDescription>
                    </Alert>
                  )}
                </CardContent>
                <CardFooter className="justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={testingId !== undefined}
                    aria-label={t('settings.aiProviders.card.testLabel', { name: provider.name })}
                    onClick={() => void handleTest(provider)}
                  >
                    {testing ? (
                      <LoaderCircle
                        data-icon="inline-start"
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    ) : null}
                    {testing
                      ? t('settings.aiProviders.card.testing')
                      : t('settings.aiProviders.card.test')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={t('settings.aiProviders.card.editLabel', { name: provider.name })}
                    onClick={() => {
                      setNotice(undefined);
                      setFormMode({ kind: 'edit', providerId: provider.id });
                    }}
                  >
                    {t('settings.aiProviders.card.edit')}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={deletingId !== undefined && deletingId !== provider.id}
                    aria-label={t('settings.aiProviders.card.deleteLabel', { name: provider.name })}
                    onClick={() => {
                      setNotice(undefined);
                      setConfirmDeleteId(provider.id);
                    }}
                  >
                    {t('settings.aiProviders.card.delete')}
                  </Button>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}
