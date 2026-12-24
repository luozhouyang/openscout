import { cn } from '@openscout/ui/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import { Compass, Layers, MessageCircle, TrendingUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useT } from '../../i18n';
import { MarketTab } from './market-tabs';
import { NichesTab } from './niches';
import { OpportunityExplorerBody } from './opportunities';
import { SocialTab } from './social-tab';

export type DiscoveryTabValue = 'opportunities' | 'niches' | 'market' | 'social';

const TAB_VALUES: readonly DiscoveryTabValue[] = ['opportunities', 'niches', 'market', 'social'];

const TAB_KEYS: Record<DiscoveryTabValue, string> = {
  opportunities: 'discovery.page.tabs.opportunities',
  niches: 'discovery.page.tabs.niches',
  market: 'discovery.page.tabs.market',
  social: 'discovery.page.tabs.social',
};

const DISCOVERY_CATEGORIES: readonly {
  value: DiscoveryTabValue;
  icon: LucideIcon;
  titleKey: string;
  descriptionKey: string;
}[] = [
  {
    value: 'opportunities',
    icon: Compass,
    titleKey: 'discovery.page.categories.opportunities.title',
    descriptionKey: 'discovery.page.categories.opportunities.description',
  },
  {
    value: 'niches',
    icon: Layers,
    titleKey: 'discovery.page.categories.niches.title',
    descriptionKey: 'discovery.page.categories.niches.description',
  },
  {
    value: 'market',
    icon: TrendingUp,
    titleKey: 'discovery.page.categories.market.title',
    descriptionKey: 'discovery.page.categories.market.description',
  },
  {
    value: 'social',
    icon: MessageCircle,
    titleKey: 'discovery.page.categories.social.title',
    descriptionKey: 'discovery.page.categories.social.description',
  },
];

function isDiscoveryTab(value: unknown): value is DiscoveryTabValue {
  return typeof value === 'string' && TAB_VALUES.includes(value as DiscoveryTabValue);
}

/** Map a canonical hash path to its discovery tab, if it has one. */
export function discoveryTabFromPath(path: string): DiscoveryTabValue | undefined {
  const match = /^\/discovery\/(opportunities|niches|market|social)\/?$/.exec(path);
  return match === null ? undefined : (match[1] as DiscoveryTabValue);
}

function readDiscoveryTab(): DiscoveryTabValue {
  if (typeof window === 'undefined') {
    return 'opportunities';
  }
  const raw = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const path = raw.split('?')[0] ?? '';
  return discoveryTabFromPath(path) ?? 'opportunities';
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
 * Four tabs share one route: the opportunity candidate pool, emerging niches,
 * market intelligence with demand trends, and social capture. The active tab
 * mirrors the hash, so deep links and the sidebar land on the right view. Niches
 * keeps an explicit "not connected yet" body; market and social reuse the
 * existing IPC-backed feature components rather than invented data.
 */
export function DiscoveryPage() {
  const t = useT();
  const [tab, changeTab] = useDiscoveryTab();

  return (
    <PageShell>
      <PageHeader title={t('discovery.page.title')} description={t('discovery.page.description')} />

      <div
        role="group"
        aria-label={t('discovery.page.categories.aria')}
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {DISCOVERY_CATEGORIES.map((category) => {
          const Icon = category.icon;
          const active = tab === category.value;
          return (
            <button
              key={category.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                changeTab(category.value);
              }}
              className={cn(
                'flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors',
                active
                  ? 'border-primary/60 bg-primary/5 shadow-xs'
                  : 'border-border bg-card hover:border-primary/40 hover:bg-muted/40',
              )}
            >
              <span
                className={cn(
                  'flex size-8 items-center justify-center rounded-lg',
                  active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <span className="text-sm font-semibold text-foreground">{t(category.titleKey)}</span>
              <span className="text-xs leading-5 text-muted-foreground">
                {t(category.descriptionKey)}
              </span>
            </button>
          );
        })}
      </div>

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
