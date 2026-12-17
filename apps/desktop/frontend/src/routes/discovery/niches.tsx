import type { NicheSummary } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@openscout/ui/components/card';
import { useEffect, useRef } from 'react';

import { EmptyState } from '../../components/empty-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { LoadingState } from '../../components/loading-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import {
  DISCOVERY_WARNING_KEYS,
  RunDiscoveryPanel,
} from '../../features/discovery/run-discovery-panel';
import { DiscoveryService } from '../../lib/bindings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

const ABSOLUTE_PATH_PATTERN = /\/(?:Users|home|private|var|tmp|opt|etc)\/[^\s'"]+/gi;

function redactedLoadError(error: Error, fallback: string): string {
  const redacted = redactFailureReason(error.message);
  if (redacted === undefined) {
    return fallback;
  }
  return redacted.replace(ABSOLUTE_PATH_PATTERN, '[REDACTED_PATH]');
}

function wantsRunFromHash(): boolean {
  if (typeof window === 'undefined') return false;
  const query = window.location.hash.split('?')[1] ?? '';
  return new URLSearchParams(query).get('run') === '1';
}

/** Emerging-niches body shared by the discovery tab and the legacy route. */
export function NichesTab() {
  const t = useT();
  const query = useBindingQuery(['discovery', 'getNiches'], () => DiscoveryService.GetNiches());
  const lastRun = useBindingQuery(['discovery', 'getLastRun'], () => DiscoveryService.GetLastRun());
  const panelRef = useRef<HTMLDivElement | null>(null);
  const niches: readonly NicheSummary[] = Array.isArray(query.data)
    ? (query.data as unknown as NicheSummary[])
    : [];

  useEffect(() => {
    if (wantsRunFromHash()) {
      panelRef.current?.scrollIntoView?.({ block: 'nearest' });
      panelRef.current?.focus?.();
    }
  }, []);

  const focusRunner = (): void => {
    panelRef.current?.scrollIntoView?.({ block: 'nearest' });
    panelRef.current?.focus?.();
  };

  const lastRunSummary = lastRun.data ?? null;

  return (
    <div className="flex flex-col gap-4">
      <RunDiscoveryPanel
        ref={panelRef}
        onCompleted={() => {
          void query.refetch();
          void lastRun.refetch();
        }}
      />

      {lastRunSummary === null ? null : (
        <Alert>
          <AlertTitle>{t('discovery.niches.lastRunTitle')}</AlertTitle>
          <AlertDescription className="flex flex-col gap-1">
            <span>
              {t('discovery.niches.stats', {
                niches: (lastRunSummary.nicheIds ?? []).length,
                scanned: lastRunSummary.stats.listingsScanned,
                withEvidence: lastRunSummary.stats.listingsWithEvidence,
                linked: lastRunSummary.stats.productLinksAdded,
              })}
            </span>
            {(lastRunSummary.warnings ?? []).length === 0 ? null : (
              <ul className="list-disc pl-4">
                {(lastRunSummary.warnings ?? []).map((warning) => (
                  <li key={warning}>
                    {DISCOVERY_WARNING_KEYS[warning] === undefined
                      ? warning
                      : t(DISCOVERY_WARNING_KEYS[warning]!)}
                  </li>
                ))}
              </ul>
            )}
          </AlertDescription>
        </Alert>
      )}

      {query.isLoading && query.data === undefined ? (
        <LoadingState label={t('discovery.niches.loading')} rows={2} />
      ) : query.error !== null && query.error !== undefined ? (
        <EmptyState
          title={t('discovery.niches.loadError')}
          description={redactedLoadError(query.error, t('discovery.niches.loadError'))}
        />
      ) : niches.length === 0 ? (
        <EmptyState
          title={t('discovery.niches.emptyTitle')}
          description={t('discovery.niches.emptyDescription')}
          action={
            <Button type="button" size="sm" onClick={focusRunner}>
              {t('discovery.niches.run')}
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {niches.map((niche) => (
            <li key={niche.id}>
              <Card size="sm">
                <CardHeader>
                  <CardTitle>{niche.name}</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-sm">
                  {niche.description === undefined ? null : (
                    <p className="text-muted-foreground">{niche.description}</p>
                  )}
                  <div className="flex flex-wrap gap-1">
                    {niche.keywords.map((keyword) => (
                      <Badge key={keyword} variant="outline">
                        {keyword}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-muted-foreground">
                    {t('discovery.niches.meta', {
                      keywords: niche.keywordCount,
                      listings: niche.listingCount,
                      products: niche.productCount,
                      opportunities: niche.opportunityCount,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('discovery.niches.confidence', {
                      value:
                        niche.confidence === undefined
                          ? '—'
                          : `${Math.round(niche.confidence * 100)}%`,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('discovery.niches.trendUnknown')}
                  </p>
                  <a
                    className="underline underline-offset-3"
                    href={`#/discovery/opportunities?nicheId=${encodeURIComponent(niche.id)}`}
                  >
                    {t('discovery.niches.viewOpportunities')}
                  </a>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Legacy standalone route kept for direct imports; discovery tabs embed the body. */
export function EmergingNichesPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('discovery.niches.title')}
        description={t('discovery.niches.description')}
      />
      <NichesTab />
    </PageShell>
  );
}
