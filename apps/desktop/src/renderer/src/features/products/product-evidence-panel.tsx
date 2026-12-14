import type { Evidence } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { EvidenceDrawer } from '../evidence/evidence-drawer';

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
  const [evidenceId, setEvidenceId] = useState<string | undefined>(undefined);
  const query = useIpcQuery('products.getEvidence', { productId, limit: 200 });
  const rows: readonly Evidence[] = Array.isArray(query.data) ? query.data : [];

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
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={t('products.detail.evidence.viewAria', { id: evidence.id })}
                      onClick={() => setEvidenceId(evidence.id)}
                    >
                      {t('products.detail.evidence.view')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <EvidenceDrawer
        open={evidenceId !== undefined}
        evidenceId={evidenceId}
        onOpenChange={(open) => {
          if (!open) {
            setEvidenceId(undefined);
          }
        }}
      />
    </section>
  );
}
