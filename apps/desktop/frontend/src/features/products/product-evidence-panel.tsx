import type { Evidence } from '@openscout/contracts';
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
import { ProductsService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { EvidenceButton } from '../evidence/evidence-button';

function formatCollectedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export interface ProductEvidencePanelProps {
  productId: string;
}

/** Persisted evidence for one product, opening the shared evidence drawer. */
export function ProductEvidencePanel({ productId }: ProductEvidencePanelProps) {
  const t = useT();
  const evidenceInput = { productId, limit: 200 };
  const query = useBindingQuery(['products', 'getEvidence', evidenceInput], () =>
    ProductsService.GetProductEvidence(evidenceInput),
  );
  const rows: readonly Evidence[] = Array.isArray(query.data)
    ? (query.data as unknown as Evidence[])
    : [];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium text-foreground">
          {t('products.detail.evidence.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('products.detail.evidence.description')}</p>
      </div>

      {query.isLoading ? (
        <LoadingState label={t('products.detail.evidence.loading')} rows={2} />
      ) : query.error !== null && query.error !== undefined ? (
        <EmptyState
          title={t('products.detail.evidence.loadError')}
          description={query.error.message}
        />
      ) : rows.length === 0 ? (
        <EmptyState title={t('products.detail.evidence.empty')} />
      ) : (
        <div className="shrink-0 overflow-hidden rounded-lg border border-border">
          <Table aria-label={t('products.detail.evidence.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('products.detail.evidence.columns.id')}</TableHead>
                <TableHead>{t('products.detail.evidence.columns.source')}</TableHead>
                <TableHead>{t('products.detail.evidence.columns.collectedAt')}</TableHead>
                <TableHead>{t('products.detail.evidence.columns.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((evidence) => (
                <TableRow key={evidence.id}>
                  <TableCell className="font-mono text-xs">{evidence.id}</TableCell>
                  <TableCell>{evidence.sourceType}</TableCell>
                  <TableCell>{formatCollectedAt(evidence.collectedAt)}</TableCell>
                  <TableCell>
                    <EvidenceButton
                      size="sm"
                      items={[{ evidenceId: evidence.id }]}
                      ariaLabel={t('products.detail.evidence.viewAria', { id: evidence.id })}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
