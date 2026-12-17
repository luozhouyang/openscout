import '@testing-library/jest-dom/vitest';

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductReportsPanel } from '../../../src/features/products/product-reports-panel';

const { useIpcQueryMock, invokeIpcMock, refetchMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
  refetchMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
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

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  refetchMock.mockReset();
  useIpcQueryMock.mockReturnValue({
    data: [],
    isLoading: false,
    error: null,
    refetch: refetchMock,
  });
});

function renderPanel(marketId?: string): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <ProductReportsPanel productId="p1" marketId={marketId} />
    </I18nProvider>,
  );
}

describe('ProductReportsPanel', () => {
  it('generates a six-question report and refreshes the report list', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({
      id: 'r1',
      taskId: 'product:p1',
      opportunityIds: [],
      productIds: ['p1'],
      format: 'markdown',
      filePath: '/reports/r1.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
    });

    renderPanel();

    await user.click(screen.getByRole('button', { name: 'Generate six-question report' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('reports.generateForProduct', {
        productId: 'p1',
        marketId: 'US',
        format: 'markdown',
      });
    });
    expect(await screen.findByText(/\/reports\/r1\.md/)).toBeInTheDocument();
    expect(refetchMock).toHaveBeenCalled();
  });

  it('passes the selected analysis market to generation', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({
      id: 'r2',
      taskId: 'product:p1',
      opportunityIds: [],
      productIds: ['p1'],
      format: 'markdown',
      filePath: '/reports/r2.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
    });

    renderPanel('SG');

    await user.click(screen.getByRole('button', { name: 'Generate six-question report' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('reports.generateForProduct', {
        productId: 'p1',
        marketId: 'SG',
        format: 'markdown',
      });
    });
  });

  it('surfaces generation failures without inventing a report', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('generation offline'));

    renderPanel();

    await user.click(screen.getByRole('button', { name: 'Generate six-question report' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('generation offline');
    expect(refetchMock).not.toHaveBeenCalled();
  });
});
