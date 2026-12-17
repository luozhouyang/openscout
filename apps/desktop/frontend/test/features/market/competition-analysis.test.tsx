import type { CompetitionAnalysis as CompetitionAnalysisData } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { CompetitionAnalysis } from '../../../src/features/market/competition-analysis';

const ANALYSIS: CompetitionAnalysisData = {
  competitorCount: 24,
  sellerConcentration: 0.35,
  averagePrice: 22.5,
  priceRange: { minimum: 12, maximum: 48 },
  confidence: 0.7,
  warnings: [
    {
      code: 'test.unknownCompetitionWarning',
      message: 'Competitor coverage is limited to collected storefronts.',
    },
  ],
};

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('CompetitionAnalysis', () => {
  it('renders competitor count, price band and concentration', () => {
    renderEn(<CompetitionAnalysis analysis={ANALYSIS} currency="USD" />);

    expect(screen.getByText('24')).toBeInTheDocument();
    expect(screen.getByText('$22.50')).toBeInTheDocument();
    expect(screen.getByText('$12.00 – $48.00')).toBeInTheDocument();
    expect(screen.getAllByText('35%')).toHaveLength(2);
    expect(
      screen.getByText('Competitor coverage is limited to collected storefronts.'),
    ).toBeInTheDocument();
  });

  it('distinguishes review/listing concentration from sales share', () => {
    renderEn(<CompetitionAnalysis analysis={ANALYSIS} currency="USD" />);

    expect(
      screen.getByRole('heading', { name: 'Review/listing concentration' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not a sales-market share/)).toBeInTheDocument();
    expect(screen.getByText('How to read concentration')).toBeInTheDocument();
    expect(screen.getByText(/does not prove they dominate sales/)).toBeInTheDocument();
    expect(screen.queryByText('Sales share')).not.toBeInTheDocument();
  });

  it('keeps the concentration caveat in Chinese', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <CompetitionAnalysis analysis={ANALYSIS} currency="USD" />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '评论/刊登集中度' })).toBeInTheDocument();
    expect(screen.getByText(/这不是销售市场份额/)).toBeInTheDocument();
    expect(screen.getByText('如何解读集中度')).toBeInTheDocument();
    expect(screen.getByText(/这并不能证明他们主导了销售/)).toBeInTheDocument();
  });

  it('labels missing price data as unavailable rather than zero', () => {
    const { averagePrice: _averagePrice, priceRange: _priceRange, ...withoutPrices } = ANALYSIS;
    renderEn(<CompetitionAnalysis analysis={withoutPrices} />);

    expect(screen.getByText('Average price unavailable')).toBeInTheDocument();
    expect(screen.getByText('Price range unavailable')).toBeInTheDocument();
    expect(screen.getByText('Price range unavailable.')).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('renders loading, empty and error states honestly', () => {
    const { rerender } = renderEn(<CompetitionAnalysis isLoading />);
    expect(screen.getByText('Loading competition analysis…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <CompetitionAnalysis />
      </I18nProvider>,
    );
    expect(screen.getByText('No competition analysis yet')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <CompetitionAnalysis
          error={{
            code: 'NOT_IMPLEMENTED',
            message: 'Competition analysis is not available yet.',
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Competition analysis is not available yet')).toBeInTheDocument();
  });
});
