import type { Platform, ProductKeywordFacet } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useT } from '../../i18n';

/** One workflow view of the product list. */
export type ProductView = 'inbox' | 'all' | 'provisional' | 'reject' | 'archived' | 'pendingMerges';

export type ProductSort = 'lastSeen' | 'reviewCount' | 'name';

const VIEWS: readonly ProductView[] = [
  'inbox',
  'all',
  'provisional',
  'reject',
  'archived',
  'pendingMerges',
];

const SORT_OPTIONS: readonly ProductSort[] = ['lastSeen', 'reviewCount', 'name'];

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
  const platformItems = [
    { value: ALL, label: t('products.filters.allPlatforms') },
    ...platforms.map((option) => ({ value: option.id, label: option.displayName })),
  ];
  const keywordItems = [
    { value: ALL, label: t('products.filters.allKeywords') },
    ...keywordFacets.map((facet) => ({
      value: facet.keywordId,
      label: `${facet.term} (${facet.productCount})`,
    })),
  ];
  const sortItems = SORT_OPTIONS.map((option) => ({
    value: option,
    label: t(`products.filters.sort.${option}`),
  }));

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
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
              aria-label={t('products.filters.clearSearch')}
              onClick={() => {
                setDraftQuery('');
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>

        <Select
          items={platformItems}
          value={platformId === '' ? ALL : platformId}
          onValueChange={(value) => {
            onPlatformChange(typeof value === 'string' && value !== ALL ? value : '');
          }}
        >
          <SelectTrigger className="w-36" aria-label={t('products.filters.platform')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {platformItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={keywordItems}
          value={keywordId === '' ? ALL : keywordId}
          onValueChange={(value) => {
            onKeywordChange(typeof value === 'string' && value !== ALL ? value : '');
          }}
        >
          <SelectTrigger className="w-40" aria-label={t('products.filters.keyword')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {keywordItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={sortItems}
          value={sort}
          onValueChange={(value) => {
            onSortChange(asSort(value));
          }}
        >
          <SelectTrigger className="w-36" aria-label={t('products.filters.sort')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sortItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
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
