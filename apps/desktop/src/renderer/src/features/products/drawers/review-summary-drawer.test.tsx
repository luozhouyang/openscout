import '@testing-library/jest-dom/vitest';

import type { ProductReviewSummary } from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../i18n';
import { ReviewSummaryDrawer } from './review-summary-drawer';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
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

const LISTINGS = [
  {
    id: 'l1',
    productId: 'p1',
    platform: 'etsy',
    externalId: '4490030147',
    url: 'https://www.etsy.com/listing/4490030147',
    title: 'Linen tote',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
  },
];

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'products.get'
      ? {
          data: { listings: LISTINGS },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }
      : {
          data: REVIEWS,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        },
  );
});

describe('ReviewSummaryDrawer review collection', () => {
  it('starts review collection from the drawer', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({
      id: 'review-task-1',
      name: 'Reviews: Linen tote',
      status: 'running',
      input: {
        goal: 'Reviews: Linen tote',
        platforms: ['etsy'],
        mode: 'reviews',
        url: 'https://www.etsy.com/listing/4490030147',
      },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    render(
      <I18nProvider initialLocale="en">
        <ReviewSummaryDrawer productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Collect reviews' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('research.collectReviews', {
        productId: 'p1',
        listingId: 'l1',
      });
    });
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
