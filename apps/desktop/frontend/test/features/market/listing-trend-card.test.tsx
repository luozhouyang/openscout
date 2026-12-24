import type { TrendListingViewResult, TrendSourceDescriptor } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  ListingTrendCard,
  ListingTrendSourcesCard,
} from '../../../src/features/market/listing-trend-card';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const INSUFFICIENT: TrendListingViewResult = {
  status: 'insufficient_data',
  listings: [
    {
      status: 'insufficient_data',
      listing: { id: 'l1', platformId: 'etsy', externalId: '123', title: 'Ceramic Mug' },
      series: [
        {
          metric: 'price',
          sourceId: 'etsy_browser',
          unit: 'USD',
          points: [
            {
              at: '2026-12-01T00:00:00.000Z',
              value: 19.5,
              currency: 'USD',
              evidenceId: 'ev-1',
            },
          ],
        },
      ],
      coverage: { observationCount: 1 },
      warnings: ['local_observations', 'needs_at_least_two_observations'],
    },
  ],
  warnings: ['local_observations'],
};

const POPULATED: TrendListingViewResult = {
  status: 'ok',
  listings: [
    {
      status: 'ok',
      listing: { id: 'l1', platformId: 'etsy', externalId: '123', title: 'Ceramic Mug' },
      series: [
        {
          metric: 'price',
          sourceId: 'etsy_browser',
          unit: 'USD',
          points: [
            {
              at: '2026-12-01T00:00:00.000Z',
              value: 19.5,
              currency: 'USD',
              evidenceId: 'ev-1',
            },
            {
              at: '2026-12-08T00:00:00.000Z',
              value: 21,
              currency: 'USD',
              evidenceId: 'ev-2',
            },
          ],
        },
        {
          metric: 'rank',
          sourceId: 'amazon_browser',
          rankKind: 'search_position',
          unit: 'position',
          points: [
            { at: '2026-12-01T00:00:00.000Z', value: 12, evidenceId: 'ev-3' },
            { at: '2026-12-08T00:00:00.000Z', value: 9, evidenceId: 'ev-4' },
          ],
        },
      ],
      coverage: {
        observationCount: 2,
        earliestAt: '2026-12-01T00:00:00.000Z',
        latestAt: '2026-12-08T00:00:00.000Z',
      },
      warnings: ['local_observations'],
    },
  ],
  warnings: ['local_observations', 'listing_observation_proxy'],
};

const SOURCES: TrendSourceDescriptor[] = [
  {
    id: 'etsy',
    label: 'Etsy (browser capture)',
    kind: 'browser_capture',
    subjectKinds: ['listing'],
    capabilities: { search: true, history: false, refresh: true },
    authRequired: false,
    units: ['price', 'rating', 'reviewCount', 'rank'],
    status: 'waiting_for_browser',
  },
  {
    id: 'manual',
    label: 'Manual import',
    kind: 'import',
    subjectKinds: ['keyword'],
    capabilities: { search: false, history: true, refresh: false },
    authRequired: false,
    units: ['searchVolume', 'trendIndex'],
    status: 'available',
  },
  {
    id: 'amazon',
    label: 'Amazon (browser capture)',
    kind: 'browser_capture',
    subjectKinds: ['listing'],
    capabilities: { search: true, history: false, refresh: true },
    authRequired: false,
    units: ['price', 'rating', 'reviewCount', 'rank'],
    status: 'available',
  },
];

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
});

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('ListingTrendCard', () => {
  it('requests the listing view by productId', () => {
    useIpcQueryMock.mockReturnValue({ data: INSUFFICIENT, isLoading: false, error: null });
    renderEn(<ListingTrendCard productId="p1" />);

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['trends', 'getListingView', { productId: 'p1' }],
      expect.any(Function),
    );
  });

  it('shows a needs-another-capture empty state and draws no chart for one observation', () => {
    useIpcQueryMock.mockReturnValue({ data: INSUFFICIENT, isLoading: false, error: null });
    const { container } = renderEn(<ListingTrendCard productId="p1" />);

    expect(screen.getByText('Needs another capture')).toBeInTheDocument();
    expect(screen.getByText('1 observation')).toBeInTheDocument();
    expect(screen.getByText('Ceramic Mug')).toBeInTheDocument();
    expect(screen.getByText(/etsy/)).toBeInTheDocument();
    expect(screen.getByText(/Local observations/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Keyword trend line chart' })).not.toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeInTheDocument();
  });

  it('renders metric headings, source, rankKind, currency and local observation warning', () => {
    useIpcQueryMock.mockReturnValue({ data: POPULATED, isLoading: false, error: null });
    renderEn(<ListingTrendCard productId="p1" />);

    expect(screen.getByRole('heading', { name: 'Price' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Rank' })).toBeInTheDocument();
    expect(screen.getByText('USD')).toBeInTheDocument();
    expect(screen.getByText('etsy_browser')).toBeInTheDocument();
    expect(screen.getByText('amazon_browser')).toBeInTheDocument();
    expect(screen.getByText('search_position')).toBeInTheDocument();
    expect(screen.getByText('position')).toBeInTheDocument();
    expect(screen.getByText(/Local observations/)).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Keyword trend line chart' })).toHaveLength(2);
  });

  it('queries by listingId when only a listingId is provided', () => {
    useIpcQueryMock.mockReturnValue({ data: POPULATED, isLoading: false, error: null });
    renderEn(<ListingTrendCard listingId="l1" />);

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['trends', 'getListingView', { listingId: 'l1' }],
      expect.any(Function),
    );
  });

  it('renders loading and error states honestly', () => {
    useIpcQueryMock.mockReturnValue({ data: undefined, isLoading: true, error: null });
    const { rerender } = renderEn(<ListingTrendCard productId="p1" />);

    expect(screen.getByText('Loading listing observations…')).toBeInTheDocument();

    useIpcQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('Trend service unavailable'),
    });
    rerender(
      <I18nProvider initialLocale="en">
        <ListingTrendCard productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByText('Could not load listing observations')).toBeInTheDocument();
    expect(screen.getByText('Trend service unavailable')).toBeInTheDocument();
  });
});

describe('ListingTrendSourcesCard', () => {
  it('lists browser-capture source statuses and links to Tracking', () => {
    renderEn(<ListingTrendSourcesCard sources={SOURCES} />);

    expect(screen.getByRole('heading', { name: 'Listing observation trends' })).toBeInTheDocument();
    expect(screen.getByText('Etsy (browser capture)')).toBeInTheDocument();
    expect(screen.getByText('Amazon (browser capture)')).toBeInTheDocument();
    expect(screen.queryByText('Manual import')).not.toBeInTheDocument();
    expect(screen.getByText('Waiting for browser capture')).toBeInTheDocument();
    expect(screen.getByText('Available')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Tracking/ })).toHaveAttribute('href', '#/tracking');
  });
});
