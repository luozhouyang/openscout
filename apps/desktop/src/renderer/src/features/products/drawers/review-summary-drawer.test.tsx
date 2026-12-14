import '@testing-library/jest-dom/vitest';

import type { ProductReviewSummary } from '@product-scout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../i18n';
import { ReviewSummaryDrawer } from './review-summary-drawer';

const { useIpcQueryMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

// The drawer's open/id state is the behavior under test here; the evidence
// panel itself has its own coverage.
vi.mock('../../evidence/evidence-drawer', () => ({
  EvidenceDrawer: ({ evidenceId }: { evidenceId?: string }) => (
    <div data-testid="evidence-drawer" data-evidence-id={evidenceId ?? ''} />
  ),
}));

const REVIEWS: ProductReviewSummary = {
  status: 'ok',
  collectedReviewCount: 12,
  declaredReviewCount: 20,
  reviewCoverage: 0.6,
  averageRating: 4.2,
  ratingDistribution: [
    { rating: 5, count: 10 },
    { rating: 4, count: 2 },
  ],
  themes: [
    {
      name: 'Colors fade',
      sentiment: 'negative',
      count: 3,
      evidenceIds: ['ev1', 'ev2'],
    },
  ],
  warnings: [],
  evidenceIds: ['ev1', 'ev2'],
};

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockReturnValue({
    data: REVIEWS,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
});

describe('ReviewSummaryDrawer evidence buttons', () => {
  it('opens the matching evidence for every id on a theme', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ReviewSummaryDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByRole('button', { name: 'Evidence 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evidence 2' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Evidence 2' }));
    expect(screen.getByTestId('evidence-drawer')).toHaveAttribute('data-evidence-id', 'ev2');

    await user.click(screen.getByRole('button', { name: 'Evidence 1' }));
    expect(screen.getByTestId('evidence-drawer')).toHaveAttribute('data-evidence-id', 'ev1');
  });
});
