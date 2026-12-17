import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  Evidence,
  Opportunity,
  OpportunityDetail,
  OpportunityScore,
} from '@openscout/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { OpportunityTabs } from '../../../src/features/discovery/opportunity-tabs';

const { useIpcQueryMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

const EVIDENCE: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceUrl: 'https://www.etsy.com/listing/123',
  observedAt: '2026-12-01T10:00:00.000Z',
  collectedAt: '2026-12-02T11:00:00.000Z',
  rawValue: '$24.99',
  normalizedValue: '24.99',
  methodology: 'Listing price read from the product page.',
  confidence: 0.72,
  metadata: {},
};

const OPPORTUNITY: Opportunity = {
  id: 'opp-1',
  name: 'Portable blender',
  description: 'A rechargeable blender for travel.',
  targetMarkets: ['US'],
  platforms: ['etsy'],
  status: 'scored',
  score: 82,
  confidence: 0.8,
  createdAt: '2026-12-01T10:00:00.000Z',
};

const SCORE: OpportunityScore = {
  opportunityId: 'opp-1',
  totalScore: 82,
  dimensions: {
    demand: 80,
    growth: 70,
    competition: 60,
    profitability: 90,
  },
  evidenceConfidence: 0.72,
  missingData: ['entryFeasibility'],
  scoreVersion: 'opportunity-v1',
  coverage: 0.8,
  status: 'low_confidence',
};

const DETAIL: OpportunityDetail = {
  opportunity: OPPORTUNITY,
  score: SCORE,
  linkedProductIds: [],
  evidence: [
    { opportunityId: 'opp-1', evidenceId: 'ev-1', dimension: 'demand', weight: 0.8 },
    { opportunityId: 'opp-1', evidenceId: 'ev-2', dimension: 'growth', weight: 0.6 },
    { opportunityId: 'opp-1', evidenceId: 'ev-3', dimension: 'competition', weight: 0.5 },
    { opportunityId: 'opp-1', evidenceId: 'ev-4', dimension: 'profitability', weight: 0.9 },
  ],
};

describe('OpportunityTabs', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    useIpcQueryMock.mockImplementation((queryKey: unknown[]) => {
      const input = queryKey[2] as { evidenceId: string };
      return {
        data: { ...EVIDENCE, id: input.evidenceId },
        isLoading: false,
        error: null,
      };
    });
  });

  it('shows score, coverage, missing data and confidence in Overview', () => {
    renderEn(<OpportunityTabs detail={DETAIL} />);

    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getAllByText('82').length).toBeGreaterThan(0);
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getAllByText('72%').length).toBeGreaterThan(0);
    expect(screen.getByText('Low confidence')).toBeInTheDocument();
    expect(screen.getByText('entryFeasibility')).toBeInTheDocument();
    expect(screen.getByText('opportunity-v1')).toBeInTheDocument();
  });

  it('opens the six tabs with honest no-persisted-data states', async () => {
    const user = userEvent.setup();
    renderEn(<OpportunityTabs detail={DETAIL} />);

    await user.click(screen.getByRole('tab', { name: 'Customer' }));
    expect(screen.getByText('No persisted customer data')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Market' }));
    expect(screen.getByText('No persisted market data')).toBeInTheDocument();
    expect(screen.getByText('Demand')).toBeInTheDocument();
    expect(screen.getByText('Growth')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Competition' }));
    expect(screen.getByText('No persisted competition data')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Profitability' }));
    expect(screen.getByText('No persisted profitability data')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open profit calculator' })).toHaveAttribute(
      'href',
      '#/profit',
    );

    await user.click(screen.getByRole('tab', { name: 'Entry Strategy' }));
    expect(screen.getByText('No persisted entry strategy data')).toBeInTheDocument();
  });

  it('renders one Evidence button per dimension and opens the list-plus-detail drawer', async () => {
    const user = userEvent.setup();
    renderEn(
      <OpportunityTabs
        detail={{
          ...DETAIL,
          evidence: [
            ...DETAIL.evidence,
            { opportunityId: 'opp-1', evidenceId: 'ev-5', dimension: 'demand', weight: 0.4 },
          ],
        }}
      />,
    );

    expect(useIpcQueryMock).not.toHaveBeenCalled();
    const demandButtons = screen.getAllByRole('button', { name: 'Demand Evidence' });
    expect(demandButtons).toHaveLength(1);
    expect(demandButtons[0]).toHaveTextContent('Evidence');
    expect(screen.getAllByRole('button', { name: 'Profitability Evidence' })).toHaveLength(1);

    await user.click(demandButtons[0]!);

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-1' }],
      expect.any(Function),
    );
    expect(await screen.findByRole('heading', { name: 'Evidence' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Evidence list' });
    expect(within(list).getByText('ev-1')).toBeInTheDocument();
    expect(within(list).getByText('ev-5')).toBeInTheDocument();
    expect(within(list).getByText('Demand · Linked evidence weight 80%')).toBeInTheDocument();
    expect(within(list).getByText('Demand · Linked evidence weight 40%')).toBeInTheDocument();
    expect(screen.getByText('https://www.etsy.com/listing/123')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: /ev-5/ }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-5' }],
      expect.any(Function),
    );
    expect(within(list).getByRole('button', { name: /ev-5/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('keeps a disabled single Evidence button with legacy aria text when nothing is linked', () => {
    renderEn(<OpportunityTabs detail={{ ...DETAIL, evidence: [] }} />);

    const demandButton = screen.getByRole('button', { name: 'No evidence linked for Demand' });
    expect(demandButton).toBeDisabled();
    expect(demandButton).toHaveTextContent('Evidence');
    expect(useIpcQueryMock).not.toHaveBeenCalled();
  });

  it('shows Insufficient data when a score dimension was not persisted', async () => {
    const user = userEvent.setup();
    renderEn(
      <OpportunityTabs
        detail={{
          ...DETAIL,
          score: { ...SCORE, dimensions: {}, status: 'insufficient_data' },
          evidence: [],
        }}
      />,
    );

    expect(screen.getAllByText('Insufficient data').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: 'Market' }));
    expect(screen.getAllByText('Insufficient data')).toHaveLength(2);
    const demandButton = screen.getByRole('button', { name: 'No evidence linked for Demand' });
    expect(demandButton).toBeDisabled();
    expect(demandButton).toHaveTextContent('Evidence');
  });
});

describe('OpportunityTabs scoring transparency', () => {
  it('shows assessment method and score explanation without rendering missing scores as 0', () => {
    renderEn(
      <OpportunityTabs
        detail={{
          ...DETAIL,
          score: {
            ...SCORE,
            dimensions: { growth: 60 },
            missingData: ['demand', 'competition', 'profitability', 'entryFeasibility'],
            explanations: {
              growth: 'method=growth_rate_centered_50; coverage=0.15; status=insufficient_data',
            },
            status: 'insufficient_data',
            totalScore: undefined,
          },
          dimensionAssessments: [
            {
              opportunityId: 'opp-1',
              productId: 'p1',
              dimension: 'growth',
              score: 60,
              confidence: 0.7,
              evidenceIds: ['ev-2'],
              method: 'growth_rate_centered_50',
              assessedAt: '2026-12-15T10:00:00.000Z',
              updatedAt: '2026-12-15T10:00:00.000Z',
            },
          ],
          evidence: [],
        }}
      />,
    );

    expect(screen.getByText('Method: growth_rate_centered_50')).toBeInTheDocument();
    expect(
      screen.getByText(/method=growth_rate_centered_50; coverage=0.15; status=insufficient_data/),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Insufficient data').length).toBeGreaterThan(0);
    expect(screen.getByText(/external demand benchmark/i)).toBeInTheDocument();
    expect(screen.getByText(/external entry feasibility benchmark/i)).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });
});
