import type { TrackedProduct } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { TrackingTable } from '../../../src/features/tracking/tracking-table';

const { invokeIpcMock } = vi.hoisted(() => ({ invokeIpcMock: vi.fn() }));
vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: vi.fn(() => () => {}),
}));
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

const baseItem = (overrides: Record<string, unknown> = {}): TrackedProduct =>
  ({
    productId: 'p1',
    name: 'Ceramic mug',
    decision: 'watch',
    platforms: ['etsy'],
    listingCount: 1,
    primaryListing: {
      id: 'l1',
      title: 'Ceramic mug',
      platformId: 'etsy',
      url: 'https://example.com/e1',
    },
    tracking: { cadence: 'manual', primaryListingId: 'l1' },
    observationCount: 2,
    latestObservation: {
      observedAt: '2026-12-10T00:00:00.000Z',
      price: 23,
      currency: 'USD',
      rating: 4.2,
      reviewCount: 22,
    },
    delta: {
      price: { previous: 20, current: 23, delta: 3, currency: 'USD' },
      reviewCount: { previous: 10, current: 22, delta: 12 },
      rating: { previous: 4.4, current: 4.2, delta: -0.2 },
    },
    ...overrides,
  }) as TrackedProduct;

function renderTable(overrides: Partial<Parameters<typeof TrackingTable>[0]> = {}) {
  const props = {
    items: [baseItem()],
    total: 1,
    onChanged: vi.fn(),
    ...overrides,
  };
  render(
    <I18nProvider initialLocale="en">
      <TrackingTable {...props} />
    </I18nProvider>,
  );
  return props;
}

beforeEach(() => {
  invokeIpcMock.mockReset();
  invokeIpcMock.mockResolvedValue({});
});

describe('TrackingTable', () => {
  it('renders observations, missing metric labels and the primary listing', () => {
    renderTable({
      items: [
        baseItem({
          opportunityScore: undefined,
          profitMargin: undefined,
          tracking: {
            cadence: 'manual',
            primaryListingId: 'l1',
            lastRefreshAt: '2026-12-10T00:00:00.000Z',
            nextRefreshAt: '2026-12-16T00:00:00.000Z',
            lastRefreshStatus: 'completed',
          },
        }),
      ],
    });
    expect(screen.getByText('USD 23.00')).toBeInTheDocument();
    expect(screen.getByText('Unrated')).toBeInTheDocument();
    expect(screen.getByText('Not measured')).toBeInTheDocument();
    expect(screen.getByText('Ceramic mug · Etsy')).toBeInTheDocument();
    expect(screen.getByText('+USD 3.00')).toBeInTheDocument();
    expect(screen.getByText('+12')).toBeInTheDocument();
    expect(screen.getByText('-0.2')).toBeInTheDocument();
  });

  it('translates known refresh error codes and falls back to unknown raw text', () => {
    renderTable({
      items: [
        baseItem({
          tracking: {
            cadence: 'manual',
            lastRefreshStatus: 'failed',
            lastRefreshError: 'tracking_extension_disconnected',
          },
        }),
        baseItem({
          productId: 'p2',
          name: 'Mug B',
          tracking: {
            cadence: 'manual',
            lastRefreshStatus: 'failed',
            lastRefreshError: 'legacy_socket_closed',
          },
        }),
      ],
    });
    expect(screen.getByText('Open and pair the browser extension first.')).toBeInTheDocument();
    expect(screen.queryByText('tracking_extension_disconnected')).not.toBeInTheDocument();
    expect(screen.getByText('legacy_socket_closed')).toBeInTheDocument();
  });

  it('links to the product and shows manual cadence without scheduled refresh', () => {
    renderTable();
    expect(screen.getByRole('link', { name: 'Ceramic mug' })).toHaveAttribute(
      'href',
      '#/products/p1',
    );
    expect(screen.getByRole('link', { name: 'Open product' })).toHaveAttribute(
      'href',
      '#/products/p1',
    );
    expect(screen.getAllByText('Manual').length).toBeGreaterThan(0);
    expect(screen.getByText('Never')).toBeInTheDocument();
  });

  it('loads more when total exceeds the visible rows', async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    renderTable({ total: 120, limit: 50, onLoadMore });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('advances a watched product and shows feedback with a tracking link', async () => {
    const user = userEvent.setup();
    const props = renderTable();
    await user.click(screen.getByRole('button', { name: 'Advance' }));
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('products.update', {
        id: 'p1',
        decision: 'pursue',
      });
    });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Advanced to Pursue.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open tracking' })).toHaveAttribute(
      'href',
      '#/tracking?stage=pursue',
    );
  });

  it('removes a pursued product from tracking and explains the cadence reset', async () => {
    const user = userEvent.setup();
    const props = renderTable({
      items: [baseItem({ decision: 'pursue' })],
    });
    await user.click(screen.getByRole('button', { name: 'Remove from tracking' }));
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('products.update', {
        id: 'p1',
        decision: 'undecided',
      });
    });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText('Removed from tracking; refresh cadence was reset to Manual.'),
    ).toBeInTheDocument();
  });

  it('shows a redacted error with retry when a write fails', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValueOnce(new Error('disk full'));
    renderTable();
    await user.click(screen.getByRole('button', { name: 'Advance' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Action failed: disk full');
    invokeIpcMock.mockResolvedValueOnce({});
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledTimes(2);
    });
  });

  it('calls onRefresh for the row product and disables refresh while running', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <TrackingTable items={[baseItem()]} total={1} onChanged={vi.fn()} onRefresh={onRefresh} />
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Refresh now' }));
    expect(onRefresh).toHaveBeenCalledWith('p1');

    rerender(
      <I18nProvider initialLocale="en">
        <TrackingTable
          items={[
            baseItem({
              tracking: { cadence: 'daily', lastRefreshStatus: 'running' },
            }),
          ]}
          total={1}
          onChanged={vi.fn()}
          onRefresh={onRefresh}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('button', { name: 'Refreshing…' })).toBeDisabled();
  });

  it('keeps refresh enabled for waiting/failed rows without faking completion', () => {
    const onRefresh = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <TrackingTable
          items={[
            baseItem({
              tracking: {
                cadence: 'manual',
                lastRefreshStatus: 'waiting_for_browser',
                lastRefreshError: 'tracking_extension_disconnected',
              },
            }),
            baseItem({
              productId: 'p2',
              name: 'Mug B',
              tracking: {
                cadence: 'manual',
                lastRefreshStatus: 'failed',
                lastRefreshError: 'tracking_refresh_start_failed',
              },
            }),
          ]}
          total={2}
          onChanged={vi.fn()}
          onRefresh={onRefresh}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Open and pair the browser extension first.')).toBeInTheDocument();
    expect(screen.getByText('Could not start the refresh task. Please retry.')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Refresh now' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button).toBeEnabled();
    }
    expect(screen.queryByText(/completed/i)).not.toBeInTheDocument();
  });

  it('renders next actions and routes refresh_listing to onRefresh', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <TrackingTable
          items={[
            baseItem({
              nextActions: [{ code: 'calculate_profit' }, { code: 'refresh_listing' }],
            }),
          ]}
          total={1}
          onChanged={vi.fn()}
          onRefresh={onRefresh}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('columnheader', { name: 'Next action' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Calculate profit' })).toHaveAttribute(
      'href',
      '#/products/p1?tab=profit',
    );
    await user.click(screen.getByRole('button', { name: 'Refresh listing' }));
    expect(onRefresh).toHaveBeenCalledWith('p1');
  });

  it('renders a cadence select per row and keeps manual unscheduled', () => {
    renderTable();
    expect(screen.getByRole('columnheader', { name: 'Cadence' })).toBeInTheDocument();
    const trigger = screen.getByRole('combobox', { name: 'Refresh cadence' });
    expect(trigger).toHaveTextContent('Manual');
  });

  it('asks for confirmation before enabling daily refresh and does nothing on cancel', async () => {
    const user = userEvent.setup();
    const props = renderTable();
    const trigger = screen.getByRole('combobox', { name: 'Refresh cadence' });
    await chooseOption(user, trigger, 'Daily');
    expect(
      screen.getByText(/Automatic refresh only runs while the app is open/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/It opens browser tabs, and does not refresh after the app closes/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(props.onChanged).not.toHaveBeenCalled();

    await chooseOption(user, screen.getByRole('combobox', { name: 'Refresh cadence' }), 'Daily');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('tracking.updateSettings', {
        productId: 'p1',
        cadence: 'daily',
      });
    });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it('switches back to manual immediately without confirmation', async () => {
    const user = userEvent.setup();
    const props = renderTable({
      items: [baseItem({ tracking: { cadence: 'daily', primaryListingId: 'l1' } })],
    });
    await chooseOption(user, screen.getByRole('combobox', { name: 'Refresh cadence' }), 'Manual');
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('tracking.updateSettings', {
        productId: 'p1',
        cadence: 'manual',
      });
    });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it('shows a redacted error when updating cadence fails', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValueOnce(new Error('write failed'));
    renderTable();
    await chooseOption(user, screen.getByRole('combobox', { name: 'Refresh cadence' }), 'Weekly');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('write failed')).toBeInTheDocument();
    expect(screen.getByText('Could not update refresh cadence.')).toBeInTheDocument();
  });

  it('disables the next-action refresh button while the row is running', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <TrackingTable
          items={[
            baseItem({
              nextActions: [{ code: 'refresh_listing' }],
              tracking: { cadence: 'daily', lastRefreshStatus: 'running' },
            }),
          ]}
          total={1}
          onChanged={vi.fn()}
          onRefresh={onRefresh}
        />
      </I18nProvider>,
    );
    const nextActionButton = screen.getByRole('button', { name: 'Refresh listing' });
    expect(nextActionButton).toBeDisabled();
    await user.click(nextActionButton);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('renders only real non-zero deltas and the first observation label', () => {
    renderTable({
      items: [
        baseItem({ delta: undefined, observationCount: 1 }),
        baseItem({
          productId: 'p2',
          name: 'Mug B',
          delta: undefined,
          observationCount: 2,
        }),
      ],
    });
    expect(screen.getByText('First observation')).toBeInTheDocument();
    expect(screen.queryByText('+0')).not.toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });
});
