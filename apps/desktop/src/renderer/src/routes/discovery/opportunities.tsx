import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button, buttonVariants } from '@product-scout/ui/components/button';
import type { Opportunity, OpportunityDetail, OpportunityScore } from '@product-scout/contracts';
import { CircleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { LoadingState } from '../../components/loading-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { redactFailureReason } from '../../components/task-diagnostics';
import {
  OpportunityFilters,
  applyOpportunityFilters,
  isFilterActive,
  type OpportunityFilterValues,
} from '../../features/discovery/opportunity-filters';
import { OpportunityTable } from '../../features/discovery/opportunity-table';
import { OpportunityTabs } from '../../features/discovery/opportunity-tabs';
import { PromoteOpportunityButton } from '../../features/discovery/promote-opportunity';
import { EvidenceDrawer } from '../../features/evidence/evidence-drawer';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

const EMPTY_OPPORTUNITIES: readonly Opportunity[] = [];

const INITIAL_FILTERS: OpportunityFilterValues = {
  platform: 'all',
  confidence: 'all',
  status: 'all',
  minScore: '',
  maxScore: '',
};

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

function readNicheIdFromHash(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const query = window.location.hash.split('?')[1] ?? '';
  const value = new URLSearchParams(query).get('nicheId')?.trim();
  return value === undefined || value === '' ? undefined : value;
}

/** Guard the detail payload so a malformed stub never reaches the tab renderer. */
function isOpportunityDetail(value: unknown): value is OpportunityDetail {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { opportunity?: unknown }).opportunity === 'object' &&
    (value as { opportunity?: unknown }).opportunity !== null
  );
}

function OpportunityDetailPanel({
  opportunityId,
  productId,
  onClose,
  onEvidence,
  onDetailLoaded,
  onPromoted,
}: {
  opportunityId: string;
  productId: string | undefined;
  onClose: () => void;
  onEvidence: (evidenceId: string) => void;
  onDetailLoaded: (detail: OpportunityDetail) => void;
  onPromoted: (productId: string) => void;
}) {
  const t = useT();
  const { data, error, isLoading, refetch } = useIpcQuery('opportunities.get', {
    id: opportunityId,
  });
  const detail = isOpportunityDetail(data) ? data : undefined;
  const [recomputing, setRecomputing] = useState(false);
  const [recomputeError, setRecomputeError] = useState<string | undefined>(undefined);
  const [recomputeSuccess, setRecomputeSuccess] = useState(false);
  // Persisted links win; the in-session map covers a promotion made just now,
  // before the detail query refetches.
  const linkedProductId = detail?.linkedProductIds?.[0] ?? productId;

  useEffect(() => {
    if (detail !== undefined) {
      onDetailLoaded(detail);
    }
  }, [detail, onDetailLoaded]);

  const code = errorCode(error);

  const handleRecompute = useCallback(async () => {
    setRecomputing(true);
    setRecomputeError(undefined);
    setRecomputeSuccess(false);
    try {
      await invokeIpc('opportunities.recomputeScore', { id: opportunityId });
      await refetch();
      setRecomputeSuccess(true);
    } catch (recomputeFailure) {
      const raw =
        recomputeFailure instanceof Error && recomputeFailure.message !== ''
          ? recomputeFailure.message
          : t('discovery.opportunities.error.generic');
      setRecomputeError(redactFailureReason(raw) ?? t('discovery.opportunities.error.generic'));
    } finally {
      setRecomputing(false);
    }
  }, [opportunityId, refetch, t]);

  return (
    <section
      aria-label={t('discovery.opportunities.detail.aria')}
      className="flex flex-col gap-4 rounded-xl border border-border p-4"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            {detail?.opportunity.name ?? t('discovery.opportunities.detail.title')}
          </h2>
          <p className="font-mono text-xs text-muted-foreground">{opportunityId}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={recomputing}
            onClick={() => {
              void handleRecompute();
            }}
          >
            {recomputing
              ? t('discovery.opportunities.recomputing')
              : t('discovery.opportunities.recompute')}
          </Button>
          <PromoteOpportunityButton
            opportunityId={opportunityId}
            productId={linkedProductId}
            onPromoted={onPromoted}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('discovery.opportunities.detail.close')}
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
      </header>

      {isLoading && detail === undefined ? (
        <LoadingState label={t('discovery.opportunities.loadingDetail')} rows={2} />
      ) : null}

      {recomputeError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('discovery.opportunities.recomputeError')}</AlertTitle>
          <AlertDescription>{recomputeError}</AlertDescription>
        </Alert>
      )}

      {recomputeSuccess ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('discovery.opportunities.recomputeSuccess')}
        </p>
      ) : null}

      {error !== null && error !== undefined ? (
        <div className="flex flex-col gap-2">
          {code === undefined ? null : <Badge variant="destructive">{code}</Badge>}
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>
              {code === 'NOT_IMPLEMENTED'
                ? t('discovery.opportunities.error.detailNotImplemented')
                : t('discovery.opportunities.error.detailTitle')}
            </AlertTitle>
            <AlertDescription>
              {errorMessage(error, t('discovery.opportunities.error.generic'))}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {detail === undefined ? null : <OpportunityTabs detail={detail} onEvidence={onEvidence} />}
    </section>
  );
}

/**
 * Opportunity explorer body (§15.4–15.5).
 *
 * The list comes from `opportunities.list`; selecting a row mounts an inline
 * detail panel backed by `opportunities.get` without changing routes. Details
 * only ever render persisted fields, and every score/evidence link opens the
 * evidence drawer backed by `evidence.get`. Missing/error states stay explicit.
 *
 * The body also owns the promotion action: a candidate can be turned into a
 * tracked product through `products.promoteOpportunity`, and once promoted the
 * action becomes a link to the new product. It is exported without its page
 * shell so the discovery candidate pool can embed it directly.
 */
export function OpportunityExplorerBody() {
  const t = useT();
  const [nicheId, setNicheId] = useState<string | undefined>(readNicheIdFromHash);
  const listQuery = useIpcQuery('opportunities.list', {
    limit: 50,
    ...(nicheId === undefined ? {} : { nicheId }),
  });
  const [filters, setFilters] = useState<OpportunityFilterValues>(INITIAL_FILTERS);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [evidenceId, setEvidenceId] = useState<string | undefined>(undefined);
  const [scores, setScores] = useState<Readonly<Record<string, OpportunityScore | undefined>>>({});
  const [promotedProducts, setPromotedProducts] = useState<Readonly<Record<string, string>>>({});
  const [detailDismissed, setDetailDismissed] = useState(false);

  useEffect(() => {
    const onHashChange = (): void => {
      setNicheId(readNicheIdFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const opportunities = listQuery.data ?? EMPTY_OPPORTUNITIES;
  const visible = useMemo(
    () => applyOpportunityFilters(opportunities, filters),
    [opportunities, filters],
  );
  const filtered = isFilterActive(filters);
  const code = errorCode(listQuery.error);

  // Master-detail: the first visible candidate is inspected by default, but
  // closing the panel keeps it closed until another candidate is chosen.
  const activeId = selectedId ?? (detailDismissed ? undefined : visible[0]?.id);

  const handleDetailLoaded = useCallback((detail: OpportunityDetail) => {
    const score = detail.score;
    if (score === undefined) {
      return;
    }
    setScores((current) =>
      current[detail.opportunity.id] === undefined
        ? { ...current, [detail.opportunity.id]: score }
        : current,
    );
  }, []);

  const handlePromoted = useCallback((opportunityId: string, productId: string) => {
    setPromotedProducts((current) => ({ ...current, [opportunityId]: productId }));
  }, []);

  return (
    <>
      {nicheId === undefined ? null : (
        <Alert>
          <AlertTitle>{t('discovery.opportunities.nicheFilter.title')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{nicheId}</span>
            <a className="underline underline-offset-3" href="#/discovery/opportunities">
              {t('discovery.opportunities.nicheFilter.clear')}
            </a>
          </AlertDescription>
        </Alert>
      )}
      {listQuery.error !== null && listQuery.error !== undefined ? (
        <div className="flex flex-col gap-2">
          {code === undefined ? null : (
            <Badge variant="destructive" className="w-fit">
              {code}
            </Badge>
          )}
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>
              {code === 'NOT_IMPLEMENTED'
                ? t('discovery.opportunities.error.listNotImplemented')
                : t('discovery.opportunities.error.listTitle')}
            </AlertTitle>
            <AlertDescription>
              <p>{errorMessage(listQuery.error, t('discovery.opportunities.error.generic'))}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => {
                  void listQuery.refetch();
                }}
              >
                {t('discovery.opportunities.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : listQuery.isLoading && listQuery.data === undefined ? (
        <LoadingState label={t('discovery.opportunities.loading')} rows={5} />
      ) : (
        <>
          {opportunities.length === 0 ? null : (
            <OpportunityFilters
              opportunities={opportunities}
              filters={filters}
              onFiltersChange={setFilters}
            />
          )}

          <OpportunityTable
            opportunities={visible}
            scoreByOpportunityId={scores}
            selectedId={selectedId}
            onSelect={(opportunity) => {
              setSelectedId(opportunity.id);
              setDetailDismissed(false);
            }}
            {...(filtered
              ? {
                  emptyTitle: t('discovery.opportunities.empty.filteredTitle'),
                  emptyDescription: t('discovery.opportunities.empty.filteredDescription'),
                }
              : {
                  emptyDescription: t('discovery.opportunities.empty.description'),
                })}
            emptyAction={
              <a
                href="#/discovery/niches?run=1"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t('discovery.opportunities.empty.run')}
              </a>
            }
          />
        </>
      )}

      {activeId === undefined ? null : (
        <OpportunityDetailPanel
          opportunityId={activeId}
          productId={promotedProducts[activeId]}
          onClose={() => {
            setSelectedId(undefined);
            setDetailDismissed(true);
          }}
          onEvidence={setEvidenceId}
          onDetailLoaded={handleDetailLoaded}
          onPromoted={(productId) => {
            handlePromoted(activeId, productId);
          }}
        />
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
    </>
  );
}

/** Standalone route kept for direct imports; discovery embeds the body. */
export function OpportunityExplorerPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('discovery.opportunities.title')}
        description={t('discovery.opportunities.description')}
      />
      <OpportunityExplorerBody />
    </PageShell>
  );
}
