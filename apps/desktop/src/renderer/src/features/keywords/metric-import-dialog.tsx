import type { KeywordMetricImportRequest } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@product-scout/ui/components/dialog';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { Textarea } from '@product-scout/ui/components/textarea';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { SelectField } from '../../components/select-field';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

interface FieldErrors {
  content?: string;
  sourceId?: string;
  method?: string;
  url?: string;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Import dialog for externally sourced keyword metrics. */
export function MetricImportDialog() {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const [content, setContent] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [method, setMethod] = useState('');
  const [url, setUrl] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{
    inserted: number;
    updated: number;
    unchanged: number;
    skipped: number;
    warnings: string[];
  } | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  const resetFeedback = (): void => {
    setFieldErrors({});
    setResult(null);
    setError(undefined);
  };

  const validate = (): KeywordMetricImportRequest | undefined => {
    const errors: FieldErrors = {};
    const trimmedContent = content.trim();
    const trimmedSourceId = sourceId.trim();
    const trimmedMethod = method.trim();
    const trimmedUrl = url.trim();
    if (trimmedContent === '') {
      errors.content = t('keywords.import.validation.content');
    }
    if (!SOURCE_ID_PATTERN.test(trimmedSourceId)) {
      errors.sourceId = t('keywords.import.validation.sourceId');
    }
    if (trimmedMethod === '') {
      errors.method = t('keywords.import.validation.method');
    }
    if (trimmedUrl !== '' && !isValidHttpUrl(trimmedUrl)) {
      errors.url = t('keywords.import.validation.url');
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return undefined;
    }
    return {
      format,
      content,
      source: {
        id: trimmedSourceId,
        method: trimmedMethod,
        ...(trimmedUrl === '' ? {} : { url: trimmedUrl }),
      },
    };
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    resetFeedback();
    const input = validate();
    if (input === undefined) {
      return;
    }
    setPending(true);
    try {
      const response = await invokeIpc('keywords.importMetrics', input);
      setResult(response);
      void queryClient.invalidateQueries({
        predicate: (query) =>
          Array.isArray(query.queryKey) &&
          query.queryKey[0] === 'ipc' &&
          typeof query.queryKey[1] === 'string' &&
          query.queryKey[1].startsWith('keywords.'),
      });
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : undefined;
      setError(redactFailureReason(raw) ?? t('keywords.import.errorFallback'));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('keywords.page.importMetrics')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            resetFeedback();
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('keywords.import.title')}</DialogTitle>
            <DialogDescription>{t('keywords.import.description')}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            <SelectField
              id="keywords-import-format"
              label={t('keywords.import.format')}
              value={format}
              options={[
                { value: 'json', label: t('keywords.import.formatJson') },
                { value: 'csv', label: t('keywords.import.formatCsv') },
              ]}
              onValueChange={(value) => {
                setFormat(value === 'csv' ? 'csv' : 'json');
              }}
              disabled={pending}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="keywords-import-content">{t('keywords.import.content')}</Label>
              <Textarea
                id="keywords-import-content"
                className="min-h-32 font-mono text-xs"
                placeholder={t('keywords.import.contentPlaceholder')}
                aria-describedby="keywords-import-help"
                value={content}
                disabled={pending}
                onChange={(event) => {
                  setContent(event.target.value);
                }}
              />
              <p id="keywords-import-help" className="text-xs text-muted-foreground">
                {t('keywords.import.help')}
              </p>
              {fieldErrors.content === undefined ? null : (
                <p role="alert" className="text-xs text-destructive">
                  {fieldErrors.content}
                </p>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="keywords-import-source-id">{t('keywords.import.sourceId')}</Label>
                <Input
                  id="keywords-import-source-id"
                  placeholder={t('keywords.import.sourceIdPlaceholder')}
                  value={sourceId}
                  disabled={pending}
                  onChange={(event) => {
                    setSourceId(event.target.value);
                  }}
                />
                {fieldErrors.sourceId === undefined ? null : (
                  <p role="alert" className="text-xs text-destructive">
                    {fieldErrors.sourceId}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="keywords-import-method">{t('keywords.import.method')}</Label>
                <Input
                  id="keywords-import-method"
                  placeholder={t('keywords.import.methodPlaceholder')}
                  value={method}
                  disabled={pending}
                  onChange={(event) => {
                    setMethod(event.target.value);
                  }}
                />
                {fieldErrors.method === undefined ? null : (
                  <p role="alert" className="text-xs text-destructive">
                    {fieldErrors.method}
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="keywords-import-url">{t('keywords.import.sourceUrl')}</Label>
              <Input
                id="keywords-import-url"
                placeholder={t('keywords.import.sourceUrlPlaceholder')}
                value={url}
                disabled={pending}
                onChange={(event) => {
                  setUrl(event.target.value);
                }}
              />
              {fieldErrors.url === undefined ? null : (
                <p role="alert" className="text-xs text-destructive">
                  {fieldErrors.url}
                </p>
              )}
            </div>

            {error === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('keywords.import.errorTitle')}</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {result === null ? null : (
              <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
                <p className="font-medium text-foreground">{t('keywords.import.resultTitle')}</p>
                <p>
                  {t('keywords.import.resultCounts', {
                    inserted: result.inserted,
                    updated: result.updated,
                    unchanged: result.unchanged,
                    skipped: result.skipped,
                  })}
                </p>
                {result.warnings.length === 0 ? null : (
                  <div>
                    <p className="font-medium text-foreground">{t('keywords.import.warnings')}</p>
                    <ul className="list-disc pl-5 text-muted-foreground">
                      {result.warnings.map((warning, index) => (
                        <li key={`${index}:${warning}`}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <DialogFooter className="-mx-4 -mb-4 mt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => {
                  setOpen(false);
                  resetFeedback();
                }}
              >
                {t('keywords.import.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? t('keywords.import.importing') : t('keywords.import.submit')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
