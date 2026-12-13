import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { DiscoveryPage } from './page';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
const { invokeIpcMock } = vi.hoisted(() => ({ invokeIpcMock: vi.fn() }));
vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../lib/ipc', () => ({ invokeIpc: invokeIpcMock }));

describe('DiscoveryPage', () => {
  it('renders five candidate tabs', () => {
    useIpcQueryMock.mockReturnValue({ data: [], isLoading: false, error: null });
    render(
      <I18nProvider initialLocale="en">
        <DiscoveryPage />
      </I18nProvider>,
    );
    for (const tab of ['Trending', 'Niches', 'Opportunities', 'Market', 'Social']) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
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
