import type { ProfitScenario } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { ProfitService } from '../../lib/bindings';

import { describeActionError, type ActionError } from './profit-errors';
import { formatMoney, formatPercent } from './profit-simulation-table';

export function formatCreatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export interface ProfitScenarioListProps {
  /** Called with the persisted scenario when the user loads one. */
  onLoad: (scenario: ProfitScenario) => void;
}

/** True when a refetched list no longer contains the given id. */
function isRowGone<T extends { id: string }>(result: unknown, id: string): boolean {
  const rows = (result as { data?: T[] } | undefined)?.data;
  return !(Array.isArray(rows) && rows.some((row) => row.id === id));
}

/**
 * Saved scenarios for the profit calculator.
 *
 * The list and every figure in it come from `profit.listScenarios`;
 * deleting calls `profit.deleteScenario` and then refetches the list. The
 * renderer never derives a scenario or its margins locally.
 */
export function ProfitScenarioList({ onLoad }: ProfitScenarioListProps) {
  const t = useT();
  const listInput = { limit: 50 };
  const { data, error, isLoading, refetch } = useBindingQuery(
    ['profit', 'listScenarios', listInput],
    () => ProfitService.ListScenarios(listInput),
  );
  const [pendingDeleteId, setPendingDeleteId] = useState<string | undefined>(undefined);
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
  const [deleteError, setDeleteError] = useState<ActionError | undefined>(undefined);
  const [deleteResult, setDeleteResult] = useState<
    { kind: 'deleted' | 'missing'; name: string } | undefined
  >(undefined);

  const scenarios = data ?? [];
  const listError =
    error === null || error === undefined
      ? undefined
      : (redactFailureReason(error.message) ?? t('profit.error.listFailed'));

  const deleteScenario = (scenario: ProfitScenario): void => {
    setDeletingId(scenario.id);
    setDeleteError(undefined);
    setDeleteResult(undefined);
    void (async () => {
      try {
        const result = await ProfitService.DeleteScenario({ id: scenario.id });
        setPendingDeleteId(undefined);
        // Always refetch: the row must disappear whether the store reported a
        // delete or the scenario was already gone.
        let gone = false;
        try {
          gone = isRowGone<ProfitScenario>(await refetch(), scenario.id);
        } catch {
          // The mutation was accepted; the list query reports its own errors.
        }
        if (result.deleted) {
          setDeleteResult({ kind: 'deleted', name: scenario.name });
        } else if (gone) {
          setDeleteResult({ kind: 'missing', name: scenario.name });
        } else {
          setDeleteError({ message: t('profit.error.deleteFailed') });
        }
      } catch (caught) {
        setDeleteError(describeActionError(caught, t('profit.error.deleteFailed')));
      } finally {
        setDeletingId(undefined);
      }
    })();
  };

  return (
    <section aria-label={t('profit.scenarios.ariaLabel')} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t('profit.scenarios.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('profit.scenarios.description')}</p>
      </div>

      {isLoading && data === undefined ? (
        <LoadingState label={t('profit.scenarios.loading')} rows={2} />
      ) : listError !== undefined ? (
        <EmptyState title={t('profit.scenarios.error.title')} description={listError} />
      ) : scenarios.length === 0 ? (
        <EmptyState
          title={t('profit.scenarios.empty.title')}
          description={t('profit.scenarios.empty.description')}
        />
      ) : (
        <Table aria-label={t('profit.scenarios.ariaLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('profit.scenarios.name')}</TableHead>
              <TableHead>{t('profit.scenarios.createdAt')}</TableHead>
              <TableHead>{t('profit.scenarios.netMargin')}</TableHead>
              <TableHead>{t('profit.scenarios.netProfit')}</TableHead>
              <TableHead>{t('profit.scenarios.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {scenarios.map((scenario) => {
              const currency = scenario.input.costs.currency;
              const confirming = pendingDeleteId === scenario.id;
              const deleting = deletingId === scenario.id;

              return (
                <TableRow key={scenario.id}>
                  <TableCell className="font-medium">{scenario.name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatCreatedAt(scenario.createdAt)}
                  </TableCell>
                  <TableCell>{formatPercent(scenario.result.netMargin)}</TableCell>
                  <TableCell>{formatMoney(scenario.result.netProfit, currency)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={t('profit.scenarios.loadAria', { name: scenario.name })}
                        onClick={() => onLoad(scenario)}
                      >
                        {t('profit.scenarios.load')}
                      </Button>
                      {confirming ? (
                        <>
                          <span className="text-sm text-muted-foreground">
                            {t('profit.scenarios.confirmPrompt', { name: scenario.name })}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={deleting}
                            onClick={() => deleteScenario(scenario)}
                          >
                            {deleting
                              ? t('profit.scenarios.deleting')
                              : t('profit.scenarios.confirm')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={deleting}
                            onClick={() => setPendingDeleteId(undefined)}
                          >
                            {t('profit.scenarios.cancel')}
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          aria-label={t('profit.scenarios.deleteAria', { name: scenario.name })}
                          onClick={() => {
                            setPendingDeleteId(scenario.id);
                            setDeleteError(undefined);
                            setDeleteResult(undefined);
                          }}
                        >
                          {t('profit.scenarios.delete')}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {deleteError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('profit.scenarios.deleteError.title')}</AlertTitle>
          <AlertDescription>{deleteError.message}</AlertDescription>
        </Alert>
      )}

      {deleteResult === undefined ? null : (
        <Alert>
          <CircleCheck />
          <AlertTitle>
            {deleteResult.kind === 'deleted'
              ? t('profit.scenarios.deleted.title')
              : t('profit.scenarios.deletedMissing.title')}
          </AlertTitle>
          <AlertDescription>
            {deleteResult.kind === 'deleted'
              ? t('profit.scenarios.deleted.description', { name: deleteResult.name })
              : t('profit.scenarios.deletedMissing.description', { name: deleteResult.name })}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
