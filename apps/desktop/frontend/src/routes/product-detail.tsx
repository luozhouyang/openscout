import { OpportunitiesService, ProductsService } from '../lib/bindings';
import type { ProductDetail, SupplierQuote } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import { useMemo, useState, type ReactNode } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageShell } from '../components/page-shell';
import { redactFailureReason } from '../components/task-diagnostics';
import {
  DEFAULT_ANALYSIS_PERIOD_DAYS,
  normalizeAnalysisMarketId,
  periodForDays,
} from '../features/products/analysis/analysis-ui';
import { AnalysisToolbar } from '../features/products/analysis/analysis-toolbar';
import { CompetitionTab } from '../features/products/analysis/competition-tab';
import { CustomerTab } from '../features/products/analysis/customer-tab';
import { DemandTab } from '../features/products/analysis/demand-tab';
import { EntryStrategyTab } from '../features/products/entry-strategy-tab';
import { ProductDetailHeader } from '../features/products/product-detail-header';
import { EntityDrawer, type EntityDrawerTarget } from '../features/products/entity-drawer';
import { ProductEvidencePanel } from '../features/products/product-evidence-panel';
import { ProductKeywordsTab } from '../features/products/product-keywords-tab';
import { ProductOverview } from '../features/products/product-overview';
import { ProductQuotesPanel } from '../features/products/product-quotes-panel';
import { ProductReportsPanel } from '../features/products/product-reports-panel';
import { ProductReviewsPanel } from '../features/products/product-reviews-panel';
import { ProductSocialPanel } from '../features/products/product-social-panel';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { sellerDisplayName } from '../features/products/seller-display';
import { ProfitCalculator } from '../features/profit/profit-calculator';

export type TabKey =
  | 'overview'
  | 'keywords'
  | 'reviews'
  | 'demand'
  | 'competition'
  | 'customer'
  | 'profit'
  | 'entry'
  | 'social'
  | 'reports';

const TABS: readonly { key: TabKey; labelKey: string }[] = [
  { key: 'overview', labelKey: 'products.detail.tabs.overview' },
  { key: 'keywords', labelKey: 'products.detail.tabs.keywords' },
  { key: 'reviews', labelKey: 'products.detail.tabs.reviews' },
  { key: 'demand', labelKey: 'products.detail.tabs.demand' },
  { key: 'competition', labelKey: 'products.detail.tabs.competition' },
  { key: 'customer', labelKey: 'products.detail.tabs.customer' },
  { key: 'profit', labelKey: 'products.detail.tabs.profit' },
  { key: 'entry', labelKey: 'products.detail.tabs.entry' },
  { key: 'social', labelKey: 'products.detail.tabs.social' },
  { key: 'reports', labelKey: 'products.detail.tabs.reports' },
];

/**
 * Read the product id from the hash route.
 *
 * Kept local (rather than importing from the router) so the page and the
 * router do not form an import cycle.
 */
export function readProductIdFromHash(hash: string): string | undefined {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const path = withoutQuery.replace(/\/+$/, '');
  const match = /^\/products\/([^/]+)$/.exec(path);
  if (match?.[1] === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Read the deep-linked tab from a hash route. Unknown or absent values fall
 * back to the overview so a stale link never renders a blank page.
 */
export function readProductDetailTab(hash: string): TabKey {
  const query = hash.split('?')[1] ?? '';
  const value = new URLSearchParams(query).get('tab');
  return value !== null && TABS.some((tab) => tab.key === value) ? (value as TabKey) : 'overview';
}

function currentProductId(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return readProductIdFromHash(window.location.hash);
}

/**
 * The contract has no "not found" code, so the service's `PRODUCT_NOT_FOUND`
 * message substring is the only signal. Matching it keeps the empty state
 * tied to what the service actually throws.
 */
function isNotFound(error: Error | null | undefined): boolean {
  return error !== null && error !== undefined && error.message.includes('PRODUCT_NOT_FOUND');
}

/**
 * Calculator defaults for the product's profit tab.
 *
 * Every value comes from the same primary listing (earliest first-seen, id as
 * tiebreak), so a currency from one listing is never combined with a price or
 * platform from another. Without listings only the observed price-range
 * currency is known; costs and fees stay blank.
 */
function profitDefaultsFor(detail: ProductDetail | undefined) {
  if (detail === undefined) return undefined;
  const primary = [...detail.listings].sort(
    (a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.id.localeCompare(b.id),
  )[0];
  const range = detail.summary.priceRanges[0];
  if (primary === undefined) {
    return range?.currency === undefined ? undefined : { currency: range.currency };
  }
  const currency = primary.currency ?? range?.currency;
  const platform = primary.platform;
  const market = primary.marketId;
  const sellingPrice = primary.price;
  return {
    ...(currency === undefined ? {} : { currency }),
    ...(platform === undefined ? {} : { platform }),
    ...(market === undefined ? {} : { market }),
    ...(sellingPrice === undefined ? {} : { sellingPrice }),
  };
}

function isAnalysisTab(tab: TabKey): boolean {
  return tab === 'demand' || tab === 'competition' || tab === 'customer' || tab === 'entry';
}

export interface ProductDetailPageProps {
  /** Route id; when omitted the hash route is parsed. Tests pass it directly. */
  productId?: string | undefined;
}

/** Product detail shell with the nine workspace tabs (§15.3). */
export function ProductDetailPage({ productId }: ProductDetailPageProps = {}) {
  const t = useT();
  const [tab, setTab] = useState<TabKey>(() =>
    readProductDetailTab(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const resolvedId = productId ?? currentProductId();
  const detailInput = { id: resolvedId ?? '' };
  const query = useBindingQuery(
    ['products', 'get', detailInput],
    () => ProductsService.GetProduct(detailInput),
    { enabled: resolvedId !== undefined },
  );

  const detail: ProductDetail | undefined = query.data as unknown as ProductDetail | undefined;
  const refetch = (): void => {
    void query.refetch();
  };
  const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<SupplierQuote | undefined>(undefined);

  const [selectedMarketId, setSelectedMarketId] = useState<string | undefined>(undefined);
  const [analysisDays, setAnalysisDays] = useState<number>(DEFAULT_ANALYSIS_PERIOD_DAYS);
  const period = useMemo(() => periodForDays(analysisDays), [analysisDays]);

  // The default market is the first linked opportunity's target market when
  // the opportunity carries one; otherwise it falls back to US. A user pick
  // always wins over the derived default.
  const firstOpportunityId = detail?.opportunities[0]?.opportunityId;
  const opportunityInput = { id: firstOpportunityId ?? '' };
  const opportunityQuery = useBindingQuery(
    ['opportunities', 'get', opportunityInput],
    () => OpportunitiesService.GetOpportunity(opportunityInput),
    { enabled: firstOpportunityId !== undefined },
  );
  const marketId =
    selectedMarketId ??
    normalizeAnalysisMarketId((opportunityQuery.data?.opportunity.targetMarkets ?? [])[0]);

  const renderTab = (product: ProductDetail): ReactNode => {
    switch (tab) {
      case 'overview':
        return (
          <ProductOverview
            detail={product}
            onChanged={refetch}
            onOpenSeller={(seller) => {
              setDrawerTarget({
                kind: 'seller',
                sellerId: seller.id,
                displayName: sellerDisplayName(seller, t('products.seller.unknown')),
              });
            }}
          />
        );
      case 'keywords':
        return <ProductKeywordsTab productId={product.product.id} />;
      case 'reviews':
        return <ProductReviewsPanel productId={product.product.id} listings={product.listings} />;
      case 'demand':
        return <DemandTab productId={product.product.id} marketId={marketId} period={period} />;
      case 'competition':
        return <CompetitionTab productId={product.product.id} marketId={marketId} />;
      case 'customer':
        return <CustomerTab productId={product.product.id} marketId={marketId} />;
      case 'profit':
        return (
          <div className="flex flex-col gap-6">
            {product.summary.profitMargin === undefined ? (
              <Alert>
                <AlertTitle>{t('products.detail.profit.unmeasuredTitle')}</AlertTitle>
                <AlertDescription>
                  {t('products.detail.profit.unmeasuredDescription')}
                </AlertDescription>
              </Alert>
            ) : null}
            <ProfitCalculator
              productId={product.product.id}
              defaults={profitDefaultsFor(product)}
              initialQuote={selectedQuote}
              onSaved={refetch}
            />
            <ProductQuotesPanel
              productId={product.product.id}
              onUseQuote={(quote) =>
                // A fresh object makes every click an explicit "use quote"
                // action, even when the same quote is chosen twice.
                setSelectedQuote({ ...quote })
              }
            />
          </div>
        );
      case 'entry':
        return <EntryStrategyTab productId={product.product.id} marketId={marketId} />;
      case 'social':
        return (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              <a className="underline underline-offset-3" href="#/discovery/social">
                {t('products.detail.social.link')}
              </a>{' '}
              — {t('products.detail.social.description')}
            </p>
            <ProductSocialPanel productId={product.product.id} />
            <ProductEvidencePanel productId={product.product.id} />
          </div>
        );
      case 'reports':
        return (
          <ProductReportsPanel
            productId={product.product.id}
            marketId={marketId}
            opportunityIds={product.opportunities.map((opportunity) => opportunity.opportunityId)}
          />
        );
    }
  };

  return (
    <PageShell>
      {resolvedId === undefined ? (
        <EmptyState
          title={t('products.detail.notFound')}
          description={t('products.detail.notFoundDescription')}
          action={
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/products">
              {t('products.detail.back')}
            </a>
          }
        />
      ) : query.isLoading && detail === undefined ? (
        <LoadingState label={t('products.detail.loading')} rows={4} />
      ) : isNotFound(query.error) || (query.error === null && detail === undefined) ? (
        <EmptyState
          title={t('products.detail.notFound')}
          description={t('products.detail.notFoundDescription')}
          action={
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/products">
              {t('products.detail.back')}
            </a>
          }
        />
      ) : query.error !== null && query.error !== undefined ? (
        <EmptyState
          title={t('products.detail.loadError')}
          description={
            redactFailureReason(query.error.message) ?? t('products.load.error.fallback')
          }
          action={
            <Button type="button" variant="outline" size="sm" onClick={refetch}>
              {t('products.detail.retry')}
            </Button>
          }
        />
      ) : detail === undefined ? (
        <EmptyState
          title={t('products.detail.notFound')}
          description={t('products.detail.notFoundDescription')}
          action={
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/products">
              {t('products.detail.back')}
            </a>
          }
        />
      ) : (
        <>
          <ProductDetailHeader product={detail.product} onChanged={refetch} />
          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(value as TabKey);
            }}
          >
            <TabsList
              variant="line"
              aria-label={t('products.detail.tabs.label')}
              className="max-w-full overflow-x-auto"
            >
              {TABS.map(({ key, labelKey }) => (
                <TabsTrigger key={key} value={key}>
                  {t(labelKey)}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value={tab} className="flex flex-col gap-4 pt-2">
              {isAnalysisTab(tab) ? (
                <AnalysisToolbar
                  marketId={marketId}
                  onMarketChange={setSelectedMarketId}
                  days={analysisDays}
                  onDaysChange={setAnalysisDays}
                  showPeriod={tab === 'demand'}
                />
              ) : null}
              {renderTab(detail)}
            </TabsContent>
          </Tabs>
        </>
      )}
      <EntityDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
    </PageShell>
  );
}
