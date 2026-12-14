import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Checkbox } from '@product-scout/ui/components/checkbox';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import type { AiProvider, AiProviderKind, AiProviderUpsert } from '@product-scout/contracts';
import { CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { SelectField } from '../../components/select-field';
import { useT } from '../../i18n';
import { isIpcClientError } from '../../lib/ipc';

const KIND_OPTIONS: readonly { value: AiProviderKind; labelKey: string }[] = [
  { value: 'openai', labelKey: 'settingsProviders.kind.openai' },
  { value: 'anthropic', labelKey: 'settingsProviders.kind.anthropic' },
  { value: 'opencode', labelKey: 'settingsProviders.kind.opencode' },
  { value: 'openai_compatible', labelKey: 'settingsProviders.kind.openaiCompatible' },
  { value: 'ollama', labelKey: 'settingsProviders.kind.ollama' },
];

function describeError(error: unknown, fallback: string): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

function isValidBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface AiProviderFormProps {
  /** Existing provider when editing; omit to create a new one. */
  provider?: AiProvider;
  /** True while the parent persists the saved provider. */
  submitting?: boolean;
  onSave: (input: AiProviderUpsert) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Create/edit form for a saved AI provider.
 *
 * The API key is write-only: the contract never returns it, the input starts
 * empty and is a password field, and a blank value is omitted from the save so
 * the existing secret is preserved.
 */
export function AiProviderForm({
  provider,
  submitting = false,
  onSave,
  onCancel,
}: AiProviderFormProps) {
  const t = useT();
  const [name, setName] = useState(provider?.name ?? '');
  const [kind, setKind] = useState<AiProviderKind>(provider?.kind ?? 'openai');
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

    if (trimmedName === '') {
      setFormError(t('settingsProviders.form.nameRequired'));
      return;
    }
    if (trimmedModel === '') {
      setFormError(t('settingsProviders.form.modelRequired'));
      return;
    }
    if (trimmedBaseUrl !== '' && !isValidBaseUrl(trimmedBaseUrl)) {
      setFormError(t('settingsProviders.form.baseUrlInvalid'));
      return;
    }

    const trimmedKey = apiKey.trim();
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
      // Never keep the secret in renderer state once it is persisted.
      setApiKey('');
    } catch (error) {
      setFormError(describeError(error, t('settingsProviders.form.saveFailed')));
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {provider === undefined
            ? t('settingsProviders.form.createTitle')
            : t('settingsProviders.form.editTitle', { name: provider.name })}
        </CardTitle>
        <CardDescription>
          {provider === undefined
            ? t('settingsProviders.form.createDescription')
            : t('settingsProviders.form.editDescription')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-name">{t('settingsProviders.form.name')}</Label>
              <Input
                id="ai-provider-name"
                value={name}
                placeholder={t('settingsProviders.form.namePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <SelectField
              id="ai-provider-kind"
              label={t('settingsProviders.form.kind')}
              value={kind}
              onValueChange={(value) => {
                setKind(value as AiProviderKind);
              }}
              options={KIND_OPTIONS.map((option) => ({
                value: option.value,
                label: t(option.labelKey),
              }))}
            />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-base-url">{t('settingsProviders.form.baseUrl')}</Label>
              <Input
                id="ai-provider-base-url"
                value={baseUrl}
                placeholder={t('settingsProviders.form.baseUrlPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {provider === undefined && kind === 'opencode' ? (
                  t('settingsProviders.form.baseUrlHintOpenCode')
                ) : provider === undefined ? (
                  t('settingsProviders.form.baseUrlHintCreate')
                ) : provider.baseUrl === undefined || provider.baseUrl === '' ? (
                  t('settingsProviders.form.baseUrlHintNoSaved')
                ) : (
                  <>
                    {t('settingsProviders.form.baseUrlCurrentPrefix')}{' '}
                    <code className="break-all font-mono text-[0.7rem] text-foreground">
                      {provider.baseUrl}
                    </code>
                    {t('settingsProviders.form.baseUrlCurrentSuffix')}
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ai-provider-model">{t('settingsProviders.form.model')}</Label>
              <Input
                id="ai-provider-model"
                value={model}
                placeholder={t('settingsProviders.form.modelPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onChange={(event) => setModel(event.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="ai-provider-api-key">{t('settingsProviders.form.apiKey')}</Label>
              {provider === undefined ? null : (
                <Badge variant={provider.hasApiKey ? 'default' : 'secondary'}>
                  {provider.hasApiKey
                    ? t('settingsProviders.card.keyConfigured')
                    : t('settingsProviders.card.keyMissing')}
                </Badge>
              )}
            </div>
            <Input
              id="ai-provider-api-key"
              type="password"
              value={apiKey}
              placeholder={
                provider !== undefined && provider.hasApiKey
                  ? t('settingsProviders.form.keyPlaceholderKeep')
                  : t('settingsProviders.form.keyPlaceholderOptional')
              }
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {provider !== undefined && provider.hasApiKey
                ? t('settingsProviders.form.keyHintKeep')
                : t('settingsProviders.form.keyHintNew')}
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
            {t('settingsProviders.form.enabled')}
          </label>

          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('settingsProviders.form.errorTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-end gap-2">
          {onCancel === undefined ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={onCancel}
            >
              {t('settingsProviders.form.cancel')}
            </Button>
          )}
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting ? t('settingsProviders.form.saving') : t('settingsProviders.form.save')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
