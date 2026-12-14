import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { useEffect, useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useT } from '../../i18n';
import { MarketTab } from './market-tabs';
import { NichesTab } from './niches';
import { OpportunityExplorerBody } from './opportunities';
import { SocialTab } from './social-tab';
import { TrendingTab } from './trending';

export type DiscoveryTabValue = 'trending' | 'niches' | 'opportunities' | 'market' | 'social';

const TAB_VALUES: readonly DiscoveryTabValue[] = [
  'trending',
  'niches',
  'opportunities',
  'market',
  'social',
];

const TAB_KEYS: Record<DiscoveryTabValue, string> = {
  trending: 'discovery.page.tabs.trending',
  niches: 'discovery.page.tabs.niches',
  opportunities: 'discovery.page.tabs.opportunities',
  market: 'discovery.page.tabs.market',
  social: 'discovery.page.tabs.social',
};

function isDiscoveryTab(value: unknown): value is DiscoveryTabValue {
  return typeof value === 'string' && TAB_VALUES.includes(value as DiscoveryTabValue);
}

/** Map a canonical hash path to its discovery tab, if it has one. */
export function discoveryTabFromPath(path: string): DiscoveryTabValue | undefined {
  const match = /^\/discovery\/(trending|niches|opportunities|market|social)\/?$/.exec(path);
  return match === null ? undefined : (match[1] as DiscoveryTabValue);
}

function readDiscoveryTab(): DiscoveryTabValue {
  if (typeof window === 'undefined') {
    return 'trending';
  }
  const raw = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const path = raw.split('?')[0] ?? '';
  return discoveryTabFromPath(path) ?? 'trending';
}

function useDiscoveryTab(): [DiscoveryTabValue, (value: DiscoveryTabValue) => void] {
  const [tab, setTab] = useState<DiscoveryTabValue>(readDiscoveryTab);

  useEffect(() => {
    const onHashChange = (): void => {
      const raw = window.location.hash.startsWith('#')
        ? window.location.hash.slice(1)
        : window.location.hash;
      const next = discoveryTabFromPath(raw.split('?')[0] ?? '');
      if (next !== undefined) {
        setTab(next);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const changeTab = (value: DiscoveryTabValue): void => {
    setTab(value);
    const next = `#/discovery/${value}`;
    if (window.location.hash !== next) {
      window.location.hash = next;
    }
  };

  return [tab, changeTab];
}

/**
 * Discovery candidate pool (§15.4).
 *
 * Five tabs share one route: trending, emerging niches, the opportunity
 * candidate pool, market intelligence and social capture. The active tab mirrors
 * the hash, so deep links and the sidebar land on the right view. Trending and
 * niches keep an explicit "not connected yet" body; market and social reuse the
 * existing IPC-backed feature components rather than invented data.
 */
export function DiscoveryPage() {
  const t = useT();
  const [tab, changeTab] = useDiscoveryTab();

  return (
    <PageShell>
      <PageHeader title={t('discovery.page.title')} description={t('discovery.page.description')} />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (isDiscoveryTab(value)) {
            changeTab(value);
          }
        }}
        className="gap-6"
      >
        <TabsList variant="line" aria-label={t('discovery.page.tabs.aria')}>
          {TAB_VALUES.map((value) => (
            <TabsTrigger key={value} value={value}>
              {t(TAB_KEYS[value])}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="trending">
          <TrendingTab />
        </TabsContent>
        <TabsContent value="niches">
          <NichesTab />
        </TabsContent>
        <TabsContent value="opportunities">
          <OpportunityExplorerBody />
        </TabsContent>
        <TabsContent value="market">
          <MarketTab />
        </TabsContent>
        <TabsContent value="social">
          <SocialTab />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
