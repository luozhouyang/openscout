import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductListingsTable } from '../../../src/features/products/product-listings-table';

describe('ProductListingsTable seller button', () => {
  it('renders an interactive seller button with underline/pointer and truncation on the inner span', async () => {
    const user = userEvent.setup();
    const onOpenSeller = vi.fn();
    const seller = { id: 's1', name: 'Very long seller display name' };
    render(
      <I18nProvider initialLocale="en">
        <ProductListingsTable
          productId="p1"
          listings={[
            {
              id: 'l1',
              productId: 'p1',
              platformId: 'etsy',
              externalId: 'e1',
              url: 'https://www.etsy.com/listing/1',
              title: 'Ceramic mug',
              sellerId: 's1',
              seller,
              imageUrls: [],
              attributes: {},
              firstSeenAt: '2026-12-14T10:00:00.000Z',
              lastSeenAt: '2026-12-14T10:00:00.000Z',
            },
          ]}
          onOpenSeller={onOpenSeller}
        />
      </I18nProvider>,
    );
    const button = screen.getByRole('button', { name: /Very long seller display name/i });
    expect(button.className).toContain('hover:underline');
    expect(button.className).toContain('decoration-1');
    expect(button.className).toContain('cursor-pointer');
    expect(button.className).not.toContain('truncate');
    expect(button.querySelector('span.truncate')).not.toBeNull();
    await user.click(button);
    expect(onOpenSeller).toHaveBeenCalledWith(seller);
  });
});
