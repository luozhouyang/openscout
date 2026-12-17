import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductQuotesPanel } from '../../../src/features/products/product-quotes-panel';
import { ProductReportsPanel } from '../../../src/features/products/product-reports-panel';
import { ProductEvidencePanel } from '../../../src/features/products/product-evidence-panel';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

describe('product detail tabs', () => {
  it('shows quotes linked to the product', () => {
    useIpcQueryMock.mockReturnValue({
      data: [
        {
          id: 'q1',
          supplierId: 's1',
          productId: 'p1',
          unitPrice: 8,
          currency: 'USD',
          minimumOrderQuantity: 10,
        },
      ],
      isLoading: false,
      error: null,
    });
    render(
      <I18nProvider initialLocale="en">
        <ProductQuotesPanel productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByText('USD 8.00')).toBeInTheDocument();
  });

  it('shows an honest empty state for reports', () => {
    useIpcQueryMock.mockReturnValue({ data: [], isLoading: false, error: null });
    render(
      <I18nProvider initialLocale="en">
        <ProductReportsPanel productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByText('No reports for this product yet')).toBeInTheDocument();
  });

  it('lists persisted evidence and opens the shared evidence drawer', async () => {
    const user = userEvent.setup();
    const evidence = {
      id: 'ev1',
      sourceType: 'listing',
      collectedAt: '2026-12-01T00:00:00.000Z',
      metadata: {},
    };
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'evidence.get') {
        return { data: evidence, isLoading: false, error: null };
      }
      return { data: [evidence], isLoading: false, error: null };
    });
    render(
      <I18nProvider initialLocale="en">
        <ProductEvidencePanel productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByText('ev1')).toBeInTheDocument();
    const viewButton = screen.getByRole('button', { name: 'View evidence ev1' });
    expect(viewButton).toHaveTextContent('Evidence');
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();

    await user.click(viewButton);
    expect(await screen.findByRole('heading', { name: 'Evidence' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev1').length).toBeGreaterThan(0);
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev1' }],
      expect.any(Function),
    );
  });
});
