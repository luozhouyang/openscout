import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductTable } from '../../../src/features/products/product-table';

const BASE_ROW = {
  id: 'p1',
  canonicalName: 'Mug',
  status: 'confirmed' as const,
  decision: 'undecided' as const,
  platforms: ['etsy'],
  listingCount: 1,
  priceRanges: [],
  reviewCoverage: 0,
  sellers: [{ id: 's1', name: 'Very long seller display name' }],
};

function renderTable(
  row: typeof BASE_ROW = BASE_ROW,
  onOpenDrawer: (target: unknown) => void = () => undefined,
  onDeleteRow: (target: unknown) => void = () => undefined,
) {
  return render(
    <I18nProvider initialLocale="en">
      <ProductTable
        rows={[row]}
        platforms={[]}
        selectedIds={new Set()}
        onToggleRow={() => undefined}
        onToggleAll={() => undefined}
        onOpenDrawer={onOpenDrawer as never}
        onDeleteRow={onDeleteRow as never}
      />
    </I18nProvider>,
  );
}

describe('ProductTable seller button', () => {
  it('renders an interactive seller button with underline/pointer and truncation on the inner span', async () => {
    const user = userEvent.setup();
    const onOpenDrawer = vi.fn();
    renderTable(BASE_ROW, onOpenDrawer);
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

describe('ProductTable row actions', () => {
  it('offers one delete action per row and passes the row back', async () => {
    const user = userEvent.setup();
    const onDeleteRow = vi.fn();
    renderTable(BASE_ROW, () => undefined, onDeleteRow);

    await user.click(screen.getByRole('button', { name: 'Delete product Mug' }));

    expect(onDeleteRow).toHaveBeenCalledWith(BASE_ROW);
  });
});
