import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductQuotesPanel } from '../../../src/features/products/product-quotes-panel';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

beforeEach(() => {
  useIpcQueryMock.mockReset();
});

describe('ProductQuotesPanel', () => {
  it('forwards the useQuote action to the calculator callback', async () => {
    useIpcQueryMock.mockReturnValue({
      data: [
        {
          id: 'q1',
          supplierId: 's1',
          productId: 'p1',
          unitPrice: 8.5,
          currency: 'USD',
          minimumOrderQuantity: 100,
        },
      ],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    const user = userEvent.setup();
    const onUseQuote = vi.fn();

    render(
      <I18nProvider initialLocale="en">
        <ProductQuotesPanel productId="p1" onUseQuote={onUseQuote} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: /Use quote/i }));
    expect(onUseQuote).toHaveBeenCalledWith(expect.objectContaining({ id: 'q1' }));
  });

  it('does not render quote actions when no callback is supplied', () => {
    useIpcQueryMock.mockReturnValue({
      data: [
        {
          id: 'q1',
          supplierId: 's1',
          productId: 'p1',
          unitPrice: 8.5,
          currency: 'USD',
          minimumOrderQuantity: 100,
        },
      ],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductQuotesPanel productId="p1" />
      </I18nProvider>,
    );

    expect(screen.queryByRole('button', { name: /Use quote/i })).not.toBeInTheDocument();
  });
});
