import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import type { IntegrationConnection, IntegrationProvider } from '@openscout/contracts';
import { useState, type FormEvent } from 'react';
import { useT } from '../../i18n';
import { IntegrationsService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

function describeError(error: unknown, fallback: string): string {
  if (isBindingError(error)) return error.message === '' ? error.code : error.message;
  if (error instanceof Error && error.message !== '') return error.message;
  return fallback;
}

interface ConnectionFormDialogProps {
  provider: IntegrationProvider;
  connection?: IntegrationConnection | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (label: string) => Promise<void> | void;
}

export function ConnectionFormDialog({
  provider,
  connection,
  open,
  onOpenChange,
  onSaved,
}: ConnectionFormDialogProps) {
  const t = useT();
  const authFields = provider.auth.fields ?? [];
  const singleAPIKeyField = authFields.length === 1 && authFields[0]?.key === 'apiKey';
  const [label, setLabel] = useState(connection?.label ?? provider.name);
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | undefined>(
    undefined,
  );

  const filledCredentials = (): Record<string, string> => {
    const filled: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(credentialValues)) {
      const value = rawValue.trim();
      if (value !== '') filled[key] = value;
    }
    return filled;
  };

  const credentialPayload = (): { apiKey?: string; credentials?: Record<string, string> } => {
    const filled = filledCredentials();
    if (singleAPIKeyField) {
      const apiKey = filled.apiKey;
      return apiKey === undefined ? {} : { apiKey };
    }
    return Object.keys(filled).length === 0 ? {} : { credentials: filled };
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);
    if (label.trim() === '') {
      setFormError(t('integrations.form.labelRequired'));
      return;
    }
    if (connection === undefined) {
      const missingRequired = authFields.some(
        (field) => field.required && (credentialValues[field.key] ?? '').trim() === '',
      );
      if (missingRequired || authFields.length === 0) {
        setFormError(
          singleAPIKeyField || authFields.length === 0
            ? t('integrations.form.apiKeyRequired')
            : t('integrations.form.credentialsRequired'),
        );
        return;
      }
    }
    setSubmitting(true);
    try {
      await IntegrationsService.SaveIntegrationConnection({
        ...(connection === undefined ? {} : { id: connection.id }),
        providerId: provider.id,
        label: label.trim(),
        ...credentialPayload(),
      });
      await onSaved(label.trim());
      onOpenChange(false);
    } catch (error) {
      setFormError(describeError(error, t('integrations.form.saveFailed')));
    } finally {
      setSubmitting(false);
    }
  };

  const handleTest = async (): Promise<void> => {
    setTestResult(undefined);
    setFormError(undefined);
    setTesting(true);
    try {
      const result = await IntegrationsService.TestIntegrationConnection({
        ...(connection === undefined ? {} : { connectionId: connection.id }),
        providerId: provider.id,
        ...credentialPayload(),
      });
      setTestResult(
        result.ok
          ? { ok: true, text: t('integrations.form.testOk', { latency: result.latencyMs ?? 0 }) }
          : {
              ok: false,
              text: t('integrations.form.testError', {
                error: result.error ?? t('integrations.form.testFailed'),
              }),
            },
      );
    } catch (error) {
      setTestResult({
        ok: false,
        text: t('integrations.form.testError', {
          error: describeError(error, t('integrations.form.testFailed')),
        }),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {connection === undefined
              ? t('integrations.form.createTitle', { name: provider.name })
              : t('integrations.form.editTitle', { name: provider.name })}
          </DialogTitle>
          <DialogDescription>
            {connection === undefined
              ? t('integrations.form.createDescription', { name: provider.name })
              : t('integrations.form.editDescription')}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="integration-label">{t('integrations.form.label')}</Label>
            <Input
              id="integration-label"
              value={label}
              placeholder={t('integrations.form.labelPlaceholder')}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>
          {authFields.map((field) => {
            const legacyAPIKey = field.key === 'apiKey';
            const inputId = `integration-credential-${field.key}`;
            const labelText = legacyAPIKey ? t('integrations.form.apiKey') : field.label;
            const placeholder = legacyAPIKey
              ? connection === undefined
                ? t('integrations.form.apiKeyPlaceholder')
                : t('integrations.form.apiKeyEditPlaceholder')
              : connection === undefined
                ? field.placeholder ||
                  t('integrations.form.fieldPlaceholder', { field: field.label })
                : t('integrations.form.fieldEditPlaceholder', { field: field.label });
            const hint = field.hint || (legacyAPIKey ? t('integrations.form.apiKeyHint') : '');
            return (
              <div key={field.key} className="flex flex-col gap-1.5">
                <Label htmlFor={inputId}>{labelText}</Label>
                <Input
                  id={inputId}
                  type={field.secret ? 'password' : 'text'}
                  autoComplete="off"
                  value={credentialValues[field.key] ?? ''}
                  placeholder={placeholder}
                  onChange={(event) =>
                    setCredentialValues((current) => ({
                      ...current,
                      [field.key]: event.target.value,
                    }))
                  }
                />
                {hint === '' ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
              </div>
            );
          })}
          <section className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-medium">{t('integrations.form.pricingTitle')}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{provider.pricing.detail}</p>
          </section>
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              {t('integrations.form.categories')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {provider.categories.map((category) => (
                <Badge key={category} variant="secondary">
                  {t(`integrations.category.${category}`)}
                </Badge>
              ))}
            </div>
          </div>
          {testResult === undefined ? null : (
            <Alert variant={testResult.ok ? undefined : 'destructive'}>
              <AlertTitle>
                {testResult.ok ? t('integrations.form.test') : t('integrations.form.errorTitle')}
              </AlertTitle>
              <AlertDescription>{testResult.text}</AlertDescription>
            </Alert>
          )}
          {formError === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{t('integrations.form.errorTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleTest()}
              disabled={testing || submitting}
            >
              {testing ? t('integrations.form.testing') : t('integrations.form.test')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('integrations.form.cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? t('integrations.form.saving') : t('integrations.form.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
