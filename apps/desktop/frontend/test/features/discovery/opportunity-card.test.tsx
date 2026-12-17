import { render, screen } from '@testing-library/react';
import type { Opportunity, OpportunityScore } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { OpportunityCard } from '../../../src/features/discovery/opportunity-card';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

const OPPORTUNITY: Opportunity = {
  id: 'opp-1',
  name: 'Portable blender',
  description: 'A rechargeable blender for travel.',
  targetMarkets: ['US', 'DE'],
  platforms: ['etsy'],
  status: 'scored',
  createdAt: '2026-12-01T10:00:00.000Z',
};

const SCORE: OpportunityScore = {
  opportunityId: 'opp-1',
  totalScore: 82,
  dimensions: { demand: 80, growth: 70, competition: 60, profitability: 90 },
  evidenceConfidence: 0.8,
  missingData: ['entryFeasibility'],
  scoreVersion: 'opportunity-v1',
  coverage: 0.8,
  status: 'scored',
};

describe('OpportunityCard', () => {
  it('renders the persisted opportunity record and score', () => {
    renderEn(<OpportunityCard opportunity={OPPORTUNITY} score={SCORE} />);

    expect(screen.getByText('Portable blender')).toBeInTheDocument();
    expect(screen.getByText('A rechargeable blender for travel.')).toBeInTheDocument();
    expect(screen.getByText('scored')).toBeInTheDocument();
    expect(screen.getByText('etsy')).toBeInTheDocument();
    expect(screen.getByText('US')).toBeInTheDocument();
    expect(screen.getByText('DE')).toBeInTheDocument();
    expect(screen.getByText('82')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
  });

  it('marks missing data explicitly instead of claiming a score', () => {
    const { totalScore: _totalScore, ...scoreWithoutTotal } = SCORE;
    renderEn(
      <OpportunityCard
        opportunity={{ ...OPPORTUNITY, targetMarkets: [] }}
        score={{ ...scoreWithoutTotal, status: 'insufficient_data' }}
      />,
    );

    expect(screen.getByText('No target markets recorded')).toBeInTheDocument();
    expect(screen.getAllByText('Insufficient data').length).toBeGreaterThan(0);
  });
});
