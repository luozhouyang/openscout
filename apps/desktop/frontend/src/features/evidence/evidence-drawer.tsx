import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Card, CardContent } from '@openscout/ui/components/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@openscout/ui/components/sheet';
import type { Evidence } from '@openscout/contracts';
import { CircleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { EvidenceService } from '../../lib/bindings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

const MISSING = '—';

export function formatEvidenceTime(value: string | undefined): string {
  if (value === undefined || value === '') {
    return MISSING;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function formatEvidenceConfidence(
  value: number | undefined,
  notReportedLabel = 'Not reported',
): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return notReportedLabel;
  }
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(percent)}%`;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && code !== '' ? code : undefined;
  }
  return undefined;
}

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error && error.message !== '' ? error.message : fallback;
  return redactFailureReason(raw) ?? fallback;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function OptionalCode({ value }: { value: string | undefined }) {
  if (value === undefined || value === '') {
    return <span className="text-muted-foreground">{MISSING}</span>;
  }
  return <code className="break-all font-mono text-xs">{value}</code>;
}

function EvidenceDetails({ evidence }: { evidence: Evidence }) {
  const t = useT();
  return (
    <Card size="sm">
      <CardContent>
        <dl className="grid grid-cols-1 gap-3" aria-label={t('discovery.evidence.details.aria')}>
          <Field label={t('discovery.evidence.sourceType')}>
            <Badge variant="outline">{evidence.sourceType}</Badge>
          </Field>
          <Field label={t('discovery.evidence.platform')}>
            <OptionalCode value={evidence.platform} />
          </Field>
          <Field label={t('discovery.evidence.sourceId')}>
            <OptionalCode value={evidence.sourceId} />
          </Field>
          <Field label={t('discovery.evidence.sourceUrl')}>
            {evidence.sourceUrl === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              <a
                href={evidence.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="break-all text-primary underline-offset-4 hover:underline"
              >
                {evidence.sourceUrl}
              </a>
            )}
          </Field>
          <Field label={t('discovery.evidence.fieldPath')}>
            <OptionalCode value={evidence.fieldPath} />
          </Field>
          <Field label={t('discovery.evidence.observedAt')}>
            {evidence.observedAt === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              <time dateTime={evidence.observedAt}>{formatEvidenceTime(evidence.observedAt)}</time>
            )}
          </Field>
          <Field label={t('discovery.evidence.collectedAt')}>
            <time dateTime={evidence.collectedAt}>{formatEvidenceTime(evidence.collectedAt)}</time>
          </Field>
          <Field label={t('discovery.evidence.createdAt')}>
            {evidence.createdAt === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              <time dateTime={evidence.createdAt}>{formatEvidenceTime(evidence.createdAt)}</time>
            )}
          </Field>
          <Field label={t('discovery.evidence.rawValue')}>
            {evidence.rawValue === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              <code className="block whitespace-pre-wrap rounded bg-muted px-2 py-1 font-mono text-xs">
                {evidence.rawValue}
              </code>
            )}
          </Field>
          <Field label={t('discovery.evidence.normalizedValue')}>
            {evidence.normalizedValue === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              <code className="block whitespace-pre-wrap rounded bg-muted px-2 py-1 font-mono text-xs">
                {evidence.normalizedValue}
              </code>
            )}
          </Field>
          <Field label={t('discovery.evidence.methodology')}>
            {evidence.methodology === undefined ? (
              <span className="text-muted-foreground">{MISSING}</span>
            ) : (
              evidence.methodology
            )}
          </Field>
          <Field label={t('discovery.evidence.confidence')}>
            <Badge variant="secondary">
              {formatEvidenceConfidence(evidence.confidence, t('discovery.evidence.notReported'))}
            </Badge>
          </Field>
          <Field label={t('discovery.evidence.executionId')}>
            <OptionalCode value={evidence.executionId} />
          </Field>
          <Field label={t('discovery.evidence.batchId')}>
            <OptionalCode value={evidence.batchId} />
          </Field>
          <Field label={t('discovery.evidence.rawRecordId')}>
            <OptionalCode value={evidence.rawRecordId} />
          </Field>
          <Field label={t('discovery.evidence.collectorVersion')}>
            <OptionalCode value={evidence.collectorVersion} />
          </Field>
          <Field label={t('discovery.evidence.schemaVersion')}>
            <OptionalCode value={evidence.schemaVersion} />
          </Field>
          <Field label={t('discovery.evidence.evidenceKey')}>
            <OptionalCode value={evidence.evidenceKey} />
          </Field>
          <Field label={t('discovery.evidence.id')}>
            <OptionalCode value={evidence.id} />
          </Field>
        </dl>
      </CardContent>
    </Card>
  );
}

export interface EvidenceDrawerItem {
  evidenceId: string;
  /** Optional association context shown in the list (e.g. dimension, weight, index). */
  context?: string | undefined;
}

function dedupeItems(items: readonly EvidenceDrawerItem[]): EvidenceDrawerItem[] {
  const seen = new Set<string>();
  const result: EvidenceDrawerItem[] = [];
  for (const item of items) {
    if (seen.has(item.evidenceId)) continue;
    seen.add(item.evidenceId);
    result.push(item);
  }
  return result;
}

function EvidenceListBody({ items }: { items: readonly EvidenceDrawerItem[] }) {
  const t = useT();
  const [selectedId, setSelectedId] = useState<string | undefined>(() => items[0]?.evidenceId);
  if (items.length === 0) {
    return (
      <EmptyState
        title={t('discovery.evidence.empty.title')}
        description={t('discovery.evidence.empty.description')}
      />
    );
  }

  const activeId = items.some((item) => item.evidenceId === selectedId)
    ? selectedId
    : items[0]?.evidenceId;

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-muted-foreground uppercase">
          {t('discovery.evidence.list.title')}
        </h3>
        <ul
          className="flex max-h-48 flex-col gap-1 overflow-y-auto"
          aria-label={t('discovery.evidence.list.aria')}
        >
          {items.map((item) => {
            const selected = item.evidenceId === activeId;
            return (
              <li key={item.evidenceId}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedId(item.evidenceId);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? 'border-primary bg-muted text-foreground'
                      : 'border-border hover:bg-muted/50'
                  }`}
                >
                  <code className="truncate font-mono text-xs">{item.evidenceId}</code>
                  {item.context === undefined || item.context === '' ? null : (
                    <span className="shrink-0 text-xs text-muted-foreground">{item.context}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      {activeId === undefined ? (
        <EmptyState
          title={t('discovery.evidence.empty.title')}
          description={t('discovery.evidence.empty.description')}
        />
      ) : (
        <EvidenceBody evidenceId={activeId} />
      )}
    </div>
  );
}

function EvidenceBody({ evidenceId }: { evidenceId: string }) {
  const t = useT();
  const { data, error, isLoading } = useBindingQuery(['evidence', 'get', { evidenceId }], () =>
    EvidenceService.Get({ evidenceId }),
  );

  if (isLoading && data === undefined) {
    return <LoadingState label={t('discovery.evidence.loading')} rows={2} />;
  }

  if (error !== null && error !== undefined) {
    const code = errorCode(error);
    return (
      <div className="flex flex-col gap-2">
        {code === undefined ? null : <Badge variant="destructive">{code}</Badge>}
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>
            {code === 'NOT_IMPLEMENTED'
              ? t('discovery.evidence.error.notImplemented')
              : t('discovery.evidence.error.title')}
          </AlertTitle>
          <AlertDescription>
            {errorMessage(error, t('discovery.evidence.error.generic'))}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (data === undefined) {
    return <EmptyState title={t('discovery.evidence.error.title')} />;
  }

  return <EvidenceDetails evidence={data as unknown as Evidence} />;
}

export interface EvidenceDrawerProps {
  open: boolean;
  /** Evidence entries shown as a selectable list with detail below. */
  items?: readonly EvidenceDrawerItem[] | undefined;
  /** Single persisted evidence id; compatibility shorthand for one-item {@link items}. */
  evidenceId?: string | undefined;
  onOpenChange: (open: boolean) => void;
}

/**
 * Right-hand evidence drawer (§15.5).
 *
 * Shows a selectable list of evidence entries (ID plus available association
 * context) and the full persisted details for the current selection. The body
 * mounts only while the drawer is open, so `evidence.get` is never queried for
 * a closed panel; it only loads the selected item's record. Errors are redacted
 * before rendering and only persisted fields are displayed.
 */
export function EvidenceDrawer({ open, items, evidenceId, onOpenChange }: EvidenceDrawerProps) {
  const t = useT();
  const resolvedItems = dedupeItems(items ?? (evidenceId === undefined ? [] : [{ evidenceId }]));
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t('discovery.evidence.title')}</SheetTitle>
          <SheetDescription>{t('discovery.evidence.description')}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-4">
          <EvidenceListBody items={resolvedItems} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
