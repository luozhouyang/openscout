import type { Platform, ProductKeywordFacet } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import { Input } from '@product-scout/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@product-scout/ui/components/select';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';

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

const ALL = 'all';

export function isProductView(value: unknown): value is ProductView {
  return typeof value === 'string' && (VIEWS as readonly string[]).includes(value);
}

function asSort(value: unknown): ProductSort {
  return (SORT_OPTIONS as readonly unknown[]).includes(value) ? (value as ProductSort) : 'lastSeen';
}

export interface ProductFiltersProps {
  platforms: readonly Platform[];
  platformId: string;
  onPlatformChange: (platformId: string) => void;
  keywordId: string;
  keywordFacets: readonly ProductKeywordFacet[];
  onKeywordChange: (keywordId: string) => void;
  sort: ProductSort;
  onSortChange: (sort: ProductSort) => void;
  query: string | undefined;
  onSearch: (query: string | undefined) => void;
  onClearAll: () => void;
}

/**
 * Compact product toolbar.
 *
 * Search and filters compose: the search box debounces into the query, each
 * select owns exactly one dimension, and active conditions are repeated as
 * removable chips so no control can silently reset another. Status and
 * decision live in the workflow tabs above this toolbar, not here.
 */
export function ProductFilters({
  platforms,
  platformId,
  onPlatformChange,
  keywordId,
  keywordFacets,
  onKeywordChange,
  sort,
  onSortChange,
  query,
  onSearch,
  onClearAll,
}: ProductFiltersProps) {
  const t = useT();
  const [draftQuery, setDraftQuery] = useState(query ?? '');

  // Keep the input in step with external resets (clear all, tab changes).
  useEffect(() => {
    setDraftQuery(query ?? '');
  }, [query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = draftQuery.trim();
      const next = trimmed.length === 0 ? undefined : trimmed;
      if (next !== query) {
        onSearch(next);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [draftQuery, query, onSearch]);

  const platform = platforms.find((candidate) => candidate.id === platformId);
  const keyword = keywordFacets.find((candidate) => candidate.keywordId === keywordId);
  const hasFilters =
    platformId !== '' || keywordId !== '' || (query !== undefined && query.length > 0);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="products-search"
            className="h-8 pr-8 pl-8"
            value={draftQuery}
            placeholder={t('products.filters.searchPlaceholder')}
            aria-label={t('products.filters.search')}
            autoComplete="off"
            onChange={(event) => {
              setDraftQuery(event.target.value);
            }}
          />
          {draftQuery.length === 0 ? null : (
            <button
              type="button"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={t('products.filters.clearSearch')}
              onClick={() => {
                setDraftQuery('');
              }}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <Select
          value={platformId === '' ? ALL : platformId}
          onValueChange={(value) => {
            onPlatformChange(typeof value === 'string' && value !== ALL ? value : '');
          }}
        >
          <SelectTrigger className="w-36" aria-label={t('products.filters.platform')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('products.filters.allPlatforms')}</SelectItem>
            {platforms.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={keywordId === '' ? ALL : keywordId}
          onValueChange={(value) => {
            onKeywordChange(typeof value === 'string' && value !== ALL ? value : '');
          }}
        >
          <SelectTrigger className="w-40" aria-label={t('products.filters.keyword')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('products.filters.allKeywords')}</SelectItem>
            {keywordFacets.map((facet) => (
              <SelectItem key={facet.keywordId} value={facet.keywordId}>
                {facet.term} ({facet.productCount})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={sort}
          onValueChange={(value) => {
            onSortChange(asSort(value));
          }}
        >
          <SelectTrigger className="w-36" aria-label={t('products.filters.sort')}>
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

      {hasFilters ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{t('products.filters.active')}</span>
          {platform === undefined ? null : (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                onPlatformChange('');
              }}
            >
              {platform.displayName}
              <X className="size-3" aria-hidden="true" />
              <span className="sr-only">{t('products.filters.removeFilter')}</span>
            </Button>
          )}
          {keyword === undefined ? null : (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                onKeywordChange('');
              }}
            >
              {keyword.term}
              <X className="size-3" aria-hidden="true" />
              <span className="sr-only">{t('products.filters.removeFilter')}</span>
            </Button>
          )}
          {query === undefined ? null : (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                onSearch(undefined);
              }}
            >
              {t('products.filters.searchChip', { query })}
              <X className="size-3" aria-hidden="true" />
              <span className="sr-only">{t('products.filters.removeFilter')}</span>
            </Button>
          )}
          <Button type="button" variant="ghost" size="xs" onClick={onClearAll}>
            {t('products.filters.clearAll')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
