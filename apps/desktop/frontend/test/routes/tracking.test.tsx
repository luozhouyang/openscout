import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { TrackingPage } from '../../src/routes/tracking';

const { invokeBindingMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeBindingMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));
vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
});

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const item = (overrides: Record<string, unknown> = {}) => ({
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
  observationCount: 0,
  ...overrides,
});

function queryResult<T>(data: T, extra: Record<string, unknown> = {}) {
  return { data, isLoading: false, error: null, refetch: vi.fn(), ...extra };
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  invokeBindingMock.mockReset();
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation((queryKey: unknown) => {
    const key = queryKey as unknown[];
    const channel = `${String(key[0])}.${String(key[1])}`;
    const input = key[2] as { stage?: string; limit?: number } | undefined;
    if (channel === 'tracking.list') {
      if (input?.stage === 'pursue') {
        return queryResult({
          items: [item({ productId: 'p2', name: 'Mug B', decision: 'pursue' })],
          total: 1,
          counts: { watch: 1, pursue: 1 },
          warnings: [],
        });
      }
      return queryResult({
        items: [item()],
        total: 1,
        counts: { watch: 1, pursue: 1 },
        warnings: [],
      });
    }
    return queryResult(undefined);
  });
});

describe('TrackingPage', () => {
  it('loads watch items from the hash stage and shows tab counts', () => {
    window.location.hash = '#/tracking?stage=watch';
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      expect(useIpcQueryMock).toHaveBeenCalledWith(
        ['tracking', 'list', { stage: 'watch', limit: 50, offset: 0 }],
        expect.any(Function),
        expect.anything(),
      );
      expect(screen.getByRole('tab', { name: /Watch.*1/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(screen.getByRole('tab', { name: /Pursue.*1/ })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ceramic mug' })).toHaveAttribute(
        'href',
        '#/products/p1',
      );
    } finally {
      window.location.hash = '';
    }
  });

  it('shows an explicit empty state instead of an empty table', () => {
    window.location.hash = '#/tracking?stage=watch';
    useIpcQueryMock.mockImplementation(() =>
      queryResult({ items: [], total: 0, counts: { watch: 0, pursue: 0 }, warnings: [] }),
    );
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      expect(screen.getByText('No tracked products yet')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Pick from the product library' })).toHaveAttribute(
        'href',
        '#/products',
      );
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    } finally {
      window.location.hash = '';
    }
  });

  it('shows a stage empty state when only the other stage has products', () => {
    window.location.hash = '#/tracking?stage=pursue';
    useIpcQueryMock.mockImplementation(() =>
      queryResult({ items: [], total: 0, counts: { watch: 2, pursue: 0 }, warnings: [] }),
    );
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      expect(screen.getByText('No products in Pursue')).toBeInTheDocument();
    } finally {
      window.location.hash = '';
    }
  });

  it('shows query errors with a retry button', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    const refetch = vi.fn();
    useIpcQueryMock.mockImplementation(() => ({
      data: undefined,
      isLoading: false,
      error: new Error('database unavailable'),
      refetch,
    }));
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      expect(screen.getByText('Could not load tracked products')).toBeInTheDocument();
      expect(screen.getByText('database unavailable')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(refetch).toHaveBeenCalledTimes(1);
    } finally {
      window.location.hash = '';
    }
  });

  it('switches stage tabs, updates the hash and queries pursue', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('tab', { name: /Pursue.*1/ }));
      expect(window.location.hash).toBe('#/tracking?stage=pursue');
      await waitFor(() => {
        expect(useIpcQueryMock).toHaveBeenCalledWith(
          ['tracking', 'list', { stage: 'pursue', limit: 50, offset: 0 }],
          expect.any(Function),
          expect.anything(),
        );
      });
    } finally {
      window.location.hash = '';
    }
  });

  it('polls every 5000ms while a row is running and stops otherwise', () => {
    window.location.hash = '#/tracking?stage=watch';
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      const call = useIpcQueryMock.mock.calls.find(
        ([key]) => Array.isArray(key) && key[0] === 'tracking' && key[1] === 'list',
      );
      const options = call?.[2] as { refetchInterval?: (query: unknown) => number | false };
      expect(options.refetchInterval).toBeTypeOf('function');
      expect(
        options.refetchInterval?.({
          state: {
            data: {
              items: [item({ tracking: { cadence: 'daily', lastRefreshStatus: 'running' } })],
            },
          },
        }),
      ).toBe(5000);
      expect(
        options.refetchInterval?.({
          state: {
            data: {
              items: [item({ tracking: { cadence: 'daily', lastRefreshStatus: 'completed' } })],
            },
          },
        }),
      ).toBe(false);
    } finally {
      window.location.hash = '';
    }
  });

  it('loads more rows in 50-row increments up to 200', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    useIpcQueryMock.mockImplementation((queryKey: unknown) => {
      const key = queryKey as unknown[];
      const channel = `${String(key[0])}.${String(key[1])}`;
      const input = key[2] as { stage?: string; limit?: number } | undefined;
      if (channel !== 'tracking.list') return queryResult(undefined);
      return queryResult({
        items: Array.from({ length: input?.limit ?? 50 }, (_, index) =>
          item({ productId: `p${index}`, name: `Product ${index}` }),
        ),
        total: 500,
        counts: { watch: 500, pursue: 0 },
        warnings: [],
      });
    });
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Load more' }));
      await waitFor(() => {
        expect(useIpcQueryMock).toHaveBeenCalledWith(
          ['tracking', 'list', { stage: 'watch', limit: 100, offset: 0 }],
          expect.any(Function),
          expect.anything(),
        );
      });
      await user.click(screen.getByRole('button', { name: 'Load more' }));
      await user.click(screen.getByRole('button', { name: 'Load more' }));
      await waitFor(() => {
        expect(useIpcQueryMock).toHaveBeenCalledWith(
          ['tracking', 'list', { stage: 'watch', limit: 200, offset: 0 }],
          expect.any(Function),
          expect.anything(),
        );
      });
      expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
      expect(screen.getByText('Showing at most the first 200 items.')).toBeInTheDocument();
    } finally {
      window.location.hash = '';
    }
  });

  it('starts a refresh, shows the started notice and refetches the list', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    const refetch = vi.fn();
    useIpcQueryMock.mockImplementation((queryKey: unknown) => {
      const key = queryKey as unknown[];
      const channel = `${String(key[0])}.${String(key[1])}`;
      if (channel !== 'tracking.list') return queryResult(undefined);
      return queryResult(
        { items: [item()], total: 1, counts: { watch: 1, pursue: 0 }, warnings: [] },
        { refetch },
      );
    });
    invokeBindingMock.mockResolvedValue({ status: 'started', taskId: 't1' });
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Refresh now' }));
      await waitFor(() => {
        expect(invokeBindingMock).toHaveBeenCalledWith('TrackingService.Refresh', {
          productId: 'p1',
        });
      });
      expect(await screen.findByText('Refresh task started.')).toBeInTheDocument();
      expect(refetch).toHaveBeenCalled();
    } finally {
      window.location.hash = '';
    }
  });

  it('shows extension guidance and settings link when refresh waits for the browser', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    invokeBindingMock.mockResolvedValue({
      status: 'waiting_for_browser',
      taskId: 't1',
      message: 'tracking_extension_disconnected',
    });
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Refresh now' }));
      expect(
        await screen.findByText('Open and pair the browser extension first.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open extension settings' })).toHaveAttribute(
        'href',
        '#/settings/extension',
      );
      expect(screen.queryByText('Refresh task started.')).not.toBeInTheDocument();
      expect(screen.queryByText(/completed/i)).not.toBeInTheDocument();
    } finally {
      window.location.hash = '';
    }
  });

  it('shows a translated failure with retry when refresh returns failed', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    invokeBindingMock.mockResolvedValue({
      status: 'failed',
      message: 'tracking_refresh_start_failed',
    });
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Refresh now' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Could not start the refresh task. Please retry.');
      expect(screen.queryByText('tracking_refresh_start_failed')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => {
        expect(invokeBindingMock).toHaveBeenCalledTimes(2);
      });
    } finally {
      window.location.hash = '';
    }
  });

  it.each(['failed', 'waiting_for_browser'] as const)(
    'redacts unknown %s messages before rendering them',
    async (status) => {
      const user = userEvent.setup();
      window.location.hash = '#/tracking?stage=watch';
      invokeBindingMock.mockResolvedValue({
        status,
        taskId: 't1',
        message:
          'failed loading /private/var/pi/profile.sqlite with Bearer tok_abcdef123456 and sk-1234567890abcdef',
      });
      try {
        render(
          <I18nProvider initialLocale="en">
            <TrackingPage />
          </I18nProvider>,
        );
        await user.click(screen.getByRole('button', { name: 'Refresh now' }));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('/private/var/pi/profile.sqlite');
        expect(alert).toHaveTextContent('Bearer [REDACTED]');
        expect(alert).toHaveTextContent('[REDACTED]');
        expect(alert).not.toHaveTextContent('tok_abcdef123456');
        expect(alert).not.toHaveTextContent('sk-1234567890abcdef');
      } finally {
        window.location.hash = '';
      }
    },
  );

  it('guards against invoking tracking.refresh twice while a refresh is in flight', async () => {
    window.location.hash = '#/tracking?stage=watch';
    let release: ((value: unknown) => void) | undefined;
    invokeBindingMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      const button = screen.getByRole('button', { name: 'Refresh now' });
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() => {
        expect(invokeBindingMock).toHaveBeenCalledTimes(1);
      });
      release?.({ status: 'started', taskId: 't1' });
      await waitFor(() => {
        expect(screen.getByText('Refresh task started.')).toBeInTheDocument();
      });
    } finally {
      window.location.hash = '';
    }
  });

  it('shows a redacted failure with retry when the refresh call rejects', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/tracking?stage=watch';
    invokeBindingMock.mockRejectedValue(new Error('socket closed'));
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Refresh now' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Refresh failed');
      expect(alert).toHaveTextContent('socket closed');
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    } finally {
      window.location.hash = '';
    }
  });

  it('shows interrupted or missing refresh errors as retryable row hints', () => {
    window.location.hash = '#/tracking?stage=watch';
    useIpcQueryMock.mockImplementation((queryKey: unknown) => {
      const key = queryKey as unknown[];
      const channel = `${String(key[0])}.${String(key[1])}`;
      if (channel !== 'tracking.list') return queryResult(undefined);
      return queryResult({
        items: [
          item({
            productId: 'p1',
            tracking: {
              cadence: 'manual',
              lastRefreshStatus: 'failed',
              lastRefreshError: 'tracking_refresh_task_interrupted',
            },
          }),
          item({
            productId: 'p2',
            name: 'Mug B',
            tracking: {
              cadence: 'manual',
              lastRefreshStatus: 'failed',
              lastRefreshError: 'tracking_refresh_task_missing',
            },
          }),
        ],
        total: 2,
        counts: { watch: 2, pursue: 0 },
        warnings: [],
      });
    });
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      expect(
        screen.getByText('The previous refresh task was interrupted. You can retry.'),
      ).toBeInTheDocument();
      expect(
        screen.getByText('The refresh task no longer exists. You can retry.'),
      ).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Refresh now' })[0]).toBeEnabled();
    } finally {
      window.location.hash = '';
    }
  });

  it('refreshes the list when the hash changes externally', () => {
    window.location.hash = '#/tracking?stage=watch';
    try {
      render(
        <I18nProvider initialLocale="en">
          <TrackingPage />
        </I18nProvider>,
      );
      window.location.hash = '#/tracking?stage=pursue';
      fireEvent(window, new HashChangeEvent('hashchange'));
      expect(useIpcQueryMock).toHaveBeenCalledWith(
        ['tracking', 'list', { stage: 'pursue', limit: 50, offset: 0 }],
        expect.any(Function),
        expect.anything(),
      );
    } finally {
      window.location.hash = '';
    }
  });
});
