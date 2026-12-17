import { useEffect, useState, type ComponentType } from 'react';

import { ErrorBoundary } from '../components/error-boundary';
import { SettingsLayout } from '../components/settings-layout';
import { RootLayout } from '../routes/__root';
import { CollectionPage } from '../routes/collection/page';
import { DashboardPage } from '../routes/dashboard';
import { DiscoveryPage } from '../routes/discovery';
import { KeywordsPage } from '../routes/keywords';
import { ListingsPage } from '../routes/listings';
import { NotFoundPage } from '../routes/not-found';
import { ProductDetailPage } from '../routes/product-detail';
import { ProductsPage } from '../routes/products';
import { ReportsPage } from '../routes/reports';
import { ResearchPage } from '../routes/research';
import { AboutSettingsPage } from '../routes/settings/about';
import { AgentSettingsPage } from '../routes/settings/agent';
import { AiProvidersSettingsPage } from '../routes/settings/ai-providers';
import { DatabaseSettingsPage } from '../routes/settings/database';
import { DataSourcesSettingsPage } from '../routes/settings/data-sources';
import { ExtensionSettingsPage } from '../routes/settings/extension';
import { GeneralSettingsPage } from '../routes/settings/general';
import { McpServersSettingsPage } from '../routes/settings/mcp-servers';
import { PlatformsSettingsPage } from '../routes/settings/platforms';
import { SkillsSettingsPage } from '../routes/settings/skills';
import { SourcingPage } from '../routes/sourcing';
import { TrackingPage } from '../routes/tracking';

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

const ROUTES: Readonly<Record<string, ComponentType>> = {
  [DEFAULT_PATH]: DashboardPage,
  '/discovery/niches': DiscoveryPage,
  '/discovery/opportunities': DiscoveryPage,
  '/discovery/market': DiscoveryPage,
  '/discovery/social': DiscoveryPage,
  '/products': ProductsPage,
  '/keywords': KeywordsPage,
  '/tracking': TrackingPage,
  '/suppliers': SourcingPage,
  '/reports': ReportsPage,
  '/research': ResearchPage,
  '/collection': CollectionPage,
  // Old research bookmarks keep working; the shell owns every research path now.
  '/research/new': () => <RedirectTo to="/research" />,
  '/research/running': () => <RedirectTo to="/research" />,
  '/research/history': () => <RedirectTo to="/research" />,
  '/settings/general': GeneralSettingsPage,
  '/settings/platforms': PlatformsSettingsPage,
  '/settings/data-sources': DataSourcesSettingsPage,
  '/settings/extension': ExtensionSettingsPage,
  '/settings/agent': AgentSettingsPage,
  '/settings/ai-providers': AiProvidersSettingsPage,
  '/settings/mcp-servers': McpServersSettingsPage,
  '/settings/skills': SkillsSettingsPage,
  '/settings/database': DatabaseSettingsPage,
  '/settings/about': AboutSettingsPage,
  '/listings': ListingsPage,
  '/profit': () => <RedirectTo to="/products" />,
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

export function resolveRoute(path: string): ComponentType {
  if (path === '/products') {
    return ProductsPage;
  }
  if (path.startsWith('/products/')) {
    return ProductDetailPage;
  }
  return ROUTES[path] ?? NotFoundPage;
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
