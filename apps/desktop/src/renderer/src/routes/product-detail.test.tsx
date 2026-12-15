import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { OpportunityDrawer } from '../features/products/drawers/opportunity-drawer';
import { ProfitDrawer } from '../features/products/drawers/profit-drawer';
import { ProductDetailPage } from './product-detail';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));
vi.mock('../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));

const detail = {
  product: {
    id: 'p1',
    canonicalName: 'Linen tote',
    productType: 'unknown',
    attributes: {},
    status: 'provisional',
    decision: 'watch',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  listings: [],
  keywords: [],
  competitors: [],
  opportunities: [],
  pendingMatches: [],
  summary: {
    id: 'p1',
    canonicalName: 'Linen tote',
    status: 'provisional',
    decision: 'watch',
    platforms: ['etsy'],
    listingCount: 0,
    priceRanges: [],
    reviewCoverage: 0,
  },
  evidenceIds: [],
  warnings: [],
};

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'products.get'
      ? { data: detail, isLoading: false, error: null, refetch: vi.fn() }
      : { data: undefined, isLoading: false, error: null, refetch: vi.fn() },
  );
});

describe('ProductDetailPage', () => {
  it('renders the product header and all nine tabs', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toHaveClass('line-clamp-2');
    expect(screen.getByRole('link', { name: 'Open tracking' })).toHaveAttribute(
      'href',
      '#/tracking?stage=watch',
    );
    for (const tab of [
      'Overview',
      'Reviews',
      'Demand & trends',
      'Competition',
      'Customers',
      'Profit & sourcing',
      'Entry strategy',
      'Social & evidence',
      'Reports',
    ]) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
  });

  it('shows platform and sample ratings and collects reviews from one listing', async () => {
    const user = userEvent.setup();
    const listing = {
      id: 'l1',
      productId: 'p1',
      platform: 'etsy',
      externalId: 'etsy-1',
      url: 'https://www.etsy.com/listing/1',
      title: 'Linen tote',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
    };
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'products.get') {
        return {
          data: { ...detail, listings: [listing] },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'products.getReviewSummary') {
        return {
          data: {
            status: 'partial',
            collectedReviewCount: 2,
            declaredReviewCount: 40,
            reviewCoverage: 0.8,
            declaredAverageRating: 4.7,
            averageRating: 4.5,
            ratingDistribution: [
              { rating: 5, count: 1 },
              { rating: 4, count: 1 },
            ],
            themes: [],
            warnings: [],
            evidenceIds: [],
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'products.getReviews') {
        return {
          data: {
            items: [
              {
                id: 'r1',
                listingId: 'l1',
                platform: 'etsy',
                listingTitle: 'Linen tote',
                listingUrl: 'https://www.etsy.com/listing/1',
                rating: 5,
                content: 'Beautiful stitching.',
                createdAt: '2026-12-01T00:00:00.000Z',
              },
            ],
            total: 1,
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    invokeIpcMock.mockResolvedValue({
      id: 'review-task-1',
      name: 'Reviews: Linen tote',
      status: 'running',
      input: {
        goal: 'Reviews: Linen tote',
        platforms: ['etsy'],
        mode: 'reviews',
        url: 'https://www.etsy.com/listing/1',
      },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Reviews' }));

    expect(screen.getByText('4.7')).toBeInTheDocument();
    expect(screen.getByText('4.5')).toBeInTheDocument();
    expect(screen.getByText('Beautiful stitching.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Collect reviews' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('research.collectReviews', {
      productId: 'p1',
      listingId: 'l1',
    });
  });

  it('replaces the M1 placeholder with the demand analysis tab', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Demand & trends' }));

    expect(
      screen.getByText('Scope: locally persisted data, not platform-wide totals.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Not enough data')).toBeInTheDocument();
    expect(screen.queryByText('Analysis is not wired yet')).not.toBeInTheDocument();
  });

  it('keeps product controls enabled for an active product', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Data status')).toBeEnabled();
    expect(screen.getByLabelText('Product decision')).toBeEnabled();
    expect(screen.getByLabelText('Description')).toBeEnabled();
    expect(screen.getByLabelText('Notes')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Merge with another product' })).toBeInTheDocument();
  });

  it('disables product edits but keeps navigation for an archived product', () => {
    const archivedDetail = {
      ...detail,
      product: { ...detail.product, status: 'archived' },
    };
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'products.get'
        ? { data: archivedDetail, isLoading: false, error: null, refetch: vi.fn() }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() },
    );

    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Data status')).toBeDisabled();
    expect(screen.getByLabelText('Product decision')).toBeDisabled();
    expect(screen.getByLabelText('Description')).toBeDisabled();
    expect(screen.getByLabelText('Notes')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(
      screen.queryByRole('link', { name: 'Merge with another product' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to products' })).toHaveAttribute(
      'href',
      '#/products',
    );
  });

  it('shows the period selector only on the demand tab', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Demand & trends' }));
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Competition' }));
    expect(screen.queryByRole('group', { name: 'Period' })).not.toBeInTheDocument();
  });

  it('shows an honest missing state when the product does not exist', () => {
    useIpcQueryMock.mockImplementation(() => ({
      data: undefined,
      isLoading: false,
      error: new Error('PRODUCT_NOT_FOUND'),
      refetch: vi.fn(),
    }));
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="missing" />
      </I18nProvider>,
    );
    expect(screen.getByText('Product not found')).toBeInTheDocument();
  });
});

describe('product drawer empty-state CTAs', () => {
  it('links the opportunity drawer empty state to discovery opportunities', () => {
    render(
      <I18nProvider initialLocale="en">
        <OpportunityDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByText('Unrated')).toBeInTheDocument();
    expect(screen.getByText('No linked opportunities')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'View opportunities' });
    expect(link).toHaveAttribute('href', '#/discovery/opportunities');
  });

  it('links the profit drawer empty state to the product profit tab', () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'profit.listScenarios'
        ? { data: [], isLoading: false, error: null, refetch: vi.fn() }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() },
    );
    render(
      <I18nProvider initialLocale="en">
        <ProfitDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByText('No profit scenarios')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Measure profit' });
    expect(link).toHaveAttribute('href', '#/products/p1?tab=profit');
  });
});
