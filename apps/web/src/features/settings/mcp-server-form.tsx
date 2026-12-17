import { apiClient } from '../../lib/api-client';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import { Textarea } from '@openscout/ui/components/textarea';
import type {
  McpApprovalMode,
  McpImportResult,
  McpServerSummary,
  McpServerUpsert,
  McpTransport,
} from '@openscout/contracts';
import { CircleAlert, CircleCheck, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { useT } from '../../i18n';
import { isIpcClientError } from '../../lib/ipc';

const TRANSPORT_OPTIONS: readonly McpTransport[] = ['http', 'sse'];
const APPROVAL_OPTIONS: readonly McpApprovalMode[] = ['manual', 'read-only-auto', 'auto'];

function approvalLabelKey(mode: McpApprovalMode): string {
  if (mode === 'read-only-auto') {
    return 'settings.mcp.form.approval.readOnlyAuto';
  }
  if (mode === 'auto') {
    return 'settings.mcp.form.approval.auto';
  }
  return 'settings.mcp.form.approval.manual';
}

function describeError(error: unknown, fallback: string): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

/** Non-negative integer, or `undefined` when the text is not one. */
function parseCount(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return undefined;
  }
  return parsed;
}

interface KeyValueRow {
  name: string;
  value: string;
}

function KeyValueRows({
  idPrefix,
  rows,
  nameLabel,
  valueLabel,
  addLabel,
  removeLabel,
  secret,
  storedNames,
  onChange,
}: {
  idPrefix: string;
  rows: readonly KeyValueRow[];
  nameLabel: string;
  valueLabel: string;
  addLabel: string;
  removeLabel: string;
  secret: boolean;
  storedNames: readonly string[];
  onChange: (rows: KeyValueRow[]) => void;
}) {
  const t = useT();

  const update = (index: number, patch: Partial<KeyValueRow>): void => {
    onChange(rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));
  };

  return (
    <div className="flex flex-col gap-2">
      {rows.map((row, index) => {
        const stored = secret && row.value.trim() === '' && storedNames.includes(row.name.trim());
        return (
          <div key={`${idPrefix}-${index}`} className="flex items-start gap-2">
            <Input
              aria-label={`${nameLabel} ${index + 1}`}
              value={row.name}
              placeholder={nameLabel}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              onChange={(event) => {
                update(index, { name: event.target.value });
              }}
            />
            <Input
              aria-label={`${valueLabel} ${index + 1}`}
              type={secret ? 'password' : 'text'}
              value={row.value}
              placeholder={stored ? t('settings.mcp.form.secretStored') : valueLabel}
              autoComplete={secret ? 'new-password' : 'off'}
              spellCheck={false}
              className="font-mono"
              onChange={(event) => {
                update(index, { value: event.target.value });
              }}
            />
            {stored ? (
              <span className="shrink-0 pt-1.5 text-xs text-muted-foreground">
                {t('settings.mcp.form.secretStored')}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`${removeLabel} ${index + 1}`}
              onClick={() => {
                onChange(rows.filter((_, current) => current !== index));
              }}
            >
              <Trash2 />
            </Button>
          </div>
        );
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          onChange([...rows, { name: '', value: '' }]);
        }}
      >
        {addLabel}
      </Button>
    </div>
  );
}

export function McpServerForm({
  server,
  open,
  onOpenChange,
  onSaved,
}: {
  /** undefined = create */
  server?: McpServerSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? 'http');
  const [url, setUrl] = useState(server?.url ?? '');
  const [approvalMode, setApprovalMode] = useState<McpApprovalMode>(
    server?.approvalMode ?? 'manual',
  );
  const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() =>
    Object.entries(server?.headers ?? {}).map(([header, value]) => ({ name: header, value })),
  );
  const [secretRows, setSecretRows] = useState<KeyValueRow[]>(() =>
    (server?.secretHeaders ?? []).map((header) => ({ name: header, value: '' })),
  );
  const [maxExposedTools, setMaxExposedTools] = useState(String(server?.maxExposedTools ?? 20));
  const [connectTimeoutMs, setConnectTimeoutMs] = useState(
    String(server?.connectTimeoutMs ?? 5000),
  );
  const [toolTimeoutMs, setToolTimeoutMs] = useState(String(server?.toolTimeoutMs ?? 30000));
  const [maxCallsPerRun, setMaxCallsPerRun] = useState(String(server?.maxCallsPerRun ?? 20));
  const [requestsPerMinute, setRequestsPerMinute] = useState(
    String(server?.requestsPerMinute ?? 40),
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const transportItems = TRANSPORT_OPTIONS.map((value) => ({ label: value, value }));
  const approvalItems = APPROVAL_OPTIONS.map((value) => ({
    label: t(approvalLabelKey(value)),
    value,
  }));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();

    if (trimmedName === '') {
      setFormError(t('settings.mcp.form.nameRequired'));
      return;
    }
    if (trimmedUrl === '') {
      setFormError(t('settings.mcp.form.urlRequired'));
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
        setFormError(t('settings.mcp.form.urlInvalid'));
        return;
      }
    } catch {
      setFormError(t('settings.mcp.form.urlInvalid'));
      return;
    }

    const counts = [
      { value: maxExposedTools, label: t('settings.mcp.form.maxExposedTools') },
      { value: connectTimeoutMs, label: t('settings.mcp.form.connectTimeoutMs') },
      { value: toolTimeoutMs, label: t('settings.mcp.form.toolTimeoutMs') },
      { value: maxCallsPerRun, label: t('settings.mcp.form.maxCallsPerRun') },
      { value: requestsPerMinute, label: t('settings.mcp.form.requestsPerMinute') },
    ].map((field) => ({ ...field, parsed: parseCount(field.value) }));

    const invalid = counts.find((field) => field.parsed === undefined);
    if (invalid !== undefined) {
      setFormError(t('settings.mcp.form.numberInvalid', { field: invalid.label }));
      return;
    }

    const headers: Record<string, string> = {};
    for (const row of headerRows) {
      const header = row.name.trim();
      if (header !== '') {
        headers[header] = row.value;
      }
    }

    const secretHeaders: string[] = [];
    const secrets: Record<string, string> = {};
    for (const row of secretRows) {
      const header = row.name.trim();
      if (header === '') {
        continue;
      }
      secretHeaders.push(header);
      if (row.value.trim() !== '') {
        secrets[header] = row.value;
      }
    }

    const payload: McpServerUpsert = {
      ...(server === undefined ? {} : { id: server.id }),
      name: trimmedName,
      transport,
      url: trimmedUrl,
      approvalMode,
      headers,
      secretHeaders,
      ...(Object.keys(secrets).length === 0 ? {} : { secrets }),
      maxExposedTools: counts[0]?.parsed ?? 20,
      connectTimeoutMs: counts[1]?.parsed ?? 5000,
      toolTimeoutMs: counts[2]?.parsed ?? 30000,
      maxCallsPerRun: counts[3]?.parsed ?? 20,
      requestsPerMinute: counts[4]?.parsed ?? 40,
    };

    setSubmitting(true);
    try {
      await apiClient.mcp.saveServer(payload);
      // Never keep the typed secret in renderer state once it is persisted.
      setSecretRows((current) => current.map((row) => ({ ...row, value: '' })));
      await onSaved();
      onOpenChange(false);
    } catch (caught) {
      setFormError(describeError(caught, t('settings.mcp.form.saveFailed')));
    } finally {
      setSubmitting(false);
    }
  };

  const storedSecretNames = (server?.secretHeaders ?? []).filter(
    (header) => server?.hasSecret[header] === true,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {server === undefined
              ? t('settings.mcp.form.createTitle')
              : t('settings.mcp.form.editTitle', { name: server.name })}
          </DialogTitle>
          <DialogDescription>{t('settings.mcp.form.description')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mcp-server-name">{t('settings.mcp.form.name')}</Label>
              <Input
                id="mcp-server-name"
                value={name}
                placeholder={t('settings.mcp.form.namePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mcp-server-transport">{t('settings.mcp.form.transport')}</Label>
              <Select
                items={transportItems}
                value={transport}
                onValueChange={(value) => {
                  if (value === 'http' || value === 'sse') {
                    setTransport(value);
                  }
                }}
              >
                <SelectTrigger
                  id="mcp-server-transport"
                  aria-label={t('settings.mcp.form.transport')}
                  size="sm"
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {transportItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mcp-server-url">{t('settings.mcp.form.url')}</Label>
            <Input
              id="mcp-server-url"
              type="url"
              value={url}
              placeholder={t('settings.mcp.form.urlPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              onChange={(event) => setUrl(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t('settings.mcp.form.urlHint')}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mcp-server-approval-mode">{t('settings.mcp.form.approvalMode')}</Label>
            <Select
              items={approvalItems}
              value={approvalMode}
              onValueChange={(value) => {
                if (value === 'manual' || value === 'read-only-auto' || value === 'auto') {
                  setApprovalMode(value);
                }
              }}
            >
              <SelectTrigger
                id="mcp-server-approval-mode"
                aria-label={t('settings.mcp.form.approvalMode')}
                size="sm"
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {approvalItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {approvalMode === 'manual' ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{t('settings.mcp.form.autoWarning')}</AlertDescription>
              </Alert>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>{t('settings.mcp.form.headers')}</Label>
            <KeyValueRows
              idPrefix="mcp-header"
              rows={headerRows}
              nameLabel={t('settings.mcp.form.headerName')}
              valueLabel={t('settings.mcp.form.headerValue')}
              addLabel={t('settings.mcp.form.addHeader')}
              removeLabel={t('settings.mcp.form.removeHeader')}
              secret={false}
              storedNames={[]}
              onChange={setHeaderRows}
            />
            <p className="text-xs text-muted-foreground">{t('settings.mcp.form.headersHint')}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>{t('settings.mcp.form.secretHeaders')}</Label>
            <KeyValueRows
              idPrefix="mcp-secret-header"
              rows={secretRows}
              nameLabel={t('settings.mcp.form.secretName')}
              valueLabel={t('settings.mcp.form.secretValue')}
              addLabel={t('settings.mcp.form.addSecretHeader')}
              removeLabel={t('settings.mcp.form.removeHeader')}
              secret
              storedNames={storedSecretNames}
              onChange={setSecretRows}
            />
            <p className="text-xs text-muted-foreground">{t('settings.mcp.form.secretHint')}</p>
          </div>

          <div className="flex flex-col gap-3">
            <Label>{t('settings.mcp.form.numbers')}</Label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mcp-server-max-tools">
                  {t('settings.mcp.form.maxExposedTools')}
                </Label>
                <Input
                  id="mcp-server-max-tools"
                  type="number"
                  min={0}
                  value={maxExposedTools}
                  onChange={(event) => setMaxExposedTools(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mcp-server-connect-timeout">
                  {t('settings.mcp.form.connectTimeoutMs')}
                </Label>
                <Input
                  id="mcp-server-connect-timeout"
                  type="number"
                  min={0}
                  value={connectTimeoutMs}
                  onChange={(event) => setConnectTimeoutMs(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mcp-server-tool-timeout">
                  {t('settings.mcp.form.toolTimeoutMs')}
                </Label>
                <Input
                  id="mcp-server-tool-timeout"
                  type="number"
                  min={0}
                  value={toolTimeoutMs}
                  onChange={(event) => setToolTimeoutMs(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mcp-server-max-calls">
                  {t('settings.mcp.form.maxCallsPerRun')}
                </Label>
                <Input
                  id="mcp-server-max-calls"
                  type="number"
                  min={0}
                  value={maxCallsPerRun}
                  onChange={(event) => setMaxCallsPerRun(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mcp-server-rpm">{t('settings.mcp.form.requestsPerMinute')}</Label>
                <Input
                  id="mcp-server-rpm"
                  type="number"
                  min={0}
                  value={requestsPerMinute}
                  onChange={(event) => setRequestsPerMinute(event.target.value)}
                />
              </div>
            </div>
          </div>

          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('settings.mcp.form.errorTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter className="-mx-0 -mb-0 rounded-none border-0 bg-transparent p-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => {
                onOpenChange(false);
              }}
            >
              {t('settings.mcp.action.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? t('settings.mcp.action.saving') : t('settings.mcp.action.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Import dialog: the main process parses the raw `mcpServers` document. */
export function McpImportDialog({
  open,
  onOpenChange,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void | Promise<void>;
}) {
  const t = useT();
  const [document, setDocument] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<McpImportResult | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const reset = (): void => {
    // Import results name servers but never contain secret values.
    setDocument('');
    setResult(undefined);
    setError(undefined);
  };

  const handleSubmit = async (): Promise<void> => {
    setError(undefined);
    const raw = document.trim();
    if (raw === '') {
      setError(t('settings.mcp.import.empty'));
      return;
    }

    setSubmitting(true);
    try {
      const imported = await apiClient.mcp.importServers({ document: raw });
      setResult(imported);
      setDocument('');
      await onImported();
    } catch (caught) {
      setError(describeError(caught, t('settings.mcp.import.failed')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('settings.mcp.import.title')}</DialogTitle>
          <DialogDescription>{t('settings.mcp.import.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="mcp-import-document">{t('settings.mcp.import.label')}</Label>
          <Textarea
            id="mcp-import-document"
            value={document}
            placeholder={t('settings.mcp.import.placeholder')}
            spellCheck={false}
            rows={10}
            className="font-mono text-xs"
            onChange={(event) => setDocument(event.target.value)}
          />
        </div>

        {error === undefined ? null : (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('settings.mcp.import.title')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {result === undefined ? null : (
          <Alert>
            {result.needsSecret.length === 0 ? <CircleCheck /> : <CircleAlert />}
            <AlertTitle>{t('settings.mcp.import.done')}</AlertTitle>
            <AlertDescription>
              <p>{t('settings.mcp.import.imported', { count: result.imported.length })}</p>
              {result.skipped.length === 0 ? null : (
                <>
                  <p>{t('settings.mcp.import.skipped')}</p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {result.skipped.map((entry) => (
                      <li key={entry.id}>
                        <code className="font-mono text-xs text-foreground">{entry.id}</code>{' '}
                        {entry.reason}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {result.needsSecret.length === 0 ? null : (
                <>
                  <p className="mt-2 font-medium text-foreground">
                    {t('settings.mcp.import.needsSecret')}
                  </p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {result.needsSecret.map((entry) => (
                      <li key={`${entry.serverId}/${entry.header}`}>
                        <code className="font-mono text-xs text-foreground">
                          {entry.serverId} / {entry.header}
                        </code>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1">{t('settings.mcp.import.needsSecretHint')}</p>
                </>
              )}
            </AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting}
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
          >
            {t('settings.mcp.action.cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting}
            onClick={() => {
              void handleSubmit();
            }}
          >
            {submitting ? t('settings.mcp.import.importing') : t('settings.mcp.import.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
