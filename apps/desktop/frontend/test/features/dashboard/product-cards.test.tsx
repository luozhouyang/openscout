import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductCards } from '../../../src/features/dashboard/product-cards';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation(
    (channel: string, input?: { status?: string; decision?: string }) => {
      if (channel === 'products.list' && input?.status === 'provisional') {
        return { data: { items: [], total: 3 }, isLoading: false, error: null };
      }
      if (
        channel === 'products.list' &&
        (input?.decision === 'watch' || input?.decision === 'pursue')
      ) {
        return { data: { items: [], total: 0 }, isLoading: false, error: null };
      }
      if (channel === 'products.listMatches') {
        return { data: { groups: [], total: 2 }, isLoading: false, error: null };
      }
      return { data: { items: [], total: 0 }, isLoading: false, error: null };
    },
  );
});

describe('ProductCards', () => {
  it('shows provisional and pending-merge counts without inventing rows', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductCards />
      </I18nProvider>,
    );
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('No watched products yet')).toBeInTheDocument();
  });

  it('deep-links the watch and pursue cards to the matching product view', () => {
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'products.listMatches') {
        return { data: { groups: [], total: 1 }, isLoading: false, error: null };
      }
      return { data: { items: [], total: 1 }, isLoading: false, error: null };
    });
    render(
      <I18nProvider initialLocale="en">
        <ProductCards />
      </I18nProvider>,
    );
    const hrefs = screen
      .getAllByRole('link', { name: 'View all products' })
      .map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual([
      '#/products',
      '#/products',
      '#/tracking?stage=watch',
      '#/tracking?stage=pursue',
    ]);
  });

  it('renders an unavailable state instead of a zero metric when data is absent', () => {
    useIpcQueryMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
    render(
      <I18nProvider initialLocale="en">
        <ProductCards />
      </I18nProvider>,
    );
    expect(screen.getAllByText('Product data unavailable')).toHaveLength(4);
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });
});
