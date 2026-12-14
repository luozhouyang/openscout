import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { MarketTab } from './market-tabs';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

function renderMarketTab(hash: string): void {
  window.location.hash = hash;
  render(
    <I18nProvider initialLocale="en">
      <MarketTab />
    </I18nProvider>,
  );
}

describe('MarketTab', () => {
  beforeEach(() => {
    window.location.hash = '';
    useIpcQueryMock.mockReset();
    useIpcQueryMock.mockReturnValue({ data: undefined, isLoading: false, error: null });
  });

  it('queries only the market sub-tab selected in the hash, with the full trend window', () => {
    renderMarketTab('#/discovery/market?tab=trend');

    expect(screen.getByRole('tab', { name: 'Demand trends', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(useIpcQueryMock).toHaveBeenCalledWith('market.getTrends', {
      marketId: 'US',
      limit: 200,
    });
    expect(useIpcQueryMock).not.toHaveBeenCalledWith('market.getOverview', expect.anything());
    expect(useIpcQueryMock).not.toHaveBeenCalledWith('market.getCustomer', expect.anything());
    expect(useIpcQueryMock).not.toHaveBeenCalledWith('market.getCompetition', expect.anything());
  });

  it('uses the market selected in the MarketSelector for the active sub-tab query', async () => {
    renderMarketTab('#/discovery/market?tab=trend');

    const selector = screen.getByRole('group', { name: 'Select market', exact: true });
    const germany = within(selector).getByRole('button', { name: /Germany/ });

    await userEvent.click(germany);

    expect(germany).toHaveAttribute('aria-pressed', 'true');
    expect(useIpcQueryMock).toHaveBeenCalledWith('market.getTrends', {
      marketId: 'DE',
      limit: 200,
    });

    await userEvent.click(screen.getByRole('tab', { name: 'Customers', exact: true }));

    expect(useIpcQueryMock).toHaveBeenCalledWith('market.getCustomer', {
      marketId: 'DE',
    });
    expect(window.location.hash).toBe('#/discovery/market?tab=customer');
  });
});
