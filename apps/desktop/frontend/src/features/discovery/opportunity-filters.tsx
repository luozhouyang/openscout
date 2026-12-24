import { useEffect, useState } from 'react';

import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import type { Opportunity } from '@openscout/contracts';

import { useT } from '../../i18n';

export type ConfidenceBucket = 'all' | 'high' | 'medium' | 'low';

export interface OpportunityFilterValues {
  /** Free-text query matched against opportunity name/description. */
  query: string;
  /** `all` or an exact platform name. */
  platform: string;
  confidence: ConfidenceBucket;
  /** `all` or an exact opportunity status. */
  status: string;
  /** Raw input value; an empty string means the bound is disabled. */
  minScore: string;
  /** Raw input value; an empty string means the bound is disabled. */
  maxScore: string;
}

export const DEFAULT_OPPORTUNITY_FILTERS: OpportunityFilterValues = {
  query: '',
  platform: 'all',
  confidence: 'all',
  status: 'all',
  minScore: '',
  maxScore: '',
};

const CONFIDENCE_ITEM_KEYS = [
  { key: 'filters.confidenceAll', value: 'all' },
  { key: 'filters.confidenceHigh', value: 'high' },
  { key: 'filters.confidenceMedium', value: 'medium' },
  { key: 'filters.confidenceLow', value: 'low' },
] as const;

/** Unique platforms in list order, so the filter mirrors what is displayed. */
export function platformFilterOptions(opportunities: readonly Opportunity[]): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const opportunity of opportunities) {
    for (const platform of opportunity.platforms) {
      if (!seen.has(platform)) {
        seen.add(platform);
        options.push(platform);
      }
    }
  }
  return options;
}

/** Unique opportunity statuses in list order. */
export function statusFilterOptions(opportunities: readonly Opportunity[]): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const opportunity of opportunities) {
    if (!seen.has(opportunity.status)) {
      seen.add(opportunity.status);
      options.push(opportunity.status);
    }
  }
  return options;
}

function parseScoreBound(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return Math.min(100, Math.max(0, parsed));
}

function matchesConfidence(confidence: number | undefined, bucket: ConfidenceBucket): boolean {
  if (bucket === 'all') {
    return true;
  }
  // Missing confidence is never guessed into a bucket.
  if (confidence === undefined) {
    return false;
  }
  if (bucket === 'high') {
    return confidence >= 0.7;
  }
  if (bucket === 'medium') {
    return confidence >= 0.4 && confidence < 0.7;
  }
  return confidence < 0.4;
}

/**
 * Client-side list filters. The IPC list input only accepts a single minimum
 * score, so confidence, status, platform and the range are all evaluated
 * locally against the rows that were actually returned. Rows missing the
 * metric a filter targets are excluded rather than treated as zero.
 */
export function applyOpportunityFilters(
  opportunities: readonly Opportunity[],
  filters: OpportunityFilterValues,
): Opportunity[] {
  const minScore = parseScoreBound(filters.minScore);
  const maxScore = parseScoreBound(filters.maxScore);

  const query = filters.query.trim().toLowerCase();
  return opportunities.filter((opportunity) => {
    if (query !== '') {
      const haystack =
        `${opportunity.name} ${opportunity.description ?? ''} ${opportunity.id}`.toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }
    if (filters.platform !== 'all' && !opportunity.platforms.includes(filters.platform)) {
      return false;
    }
    if (filters.status !== 'all' && opportunity.status !== filters.status) {
      return false;
    }
    if (!matchesConfidence(opportunity.confidence, filters.confidence)) {
      return false;
    }
    if (minScore !== undefined || maxScore !== undefined) {
      if (opportunity.score === undefined) {
        return false;
      }
      if (minScore !== undefined && opportunity.score < minScore) {
        return false;
      }
      if (maxScore !== undefined && opportunity.score > maxScore) {
        return false;
      }
    }
    return true;
  });
}

export function isFilterActive(filters: OpportunityFilterValues): boolean {
  return (
    filters.query.trim() !== '' ||
    filters.platform !== 'all' ||
    filters.confidence !== 'all' ||
    filters.status !== 'all' ||
    filters.minScore.trim() !== '' ||
    filters.maxScore.trim() !== ''
  );
}

export interface OpportunityFiltersProps {
  opportunities: readonly Opportunity[];
  filters: OpportunityFilterValues;
  onFiltersChange: (filters: OpportunityFilterValues) => void;
}

/**
 * Opportunity list filters (§15.4): platform, confidence, status and score
 * range. Every control is labelled and every change is reported as a complete
 * filter object so the route owns the single source of truth.
 */
export function OpportunityFilters({
  opportunities,
  filters,
  onFiltersChange,
}: OpportunityFiltersProps) {
  const t = useT();
  const savedKey = 'openscout.opportunity.savedSearches';
  const [savedSearches, setSavedSearches] = useState<
    Array<{ name: string; filters: OpportunityFilterValues }>
  >(() => {
    try {
      const raw = window.localStorage.getItem(savedKey);
      return raw === null
        ? []
        : (JSON.parse(raw) as Array<{ name: string; filters: OpportunityFilterValues }>);
    } catch {
      return [];
    }
  });
  const [savedName, setSavedName] = useState('');
  useEffect(() => {
    try {
      window.localStorage.setItem(savedKey, JSON.stringify(savedSearches));
    } catch {
      // localStorage may be unavailable in private mode; saved searches are a convenience.
    }
  }, [savedSearches]);
  const platforms = platformFilterOptions(opportunities);
  const statuses = statusFilterOptions(opportunities);
  const platformItems = [
    { label: t('discovery.filters.allPlatforms'), value: 'all' },
    ...platforms.map((platform) => ({ label: platform, value: platform })),
  ];
  const statusItems = [
    { label: t('discovery.filters.allStatuses'), value: 'all' },
    ...statuses.map((status) => ({ label: status, value: status })),
  ];
  const confidenceItems = CONFIDENCE_ITEM_KEYS.map((item) => ({
    label: t(`discovery.${item.key}`),
    value: item.value,
  }));

  const update = (patch: Partial<OpportunityFilterValues>): void => {
    onFiltersChange({ ...filters, ...patch });
  };

  return (
    <section
      aria-label={t('discovery.filters.aria')}
      className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3"
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-query-filter">{t('discovery.filters.query')}</Label>
        <Input
          id="opportunity-query-filter"
          aria-label={t('discovery.filters.query')}
          value={filters.query}
          placeholder={t('discovery.filters.queryPlaceholder')}
          className="w-56"
          onChange={(event) => {
            update({ query: event.currentTarget.value });
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-platform-filter">{t('discovery.filters.platform')}</Label>
        <Select
          items={platformItems}
          value={filters.platform}
          onValueChange={(value) => {
            update({ platform: value ?? 'all' });
          }}
        >
          <SelectTrigger
            id="opportunity-platform-filter"
            aria-label={t('discovery.filters.platform')}
            size="sm"
          >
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
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-confidence-filter">{t('discovery.filters.confidence')}</Label>
        <Select
          items={confidenceItems}
          value={filters.confidence}
          onValueChange={(value) => {
            update({ confidence: (value as ConfidenceBucket | null) ?? 'all' });
          }}
        >
          <SelectTrigger
            id="opportunity-confidence-filter"
            aria-label={t('discovery.filters.confidence')}
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {confidenceItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-status-filter">{t('discovery.filters.status')}</Label>
        <Select
          items={statusItems}
          value={filters.status}
          onValueChange={(value) => {
            update({ status: value ?? 'all' });
          }}
        >
          <SelectTrigger
            id="opportunity-status-filter"
            aria-label={t('discovery.filters.status')}
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-min-score">{t('discovery.filters.minScore')}</Label>
        <Input
          id="opportunity-min-score"
          aria-label={t('discovery.filters.minScore')}
          type="number"
          min={0}
          max={100}
          value={filters.minScore}
          placeholder="0"
          className="w-28"
          onChange={(event) => {
            update({ minScore: event.currentTarget.value });
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-max-score">{t('discovery.filters.maxScore')}</Label>
        <Input
          id="opportunity-max-score"
          aria-label={t('discovery.filters.maxScore')}
          type="number"
          min={0}
          max={100}
          value={filters.maxScore}
          placeholder="100"
          className="w-28"
          onChange={(event) => {
            update({ maxScore: event.currentTarget.value });
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="opportunity-saved-name">{t('discovery.filters.savedName')}</Label>
        <Input
          id="opportunity-saved-name"
          aria-label={t('discovery.filters.savedName')}
          value={savedName}
          placeholder={t('discovery.filters.savedNamePlaceholder')}
          className="w-44"
          onChange={(event) => {
            setSavedName(event.currentTarget.value);
          }}
        />
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={!isFilterActive(filters) || savedName.trim() === ''}
        onClick={() => {
          const name = savedName.trim();
          if (name === '') return;
          setSavedSearches((current) => [
            ...current.filter((item) => item.name !== name),
            { name, filters: { ...filters } },
          ]);
          setSavedName('');
        }}
      >
        {t('discovery.filters.saveSearch')}
      </Button>
      {savedSearches.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <Label>{t('discovery.filters.savedSearches')}</Label>
          <div className="flex flex-wrap gap-1">
            {savedSearches.map((item) => (
              <Button
                key={item.name}
                variant="outline"
                size="sm"
                onClick={() => {
                  onFiltersChange({ ...item.filters });
                }}
              >
                {item.name}
              </Button>
            ))}
          </div>
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={!isFilterActive(filters)}
        onClick={() => {
          onFiltersChange({ ...DEFAULT_OPPORTUNITY_FILTERS });
        }}
      >
        {t('discovery.filters.clear')}
      </Button>
    </section>
  );
}
