import type { ProfitSimulationResult } from '@openscout/contracts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';

import { EmptyState } from '../../components/empty-state';
import { useT } from '../../i18n';

export function formatMoney(value: number, currency: string): string {
  return `${currency} ${value.toFixed(2)}`;
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export interface ProfitSimulationTableProps {
  /** Rows returned by `profit.simulate`; `undefined` until a run completes. */
  rows?: readonly ProfitSimulationResult[] | undefined;
  isLoading?: boolean | undefined;
  /** Human-readable, already-redacted error text. */
  error?: string | null | undefined;
}

/**
 * Scenario table for `profit.simulate`.
 *
 * It renders exactly the rows returned by the main process: no scenario is
 * derived, extrapolated or recomputed in the renderer. A row whose simulation
 * failed is absent from the response and therefore absent here.
 */
export function ProfitSimulationTable({ rows, isLoading, error }: ProfitSimulationTableProps) {
  const t = useT();

  if (isLoading === true) {
    return <EmptyState title={t('profit.simulationTable.running')} />;
  }

  if (error !== undefined && error !== null) {
    return <EmptyState title={t('profit.simulationTable.error.title')} description={error} />;
  }

  if (rows === undefined) {
    return (
      <EmptyState
        title={t('profit.simulationTable.empty.title')}
        description={t('profit.simulationTable.empty.description')}
      />
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        title={t('profit.simulationTable.noRows.title')}
        description={t('profit.simulationTable.noRows.description')}
      />
    );
  }

  return (
    <Table aria-label={t('profit.simulationTable.ariaLabel')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('profit.simulationTable.scenario')}</TableHead>
          <TableHead>{t('profit.simulationTable.sellingPrice')}</TableHead>
          <TableHead>{t('profit.simulationTable.purchaseCost')}</TableHead>
          <TableHead>{t('profit.simulationTable.advertising')}</TableHead>
          <TableHead>{t('profit.simulationTable.refundAllowance')}</TableHead>
          <TableHead>{t('profit.simulationTable.netProfit')}</TableHead>
          <TableHead>{t('profit.simulationTable.netMargin')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => {
          const currency = row.input.costs.currency;
          return (
            <TableRow key={`${row.label}-${index}`}>
              <TableCell className="font-mono text-xs">{row.label}</TableCell>
              <TableCell>{formatMoney(row.input.sellingPrice, currency)}</TableCell>
              <TableCell>{formatMoney(row.input.costs.purchaseCost, currency)}</TableCell>
              <TableCell>{formatMoney(row.input.costs.advertisingCost, currency)}</TableCell>
              <TableCell>{formatMoney(row.input.costs.refundAllowance, currency)}</TableCell>
              <TableCell>{formatMoney(row.result.netProfit, currency)}</TableCell>
              <TableCell>{formatPercent(row.result.netMargin)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
