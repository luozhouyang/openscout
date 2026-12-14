import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { useState } from 'react';

import { CompetitionAnalysis } from '../../features/market/competition-analysis';
import { CustomerAnalysis } from '../../features/market/customer-analysis';
import { MarketOverview } from '../../features/market/market-overview';
import { TrendAnalysis } from '../../features/market/trend-analysis';
import {
  DEFAULT_MARKET_ID,
  MarketSelector,
  marketCurrency,
  normalizeMarketError,
  type MarketCode,
} from '../../features/market/market-charts';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';

const TREND_OBSERVATION_LIMIT = 200;

function MarketOverviewTab({ marketId }: { marketId: MarketCode }) {
  const t = useT();
  const query = useIpcQuery('market.getOverview', { marketId });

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
  const query = useIpcQuery('market.getCustomer', { marketId });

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
  const query = useIpcQuery('market.getCompetition', { marketId });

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
  const query = useIpcQuery('market.getTrends', {
    marketId,
    limit: TREND_OBSERVATION_LIMIT,
  });

  return (
    <TrendAnalysis
      observations={query.data}
      isLoading={query.isLoading}
      error={normalizeMarketError(query.error, t('market.error.fallback'))}
    />
  );
}

/**
 * Market tab inside the discovery candidate pool.
 *
 * The four market views reuse the same IPC queries and feature components as
 * their standalone routes; only the outer `PageShell`/`PageHeader` is dropped so
 * the discovery page owns the frame. The market selector is shared by every
 * sub-tab so switching views keeps the chosen market.
 */
export function MarketTab() {
  const t = useT();
  const [marketId, setMarketId] = useState<MarketCode>(DEFAULT_MARKET_ID);

  return (
    <Tabs defaultValue="overview" className="gap-4">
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
