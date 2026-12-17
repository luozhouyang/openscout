import type {
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitScenario,
  ProfitSimulationResult,
  SupplierQuote,
} from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { ProfitCalculator } from '../../../src/features/profit/profit-calculator';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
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

vi.mock('../../../src/hooks/use-api-query', () => ({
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

const SECOND_RESULT: ProfitCalculationResult = {
  revenue: 29.99,
  totalVariableCost: 7,
  grossProfit: 22.99,
  netProfit: 21.5,
  grossMargin: 0.77,
  netMargin: 0.72,
  breakEvenPrice: 10,
};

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
    platform: 'etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

const SCENARIO: ProfitScenario = {
  id: 'scenario-1',
  name: 'Q4 plan',
  input: {
    ...INPUT,
    feeRule: { ...INPUT.feeRule, transactionFeeRate: 0.065 },
  },
  result: RESULT,
  createdAt: '2026-12-08T10:00:00.000Z',
};

function simulationRow(
  label: string,
  input: ProfitCalculationInput,
  result: ProfitCalculationResult,
): ProfitSimulationResult {
  return { label, input, result };
}

type User = ReturnType<typeof userEvent.setup>;

async function fillRequiredBase(user: User): Promise<void> {
  await user.type(screen.getByLabelText('Selling price'), '24.99');
  await user.type(screen.getByLabelText('Purchase cost'), '8');
  await chooseOption(user, screen.getByLabelText('Platform'), 'Etsy');
  await chooseOption(user, screen.getByLabelText('Market'), 'United States');
}

/**
 * Fills everything except the purchase cost, so an applied quote keeps its
 * provenance instead of being cleared by a manual cost edit.
 */
async function fillFormAroundQuote(user: User): Promise<void> {
  await user.type(screen.getByLabelText('Selling price'), '24.99');
  await chooseOption(user, screen.getByLabelText('Platform'), 'Etsy');
  await chooseOption(user, screen.getByLabelText('Market'), 'United States');
  await user.type(screen.getByLabelText('Scenario name'), 'Base');
}

const USD_QUOTE: SupplierQuote = {
  id: 'q1',
  supplierId: 's1',
  productId: 'p1',
  unitPrice: 8.5,
  currency: 'USD',
  minimumOrderQuantity: 100,
  verifiedAt: '2026-12-01T00:00:00.000Z',
  evidenceId: 'ev-q',
};

function mockScenarioList(data: unknown[]): void {
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
}

function renderCalculator(initialLocale: Locale = 'en') {
  return render(
    <I18nProvider initialLocale={initialLocale}>
      <ProfitCalculator />
    </I18nProvider>,
  );
}

describe('ProfitCalculator', () => {
  beforeEach(() => {
    invokeIpcMock.mockReset();
    useIpcQueryMock.mockReset();
    mockScenarioList([]);
  });

  it('renders every cost field and labels margins without fake defaults', () => {
    renderCalculator();

    for (const label of [
      'Selling price',
      'Quantity',
      'Currency',
      'Purchase cost',
      'Production cost',
      'Packaging cost',
      'Inbound shipping',
      'Outbound shipping',
      'Platform fees',
      'Payment fees',
      'Advertising cost',
      'Refund allowance',
      'Tax cost',
      'Other costs',
      'Platform',
      'Market',
      'Effective from',
      'Transaction fee rate (%)',
      'Payment fee rate (%)',
      'Referral fee rate (%)',
      'Fixed payment fee',
      'Listing fee',
      'Source URL',
      'Verified at',
    ]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }

    expect(screen.getByText('Net margin')).toBeInTheDocument();
    expect(screen.getByText('Break-even price')).toBeInTheDocument();
    expect((screen.getByLabelText('Transaction fee rate (%)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Selling price') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Currency')).toHaveValue('USD');
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
  });

  it.each<{
    locale: Locale;
    notSpecified: string;
    notVerified: string;
    notProvided: string;
  }>([
    {
      locale: 'en',
      notSpecified: 'Not specified',
      notVerified: 'Not verified',
      notProvided: 'Not provided',
    },
    {
      locale: 'zh-CN',
      notSpecified: '未指定',
      notVerified: '未核实',
      notProvided: '未提供',
    },
  ])(
    'localizes the empty fee-source panel in $locale',
    ({ locale, notSpecified, notVerified, notProvided }) => {
      renderCalculator(locale);

      expect(screen.queryByText(/^profit\./)).not.toBeInTheDocument();
      expect(screen.getAllByText(notSpecified)).toHaveLength(2);
      expect(screen.getByText(notVerified)).toBeInTheDocument();
      expect(screen.getByText(notProvided)).toBeInTheDocument();
    },
  );

  it('maps profit.calculate output into the result cards', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce(RESULT);
    renderCalculator();

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Transaction fee rate (%)'), '6.5');
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.calculate',
        expect.objectContaining({
          sellingPrice: 24.99,
          quantity: 1,
          costs: expect.objectContaining({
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
          }),
          feeRule: expect.objectContaining({
            platform: 'etsy',
            market: 'US',
            effectiveFrom: expect.stringMatching(/T00:00:00\.000Z$/),
            transactionFeeRate: 0.065,
          }),
        }),
      ),
    );

    expect(await screen.findByText('USD 24.99')).toBeInTheDocument();
    expect(screen.getByText('USD 9.50')).toBeInTheDocument();
    expect(screen.getByText('USD 15.49')).toBeInTheDocument();
    expect(screen.getByText('USD 9.25')).toBeInTheDocument();
    expect(screen.getByText('62.0%')).toBeInTheDocument();
    expect(screen.getByText('37.0%')).toBeInTheDocument();
    expect(screen.getByText('USD 13.50')).toBeInTheDocument();
  });

  it('sends comma-separated simulation values and shows returned rows only', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce([
      simulationRow('sellingPrice=29.99', { ...INPUT, sellingPrice: 29.99 }, SECOND_RESULT),
      simulationRow(
        'purchaseCost=6',
        { ...INPUT, costs: { ...INPUT.costs, purchaseCost: 6 } },
        RESULT,
      ),
    ]);
    renderCalculator();

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Selling prices'), '29.99');
    await user.type(screen.getByLabelText('Purchase costs'), '6');
    await user.type(screen.getByLabelText('Advertising costs'), '1, 2');
    await user.type(screen.getByLabelText('Refund rates (%)'), '2, 5');
    await user.type(screen.getByLabelText('Exchange rates'), '0.9');
    await user.click(screen.getByRole('button', { name: 'Run simulation' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.simulate',
        expect.objectContaining({
          base: expect.objectContaining({ sellingPrice: 24.99 }),
          sellingPrices: [29.99],
          purchaseCosts: [6],
          advertisingCosts: [1, 2],
          refundRates: [0.02, 0.05],
          exchangeRates: [0.9],
        }),
      ),
    );

    expect(await screen.findByText('sellingPrice=29.99')).toBeInTheDocument();
    expect(screen.getByText('purchaseCost=6')).toBeInTheDocument();
    expect(screen.getByText('USD 29.99')).toBeInTheDocument();
    expect(screen.getByText('USD 21.50')).toBeInTheDocument();
  });

  it('reports an empty simulation honestly instead of inventing rows', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce([]);
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Run simulation' }));

    expect(await screen.findByText('No simulation rows returned')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('saves a named scenario through profit.saveScenario', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce(SCENARIO);
    renderCalculator();

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Scenario name'), 'Q4 plan');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.saveScenario',
        expect.objectContaining({
          name: 'Q4 plan',
          input: expect.objectContaining({
            sellingPrice: 24.99,
            quantity: 1,
            costs: expect.objectContaining({ purchaseCost: 8, currency: 'USD' }),
          }),
        }),
      ),
    );
    expect(await screen.findByText('Scenario saved')).toBeInTheDocument();
    expect(screen.getByText('Saved "Q4 plan".')).toBeInTheDocument();
  });

  it('saves a standalone scenario without a productId', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce(SCENARIO);
    renderCalculator();

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Scenario name'), 'Global');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      const payload = invokeIpcMock.mock.calls.find(
        ([channel]) => channel === 'profit.saveScenario',
      )?.[1];
      expect(payload).toBeDefined();
      expect(payload).not.toHaveProperty('productId');
    });
  });

  it('loads a saved scenario into the form from its persisted input', async () => {
    const user = userEvent.setup();
    mockScenarioList([SCENARIO]);
    renderCalculator();

    await user.click(screen.getByRole('button', { name: 'Load scenario Q4 plan' }));

    expect(screen.getByLabelText('Selling price')).toHaveValue(24.99);
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Currency')).toHaveValue('USD');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8);
    expect(screen.getByLabelText('Platform')).toHaveTextContent('Etsy');
    expect(screen.getByLabelText('Market')).toHaveTextContent('United States');
    expect(screen.getByLabelText('Transaction fee rate (%)')).toHaveValue(6.5);
    expect(await screen.findByText('Scenario loaded')).toBeInTheDocument();
    expect(screen.getByText('Loaded "Q4 plan".')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('requires a scenario name before calling IPC', async () => {
    const user = userEvent.setup();
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    expect(screen.getByText('Scenario name is required.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('redacts failed saves and never claims success', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue({
      code: 'INTERNAL_ERROR',
      message: 'Bearer super-secret-token was rejected',
    });
    renderCalculator();

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Scenario name'), 'Q4 plan');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    expect(await screen.findByText('Could not save scenario')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.queryByText('Scenario saved')).not.toBeInTheDocument();
  });

  it('surfaces a NOT_IMPLEMENTED calculation without showing fake numbers', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue({
      code: 'NOT_IMPLEMENTED',
      message: 'Profit engine is not available yet.',
    });
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));

    expect(await screen.findByText('Profit calculator is not available yet')).toBeInTheDocument();
    expect(screen.getByText('Profit engine is not available yet.')).toBeInTheDocument();
    expect(screen.queryByText('USD 0.00')).not.toBeInTheDocument();
  });

  it('prefills purchase cost from a matching-currency quote and shows provenance + MOQ', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={USD_QUOTE} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    expect(screen.getByText(/q1/)).toBeInTheDocument();
    expect(screen.getByText(/MOQ 100/)).toBeInTheDocument();
  });

  it('warns without converting when quote currency differs from the calculation currency', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={{ ...USD_QUOTE, currency: 'EUR' }} />
      </I18nProvider>,
    );

    expect(screen.queryByDisplayValue('8.5')).not.toBeInTheDocument();
    const warning = screen.getByRole('alert');
    expect(warning).toHaveTextContent('EUR');
    expect(warning).toHaveTextContent('USD');
    expect(warning).toHaveTextContent('No exchange rate was applied');
  });

  it('applies the quote once the calculation currency matches it', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={{ ...USD_QUOTE, currency: 'EUR' }} />
      </I18nProvider>,
    );

    await user.clear(screen.getByLabelText('Currency'));
    await user.type(screen.getByLabelText('Currency'), 'EUR');

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/MOQ 100/)).toBeInTheDocument();
  });

  it('applies product defaults only to currency/platform/sellingPrice and leaves costs blank', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator
          productId="p1"
          defaults={{ currency: 'SGD', platform: 'etsy', sellingPrice: 24 }}
        />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Currency')).toHaveValue('SGD');
    expect(screen.getByLabelText('Selling price')).toHaveValue(24);
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(null);
    expect(screen.getByLabelText('Platform')).toHaveTextContent('Etsy');
  });

  it('shows a manual-rate hint when the market has no built-in fee rule (SG)', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator
          productId="p1"
          defaults={{ currency: 'SGD', platform: 'etsy', market: 'SG' }}
        />
      </I18nProvider>,
    );

    expect(screen.getByText(/SG has no built-in fee rule/i)).toBeInTheDocument();
  });

  it('passes productId on save and invokes onSaved after a successful save', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    invokeIpcMock.mockResolvedValueOnce(SCENARIO);
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" onSaved={onSaved} />
      </I18nProvider>,
    );

    await fillRequiredBase(user);
    await user.type(screen.getByLabelText('Scenario name'), 'Q4 plan');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.saveScenario',
        expect.objectContaining({ productId: 'p1' }),
      );
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Scenario saved')).toBeInTheDocument();
  });

  it('saves quote provenance and clears it after the user edits purchase cost', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(SCENARIO);
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={USD_QUOTE} />
      </I18nProvider>,
    );

    await fillFormAroundQuote(user);
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.saveScenario',
        expect.objectContaining({
          input: expect.objectContaining({ quoteId: 'q1', quoteEvidenceId: 'ev-q' }),
        }),
      );
    });

    await user.clear(screen.getByLabelText('Purchase cost'));
    await user.type(screen.getByLabelText('Purchase cost'), '9');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenLastCalledWith(
        'profit.saveScenario',
        expect.objectContaining({
          input: expect.not.objectContaining({ quoteId: 'q1' }),
        }),
      );
    });
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(9);
  });

  it('drops quote provenance when a saved scenario is loaded', async () => {
    const user = userEvent.setup();
    mockScenarioList([SCENARIO]);
    invokeIpcMock.mockResolvedValue(SCENARIO);
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={USD_QUOTE} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    await user.click(screen.getByRole('button', { name: 'Load scenario Q4 plan' }));

    // The loaded scenario owns the cost now; the quote is not attributed to it.
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8);
    expect(screen.queryByText(/From quote q1/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Scenario name'), 'Loaded');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenLastCalledWith(
        'profit.saveScenario',
        expect.objectContaining({
          input: expect.not.objectContaining({ quoteId: 'q1' }),
        }),
      );
    });
  });

  it('warns and clears provenance when the currency changes after applying a quote', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(SCENARIO);
    render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={USD_QUOTE} />
      </I18nProvider>,
    );
    await fillFormAroundQuote(user);

    await user.clear(screen.getByLabelText('Currency'));
    await user.type(screen.getByLabelText('Currency'), 'EUR');

    const warning = screen.getByRole('alert');
    expect(warning).toHaveTextContent('USD');
    expect(warning).toHaveTextContent('EUR');
    expect(screen.queryByText(/From quote q1/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'profit.saveScenario',
        expect.objectContaining({
          input: expect.not.objectContaining({ quoteId: 'q1' }),
        }),
      );
    });
  });

  it('re-applies a quote when the user asks for it again after a manual cost edit', async () => {
    const user = userEvent.setup();
    const view = render(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={USD_QUOTE} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    await user.clear(screen.getByLabelText('Purchase cost'));
    await user.type(screen.getByLabelText('Purchase cost'), '9');
    expect(screen.queryByText(/From quote q1/)).not.toBeInTheDocument();

    // A fresh quote object models an explicit "use quote" click.
    view.rerender(
      <I18nProvider initialLocale="en">
        <ProfitCalculator productId="p1" initialQuote={{ ...USD_QUOTE }} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    expect(screen.getByText(/From quote q1/)).toBeInTheDocument();
  });

  it('validates the form locally and shows a disabled pending calculate button', async () => {
    const user = userEvent.setup();
    renderCalculator();

    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));
    expect(screen.getByText('Selling price is required.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();

    invokeIpcMock.mockReturnValue(new Promise(() => undefined));
    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));

    expect(await screen.findByRole('button', { name: 'Calculating…' })).toBeDisabled();
  });
  it('disables payback until a unit-profit result exists and does not invent inputs', async () => {
    renderCalculator();

    expect(screen.getByLabelText('Fixed costs')).toHaveValue(null);
    expect(screen.getByLabelText('Minimum order quantity (MOQ)')).toHaveValue(null);
    expect(screen.getByLabelText('Expected monthly units')).toHaveValue(null);
    expect(screen.getByLabelText('Reporting exchange rate (optional)')).toHaveValue(null);
    expect(screen.getByRole('button', { name: 'Calculate payback' })).toBeDisabled();
    expect(screen.getByText('Calculate unit profit first')).toBeInTheDocument();
  });

  it('calls profit.calculatePayback with the last net profit and shows explicit reporting-rate assumption', async () => {
    const user = userEvent.setup();
    const computed = {
      breakEvenUnits: 109,
      inventoryInvestment: 800,
      totalUpfrontCost: 1800,
      reportingTotalUpfrontCost: 1620,
      paybackMonths: 4.864864864864865,
      warnings: ['expected monthly demand is an assumption'],
      assumptions: [
        'reportingExchangeRate=0.9 is an explicit display assumption only; costs remain in USD and are not converted implicitly',
      ],
      method: 'unit_economics_payback_v1' as const,
    };
    invokeIpcMock.mockImplementation(async (channel: string) => {
      if (channel === 'profit.calculate') return RESULT;
      if (channel === 'profit.calculatePayback') return computed;
      return [];
    });
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));
    await screen.findByText('USD 9.25');

    const paybackButton = screen.getByRole('button', { name: 'Calculate payback' });
    expect(paybackButton).toBeEnabled();
    await user.type(screen.getByLabelText('Fixed costs'), '1000');
    await user.type(screen.getByLabelText('Minimum order quantity (MOQ)'), '100');
    await user.type(screen.getByLabelText('Expected monthly units'), '40');
    await user.type(screen.getByLabelText('Reporting exchange rate (optional)'), '0.9');
    await user.click(paybackButton);

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('profit.calculatePayback', {
        netProfitPerUnit: 9.25,
        purchaseCostPerUnit: 8,
        fixedCosts: 1000,
        minimumOrderQuantity: 100,
        expectedMonthlyUnits: 40,
        reportingExchangeRate: 0.9,
        currency: 'USD',
      }),
    );

    expect(await screen.findByText('109')).toBeInTheDocument();
    expect(screen.getByText('USD 800.00')).toBeInTheDocument();
    expect(screen.getByText('USD 1800.00')).toBeInTheDocument();
    expect(screen.getByText('USD 1620.00')).toBeInTheDocument();
    expect(screen.getByText('4.86')).toBeInTheDocument();
    expect(screen.getByText(/explicit display assumption only/)).toBeInTheDocument();
    expect(screen.getByText('expected monthly demand is an assumption')).toBeInTheDocument();
    expect(screen.getByText(/converted implicitly/).textContent).toContain('USD');
  });

  it('keeps displaying the reporting rate that produced the computed result after the input changes', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockImplementation(async (channel: string) => {
      if (channel === 'profit.calculate') return RESULT;
      if (channel === 'profit.calculatePayback') {
        return {
          breakEvenUnits: 109,
          inventoryInvestment: 800,
          totalUpfrontCost: 1800,
          reportingTotalUpfrontCost: 1620,
          paybackMonths: 4.864864864864865,
          warnings: [],
          assumptions: [
            'reportingExchangeRate=0.9 is an explicit display assumption only; costs remain in USD and are not converted implicitly',
          ],
          method: 'unit_economics_payback_v1' as const,
        };
      }
      return [];
    });
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));
    await screen.findByText('USD 9.25');

    await user.type(screen.getByLabelText('Fixed costs'), '1000');
    await user.type(screen.getByLabelText('Minimum order quantity (MOQ)'), '100');
    await user.type(screen.getByLabelText('Reporting exchange rate (optional)'), '0.9');
    await user.click(screen.getByRole('button', { name: 'Calculate payback' }));

    expect(
      await screen.findByText(/Converted at reporting rate 0.9 for display only/),
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Reporting exchange rate (optional)'));
    await user.type(screen.getByLabelText('Reporting exchange rate (optional)'), '1.2');

    expect(
      screen.getByText(/Converted at reporting rate 0.9 for display only/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Converted at reporting rate 1.2 for display only/),
    ).not.toBeInTheDocument();
    expect(screen.getByText('USD 1620.00')).toBeInTheDocument();
  });

  it('omits optional payback fields when left empty and validates required ones locally', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockImplementation(async (channel: string) => {
      if (channel === 'profit.calculate') return RESULT;
      if (channel === 'profit.calculatePayback') {
        return {
          inventoryInvestment: 800,
          totalUpfrontCost: 1800,
          warnings: ['expected monthly units is required to estimate payback months'],
          assumptions: [],
          method: 'unit_economics_payback_v1' as const,
        };
      }
      return [];
    });
    renderCalculator();

    await fillRequiredBase(user);
    await user.click(screen.getByRole('button', { name: 'Calculate profit' }));
    await screen.findByText('USD 9.25');

    await user.click(screen.getByRole('button', { name: 'Calculate payback' }));
    expect(screen.getByText('Fixed costs is required.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalledWith('profit.calculatePayback', expect.anything());

    await user.type(screen.getByLabelText('Fixed costs'), '1000');
    await user.type(screen.getByLabelText('Minimum order quantity (MOQ)'), '100');
    await user.click(screen.getByRole('button', { name: 'Calculate payback' }));

    await waitFor(() => {
      const payload = invokeIpcMock.mock.calls.find(
        ([channel]) => channel === 'profit.calculatePayback',
      )?.[1];
      expect(payload).toEqual({
        netProfitPerUnit: 9.25,
        purchaseCostPerUnit: 8,
        fixedCosts: 1000,
        minimumOrderQuantity: 100,
        currency: 'USD',
      });
    });
    expect(await screen.findByText(/expected monthly units is required/)).toBeInTheDocument();
  });
});
