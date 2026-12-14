import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Card, CardContent } from '@product-scout/ui/components/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@product-scout/ui/components/sheet';
import type { Evidence } from '@product-scout/contracts';
import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useIpcQuery } from '../../hooks/use-ipc-query';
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

function EvidenceDetails({ evidence }: { evidence: Evidence }) {
  const t = useT();
  return (
    <Card size="sm">
      <CardContent>
        <dl className="grid grid-cols-1 gap-3" aria-label={t('discovery.evidence.details.aria')}>
          <Field label={t('discovery.evidence.sourceType')}>
            <Badge variant="outline">{evidence.sourceType}</Badge>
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
          <Field label={t('discovery.evidence.id')}>
            <code className="break-all font-mono text-xs">{evidence.id}</code>
          </Field>
        </dl>
      </CardContent>
    </Card>
  );
}

function EvidenceBody({ evidenceId }: { evidenceId: string }) {
  const t = useT();
  const { data, error, isLoading } = useIpcQuery('evidence.get', { evidenceId });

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

  return <EvidenceDetails evidence={data} />;
}

export interface EvidenceDrawerProps {
  open: boolean;
  /** Persisted evidence id; the query only runs while the drawer is open. */
  evidenceId: string | undefined;
  onOpenChange: (open: boolean) => void;
}

/**
 * Right-hand evidence drawer (§15.5).
 *
 * The body mounts only while the drawer is open, so `evidence.get` is never
 * queried for a closed unstyled panel. Errors are redacted before rendering and
 * only persisted fields are displayed.
 */
export function EvidenceDrawer({ open, evidenceId, onOpenChange }: EvidenceDrawerProps) {
  const t = useT();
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
          {evidenceId === undefined ? (
            <EmptyState
              title={t('discovery.evidence.empty.title')}
              description={t('discovery.evidence.empty.description')}
            />
          ) : (
            <EvidenceBody evidenceId={evidenceId} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
