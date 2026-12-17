import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { TrackingNextActions } from '../../../src/features/tracking/tracking-next-actions';

function renderActions(actions: { code: any }[], onRefresh = vi.fn()) {
  const { container } = render(
    <I18nProvider initialLocale="en">
      <TrackingNextActions productId="p1" actions={actions} onRefresh={onRefresh} />
    </I18nProvider>,
  );
  return { container, onRefresh };
}

describe('TrackingNextActions', () => {
  it('links each concrete action to its existing product page route', () => {
    renderActions([
      { code: 'add_keywords' },
      { code: 'link_opportunity' },
      { code: 'calculate_profit' },
      { code: 'confirm_competitors' },
      { code: 'open_entry_strategy' },
      { code: 'open_report' },
    ]);
    expect(screen.getByRole('link', { name: 'Add keywords' })).toHaveAttribute(
      'href',
      '#/products/p1',
    );
    expect(screen.getByRole('link', { name: 'Link opportunity' })).toHaveAttribute(
      'href',
      '#/products/p1',
    );
    expect(screen.getByRole('link', { name: 'Calculate profit' })).toHaveAttribute(
      'href',
      '#/products/p1?tab=profit',
    );
    expect(screen.getByRole('link', { name: 'Confirm competitors' })).toHaveAttribute(
      'href',
      '#/products/p1?tab=competition',
    );
    expect(screen.getByRole('link', { name: 'Open entry strategy' })).toHaveAttribute(
      'href',
      '#/products/p1?tab=entry',
    );
    expect(screen.getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href',
      '#/products/p1?tab=reports',
    );
  });

  it('renders refresh_listing as a button that calls onRefresh', async () => {
    const user = userEvent.setup();
    const { onRefresh } = renderActions([{ code: 'refresh_listing' }]);
    expect(screen.queryByRole('link', { name: 'Refresh listing' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh listing' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('renders nothing for an empty action list', () => {
    const { container } = renderActions([]);
    expect(container).toBeEmptyDOMElement();
  });
});
