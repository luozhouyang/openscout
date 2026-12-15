import type {
  ProfitCalculationInput,
  ProfitScenario,
  ProfitSimulationInput,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createProfitIpcHandlers,
  toProfitResult,
  type ProfitEnginePort,
  type ProfitResultLike,
  type ProfitScenarioStore,
} from './profit';

const INPUT: ProfitCalculationInput = {
  sellingPrice: 20,
  quantity: 2,
  costs: {
    purchaseCost: 4,
    productionCost: 1,
    packagingCost: 0.5,
    inboundShipping: 0.5,
    outboundShipping: 2,
    platformFees: 0,
    paymentFees: 0,
    advertisingCost: 1,
    refundAllowance: 0.2,
    taxCost: 0.4,
    otherCosts: 0,
    currency: 'USD',
  },
  feeRule: {
    platform: 'etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

const RESULT: ProfitResultLike = {
  revenue: 40,
  totalVariableCost: 20,
  grossProfit: 22,
  netProfit: 20,
  grossMargin: 0.55,
  netMargin: 0.5,
  breakEvenPrice: 12.5,
};

function stubEngine(overrides: Partial<ProfitEnginePort> = {}): ProfitEnginePort {
  return {
    calculateProfit: vi.fn(() => RESULT),
    calculatePayback: vi.fn(() => ({
      inventoryInvestment: 0,
      totalUpfrontCost: 0,
      warnings: [],
      assumptions: [],
      method: 'unit_economics_payback_v1' as const,
    })),
    simulateProfit: vi.fn(() => ({ scenarios: [] })),
    ...overrides,
  };
}

function stubStore(): ProfitScenarioStore {
  return {
    saveScenario: vi.fn((input) => ({
      id: input.id,
      ...(input.productId === undefined ? {} : { productId: input.productId }),
      name: input.name,
      input: input.input,
      result: input.result,
      createdAt: '2026-12-08T00:00:00.000Z',
    })),
    listScenarios: vi.fn(() => []),
    deleteScenario: vi.fn(() => true),
  };
}

describe('profit.calculate', () => {
  it('delegates to the engine and strips diagnostics from the response', async () => {
    const engine = stubEngine({
      calculateProfit: vi.fn(() => ({
        ...RESULT,
        requiresConfiguration: true,
        warnings: [{ code: 'fee-rule-requires-configuration' }],
      })),
    });
    const handlers = createProfitIpcHandlers({ profitEngine: engine, profits: stubStore() });

    const result = await handlers['profit.calculate'](INPUT);
    expect(result).toEqual(RESULT);
    expect(result).not.toHaveProperty('requiresConfiguration');
    expect(engine.calculateProfit).toHaveBeenCalledWith(INPUT);
    expect(toProfitResult(RESULT)).toEqual(RESULT);
  });

  it('maps a placeholder fee rule guard to INVALID_INPUT', async () => {
    const error = new Error('fee rule requires configuration');
    error.name = 'FeeRuleRequiresConfigurationError';
    const engine = stubEngine({
      calculateProfit: vi.fn(() => {
        throw error;
      }),
    });
    const handlers = createProfitIpcHandlers({ profitEngine: engine, profits: stubStore() });

    await expect(handlers['profit.calculate'](INPUT)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'FeeRuleRequiresConfigurationError' },
    });
  });
});

describe('profit.calculatePayback', () => {
  it('delegates the payback request to the engine and returns its result', async () => {
    const paybackInput = {
      netProfitPerUnit: 5,
      purchaseCostPerUnit: 8,
      fixedCosts: 1000,
      minimumOrderQuantity: 100,
      expectedMonthlyUnits: 40,
      currency: 'USD' as const,
      reportingExchangeRate: 0.9,
    };
    const paybackResult = {
      breakEvenUnits: 200,
      inventoryInvestment: 800,
      totalUpfrontCost: 1800,
      reportingTotalUpfrontCost: 1620,
      paybackMonths: 5,
      warnings: [],
      assumptions: ['reportingExchangeRate=0.9 is an explicit display assumption'],
      method: 'unit_economics_payback_v1' as const,
    };
    const engine = stubEngine({
      calculatePayback: vi.fn(() => paybackResult),
    });
    const handlers = createProfitIpcHandlers({ profitEngine: engine, profits: stubStore() });

    await expect(handlers['profit.calculatePayback'](paybackInput)).resolves.toEqual(paybackResult);
    expect(engine.calculatePayback).toHaveBeenCalledWith(paybackInput);
  });
});

describe('profit.simulate', () => {
  it('returns every engine scenario as a contract row', async () => {
    const simulationInput: ProfitSimulationInput = {
      base: INPUT,
      sellingPrices: [15, 25],
    };
    const engine = stubEngine({
      simulateProfit: vi.fn(() => ({
        scenarios: [
          { label: 'base', input: INPUT, result: RESULT },
          { label: 'sellingPrice=15', input: { ...INPUT, sellingPrice: 15 }, result: RESULT },
        ],
        sensitivity: [{ dimension: 'sellingPrice' }],
      })),
    });
    const handlers = createProfitIpcHandlers({ profitEngine: engine, profits: stubStore() });

    const rows = await handlers['profit.simulate'](simulationInput);
    expect(rows).toEqual([
      { label: 'base', input: INPUT, result: RESULT },
      { label: 'sellingPrice=15', input: { ...INPUT, sellingPrice: 15 }, result: RESULT },
    ]);
    expect(engine.simulateProfit).toHaveBeenCalledWith(simulationInput);
  });

  it('maps a missing fee rule (unconfigured market) to INVALID_INPUT with a configuration marker', async () => {
    const error = new Error(
      'No effective fee rule for platform "etsy", market "SG" at "2026-01-01T00:00:00.000Z".',
    );
    error.name = 'FeeRuleNotFoundError';
    const engine = stubEngine({
      simulateProfit: vi.fn(() => {
        throw error;
      }),
    });
    const handlers = createProfitIpcHandlers({ profitEngine: engine, profits: stubStore() });

    await expect(
      handlers['profit.simulate']({
        base: { ...INPUT, feeRule: { ...INPUT.feeRule, platform: 'etsy', market: 'SG' } },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('FEE_RULE_REQUIRES_CONFIGURATION'),
      context: { reason: 'FeeRuleNotFoundError' },
    });
  });
});

describe('profit.saveScenario', () => {
  it('calculates and persists the scenario with a generated id', async () => {
    const engine = stubEngine();
    const store = stubStore();
    const handlers = createProfitIpcHandlers({
      profitEngine: engine,
      profits: store,
      createId: () => 'scenario-1',
    });

    const saved: ProfitScenario = await handlers['profit.saveScenario']({
      name: 'Base case',
      input: INPUT,
      pricingStrategy: { currency: 'USD', targetPrice: 20, evidenceIds: [] },
    });

    expect(engine.calculateProfit).toHaveBeenCalledWith(INPUT);
    expect(store.saveScenario).toHaveBeenCalledWith({
      id: 'scenario-1',
      name: 'Base case',
      input: INPUT,
      result: RESULT,
    });
    expect(saved).toMatchObject({
      id: 'scenario-1',
      name: 'Base case',
      input: INPUT,
      result: RESULT,
    });
  });

  it('forwards the product linkage when a product is given', async () => {
    const store = stubStore();
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      createId: () => 'scenario-1',
    });

    await handlers['profit.saveScenario']({
      name: 'Base case',
      productId: 'product-1',
      input: INPUT,
    });

    expect(store.saveScenario).toHaveBeenCalledWith({
      id: 'scenario-1',
      productId: 'product-1',
      name: 'Base case',
      input: INPUT,
      result: RESULT,
    });
  });
});

describe('profit.listScenarios', () => {
  it('paginates the repository with default and explicit limits', async () => {
    const store = stubStore();
    const handlers = createProfitIpcHandlers({ profitEngine: stubEngine(), profits: store });

    await expect(handlers['profit.listScenarios']({})).resolves.toEqual([]);
    expect(store.listScenarios).toHaveBeenCalledWith(50, 0);

    await handlers['profit.listScenarios']({ limit: 10, offset: 5 });
    expect(store.listScenarios).toHaveBeenLastCalledWith(10, 5);

    await handlers['profit.listScenarios']({ productId: 'product-1' });
    expect(store.listScenarios).toHaveBeenLastCalledWith(50, 0, 'product-1');
  });
});

describe('profit.deleteScenario', () => {
  it('deletes by id and reports idempotent misses', async () => {
    const store = stubStore();
    const handlers = createProfitIpcHandlers({ profitEngine: stubEngine(), profits: store });

    await expect(handlers['profit.deleteScenario']({ id: 'scenario-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(store.deleteScenario).toHaveBeenCalledWith('scenario-1');

    store.deleteScenario = vi.fn(() => false);
    await expect(handlers['profit.deleteScenario']({ id: 'scenario-1' })).resolves.toEqual({
      deleted: false,
    });
  });
});

describe('profit.saveScenario scoring hook', () => {
  it('records profitability after saving a product scenario with quote evidence', async () => {
    const recordProfitability = vi.fn();
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: stubStore(),
      scoring: { recordProfitability },
      createId: () => 'scenario-1',
    });

    const input: ProfitCalculationInput = { ...INPUT, quoteEvidenceId: 'ev-quote' };
    const saved = await handlers['profit.saveScenario']({
      name: 'Base case',
      productId: 'product-1',
      input,
    });

    expect(recordProfitability).toHaveBeenCalledWith(
      'product-1',
      expect.objectContaining({
        id: 'scenario-1',
        productId: 'product-1',
        input: expect.objectContaining({ quoteEvidenceId: 'ev-quote' }),
      }),
    );
    expect(saved).toMatchObject({ id: 'scenario-1', productId: 'product-1' });
  });

  it('does not record profitability for a scenario without a product', async () => {
    const recordProfitability = vi.fn();
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: stubStore(),
      scoring: { recordProfitability },
      createId: () => 'scenario-1',
    });

    await handlers['profit.saveScenario']({ name: 'Global case', input: INPUT });
    expect(recordProfitability).not.toHaveBeenCalled();
  });

  it('keeps the saved scenario when the scoring hook fails', async () => {
    const recordProfitability = vi.fn(() => {
      throw new Error('scoring down');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: stubStore(),
      scoring: { recordProfitability },
      createId: () => 'scenario-1',
    });

    const saved = await handlers['profit.saveScenario']({
      name: 'Base case',
      productId: 'product-1',
      input: { ...INPUT, quoteEvidenceId: 'ev-quote' },
    });
    expect(saved).toMatchObject({ id: 'scenario-1', productId: 'product-1' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
