import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { MarketTab } from '../../../src/routes/discovery/market-tabs';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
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

    expect(screen.getByRole('tab', { name: 'Demand trends' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['trends', 'getMarketView', { marketId: 'US', limit: 200 }],
      expect.any(Function),
    );
    expect(useIpcQueryMock).toHaveBeenCalledWith(['trends', 'listSources'], expect.any(Function));
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['market', 'getTrends', expect.anything()],
      expect.any(Function),
    );
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['market', 'getOverview', expect.anything()],
      expect.any(Function),
    );
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['market', 'getCustomer', expect.anything()],
      expect.any(Function),
    );
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['market', 'getCompetition', expect.anything()],
      expect.any(Function),
    );
  });

  it('offers Singapore in the market selector', async () => {
    renderMarketTab('#/discovery/market?tab=trend');

    await userEvent.click(screen.getByRole('combobox', { name: /^Select market/ }));

    expect(await screen.findByRole('option', { name: 'SG — Singapore' })).toBeInTheDocument();
  });

  it('uses the market selected in the MarketSelector for the active sub-tab query', async () => {
    renderMarketTab('#/discovery/market?tab=trend');

    const selector = screen.getByRole('combobox', { name: /^Select market/ });

    await userEvent.click(selector);
    await userEvent.click(await screen.findByRole('option', { name: 'DE — Germany' }));

    expect(selector).toHaveTextContent('DE — Germany');
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['trends', 'getMarketView', { marketId: 'DE', limit: 200 }],
      expect.any(Function),
    );

    await userEvent.click(screen.getByRole('tab', { name: 'Customers' }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['market', 'getCustomer', { marketId: 'DE' }],
      expect.any(Function),
    );
    expect(window.location.hash).toBe('#/discovery/market?tab=customer');
  });
});
