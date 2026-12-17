import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Opportunity, OpportunityScore } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { OpportunityTable } from '../../../src/features/discovery/opportunity-table';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

const OPPORTUNITY: Opportunity = {
  id: 'opp-1',
  name: 'Portable blender',
  description: 'A rechargeable blender for travel.',
  targetMarkets: ['US'],
  platforms: ['etsy', 'temu'],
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
  evidenceConfidence: 0.8,
  missingData: ['entryFeasibility'],
  scoreVersion: 'opportunity-v1',
  coverage: 0.8,
  status: 'scored',
};

const INSUFFICIENT_SCORE: OpportunityScore = {
  opportunityId: 'opp-1',
  dimensions: {},
  evidenceConfidence: 0,
  missingData: ['demand', 'growth', 'competition', 'profitability'],
  scoreVersion: 'opportunity-v1',
  coverage: 0,
  status: 'insufficient_data',
};

describe('OpportunityTable', () => {
  it('renders the required columns and the empty state', () => {
    renderEn(<OpportunityTable opportunities={[]} />);

    for (const heading of [
      'Product opportunity',
      'Platform',
      'Demand',
      'Growth',
      'Competition',
      'Profitability',
      'Confidence',
    ]) {
      expect(screen.getByText(heading)).toBeInTheDocument();
    }
    expect(screen.getByText('No opportunities yet')).toBeInTheDocument();
  });

  it('renders dimension scores and confidence as badges', () => {
    renderEn(
      <OpportunityTable opportunities={[OPPORTUNITY]} scoreByOpportunityId={{ 'opp-1': SCORE }} />,
    );

    const row = screen.getByText('Portable blender').closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement);
    expect(cells.getByText('80')).toBeInTheDocument();
    expect(cells.getByText('70')).toBeInTheDocument();
    expect(cells.getByText('60')).toBeInTheDocument();
    expect(cells.getByText('90')).toBeInTheDocument();
    expect(cells.getByText('80%')).toBeInTheDocument();
    expect(cells.getByText('etsy')).toBeInTheDocument();
    expect(cells.getByText('temu')).toBeInTheDocument();
  });

  it('shows Insufficient data for insufficient data and never substitutes zero', () => {
    renderEn(
      <OpportunityTable
        opportunities={[{ ...OPPORTUNITY, score: 0, confidence: 0 }]}
        scoreByOpportunityId={{ 'opp-1': INSUFFICIENT_SCORE }}
      />,
    );

    const row = screen.getByText('Portable blender').closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement);
    expect(cells.getAllByText('Insufficient data')).toHaveLength(5);
    expect(cells.queryByText('0')).not.toBeInTheDocument();
    expect(cells.queryByText('0%')).not.toBeInTheDocument();
  });

  it('opens a row by click and by keyboard', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderEn(<OpportunityTable opportunities={[OPPORTUNITY]} onSelect={onSelect} />);

    const row = screen.getByRole('row', { name: 'Open Portable blender' });
    await user.click(row);
    expect(onSelect).toHaveBeenCalledWith(OPPORTUNITY);

    row.focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('uses a custom empty title when filters remove every row', () => {
    renderEn(
      <OpportunityTable opportunities={[]} emptyTitle="No opportunities match these filters" />,
    );

    expect(screen.getByText('No opportunities match these filters')).toBeInTheDocument();
    expect(screen.queryByText('No opportunities yet')).not.toBeInTheDocument();
  });
});
