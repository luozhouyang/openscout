import type { ResearchReport } from '@product-scout/contracts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useIpcQuery } from '../../hooks/use-ipc-query';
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
  const query = useIpcQuery('reports.list', { opportunityId, limit: 50 });
  const reports: readonly ResearchReport[] = Array.isArray(query.data) ? query.data : [];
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
  /** Linked opportunity ids; reports generated for them are shown as indirect. */
  opportunityIds?: readonly string[] | undefined;
}

/** Reports generated for this product, plus reports reached via opportunities. */
export function ProductReportsPanel({ productId, opportunityIds = [] }: ProductReportsPanelProps) {
  const t = useT();
  const query = useIpcQuery('reports.list', { productId, limit: 50 });
  const reports: readonly ResearchReport[] = Array.isArray(query.data) ? query.data : [];

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium text-foreground">
          {t('products.detail.reports.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('products.detail.reports.description')}</p>
      </div>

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
