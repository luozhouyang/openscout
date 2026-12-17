import { apiClient } from '../../lib/api-client';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import { useEffect, useState } from 'react';

import { CompetitionAnalysis } from '../../features/market/competition-analysis';
import { CustomerAnalysis } from '../../features/market/customer-analysis';
import { ListingTrendSourcesCard } from '../../features/market/listing-trend-card';
import { MarketOverview } from '../../features/market/market-overview';
import { TrendAnalysis } from '../../features/market/trend-analysis';
import {
  DEFAULT_MARKET_ID,
  MarketSelector,
  marketCurrency,
  normalizeMarketError,
  type MarketCode,
} from '../../features/market/market-charts';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT } from '../../i18n';

const MARKET_TABS = ['overview', 'customer', 'competition', 'trend'] as const;
type MarketTabValue = (typeof MARKET_TABS)[number];

function isMarketTab(value: string | null): value is MarketTabValue {
  return value !== null && (MARKET_TABS as readonly string[]).includes(value);
}

/** Read the active market sub-tab from the discovery hash query. */
export function readMarketTab(): MarketTabValue {
  if (typeof window === 'undefined') {
    return 'overview';
  }
  const raw = window.location.hash.replace(/^#/, '');
  const query = raw.split('?')[1] ?? '';
  const value = new URLSearchParams(query).get('tab');
  return isMarketTab(value) ? value : 'overview';
}

/** Persist the active market sub-tab so reloads and deep links keep it. */
export function writeMarketTab(value: MarketTabValue): void {
  const next = `#/discovery/market?tab=${value}`;
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}

function MarketOverviewTab({ marketId }: { marketId: MarketCode }) {
  const t = useT();
  const query = useApiQuery('market.getOverview', { marketId });

  return (
    <MarketOverview
      overview={query.data}
      isLoading={query.isLoading}
      error={normalizeMarketError(query.error, t('market.error.fallback'))}
    />
  );
}

function CustomerAnalysisTab({ marketId }: { marketId: MarketCode }) {
  const t = useT();
  const query = useApiQuery('market.getCustomer', { marketId });

  return (
    <CustomerAnalysis
      analysis={query.data}
      isLoading={query.isLoading}
      error={normalizeMarketError(query.error, t('market.error.fallback'))}
    />
  );
}

function CompetitionAnalysisTab({ marketId }: { marketId: MarketCode }) {
  const t = useT();
  const query = useApiQuery('market.getCompetition', { marketId });

  return (
    <CompetitionAnalysis
      analysis={query.data}
      isLoading={query.isLoading}
      error={normalizeMarketError(query.error, t('market.error.fallback'))}
      currency={marketCurrency(marketId)}
    />
  );
}

function TrendAnalysisTab({ marketId }: { marketId: MarketCode }) {
  const t = useT();
  const query = useApiQuery('trends.getMarketView', { marketId, limit: 200 });
  const sources = useApiQuery('trends.listSources');
  return (
    <div className="flex flex-col gap-4">
      <TrendAnalysis
        view={query.data}
        sources={sources.data}
        isLoading={query.isLoading}
        error={normalizeMarketError(query.error, t('market.error.fallback'))}
        onImported={() => {
          void query.refetch();
          void sources.refetch();
        }}
      />
      <ListingTrendSourcesCard
        sources={sources.data}
        isLoading={sources.isLoading}
        error={sources.error?.message}
      />
    </div>
  );
}

/**
 * Market tab inside the discovery candidate pool.
 *
 * The four market views reuse the same IPC queries and feature components; only
 * the outer `PageShell`/`PageHeader` is dropped so the discovery page owns the
 * frame. The market selector is shared by every sub-tab so switching views keeps
 * the chosen market, and the active sub-tab persists in the hash query.
 */
export function MarketTab() {
  const t = useT();
  const [marketId, setMarketId] = useState<MarketCode>(DEFAULT_MARKET_ID);
  const [tab, setTab] = useState<MarketTabValue>(readMarketTab);

  useEffect(() => {
    const onChange = (): void => {
      setTab(readMarketTab());
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  const changeTab = (value: string): void => {
    if (!isMarketTab(value)) {
      return;
    }
    setTab(value);
    writeMarketTab(value);
  };

  return (
    <Tabs value={tab} onValueChange={changeTab} className="gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList variant="line" aria-label={t('discovery.page.market.tabs.aria')}>
          <TabsTrigger value="overview">{t('discovery.page.market.overview')}</TabsTrigger>
          <TabsTrigger value="customer">{t('discovery.page.market.customer')}</TabsTrigger>
          <TabsTrigger value="competition">{t('discovery.page.market.competition')}</TabsTrigger>
          <TabsTrigger value="trend">{t('discovery.page.market.trend')}</TabsTrigger>
        </TabsList>
        <MarketSelector value={marketId} onChange={setMarketId} />
      </div>

      <TabsContent value="overview">
        <MarketOverviewTab marketId={marketId} />
      </TabsContent>
      <TabsContent value="customer">
        <CustomerAnalysisTab marketId={marketId} />
      </TabsContent>
      <TabsContent value="competition">
        <CompetitionAnalysisTab marketId={marketId} />
      </TabsContent>
      <TabsContent value="trend">
        <TrendAnalysisTab marketId={marketId} />
      </TabsContent>
    </Tabs>
  );
}
