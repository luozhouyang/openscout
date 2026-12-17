import type { ProfitCalculationResult } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { chooseOption } from '../../src/test-support/select';
import { ProfitCalculatorPage } from '../../src/routes/profit';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../src/lib/api-client', async () => {
  const ipc = await import('../../src/lib/ipc');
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

vi.mock('../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const RESULT: ProfitCalculationResult = {
  revenue: 24.99,
  totalVariableCost: 9.5,
  grossProfit: 15.49,
  netProfit: 9.25,
  grossMargin: 0.62,
  netMargin: 0.37,
  breakEvenPrice: 13.5,
};

beforeEach(() => {
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockReturnValue({
    data: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
});

describe('ProfitCalculatorPage', () => {
  it('renders Chinese copy and the calculator form by default', () => {
    render(<ProfitCalculatorPage />);

    expect(screen.getByRole('heading', { name: '利润计算器' })).toBeInTheDocument();
    expect(
      screen.getByText('在确定产品前，测算到岸成本、费用、运费和目标利润率。'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('数量')).toBeInTheDocument();
    expect(screen.getByLabelText('交易手续费率（%）')).toBeInTheDocument();
  });

  it('renders English copy with the i18n provider', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculatorPage />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Profit Calculator' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Model landed cost, fees, shipping and target margin before committing to a product.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Selling price')).toBeInTheDocument();
    expect(screen.getByLabelText('Purchase cost')).toBeInTheDocument();
  });

  it('wires the page to profit.calculate through IPC', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce(RESULT);
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculatorPage />
      </I18nProvider>,
    );

    await user.type(screen.getByLabelText('Selling price'), '24.99');
    await user.type(screen.getByLabelText('Purchase cost'), '8');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Etsy');
    await chooseOption(user, screen.getByLabelText('Market'), 'United States');
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.calculate',
        expect.objectContaining({ sellingPrice: 24.99, quantity: 1 }),
      ),
    );
    expect(await screen.findByText('USD 9.25')).toBeInTheDocument();
  });
});
