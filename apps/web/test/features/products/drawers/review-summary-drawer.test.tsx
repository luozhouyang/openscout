import '@testing-library/jest-dom/vitest';

import type { ProductReviewSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../../src/i18n';
import { ReviewSummaryDrawer } from '../../../../src/features/products/drawers/review-summary-drawer';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));
vi.mock('../../../../src/lib/api-client', async () => {
  const ipc = await import('../../../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

// The drawer's open/items state is the behavior under test here; the evidence
// panel itself has its own coverage.
vi.mock('../../../../src/features/evidence/evidence-drawer', () => ({
  EvidenceDrawer: ({
    open,
    items,
  }: {
    open: boolean;
    items?: readonly { evidenceId: string; context?: string }[];
  }) => (
    <div data-testid="evidence-drawer" data-open={open ? 'true' : 'false'}>
      {open
        ? (items ?? []).map((item) => (
            <div key={item.evidenceId} data-testid="evidence-list-item">
              {item.evidenceId}
              {item.context === undefined ? '' : ` · ${item.context}`}
            </div>
          ))
        : null}
    </div>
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

describe('ReviewSummaryDrawer evidence button', () => {
  it('renders one evidence button per theme with indexed contexts and opens the list drawer', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ReviewSummaryDrawer productId="p1" />
      </I18nProvider>,
    );

    const buttons = screen.getAllByRole('button', { name: 'Evidence' });
    expect(buttons).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Evidence 1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evidence 2' })).not.toBeInTheDocument();
    expect(screen.getByTestId('evidence-drawer')).toHaveAttribute('data-open', 'false');

    await user.click(buttons[0]!);

    expect(screen.getByTestId('evidence-drawer')).toHaveAttribute('data-open', 'true');
    expect(screen.getAllByTestId('evidence-list-item').map((item) => item.textContent)).toEqual([
      'ev1 · Evidence 1',
      'ev2 · Evidence 2',
    ]);
  });

  it('hides the evidence button for a theme without evidence ids', () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'products.get'
        ? {
            data: { listings: LISTINGS },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }
        : {
            data: {
              ...REVIEWS,
              themes: [
                ...REVIEWS.themes,
                { name: 'Packaging', sentiment: 'positive', count: 1, evidenceIds: [] },
              ],
            },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          },
    );
    render(
      <I18nProvider initialLocale="en">
        <ReviewSummaryDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getAllByRole('button', { name: 'Evidence' })).toHaveLength(1);
  });
});
