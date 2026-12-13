import type { ProductDetail } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { useState, type ReactNode } from 'react';

import { EmptyState } from '../components/empty-state';
import { PageShell } from '../components/page-shell';
import { redactFailureReason } from '../components/task-diagnostics';
import { ProductDetailHeader } from '../features/products/product-detail-header';
import { ProductEvidencePanel } from '../features/products/product-evidence-panel';
import { ProductOverview } from '../features/products/product-overview';
import { ProductQuotesPanel } from '../features/products/product-quotes-panel';
import { ProductReportsPanel } from '../features/products/product-reports-panel';
import { ProductSocialPanel } from '../features/products/product-social-panel';
import { useIpcQuery } from '../hooks/use-ipc-query';
import { useT } from '../i18n';
import { ProfitCalculator } from '../features/profit/profit-calculator';

type TabKey = 'overview' | 'demand' | 'competition' | 'customer' | 'profit' | 'social' | 'reports';

const TABS: readonly { key: TabKey; labelKey: string }[] = [
  { key: 'overview', labelKey: 'products.detail.tabs.overview' },
  { key: 'demand', labelKey: 'products.detail.tabs.demand' },
  { key: 'competition', labelKey: 'products.detail.tabs.competition' },
  { key: 'customer', labelKey: 'products.detail.tabs.customer' },
  { key: 'profit', labelKey: 'products.detail.tabs.profit' },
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

function currentProductId(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return readProductIdFromHash(window.location.hash);
}

function isNotFound(error: Error | null | undefined): boolean {
  if (error === null || error === undefined) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    error.message.includes('PRODUCT_NOT_FOUND') ||
    (typeof code === 'string' && code === 'PRODUCT_NOT_FOUND')
  );
}

export interface ProductDetailPageProps {
  /** Route id; when omitted the hash route is parsed. Tests pass it directly. */
  productId?: string | undefined;
}

/** Product detail shell with the seven workspace tabs (§15.3). */
export function ProductDetailPage({ productId }: ProductDetailPageProps = {}) {
  const t = useT();
  const [tab, setTab] = useState<TabKey>('overview');
  const resolvedId = productId ?? currentProductId();
  const query = useIpcQuery(
    'products.get',
    { id: resolvedId ?? '' },
    { enabled: resolvedId !== undefined },
  );

  const detail: ProductDetail | undefined = query.data;
  const refetch = (): void => {
    void query.refetch();
  };

  const renderTab = (product: ProductDetail): ReactNode => {
    switch (tab) {
      case 'overview':
        return <ProductOverview detail={product} onChanged={refetch} />;
      case 'demand':
      case 'competition':
      case 'customer':
        return (
          <EmptyState
            title={t('products.detail.analysis.title')}
            description={t('products.detail.analysis.description')}
          />
        );
      case 'profit':
        return (
          <div className="flex flex-col gap-6">
            <ProfitCalculator productId={product.product.id} />
            <ProductQuotesPanel productId={product.product.id} />
          </div>
        );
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
        />
      ) : query.isLoading && detail === undefined ? (
        <EmptyState title={t('products.detail.loading')} />
      ) : isNotFound(query.error) || (query.error === null && detail === undefined) ? (
        <EmptyState
          title={t('products.detail.notFound')}
          description={t('products.detail.notFoundDescription')}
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
            <TabsList variant="line" aria-label={t('products.detail.tabs.label')}>
              {TABS.map(({ key, labelKey }) => (
                <TabsTrigger key={key} value={key}>
                  {t(labelKey)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="pt-2">{renderTab(detail)}</div>
        </>
      )}
    </PageShell>
  );
}
