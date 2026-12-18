import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Opportunity } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  DEFAULT_OPPORTUNITY_FILTERS,
  OpportunityFilters,
  applyOpportunityFilters,
  platformFilterOptions,
  statusFilterOptions,
  type OpportunityFilterValues,
} from '../../../src/features/discovery/opportunity-filters';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function opportunity(overrides: Partial<Opportunity> & Pick<Opportunity, 'id'>): Opportunity {
  return {
    name: overrides.id,
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'scored',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

const OPPORTUNITIES: readonly Opportunity[] = [
  opportunity({
    id: 'opp-1',
    name: 'Etsy high confidence',
    platforms: ['etsy'],
    confidence: 0.8,
    score: 88,
    status: 'scored',
  }),
  opportunity({
    id: 'opp-2',
    name: 'Temu medium confidence',
    platforms: ['temu'],
    confidence: 0.55,
    score: 62,
    status: 'low_confidence',
  }),
  opportunity({
    id: 'opp-3',
    name: 'Etsy low confidence',
    platforms: ['etsy'],
    confidence: 0.2,
    score: 30,
    status: 'scored',
  }),
  opportunity({
    id: 'opp-4',
    name: 'Unscored',
    platforms: ['etsy'],
    status: 'draft',
  }),
];

const FILTERS: OpportunityFilterValues = {
  ...DEFAULT_OPPORTUNITY_FILTERS,
};

function ids(opportunities: readonly Opportunity[]): string[] {
  return opportunities.map((item) => item.id);
}

describe('applyOpportunityFilters', () => {
  it('returns every opportunity when filters are empty', () => {
    expect(ids(applyOpportunityFilters(OPPORTUNITIES, FILTERS))).toEqual([
      'opp-1',
      'opp-2',
      'opp-3',
      'opp-4',
    ]);
  });

  it('filters by platform, status and confidence bucket', () => {
    expect(ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, platform: 'temu' }))).toEqual([
      'opp-2',
    ]);
    expect(
      ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, status: 'low_confidence' })),
    ).toEqual(['opp-2']);
    expect(ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, confidence: 'high' }))).toEqual(
      ['opp-1'],
    );
    expect(
      ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, confidence: 'medium' })),
    ).toEqual(['opp-2']);
    expect(ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, confidence: 'low' }))).toEqual([
      'opp-3',
    ]);
  });

  it('applies a score range and excludes rows without a persisted score', () => {
    expect(
      ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, minScore: '60', maxScore: '70' })),
    ).toEqual(['opp-2']);
    expect(ids(applyOpportunityFilters(OPPORTUNITIES, { ...FILTERS, minScore: '1' }))).toEqual([
      'opp-1',
      'opp-2',
      'opp-3',
    ]);
  });

  it('derives unique platform and status options in display order', () => {
    expect(platformFilterOptions(OPPORTUNITIES)).toEqual(['etsy', 'temu']);
    expect(statusFilterOptions(OPPORTUNITIES)).toEqual(['scored', 'low_confidence', 'draft']);
  });
});

describe('OpportunityFilters', () => {
  it('renders labelled platform, confidence, status and score controls', () => {
    renderEn(
      <OpportunityFilters
        opportunities={OPPORTUNITIES}
        filters={FILTERS}
        onFiltersChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Platform')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveTextContent('All platforms');
    expect(screen.getByRole('combobox', { name: 'Confidence' })).toHaveTextContent(
      'All confidence levels',
    );
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('All statuses');
    expect(screen.getByLabelText('Confidence')).toBeInTheDocument();
    expect(screen.getByLabelText('Status')).toBeInTheDocument();
    expect(screen.getByLabelText('Minimum score')).toBeInTheDocument();
    expect(screen.getByLabelText('Maximum score')).toBeInTheDocument();
  });

  it('reports score input changes as a complete filter object', async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    renderEn(
      <OpportunityFilters
        opportunities={OPPORTUNITIES}
        filters={FILTERS}
        onFiltersChange={onFiltersChange}
      />,
    );

    await user.type(screen.getByLabelText('Minimum score'), '6');

    expect(onFiltersChange).toHaveBeenCalledWith({ ...FILTERS, minScore: '6' });
  });

  it('resets every filter with the clear button', async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    renderEn(
      <OpportunityFilters
        opportunities={OPPORTUNITIES}
        filters={{ ...FILTERS, platform: 'etsy', confidence: 'high', minScore: '50' }}
        onFiltersChange={onFiltersChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(onFiltersChange).toHaveBeenCalledWith(DEFAULT_OPPORTUNITY_FILTERS);
  });
});
