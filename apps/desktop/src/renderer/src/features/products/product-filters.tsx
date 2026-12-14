import type { Platform } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@product-scout/ui/components/select';
import { useState, type FormEvent } from 'react';

import { useT } from '../../i18n';

/** One workflow view of the product list. */
export type ProductView =
  | 'all'
  | 'provisional'
  | 'watch'
  | 'pursue'
  | 'reject'
  | 'archived'
  | 'pendingMerges';

export type ProductSort = 'lastSeen' | 'opportunityScore' | 'profitMargin' | 'reviewCount' | 'name';

const VIEWS: readonly ProductView[] = [
  'all',
  'provisional',
  'watch',
  'pursue',
  'reject',
  'archived',
  'pendingMerges',
];

const SORT_OPTIONS: readonly ProductSort[] = [
  'lastSeen',
  'opportunityScore',
  'profitMargin',
  'reviewCount',
  'name',
];

const STATUS_VIEWS: readonly ProductView[] = ['all', 'provisional', 'archived'];
const DECISION_VIEWS: readonly ProductView[] = ['all', 'watch', 'pursue', 'reject'];

const ALL = 'all';

export function isProductView(value: unknown): value is ProductView {
  return typeof value === 'string' && (VIEWS as readonly string[]).includes(value);
}

function asSort(value: unknown): ProductSort {
  return (SORT_OPTIONS as readonly unknown[]).includes(value) ? (value as ProductSort) : 'lastSeen';
}

interface ProductFiltersProps {
  platforms: readonly Platform[];
  platformId: string;
  onPlatformChange: (platformId: string) => void;
  view: ProductView;
  onViewChange: (view: ProductView) => void;
  sort: ProductSort;
  onSortChange: (sort: ProductSort) => void;
  onSearch: (query: string | undefined) => void;
}

/**
 * Filters for the product list. The status and decision selects both drive
 * the single active view, so the tabs, selects and IPC filters never disagree.
 */
export function ProductFilters({
  platforms,
  platformId,
  onPlatformChange,
  view,
  onViewChange,
  sort,
  onSortChange,
  onSearch,
}: ProductFiltersProps) {
  const t = useT();
  const [draftQuery, setDraftQuery] = useState('');

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = draftQuery.trim();
    onSearch(trimmed.length === 0 ? undefined : trimmed);
  };

  return (
    <form
      className="flex flex-wrap items-end gap-3"
      role="search"
      aria-label={t('products.filters.search')}
      onSubmit={submitSearch}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="products-search">{t('products.filters.search')}</Label>
        <Input
          id="products-search"
          className="w-64"
          value={draftQuery}
          placeholder={t('products.filters.searchPlaceholder')}
          onChange={(event) => {
            setDraftQuery(event.target.value);
          }}
        />
      </div>
      <Button type="submit" variant="secondary" size="sm">
        {t('products.filters.apply')}
      </Button>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="products-platform">{t('products.filters.platform')}</Label>
        <Select
          value={platformId === '' ? ALL : platformId}
          onValueChange={(value) => {
            onPlatformChange(typeof value === 'string' && value !== ALL ? value : '');
          }}
        >
          <SelectTrigger
            id="products-platform"
            className="w-44"
            aria-label={t('products.filters.platform')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('products.filters.allPlatforms')}</SelectItem>
            {platforms.map((platform) => (
              <SelectItem key={platform.id} value={platform.id}>
                {platform.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="products-status">{t('products.filters.status')}</Label>
        <Select
          value={STATUS_VIEWS.includes(view) ? view : ALL}
          onValueChange={(value) => {
            onViewChange(isProductView(value) ? value : 'all');
          }}
        >
          <SelectTrigger
            id="products-status"
            className="w-36"
            aria-label={t('products.filters.status')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('products.filters.statusAll')}</SelectItem>
            <SelectItem value="provisional">{t('products.status.provisional')}</SelectItem>
            <SelectItem value="archived">{t('products.status.archived')}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t('products.filters.statusHelp')}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="products-decision">{t('products.filters.decision')}</Label>
        <Select
          value={DECISION_VIEWS.includes(view) ? view : ALL}
          onValueChange={(value) => {
            onViewChange(isProductView(value) ? value : 'all');
          }}
        >
          <SelectTrigger
            id="products-decision"
            className="w-36"
            aria-label={t('products.filters.decision')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('products.filters.decisionAll')}</SelectItem>
            <SelectItem value="watch">{t('products.decision.watch')}</SelectItem>
            <SelectItem value="pursue">{t('products.decision.pursue')}</SelectItem>
            <SelectItem value="reject">{t('products.decision.reject')}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t('products.filters.decisionHelp')}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="products-sort">{t('products.filters.sort')}</Label>
        <Select
          value={sort}
          onValueChange={(value) => {
            onSortChange(asSort(value));
          }}
        >
          <SelectTrigger
            id="products-sort"
            className="w-36"
            aria-label={t('products.filters.sort')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SORT_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {t(`products.filters.sort.${option}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </form>
  );
}
