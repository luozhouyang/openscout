import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { ProductDetailPage } from './product-detail';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../lib/ipc', () => ({ invokeIpc: vi.fn() }));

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
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'products.get'
      ? { data: detail, isLoading: false, error: null, refetch: vi.fn() }
      : { data: undefined, isLoading: false, error: null, refetch: vi.fn() },
  );
});

describe('ProductDetailPage', () => {
  it('renders the product header and all seven tabs', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toHaveClass('line-clamp-2');
    for (const tab of [
      'Overview',
      'Demand & trends',
      'Competition',
      'Customers',
      'Profit & sourcing',
      'Social & evidence',
      'Reports',
    ]) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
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
