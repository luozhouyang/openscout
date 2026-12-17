import '@testing-library/jest-dom/vitest';

import type { ReviewAspectSummary } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ReviewAspectsSection } from '../../../src/features/products/review-aspects-section';

const ASPECTS: ReviewAspectSummary[] = [
  {
    aspectId: 'shipping',
    label: 'Shipping & delivery',
    mentionCount: 4,
    reviewCount: 4,
    positiveCount: 3,
    negativeCount: 1,
    neutralCount: 0,
    mixedCount: 0,
    positiveScore: 75,
    negativeScore: 25,
    netScore: 50,
    confidence: 0.8,
    quotes: [
      { reviewId: 'r1', text: 'Arrived quickly', sentiment: 'positive' },
      { reviewId: 'r2', text: 'Package was late', sentiment: 'negative' },
    ],
  },
];

describe('ReviewAspectsSection', () => {
  it('renders most-mentioned aspects with positive/negative scores and quotes', () => {
    render(
      <I18nProvider initialLocale="en">
        <ReviewAspectsSection
          aspects={ASPECTS}
          analysis={{
            status: 'done',
            analyzedReviews: 4,
            totalReviews: 4,
            pendingLlmReviews: 0,
            method: 'rule+llm',
            llmStatus: 'done',
            warnings: [],
          }}
        />
      </I18nProvider>,
    );

    expect(screen.getByText('Most mentioned by buyers')).toBeInTheDocument();
    expect(screen.getByText('Rules + AI enhancement')).toBeInTheDocument();
    expect(screen.getByText('Shipping & delivery')).toBeInTheDocument();
    expect(screen.getByText('4 reviews mention this')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();
    expect(screen.getByText('“Arrived quickly”')).toBeInTheDocument();
  });

  it('shows progress while analysis is queued and translates analysis warnings', () => {
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <ReviewAspectsSection
          aspects={[]}
          analysis={{
            status: 'running',
            analyzedReviews: 2,
            totalReviews: 5,
            pendingLlmReviews: 3,
            method: 'rule',
            llmStatus: 'pending',
            warnings: [],
          }}
        />
      </I18nProvider>,
    );

    expect(screen.getByText('Analyzing 2/5 reviews')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
    expect(screen.getByText('Analyzing reviews…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ReviewAspectsSection
          aspects={[]}
          analysis={{
            status: 'done',
            analyzedReviews: 5,
            totalReviews: 5,
            pendingLlmReviews: 2,
            method: 'rule',
            llmStatus: 'unavailable',
            warnings: ['product.reviewAnalysisLlmUnavailable'],
          }}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText('No enabled AI provider is configured; showing rule-based results.'),
    ).toBeInTheDocument();
  });
});
