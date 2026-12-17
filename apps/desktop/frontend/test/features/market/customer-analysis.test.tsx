import type { CustomerAnalysis as CustomerAnalysisData } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { CustomerAnalysis } from '../../../src/features/market/customer-analysis';

const ANALYSIS: CustomerAnalysisData = {
  segments: [
    { name: 'Home studio', description: 'Creators buying compact gear.', share: 0.4 },
    { name: 'Casual listeners', share: undefined },
  ],
  painPoints: ['Cables fray quickly', 'Setup instructions are unclear'],
  motivations: ['Portable form factor', 'Clear sound at low volume'],
  countryDistribution: [],
  confidence: 0.63,
  warnings: [{ code: 'test.unknownCustomerWarning', message: 'Based on 48 reviews.' }],
};

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('CustomerAnalysis', () => {
  it('renders segments, pain points, motivations and confidence', () => {
    renderEn(<CustomerAnalysis analysis={ANALYSIS} />);

    expect(screen.getByRole('heading', { name: 'Customer segments' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pain points' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Motivations' })).toBeInTheDocument();
    expect(screen.getByText('Home studio')).toBeInTheDocument();
    expect(screen.getByText('Creators buying compact gear.')).toBeInTheDocument();
    expect(screen.getByText('40% share')).toBeInTheDocument();
    expect(screen.getByText('Cables fray quickly')).toBeInTheDocument();
    expect(screen.getByText('Portable form factor')).toBeInTheDocument();
    expect(screen.getByText('63%')).toBeInTheDocument();
    expect(screen.getByText('Based on 48 reviews.')).toBeInTheDocument();
  });

  it('localizes the customer analysis headings and share labels', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <CustomerAnalysis analysis={ANALYSIS} />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '客户细分' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '痛点' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '购买动机' })).toBeInTheDocument();
    expect(screen.getByText('占比 40%')).toBeInTheDocument();
    expect(screen.getByText('占比不可用')).toBeInTheDocument();
  });

  it('marks a missing segment share as unavailable rather than zero', () => {
    renderEn(<CustomerAnalysis analysis={ANALYSIS} />);

    expect(screen.getByText('Share unavailable')).toBeInTheDocument();
    expect(screen.queryByText('0% of reviews')).not.toBeInTheDocument();
  });

  it('shows an honest empty state when no review-backed data exists', () => {
    renderEn(
      <CustomerAnalysis
        analysis={{
          segments: [],
          painPoints: [],
          motivations: [],
          countryDistribution: [],
          confidence: 0.2,
          warnings: [],
        }}
      />,
    );

    expect(screen.getByText('No review-backed customer data')).toBeInTheDocument();
    expect(screen.queryByText('Customer segments')).not.toBeInTheDocument();
    expect(screen.queryByText('No pain points reported.')).not.toBeInTheDocument();
  });

  it('keeps warnings visible in the empty state', () => {
    renderEn(
      <CustomerAnalysis
        analysis={{
          segments: [],
          painPoints: [],
          motivations: [],
          countryDistribution: [],
          confidence: 0,
          warnings: [
            {
              code: 'test.unknownNoReviews',
              message: 'No reviews have been collected for this market.',
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('No review-backed customer data')).toBeInTheDocument();
    expect(screen.getByText('No reviews have been collected for this market.')).toBeInTheDocument();
  });

  it('renders loading, empty and error states honestly', () => {
    const { rerender } = renderEn(<CustomerAnalysis isLoading />);
    expect(screen.getByText('Loading customer analysis…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <CustomerAnalysis />
      </I18nProvider>,
    );
    expect(screen.getByText('No customer analysis yet')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <CustomerAnalysis
          error={{ code: 'NOT_IMPLEMENTED', message: 'Customer analysis is not available yet.' }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Customer analysis is not available yet')).toBeInTheDocument();
  });
});
