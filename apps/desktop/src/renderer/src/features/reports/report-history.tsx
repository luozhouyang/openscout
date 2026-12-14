import type { ReportFormat, ResearchReport } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useT, type TranslateFunction } from '../../i18n';

const FORMATS: readonly ReportFormat[] = ['markdown', 'pdf', 'csv', 'xlsx'];

const FORMAT_LABELS: Record<ReportFormat, string> = {
  markdown: 'Markdown',
  pdf: 'PDF',
  csv: 'CSV',
  xlsx: 'XLSX',
};

export function reportFormatLabel(format: ReportFormat): string {
  return FORMAT_LABELS[format];
}

export function formatGeneratedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function formatEvidenceCount(count: number, t: TranslateFunction): string {
  return t(count === 1 ? 'reports.evidence.one' : 'reports.evidence.items', { count });
}

function opportunitiesLabel(ids: readonly string[], t: TranslateFunction): string {
  return ids.length === 0 ? t('reports.row.none') : ids.join(', ');
}

export interface ReportHistoryProps {
  reports: readonly ResearchReport[];
  isLoading?: boolean | undefined;
  /** Human-readable, already-redacted error text. */
  error?: string | null | undefined;
  /** Report ids currently being re-exported; only those rows are disabled. */
  pendingReportIds?: ReadonlySet<string> | undefined;
  /** Report ids currently being deleted; only those rows are disabled. */
  deletingReportIds?: ReadonlySet<string> | undefined;
  /** Report ids currently being opened; only those rows are disabled. */
  openingReportIds?: ReadonlySet<string> | undefined;
  /** Re-export an existing report in its stored format. */
  onExport?: ((report: ResearchReport) => void) | undefined;
  /** Delete an existing report after an explicit confirmation. */
  onDelete?: ((report: ResearchReport) => void) | undefined;
  /** Open an existing report with the system default application. */
  onOpen?: ((report: ResearchReport) => void) | undefined;
}

function DeleteButton({
  report,
  isDeleting,
  isBusy,
  onDelete,
}: {
  report: ResearchReport;
  isDeleting: boolean;
  isBusy: boolean;
  onDelete: (report: ResearchReport) => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);

  if (isDeleting) {
    return (
      <Button variant="destructive" size="sm" disabled>
        {t('reports.delete.pending')}
      </Button>
    );
  }

  if (!confirming) {
    return (
      <Button variant="destructive" size="sm" disabled={isBusy} onClick={() => setConfirming(true)}>
        {t('reports.delete.button')}
      </Button>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <Button
        variant="destructive"
        size="sm"
        onClick={() => {
          setConfirming(false);
          onDelete(report);
        }}
      >
        {t('reports.delete.confirm')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setConfirming(false);
        }}
      >
        {t('reports.delete.cancel')}
      </Button>
    </span>
  );
}

function ReportRow({
  report,
  isExporting,
  isDeleting,
  isOpening,
  onExport,
  onDelete,
  onOpen,
}: {
  report: ResearchReport;
  isExporting: boolean;
  isDeleting: boolean;
  isOpening: boolean;
  onExport?: ((report: ResearchReport) => void) | undefined;
  onDelete?: ((report: ResearchReport) => void) | undefined;
  onOpen?: ((report: ResearchReport) => void) | undefined;
}) {
  const t = useT();
  const isBusy = isExporting || isDeleting || isOpening;

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border p-3" aria-busy={isBusy}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{reportFormatLabel(report.format)}</Badge>
        <span className="text-xs text-muted-foreground">
          {formatGeneratedAt(report.generatedAt)}
        </span>
        <span className="font-mono text-xs text-muted-foreground">{report.id}</span>
      </div>

      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t('reports.row.task')}</dt>
          <dd className="truncate font-mono text-sm">{report.taskId}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t('reports.row.opportunities')}</dt>
          <dd className="truncate text-sm">{opportunitiesLabel(report.opportunityIds, t)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t('reports.row.evidence')}</dt>
          <dd className="text-sm">{formatEvidenceCount(report.evidenceIds.length, t)}</dd>
        </div>
      </dl>

      <code className="block break-all rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
        {report.filePath}
      </code>

      {onExport === undefined && onDelete === undefined && onOpen === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {onOpen === undefined ? null : (
            <Button variant="outline" size="sm" disabled={isBusy} onClick={() => onOpen(report)}>
              {isOpening ? t('reports.open.pending') : t('reports.open.button')}
            </Button>
          )}
          {onExport === undefined ? null : (
            <Button variant="outline" size="sm" disabled={isBusy} onClick={() => onExport(report)}>
              {isExporting
                ? t('reports.export.pending')
                : t('reports.export.button', { format: reportFormatLabel(report.format) })}
            </Button>
          )}
          {onDelete === undefined ? null : (
            <DeleteButton
              report={report}
              isDeleting={isDeleting}
              isBusy={isBusy}
              onDelete={onDelete}
            />
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Report history list (§15.2/§15.6).
 *
 * Reports come from `reports.list` and are filtered client-side by their stored
 * format. Missing/loading/error states are rendered explicitly; nothing is
 * synthesized when the list is empty.
 */
export function ReportHistory({
  reports,
  isLoading,
  error,
  pendingReportIds,
  deletingReportIds,
  openingReportIds,
  onExport,
  onDelete,
  onOpen,
}: ReportHistoryProps) {
  const t = useT();
  const [formatFilter, setFormatFilter] = useState<ReportFormat | 'all'>('all');
  const pending = pendingReportIds ?? new Set<string>();
  const deleting = deletingReportIds ?? new Set<string>();
  const opening = openingReportIds ?? new Set<string>();

  if (isLoading === true) {
    return <LoadingState label={t('reports.loading')} rows={4} />;
  }

  if (error !== undefined && error !== null) {
    return <EmptyState title={t('reports.unavailable')} description={error} />;
  }

  if (reports.length === 0) {
    return (
      <EmptyState title={t('reports.empty.title')} description={t('reports.empty.description')} />
    );
  }

  const visibleReports =
    formatFilter === 'all' ? reports : reports.filter((report) => report.format === formatFilter);
  const emptyFormat = formatFilter === 'all' ? undefined : formatFilter;

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t('reports.filter.label')} className="flex flex-wrap gap-2">
        <Button
          variant={formatFilter === 'all' ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={formatFilter === 'all'}
          onClick={() => setFormatFilter('all')}
        >
          {t('reports.filter.all')}
        </Button>
        {FORMATS.map((format) => (
          <Button
            key={format}
            variant={formatFilter === format ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={formatFilter === format}
            onClick={() => setFormatFilter(format)}
          >
            {reportFormatLabel(format)}
          </Button>
        ))}
      </div>

      {visibleReports.length === 0 ? (
        <EmptyState
          title={t('reports.filter.empty.title')}
          description={
            emptyFormat === undefined
              ? t('reports.filter.empty.description')
              : t('reports.filter.empty.descriptionFormat', {
                  format: reportFormatLabel(emptyFormat),
                })
          }
        />
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('reports.list.label')}>
          {visibleReports.map((report) => (
            <ReportRow
              key={report.id}
              report={report}
              isExporting={pending.has(report.id)}
              isDeleting={deleting.has(report.id)}
              isOpening={opening.has(report.id)}
              onExport={onExport}
              onDelete={onDelete}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
