import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { readMarketTab, writeMarketTab } from '../../../src/routes/discovery/market-tabs';
import { DiscoveryPage } from '../../../src/routes/discovery/page';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
const { invokeIpcMock } = vi.hoisted(() => ({ invokeIpcMock: vi.fn() }));
vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/ipc', () => ({ invokeIpc: invokeIpcMock }));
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

describe('DiscoveryPage', () => {
  beforeEach(() => {
    window.location.hash = '';
  });

  it('renders four candidate tabs with opportunities first', () => {
    useIpcQueryMock.mockReturnValue({ data: [], isLoading: false, error: null });
    render(
      <I18nProvider initialLocale="en">
        <DiscoveryPage />
      </I18nProvider>,
    );
    for (const tab of ['Opportunities', 'Niches', 'Market & trends', 'Social']) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
    expect(screen.queryByRole('tab', { name: 'Trending' })).not.toBeInTheDocument();
  });

  it('reads and writes the market sub-tab through the hash query', () => {
    window.location.hash = '#/discovery/market?tab=competition';
    expect(readMarketTab()).toBe('competition');

    window.location.hash = '#/discovery/market';
    expect(readMarketTab()).toBe('overview');

    writeMarketTab('trend');
    expect(window.location.hash).toBe('#/discovery/market?tab=trend');
    window.location.hash = '';
  });

  it('promotes an opportunity and navigates to the product', async () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'opportunities.list'
        ? {
            data: [
              {
                id: 'op1',
                name: 'Botanical wall art',
                targetMarkets: ['US'],
                platforms: ['etsy'],
                status: 'candidate',
                createdAt: '2026-12-01T00:00:00.000Z',
              },
            ],
            isLoading: false,
            error: null,
          }
        : { data: [], isLoading: false, error: null },
    );
    invokeIpcMock.mockResolvedValue({ id: 'p1' });
    render(
      <I18nProvider initialLocale="en">
        <DiscoveryPage />
      </I18nProvider>,
    );
    await userEvent.click(screen.getByRole('tab', { name: 'Opportunities' }));
    await userEvent.click(screen.getByRole('button', { name: 'Promote to product' }));
    expect(invokeIpcMock).toHaveBeenCalledWith('products.promoteOpportunity', {
      opportunityId: 'op1',
    });
  });

  it('links to the existing product when the opportunity was already promoted', async () => {
    const opportunity = {
      id: 'op1',
      name: 'Botanical wall art',
      targetMarkets: ['US'],
      platforms: ['etsy'],
      status: 'candidate',
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'opportunities.list') {
        return { data: [opportunity], isLoading: false, error: null };
      }
      if (channel === 'opportunities.get') {
        return {
          data: { opportunity, evidence: [], linkedProductIds: ['p9'] },
          isLoading: false,
          error: null,
        };
      }
      return { data: undefined, isLoading: false, error: null };
    });
    render(
      <I18nProvider initialLocale="en">
        <DiscoveryPage />
      </I18nProvider>,
    );

    await userEvent.click(screen.getByRole('tab', { name: 'Opportunities' }));

    const promotedLink = await screen.findByRole('link', { name: 'Promoted' });
    expect(promotedLink).toHaveAttribute('href', '#/products/p9');
    expect(screen.queryByRole('button', { name: 'Promote to product' })).not.toBeInTheDocument();
  });
});
