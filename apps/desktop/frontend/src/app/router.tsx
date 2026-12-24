import { useEffect, useState, type ComponentType } from 'react';

import { ErrorBoundary } from '../components/error-boundary';
import { SettingsLayout } from '../components/settings-layout';
import { RootLayout } from '../routes/__root';
import { CollectionPage } from '../routes/collection/page';
import { ComparePage } from '../routes/compare';
import { DashboardPage } from '../routes/dashboard';
import { DiscoveryPage } from '../routes/discovery';
import { KeywordsPage } from '../routes/keywords';
import { NotFoundPage } from '../routes/not-found';
import { OpsAdsRoute } from '../routes/ops/ads';
import { OpsLogisticsRoute } from '../routes/ops/logistics';
import { OpsOrdersRoute } from '../routes/ops/orders';
import { OpsOverviewPage } from '../routes/ops/overview';
import { OpsProductsRoute } from '../routes/ops/products';
import { OpsStoresRoute } from '../routes/ops/stores';
import { OpsSuppliersRoute } from '../routes/ops/suppliers';
import { ProductDetailPage } from '../routes/product-detail';
import { ProductsPage } from '../routes/products';
import { ProfitCalculatorPage } from '../routes/profit';
import { AboutSettingsPage } from '../routes/settings/about';
import { AiProvidersSettingsPage } from '../routes/settings/ai-providers';
import { DatabaseSettingsPage } from '../routes/settings/database';
import { ExtensionSettingsPage } from '../routes/settings/extension';
import { IntegrationsPage } from '../routes/integrations';
import { GeneralSettingsPage } from '../routes/settings/general';
import { PlatformsSettingsPage } from '../routes/settings/platforms';
import { SourcingPage } from '../routes/sourcing';
import { TrackingPage } from '../routes/tracking';
import { MarketWatchPage } from '../routes/watch';

const DEFAULT_PATH = '/dashboard';

/** Legacy paths rewrite the hash to their canonical route. */
function RedirectTo({ to }: { to: string }) {
  useEffect(() => {
    if (window.location.hash !== `#${to}`) {
      window.location.hash = `#${to}`;
    }
  }, [to]);
  return null;
}

/** Legacy listings URL renders the collection workspace on its results tab. */
function ListingsRoutePage() {
  return <CollectionPage initialTab="results" />;
}

const ROUTES: Readonly<Record<string, ComponentType>> = {
  [DEFAULT_PATH]: DashboardPage,
  '/ops': OpsOverviewPage,
  '/ops/stores': OpsStoresRoute,
  '/ops/products': OpsProductsRoute,
  '/ops/orders': OpsOrdersRoute,
  '/ops/suppliers': OpsSuppliersRoute,
  '/ops/logistics': OpsLogisticsRoute,
  '/ops/ads': OpsAdsRoute,
  '/discovery/niches': DiscoveryPage,
  '/discovery/opportunities': DiscoveryPage,
  '/discovery/market': DiscoveryPage,
  '/discovery/social': DiscoveryPage,
  '/products': ProductsPage,
  '/compare': ComparePage,
  '/keywords': KeywordsPage,
  '/tracking': TrackingPage,
  '/watch': MarketWatchPage,
  '/suppliers': SourcingPage,
  '/collection': CollectionPage,
  '/integrations': IntegrationsPage,
  '/settings/general': GeneralSettingsPage,
  '/settings/platforms': PlatformsSettingsPage,
  '/settings/ai-providers': AiProvidersSettingsPage,
  '/settings/extension': ExtensionSettingsPage,
  '/settings/database': DatabaseSettingsPage,
  '/settings/about': AboutSettingsPage,
  '/listings': ListingsRoutePage,
  '/profit': ProfitCalculatorPage,
  '/profit-calculator': ProfitCalculatorPage,
  '/sourcing': () => <RedirectTo to="/suppliers" />,
  '/social': () => <RedirectTo to="/discovery/social" />,
};

/**
 * Normalize a `location.hash` value into the canonical route path.
 * `#`, `#/` and unknown empty values all resolve to the dashboard.
 */
export function readHashPath(hash: string): string {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const trimmed = withoutQuery.replace(/\/+$/, '');
  if (trimmed === '') {
    return DEFAULT_PATH;
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function currentHashPath(): string {
  if (typeof window === 'undefined') {
    return DEFAULT_PATH;
  }
  return readHashPath(window.location.hash);
}

/** Subscribe to hash-based navigation so the app works from `file://`. */
export function useHashPath(): string {
  const [path, setPath] = useState(currentHashPath);

  useEffect(() => {
    if (window.location.hash === '') {
      try {
        window.history.replaceState(null, '', `#${DEFAULT_PATH}`);
      } catch {
        // Some sandboxed/`file://` contexts reject replaceState; navigation
        // still works because the state below already defaults to the dashboard.
      }
    }
    const onChange = () => {
      setPath(currentHashPath());
    };
    window.addEventListener('hashchange', onChange);
    onChange();
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  return path;
}

/** Ops sub-paths (e.g. `/ops/orders/123`) resolve to their module page. */
const OPS_PREFIX_ROUTES: ReadonlyArray<readonly [string, ComponentType]> = [
  ['/ops/stores', OpsStoresRoute],
  ['/ops/products', OpsProductsRoute],
  ['/ops/orders', OpsOrdersRoute],
  ['/ops/suppliers', OpsSuppliersRoute],
  ['/ops/logistics', OpsLogisticsRoute],
  ['/ops/ads', OpsAdsRoute],
];

export function resolveRoute(path: string): ComponentType {
  if (path === '/products') {
    return ProductsPage;
  }
  if (path.startsWith('/products/')) {
    return ProductDetailPage;
  }
  const direct = ROUTES[path];
  if (direct !== undefined) {
    return direct;
  }
  for (const [prefix, page] of OPS_PREFIX_ROUTES) {
    if (path.startsWith(`${prefix}/`)) {
      return page;
    }
  }
  return NotFoundPage;
}

export function readProductId(hash: string): string | undefined {
  const path = readHashPath(hash);
  const match = /^\/products\/([^/]+)$/.exec(path);
  return match?.[1] === undefined ? undefined : decodeURIComponent(match[1]);
}

export function Router() {
  const path = useHashPath();
  const Page = resolveRoute(path);
  const isSettings = path.startsWith('/settings');

  return (
    <RootLayout path={path}>
      <ErrorBoundary resetKey={path}>
        {isSettings ? (
          <SettingsLayout path={path}>
            <Page />
          </SettingsLayout>
        ) : (
          <Page />
        )}
      </ErrorBoundary>
    </RootLayout>
  );
}
