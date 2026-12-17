import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { EntryStrategyTab } from '../../../src/features/products/entry-strategy-tab';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const EVIDENCE = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceId: 'listing-1',
  collectedAt: '2026-12-01T00:00:00.000Z',
  fieldPath: 'listing.price',
  metadata: {},
};

function mockData(data: unknown) {
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    const input = queryKey[2] as { evidenceId?: string } | undefined;
    return channel === 'evidence.get'
      ? {
          data: { ...EVIDENCE, id: input?.evidenceId ?? EVIDENCE.id },
          isLoading: false,
          error: null,
        }
      : { data, isLoading: false, error: null };
  });
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
});

describe('EntryStrategyTab', () => {
  it('shows missing inputs and one shared evidence button for a conditional strategy', async () => {
    const user = userEvent.setup();
    mockData({
      productId: 'p1',
      marketId: 'US',
      status: 'conditional',
      missing: ['price_distribution'],
      warnings: ['competitors missing'],
      evidenceIds: ['ev-1'],
    });
    render(
      <I18nProvider initialLocale="en">
        <EntryStrategyTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('Conditional plan')).toBeInTheDocument();
    expect(screen.getByText(/price_distribution/)).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Evidence' });
    expect(buttons).toHaveLength(1);
    expect(screen.queryByText(/ev-1/)).not.toBeInTheDocument();

    await user.click(buttons[0]!);
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
  });

  it('renders pricing, sourcing, differentiation and risks for an available strategy', async () => {
    const user = userEvent.setup();
    mockData({
      productId: 'p1',
      marketId: 'US',
      status: 'available',
      missing: ['marketing_plan'],
      warnings: ['review coverage low'],
      evidenceIds: ['ev-1'],
      strategy: {
        opportunityId: 'op-1',
        targetMarkets: ['US'],
        productConcepts: [
          {
            name: 'Linen tote',
            description: 'Washable',
            differentiation: 'Laptop sleeve variant',
            evidenceIds: ['ev-1'],
          },
        ],
        differentiationStrategies: ['Laptop sleeve variant'],
        sourcingRecommendations: [
          {
            supplierId: 's1',
            quoteId: 'q1',
            rationale: 'quote evidence',
            evidenceIds: ['ev-q'],
          },
        ],
        pricingStrategy: {
          currency: 'USD',
          targetPrice: 25,
          minimumPrice: 18,
          maximumPrice: 32,
          evidenceIds: ['ev-1'],
        },
        listingStrategy: {
          titleTemplate: 'Linen tote',
          keywords: ['linen tote'],
          descriptionPoints: [],
          imageGuidance: [],
          evidenceIds: ['ev-1'],
        },
        marketingStrategy: { channels: [], messaging: [], launchPlan: [], evidenceIds: [] },
        risks: [
          {
            category: 'data_gap',
            description: 'marketing_plan missing',
            severity: 'medium',
            evidenceIds: [],
          },
        ],
        actionPlan: [
          { id: 'define-marketing-plan', title: 'Define marketing plan', status: 'pending' },
        ],
      },
    });
    render(
      <I18nProvider initialLocale="en">
        <EntryStrategyTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('USD 25')).toBeInTheDocument();
    expect(screen.getByText('Linen tote')).toBeInTheDocument();
    expect(screen.getByText(/s1/)).toBeInTheDocument();
    expect(screen.getByText('Data quality warnings')).toBeInTheDocument();
    expect(screen.getByText('review coverage low')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Marketing inputs are still missing; no marketing plan has been generated yet.',
      ),
    ).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Evidence' });
    expect(buttons).toHaveLength(1);
    expect(screen.queryByText(/ev-1/)).not.toBeInTheDocument();

    await user.click(buttons[0]!);
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
  });

  it('renders explicit empty placeholders for sections without data', () => {
    mockData({
      productId: 'p1',
      marketId: 'US',
      status: 'available',
      missing: ['marketing_plan', 'differentiation_opportunities'],
      warnings: [],
      evidenceIds: [],
      strategy: {
        opportunityId: 'op-1',
        targetMarkets: ['US'],
        productConcepts: [],
        differentiationStrategies: [],
        sourcingRecommendations: [],
        pricingStrategy: {
          currency: 'USD',
          targetPrice: 25,
          evidenceIds: ['ev-1'],
        },
        listingStrategy: {
          keywords: [],
          descriptionPoints: [],
          imageGuidance: [],
          evidenceIds: [],
        },
        marketingStrategy: { channels: [], messaging: [], launchPlan: [], evidenceIds: [] },
        risks: [],
        actionPlan: [],
      },
    });
    render(
      <I18nProvider initialLocale="en">
        <EntryStrategyTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('No evidence-backed product concepts yet.')).toBeInTheDocument();
    expect(screen.getByText('No differentiation strategies yet.')).toBeInTheDocument();
    expect(screen.getByText('No supplier quotes with evidence yet.')).toBeInTheDocument();
    expect(screen.getByText('No risks recorded yet.')).toBeInTheDocument();
    expect(screen.getByText('No action items yet.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Marketing inputs are still missing; no marketing plan has been generated yet.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evidence' })).not.toBeInTheDocument();
    expect(screen.queryByText(/ev-1/)).not.toBeInTheDocument();
  });
});
