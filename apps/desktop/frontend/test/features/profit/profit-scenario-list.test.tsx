import type {
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitScenario,
} from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  ProfitScenarioList,
  formatCreatedAt,
} from '../../../src/features/profit/profit-scenario-list';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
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

const INPUT: ProfitCalculationInput = {
  sellingPrice: 24.99,
  quantity: 1,
  costs: {
    purchaseCost: 8,
    productionCost: 0,
    packagingCost: 0,
    inboundShipping: 0,
    outboundShipping: 0,
    platformFees: 0,
    paymentFees: 0,
    advertisingCost: 0,
    refundAllowance: 0,
    taxCost: 0,
    otherCosts: 0,
    currency: 'USD',
  },
  feeRule: {
    platform: 'Etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

const RESULT: ProfitCalculationResult = {
  revenue: 24.99,
  totalVariableCost: 9.5,
  grossProfit: 15.49,
  netProfit: 9.25,
  grossMargin: 0.62,
  netMargin: 0.37,
  breakEvenPrice: 13.5,
};

const SCENARIO: ProfitScenario = {
  id: 'scenario-1',
  name: 'Q4 plan',
  input: INPUT,
  result: RESULT,
  createdAt: '2026-12-08T10:00:00.000Z',
};

const SECOND_SCENARIO: ProfitScenario = {
  id: 'scenario-2',
  name: 'Spring test',
  input: { ...INPUT, sellingPrice: 29.99 },
  result: { ...RESULT, netProfit: 12.5, netMargin: 0.5 },
  createdAt: '2026-12-09T11:30:00.000Z',
};

function mockList(
  data: unknown,
  options: { isLoading?: boolean; error?: unknown } = {},
): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return { refetch };
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

function renderList(onLoad: (scenario: ProfitScenario) => void) {
  return render(
    <I18nProvider initialLocale="en">
      <ProfitScenarioList onLoad={onLoad} />
    </I18nProvider>,
  );
}

describe('ProfitScenarioList', () => {
  it('lists persisted scenarios with their net margin, net profit and created time', () => {
    mockList([SCENARIO, SECOND_SCENARIO]);

    renderList(vi.fn());

    expect(useIpcQueryMock).toHaveBeenCalledWith('profit.listScenarios', { limit: 50 });
    expect(screen.getByText('Q4 plan')).toBeInTheDocument();
    expect(screen.getByText('Spring test')).toBeInTheDocument();
    expect(screen.getByText(formatCreatedAt(SCENARIO.createdAt))).toBeInTheDocument();
    expect(screen.getByText(formatCreatedAt(SECOND_SCENARIO.createdAt))).toBeInTheDocument();
    expect(screen.getByText('37.0%')).toBeInTheDocument();
    expect(screen.getByText('50.0%')).toBeInTheDocument();
    expect(screen.getByText('USD 9.25')).toBeInTheDocument();
    expect(screen.getByText('USD 12.50')).toBeInTheDocument();
  });

  it('loads a scenario into the calculator form', async () => {
    const user = userEvent.setup();
    const onLoad = vi.fn();
    mockList([SCENARIO]);

    renderList(onLoad);

    await user.click(screen.getByRole('button', { name: 'Load scenario Q4 plan' }));

    expect(onLoad).toHaveBeenCalledOnce();
    expect(onLoad).toHaveBeenCalledWith(SCENARIO);
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('requires confirmation before deleting a scenario and refetches afterwards', async () => {
    const user = userEvent.setup();
    const { refetch } = mockList([SCENARIO]);
    invokeIpcMock.mockResolvedValue({ deleted: true });

    renderList(vi.fn());

    await user.click(screen.getByRole('button', { name: 'Delete scenario Q4 plan' }));

    expect(screen.getByText('Delete "Q4 plan"?')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('profit.deleteScenario', {
        id: 'scenario-1',
      }),
    );
    await waitFor(() => expect(refetch).toHaveBeenCalledOnce());
    expect(await screen.findByText('Scenario deleted')).toBeInTheDocument();
    expect(screen.getByText('Deleted "Q4 plan".')).toBeInTheDocument();
  });

  it('reports an already-deleted scenario without claiming success', async () => {
    const user = userEvent.setup();
    const { refetch } = mockList([SCENARIO]);
    invokeIpcMock.mockResolvedValue({ deleted: false });

    renderList(vi.fn());

    await user.click(screen.getByRole('button', { name: 'Delete scenario Q4 plan' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(await screen.findByText('Scenario already deleted')).toBeInTheDocument();
    expect(
      screen.getByText('"Q4 plan" was already deleted or no longer exists.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Scenario deleted')).not.toBeInTheDocument();
    await waitFor(() => expect(refetch).toHaveBeenCalledOnce());
  });

  it('cancels a pending delete without calling IPC', async () => {
    const user = userEvent.setup();
    const { refetch } = mockList([SCENARIO]);

    renderList(vi.fn());

    await user.click(screen.getByRole('button', { name: 'Delete scenario Q4 plan' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Delete "Q4 plan"?')).not.toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('reports a failed delete without claiming success', async () => {
    const user = userEvent.setup();
    mockList([SCENARIO]);
    invokeIpcMock.mockRejectedValue({
      code: 'INTERNAL_ERROR',
      message: 'Bearer super-secret-token was rejected',
    });

    renderList(vi.fn());

    await user.click(screen.getByRole('button', { name: 'Delete scenario Q4 plan' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    expect(await screen.findByText('Could not delete scenario')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText('Scenario deleted')).not.toBeInTheDocument();
  });

  it('shows loading and empty states honestly', () => {
    mockList(undefined, { isLoading: true });
    const { rerender } = renderList(vi.fn());
    expect(screen.getByText('Loading saved scenarios…')).toBeInTheDocument();

    mockList([]);
    rerender(
      <I18nProvider initialLocale="en">
        <ProfitScenarioList onLoad={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByText('No saved scenarios yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('surfaces a list error with its redacted message', () => {
    mockList(undefined, { error: new Error('Bearer super-secret-token failed') });

    renderList(vi.fn());

    expect(screen.getByText('Scenarios unavailable')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] failed')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });

  it('renders Chinese and English copy', () => {
    mockList([SCENARIO]);
    const { unmount } = render(
      <I18nProvider initialLocale="zh-CN">
        <ProfitScenarioList onLoad={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: '已保存方案' })).toBeInTheDocument();
    expect(screen.getByText('名称')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '加载方案 Q4 plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除方案 Q4 plan' })).toBeInTheDocument();

    unmount();
    mockList([SCENARIO]);
    render(
      <I18nProvider initialLocale="en">
        <ProfitScenarioList onLoad={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Saved scenarios' })).toBeInTheDocument();
    expect(screen.getByText('Name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load scenario Q4 plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete scenario Q4 plan' })).toBeInTheDocument();
  });
});
