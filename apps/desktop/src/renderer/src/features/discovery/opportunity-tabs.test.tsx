import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Opportunity, OpportunityDetail, OpportunityScore } from '@product-scout/contracts';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { OpportunityTabs } from './opportunity-tabs';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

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
  it('shows score, coverage, missing data and confidence in Overview', () => {
    renderEn(<OpportunityTabs detail={DETAIL} onEvidence={vi.fn()} />);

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
    renderEn(<OpportunityTabs detail={DETAIL} onEvidence={vi.fn()} />);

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
    expect(screen.getByRole('link', { name: 'Plan a research run' })).toHaveAttribute(
      'href',
      '#/research',
    );
  });

  it('opens the evidence drawer for the clicked dimension evidence', async () => {
    const user = userEvent.setup();
    const onEvidence = vi.fn();
    renderEn(<OpportunityTabs detail={DETAIL} onEvidence={onEvidence} />);

    await user.click(screen.getByRole('button', { name: 'Evidence for Demand (ev-1)' }));
    expect(onEvidence).toHaveBeenCalledWith('ev-1');

    await user.click(screen.getByRole('button', { name: 'Evidence for Profitability (ev-4)' }));
    expect(onEvidence).toHaveBeenCalledWith('ev-4');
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
        onEvidence={vi.fn()}
      />,
    );

    expect(screen.getAllByText('Insufficient data').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: 'Market' }));
    expect(screen.getAllByText('Insufficient data')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'No evidence linked for Demand' })).toBeDisabled();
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
        onEvidence={vi.fn()}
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
