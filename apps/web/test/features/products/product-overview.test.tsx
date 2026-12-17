import type { ProductDetail } from '@openscout/contracts';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductOverview } from '../../../src/features/products/product-overview';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: vi.fn(),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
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

const DETAIL: ProductDetail = {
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
  useIpcQueryMock.mockReturnValue({
    data: undefined,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
});

describe('ProductOverview opportunities card', () => {
  it('shows the honest unlinked opportunity state instead of a lone dash', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductOverview detail={DETAIL} />
      </I18nProvider>,
    );

    const title = screen.getByText('Opportunities');
    const card = title.closest('[data-slot="card"]');
    expect(card).not.toBeNull();
    const opportunitiesCard = within(card as HTMLElement);
    expect(opportunitiesCard.getByText('Not linked to any opportunity')).toBeInTheDocument();
    expect(opportunitiesCard.queryByText('—')).not.toBeInTheDocument();
    const link = opportunitiesCard.getByRole('link', { name: 'View opportunities' });
    expect(link).toHaveAttribute('href', '#/discovery/opportunities');
  });

  it('makes opportunity links read-only for an archived product', () => {
    const archived: ProductDetail = {
      ...DETAIL,
      product: { ...DETAIL.product, status: 'archived' },
    };
    render(
      <I18nProvider initialLocale="en">
        <ProductOverview detail={archived} />
      </I18nProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Link opportunity' })).not.toBeInTheDocument();
  });

  it('renders linked opportunities with their honest unrated state', () => {
    const linked: ProductDetail = {
      ...DETAIL,
      opportunities: [
        {
          productId: 'p1',
          opportunityId: 'op-1',
          name: 'Linen organizer',
          status: 'validated',
          origin: 'derived',
        },
      ],
    };
    render(
      <I18nProvider initialLocale="en">
        <ProductOverview detail={linked} />
      </I18nProvider>,
    );

    expect(screen.getByText('Linen organizer')).toBeInTheDocument();
    expect(screen.getByText('Unrated (insufficient data)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link opportunity' })).toBeInTheDocument();
  });
});
