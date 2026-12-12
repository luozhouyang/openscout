import { useEffect, useState, type ComponentType } from 'react';

import { ErrorBoundary } from '../components/error-boundary';
import { RootLayout } from '../routes/__root';
import { DashboardPage } from '../routes/dashboard';
import { EmergingNichesPage } from '../routes/discovery/niches';
import { OpportunityExplorerPage } from '../routes/discovery/opportunities';
import { TrendingProductsPage } from '../routes/discovery/trending';
import { CompetitionAnalysisPage } from '../routes/market/competition';
import { CustomerAnalysisPage } from '../routes/market/customer';
import { MarketOverviewPage } from '../routes/market/overview';
import { TrendAnalysisPage } from '../routes/market/trend';
import { ListingsPage } from '../routes/listings';
import { NotFoundPage } from '../routes/not-found';
import { ProfitCalculatorPage } from '../routes/profit';
import { ReportsPage } from '../routes/reports';
import { ResearchPage } from '../routes/research';
import { AboutSettingsPage } from '../routes/settings/about';
import { AgentSettingsPage } from '../routes/settings/agent';
import { AiProvidersSettingsPage } from '../routes/settings/ai-providers';
import { DatabaseSettingsPage } from '../routes/settings/database';
import { DataSourcesSettingsPage } from '../routes/settings/data-sources';
import { ExtensionSettingsPage } from '../routes/settings/extension';
import { McpServersSettingsPage } from '../routes/settings/mcp-servers';
import { PlatformsSettingsPage } from '../routes/settings/platforms';
import { SkillsSettingsPage } from '../routes/settings/skills';
import { SocialImportPage } from '../routes/social/import';
import { SourcingPage } from '../routes/sourcing';

const DEFAULT_PATH = '/dashboard';

/** Legacy research routes redirect to the single conversation shell. */
function RedirectToResearch() {
  useEffect(() => {
    if (window.location.hash !== '#/research') {
      window.location.hash = '#/research';
    }
  }, []);
  return null;
}

const ROUTES: Readonly<Record<string, ComponentType>> = {
  [DEFAULT_PATH]: DashboardPage,
  '/discovery/trending': TrendingProductsPage,
  '/discovery/niches': EmergingNichesPage,
  '/discovery/opportunities': OpportunityExplorerPage,
  '/research': ResearchPage,
  // Old bookmarks keep working; the shell owns every research path now.
  '/research/new': RedirectToResearch,
  '/research/running': RedirectToResearch,
  '/research/history': RedirectToResearch,
  '/market/overview': MarketOverviewPage,
  '/market/customer': CustomerAnalysisPage,
  '/market/competition': CompetitionAnalysisPage,
  '/market/trend': TrendAnalysisPage,
  '/listings': ListingsPage,
  '/profit': ProfitCalculatorPage,
  '/sourcing': SourcingPage,
  '/social': SocialImportPage,
  '/reports': ReportsPage,
  '/settings/platforms': PlatformsSettingsPage,
  '/settings/data-sources': DataSourcesSettingsPage,
  '/settings/extension': ExtensionSettingsPage,
  '/settings/agent': AgentSettingsPage,
  '/settings/ai-providers': AiProvidersSettingsPage,
  '/settings/mcp-servers': McpServersSettingsPage,
  '/settings/skills': SkillsSettingsPage,
  '/settings/database': DatabaseSettingsPage,
  '/settings/about': AboutSettingsPage,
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
  return ROUTES[path] ?? NotFoundPage;
}

export function Router() {
  const path = useHashPath();
  const Page = resolveRoute(path);

  return (
    <RootLayout path={path}>
      <ErrorBoundary resetKey={path}>
        <Page />
      </ErrorBoundary>
    </RootLayout>
  );
}
