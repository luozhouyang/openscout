import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type {
  ProductListResult,
  ProductMatchListResult,
  ProductSummary,
} from '@openscout/contracts';
import { ClipboardCheck, Eye, GitMerge, Rocket } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { ProductsService } from '../../lib/bindings';

/**
 * Product counts on the dashboard. Every number comes from `products.list` or
 * `products.listMatches`; an absent payload renders an unavailable state and a
 * zero count renders an explicit empty message, never a bare "0" metric.
 */

function readProductList(value: unknown): ProductListResult | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { items, total } = value as { items?: unknown; total?: unknown };
  if (!Array.isArray(items) || typeof total !== 'number') {
    return undefined;
  }
  return value as ProductListResult;
}

function readMatchList(value: unknown): ProductMatchListResult | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { groups, total } = value as { groups?: unknown; total?: unknown };
  if (!Array.isArray(groups) || typeof total !== 'number') {
    return undefined;
  }
  return value as ProductMatchListResult;
}

function productEntries(items: readonly ProductSummary[]): ReactNode[] {
  return items.slice(0, 4).map((item) => (
    <li key={item.id} className="truncate text-sm">
      <a href={`#/products/${item.id}`} className="font-medium text-foreground hover:underline">
        {item.canonicalName}
      </a>
    </li>
  ));
}

function matchEntries(groups: ProductMatchListResult['groups']): ReactNode[] {
  return groups.slice(0, 4).map((group) => (
    <li key={`${group.left.id}:${group.right.id}`} className="truncate text-sm">
      <a
        href={`#/products/${group.left.id}`}
        className="font-medium text-foreground hover:underline"
      >
        {group.left.canonicalName}
      </a>
      <span aria-hidden="true" className="mx-1 text-muted-foreground">
        ↔
      </span>
      <a
        href={`#/products/${group.right.id}`}
        className="font-medium text-foreground hover:underline"
      >
        {group.right.canonicalName}
      </a>
    </li>
  ));
}

interface ProductCountCardProps {
  viewAllHref: string;
  title: string;
  description: string;
  icon: LucideIcon;
  total: number | undefined;
  isLoading: boolean;
  entries: readonly ReactNode[];
  emptyMessage: string;
}

function ProductCountCard({
  viewAllHref,
  title,
  description,
  icon: Icon,
  total,
  isLoading,
  entries,
  emptyMessage,
}: ProductCountCardProps) {
  const t = useT();
  return (
    <Card size="sm" className="min-h-40">
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <Icon aria-hidden="true" className="size-4" />
          </span>
          <CardTitle role="heading" aria-level={2}>
            {title}
          </CardTitle>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        {total === undefined ? (
          <p className="text-sm text-muted-foreground">
            {isLoading
              ? t('common.dashboard.products.loading')
              : t('common.dashboard.products.unavailable')}
          </p>
        ) : total === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyMessage}</p>
        ) : (
          <div className="flex flex-1 flex-col gap-2">
            <p className="text-2xl font-semibold tabular-nums text-foreground">{total}</p>
            {entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('common.dashboard.products.rowsUnavailable')}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">{entries}</ul>
            )}
            <a
              href={viewAllHref}
              className="mt-auto text-sm font-medium text-muted-foreground hover:underline"
            >
              {t('common.dashboard.products.viewAll')}
            </a>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Four product-focused cards: products awaiting confirmation, pending merge
 * proposals, watched products and products in pursuit.
 */
export function ProductCards() {
  const t = useT();
  const provisionalInput = { status: 'provisional', limit: 5 };
  const matchesInput = { limit: 5 };
  const watchInput = { decision: 'watch', limit: 5 };
  const pursueInput = { decision: 'pursue', limit: 5 };
  const provisional = useBindingQuery(['products', 'list', provisionalInput], () =>
    ProductsService.ListProducts(provisionalInput),
  );
  const matches = useBindingQuery(['products', 'listMatches', matchesInput], () =>
    ProductsService.ListProductMatches(matchesInput),
  );
  const watch = useBindingQuery(['products', 'list', watchInput], () =>
    ProductsService.ListProducts(watchInput),
  );
  const pursue = useBindingQuery(['products', 'list', pursueInput], () =>
    ProductsService.ListProducts(pursueInput),
  );

  const provisionalList = readProductList(provisional.data);
  const matchList = readMatchList(matches.data);
  const watchList = readProductList(watch.data);
  const pursueList = readProductList(pursue.data);

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <ProductCountCard
        viewAllHref="#/products"
        title={t('common.dashboard.products.provisional.title')}
        description={t('common.dashboard.products.provisional.description')}
        icon={ClipboardCheck}
        total={provisionalList?.total}
        isLoading={provisional.isLoading}
        entries={provisionalList === undefined ? [] : productEntries(provisionalList.items)}
        emptyMessage={t('common.dashboard.products.provisional.empty')}
      />
      <ProductCountCard
        viewAllHref="#/products"
        title={t('common.dashboard.products.merges.title')}
        description={t('common.dashboard.products.merges.description')}
        icon={GitMerge}
        total={matchList?.total}
        isLoading={matches.isLoading}
        entries={matchList === undefined ? [] : matchEntries(matchList.groups)}
        emptyMessage={t('common.dashboard.products.merges.empty')}
      />
      <ProductCountCard
        viewAllHref="#/tracking?stage=watch"
        title={t('common.dashboard.products.watch.title')}
        description={t('common.dashboard.products.watch.description')}
        icon={Eye}
        total={watchList?.total}
        isLoading={watch.isLoading}
        entries={watchList === undefined ? [] : productEntries(watchList.items)}
        emptyMessage={t('common.dashboard.products.watch.empty')}
      />
      <ProductCountCard
        viewAllHref="#/tracking?stage=pursue"
        title={t('common.dashboard.products.pursue.title')}
        description={t('common.dashboard.products.pursue.description')}
        icon={Rocket}
        total={pursueList?.total}
        isLoading={pursue.isLoading}
        entries={pursueList === undefined ? [] : productEntries(pursueList.items)}
        emptyMessage={t('common.dashboard.products.pursue.empty')}
      />
    </div>
  );
}
