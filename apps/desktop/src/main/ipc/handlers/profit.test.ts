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
    findScenario: vi.fn(() => undefined),
    listScenarios: vi.fn(() => []),
    deleteScenario: vi.fn(() => true),
  };
}

function profitScenario(overrides: Partial<ProfitScenario> = {}): ProfitScenario {
  const { input: overrideInput, ...rest } = overrides;
  return {
    id: 'scenario-1',
    productId: 'product-1',
    name: 'Base case',
    input: { ...INPUT, ...overrideInput },
    result: RESULT,
    createdAt: '2026-12-07T00:00:00.000Z',
    ...rest,
  };
}

function statefulStore(initial: ProfitScenario[] = []): ProfitScenarioStore {
  const scenarios = [...initial];
  const store: ProfitScenarioStore = {
    saveScenario: vi.fn((input) => {
      const saved: ProfitScenario = {
        id: input.id,
        ...(input.productId === undefined ? {} : { productId: input.productId }),
        name: input.name,
        input: input.input,
        result: input.result,
        createdAt: input.createdAt ?? '2026-12-08T00:00:00.000Z',
      };
      const index = scenarios.findIndex((scenario) => scenario.id === saved.id);
      if (index === -1) {
        scenarios.push(saved);
      } else {
        scenarios[index] = saved;
      }
      return saved;
    }),
    findScenario: vi.fn((id) => scenarios.find((scenario) => scenario.id === id)),
    listScenarios: vi.fn((limit = 50, offset = 0, productId) =>
      scenarios
        .filter((scenario) => productId === undefined || scenario.productId === productId)
        .sort(
          (left, right) =>
            right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id),
        )
        .slice(offset, offset + limit),
    ),
    deleteScenario: vi.fn((id) => {
      const index = scenarios.findIndex((scenario) => scenario.id === id);
      if (index === -1) return false;
      scenarios.splice(index, 1);
      return true;
    }),
  };
  return store;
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
      paybackMonths: 9,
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

function scoringStub() {
  return {
    recordProfitability: vi.fn(),
    replaceProductDimension: vi.fn(),
  };
}

describe('profit.saveScenario scoring hook', () => {
  it('records profitability after saving a product scenario with quote evidence', async () => {
    const scoring = scoringStub();
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: statefulStore(),
      scoring,
      createId: () => 'scenario-1',
    });

    const input: ProfitCalculationInput = { ...INPUT, quoteEvidenceId: 'ev-quote' };
    const saved = await handlers['profit.saveScenario']({
      name: 'Base case',
      productId: 'product-1',
      input,
    });

    expect(scoring.recordProfitability).toHaveBeenCalledWith(
      'product-1',
      expect.objectContaining({
        id: 'scenario-1',
        productId: 'product-1',
        input: expect.objectContaining({ quoteEvidenceId: 'ev-quote' }),
      }),
    );
    expect(scoring.replaceProductDimension).not.toHaveBeenCalled();
    expect(saved).toMatchObject({ id: 'scenario-1', productId: 'product-1' });
  });

  it('does not record profitability for a scenario without a product', async () => {
    const scoring = scoringStub();
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: statefulStore(),
      scoring,
      createId: () => 'scenario-1',
    });

    await handlers['profit.saveScenario']({ name: 'Global case', input: INPUT });
    expect(scoring.recordProfitability).not.toHaveBeenCalled();
    expect(scoring.replaceProductDimension).not.toHaveBeenCalled();
  });

  it('keeps the saved scenario when the scoring hook fails', async () => {
    const scoring = scoringStub();
    scoring.recordProfitability.mockImplementation(() => {
      throw new Error('scoring down');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: statefulStore(),
      scoring,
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

  it('clears profitability when saving replaces the only quote-backed scenario without quote evidence', async () => {
    const scoring = scoringStub();
    const store = statefulStore([
      profitScenario({ input: { ...INPUT, quoteEvidenceId: 'ev-quote' } }),
    ]);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      scoring,
      createId: () => 'scenario-1',
    });

    await handlers['profit.saveScenario']({
      name: 'Replacement without quote',
      productId: 'product-1',
      input: INPUT,
    });

    expect(scoring.recordProfitability).not.toHaveBeenCalled();
    expect(scoring.replaceProductDimension).toHaveBeenCalledWith(
      'product-1',
      'profitability',
      undefined,
    );
  });

  it('keeps the remaining quote-backed assessment when saving a newer scenario without quote evidence', async () => {
    const scoring = scoringStub();
    const olderQuote = profitScenario({
      id: 'scenario-old',
      name: 'Older quote scenario',
      input: { ...INPUT, quoteEvidenceId: 'ev-quote-old' },
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    const store = statefulStore([olderQuote]);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      scoring,
      createId: () => 'scenario-new',
    });

    await handlers['profit.saveScenario']({
      name: 'Newer no-quote scenario',
      productId: 'product-1',
      input: INPUT,
    });

    expect(scoring.replaceProductDimension).not.toHaveBeenCalled();
    expect(scoring.recordProfitability).toHaveBeenCalledWith('product-1', olderQuote);
  });
});

describe('profit.deleteScenario scoring sync', () => {
  it('clears profitability and updates scoring after deleting the last quote-backed product scenario', async () => {
    const scoring = scoringStub();
    const quoteScenario = profitScenario({
      input: { ...INPUT, quoteEvidenceId: 'ev-quote' },
    });
    const store = statefulStore([quoteScenario]);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      scoring,
    });

    await expect(handlers['profit.deleteScenario']({ id: 'scenario-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(store.findScenario).toHaveBeenCalledWith('scenario-1');
    expect(scoring.recordProfitability).not.toHaveBeenCalled();
    expect(scoring.replaceProductDimension).toHaveBeenCalledWith(
      'product-1',
      'profitability',
      undefined,
    );
  });

  it('updates profitability to the remaining quote-backed scenario after deleting a newer one', async () => {
    const scoring = scoringStub();
    const olderQuote = profitScenario({
      id: 'scenario-old',
      input: { ...INPUT, quoteEvidenceId: 'ev-quote-old' },
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    const newerQuote = profitScenario({
      id: 'scenario-new',
      input: { ...INPUT, quoteEvidenceId: 'ev-quote-new' },
      createdAt: '2026-12-08T00:00:00.000Z',
    });
    const store = statefulStore([olderQuote, newerQuote]);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      scoring,
    });

    await expect(handlers['profit.deleteScenario']({ id: 'scenario-new' })).resolves.toEqual({
      deleted: true,
    });
    expect(scoring.replaceProductDimension).not.toHaveBeenCalled();
    expect(scoring.recordProfitability).toHaveBeenCalledWith('product-1', olderQuote);
  });

  it('keeps deletion successful when profitability scoring fails', async () => {
    const scoring = scoringStub();
    scoring.replaceProductDimension.mockImplementation(() => {
      throw new Error('scoring down');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = statefulStore([
      profitScenario({ input: { ...INPUT, quoteEvidenceId: 'ev-quote' } }),
    ]);
    const handlers = createProfitIpcHandlers({
      profitEngine: stubEngine(),
      profits: store,
      scoring,
    });

    await expect(handlers['profit.deleteScenario']({ id: 'scenario-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
