import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { ProductTable } from './product-table';

describe('ProductTable seller button', () => {
  it('renders an interactive seller button with underline/pointer and truncation on the inner span', async () => {
    const user = userEvent.setup();
    const onOpenDrawer = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <ProductTable
          rows={[
            {
              id: 'p1',
              canonicalName: 'Mug',
              status: 'confirmed',
              decision: 'undecided',
              platforms: ['etsy'],
              listingCount: 1,
              priceRanges: [],
              reviewCoverage: 0,
              sellers: [{ id: 's1', name: 'Very long seller display name' }],
            },
          ]}
          platforms={[]}
          selectedIds={new Set()}
          onToggleRow={() => undefined}
          onToggleAll={() => undefined}
          onOpenDrawer={onOpenDrawer}
        />
      </I18nProvider>,
    );
    const button = screen.getByRole('button', {
      name: /Open seller Very long seller display name/i,
    });
    expect(button.className).toContain('hover:underline');
    expect(button.className).toContain('decoration-1');
    expect(button.className).toContain('cursor-pointer');
    expect(button.className).not.toContain('truncate');
    expect(button.querySelector('span.truncate')).not.toBeNull();
    await user.click(button);
    expect(onOpenDrawer).toHaveBeenCalledWith({
      kind: 'seller',
      sellerId: 's1',
      displayName: 'Very long seller display name',
    });
  });
});
