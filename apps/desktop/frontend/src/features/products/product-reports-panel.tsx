import { ReportsService } from '../../lib/bindings';
import type { ResearchReport } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import { useState } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

function formatGeneratedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function ReportTable({ reports }: { reports: readonly ResearchReport[] }) {
  const t = useT();
  return (
    <div className="shrink-0 overflow-hidden rounded-lg border border-border">
      <Table aria-label={t('products.detail.reports.title')}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('products.detail.reports.columns.file')}</TableHead>
            <TableHead>{t('products.detail.reports.columns.format')}</TableHead>
            <TableHead>{t('products.detail.reports.columns.generatedAt')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {reports.map((report) => (
            <TableRow key={report.id}>
              <TableCell className="font-mono text-xs break-all">{report.filePath}</TableCell>
              <TableCell>{report.format}</TableCell>
              <TableCell>{formatGeneratedAt(report.generatedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * Reports linked through one opportunity. Rendered as its own component so
 * each opportunity keeps a stable hook while the direct report list stays the
 * primary source.
 */
function OpportunityReports({ opportunityId }: { opportunityId: string }) {
  const t = useT();
  const input = { opportunityId, limit: 50 };
  const query = useBindingQuery(['reports', 'list', input], () =>
    ReportsService.ListReports(input),
  );
  const reports: readonly ResearchReport[] = Array.isArray(query.data)
    ? (query.data as unknown as ResearchReport[])
    : [];
  if (reports.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-foreground">
        {t('products.detail.reports.viaOpportunity', { id: opportunityId })}
      </h3>
      <ReportTable reports={reports} />
    </section>
  );
}

export interface ProductReportsPanelProps {
  productId: string;
  /** Analysis market used for the generated report; defaults to US. */
  marketId?: string | undefined;
  /** Linked opportunity ids; reports generated for them are shown as indirect. */
  opportunityIds?: readonly string[] | undefined;
}

/** Reports generated for this product, plus reports reached via opportunities. */
export function ProductReportsPanel({
  productId,
  marketId,
  opportunityIds = [],
}: ProductReportsPanelProps) {
  const t = useT();
  const input = { productId, limit: 50 };
  const query = useBindingQuery(['reports', 'list', input], () =>
    ReportsService.ListReports(input),
  );
  const reports: readonly ResearchReport[] = Array.isArray(query.data)
    ? (query.data as unknown as ResearchReport[])
    : [];
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<ResearchReport | undefined>(undefined);
  const [generateError, setGenerateError] = useState<string | undefined>(undefined);

  const generate = (): void => {
    setGenerating(true);
    setGenerateError(undefined);
    void (async () => {
      try {
        const report = (await ReportsService.GenerateForProduct({
          productId,
          marketId: marketId ?? 'US',
          format: 'markdown',
        })) as unknown as ResearchReport;
        setGenerated(report);
        await query.refetch();
      } catch (caught) {
        setGenerateError(
          caught instanceof Error ? caught.message : t('products.detail.reports.generateError'),
        );
      } finally {
        setGenerating(false);
      }
    })();
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium text-foreground">
            {t('products.detail.reports.title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('products.detail.reports.description')}
          </p>
        </div>
        <Button type="button" size="sm" onClick={generate} disabled={generating}>
          {generating
            ? t('products.detail.reports.generating')
            : t('products.detail.reports.generate')}
        </Button>
      </div>

      {generated === undefined ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {t('products.detail.reports.generated', { filePath: generated.filePath })}
        </p>
      )}
      {generateError === undefined ? null : (
        <p role="alert" className="text-sm text-destructive">
          {generateError}
        </p>
      )}

      {query.isLoading ? (
        <LoadingState label={t('products.detail.reports.loading')} rows={2} />
      ) : query.error !== null && query.error !== undefined ? (
        <EmptyState
          title={t('products.detail.reports.loadError')}
          description={query.error.message}
        />
      ) : reports.length === 0 ? (
        <EmptyState
          title={t('products.detail.reports.empty')}
          {...(opportunityIds.length === 0
            ? {}
            : { description: t('products.detail.reports.emptyWithOpportunities') })}
        />
      ) : (
        <ReportTable reports={reports} />
      )}

      {opportunityIds.map((opportunityId) => (
        <OpportunityReports key={opportunityId} opportunityId={opportunityId} />
      ))}
    </section>
  );
}
