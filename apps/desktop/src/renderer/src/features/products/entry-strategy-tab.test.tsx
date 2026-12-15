import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { EntryStrategyTab } from './entry-strategy-tab';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

beforeEach(() => useIpcQueryMock.mockReset());

describe('EntryStrategyTab', () => {
  it('shows missing inputs for a conditional strategy', () => {
    useIpcQueryMock.mockReturnValue({
      data: {
        productId: 'p1',
        marketId: 'US',
        status: 'conditional',
        missing: ['price_distribution'],
        warnings: ['competitors missing'],
        evidenceIds: ['ev-1'],
      },
      isLoading: false,
      error: null,
    });
    render(
      <I18nProvider initialLocale="en">
        <EntryStrategyTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('Conditional plan')).toBeInTheDocument();
    expect(screen.getByText(/price_distribution/)).toBeInTheDocument();
  });

  it('renders pricing, sourcing, differentiation and risks for an available strategy', () => {
    useIpcQueryMock.mockReturnValue({
      data: {
        productId: 'p1',
        marketId: 'US',
        status: 'available',
        missing: ['marketing_plan'],
        warnings: [],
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
      },
      isLoading: false,
      error: null,
    });
    render(
      <I18nProvider initialLocale="en">
        <EntryStrategyTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('USD 25')).toBeInTheDocument();
    expect(screen.getByText('Linen tote')).toBeInTheDocument();
    expect(screen.getByText(/s1/)).toBeInTheDocument();
  });
});
