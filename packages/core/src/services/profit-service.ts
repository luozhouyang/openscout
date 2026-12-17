import type {
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitPaybackInput,
  ProfitPaybackResult,
  ProfitSaveScenarioInput,
  ProfitScenario,
  ProfitSimulationInput,
  ProfitSimulationResult,
} from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

export const PROFIT_IPC_CHANNELS = [
  'profit.calculate',
  'profit.calculatePayback',
  'profit.simulate',
  'profit.saveScenario',
  'profit.listScenarios',
  'profit.deleteScenario',
] as const;

export type ProfitIpcChannel = (typeof PROFIT_IPC_CHANNELS)[number];

export interface ProfitServiceHandlers {
  calculate: (input: ProfitCalculationInput) => Promise<ProfitCalculationResult>;
  calculatePayback: (input: ProfitPaybackInput) => Promise<ProfitPaybackResult>;
  simulate: (input: ProfitSimulationInput) => Promise<ProfitSimulationResult[]>;
  saveScenario: (input: ProfitSaveScenarioInput) => Promise<ProfitScenario>;
  listScenarios: (input: {
    productId?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }) => Promise<ProfitScenario[]>;
  deleteScenario: (input: { id: string }) => Promise<{ deleted: boolean }>;
}

/** Engine result plus optional diagnostics that never cross the IPC boundary. */
export interface ProfitResultLike {
  revenue: number;
  totalVariableCost: number;
  grossProfit: number;
  netProfit: number;
  grossMargin: number;
  netMargin: number;
  breakEvenPrice: number;
  breakEvenQuantity?: number | undefined;
}

export interface ProfitScenarioLike {
  label: string;
  input: ProfitCalculationInput;
  result: ProfitResultLike;
}

export interface ProfitSimulationLike {
  scenarios: readonly ProfitScenarioLike[];
}

/**
 * Simulation request shaped like the core simulator's optional parameters.
 *
 * Contract input allows `undefined` on optional arrays; this request omits
 * absent keys entirely so it stays assignable to the core port under
 * `exactOptionalPropertyTypes`.
 */
export interface ProfitSimulationRequest {
  base: ProfitCalculationInput;
  sellingPrices?: readonly number[] | undefined;
  purchaseCosts?: readonly number[] | undefined;
  advertisingCosts?: readonly number[] | undefined;
  refundRates?: readonly number[] | undefined;
  exchangeRates?: readonly number[] | undefined;
}

export interface PaybackInputLike {
  netProfitPerUnit: number;
  purchaseCostPerUnit: number;
  fixedCosts: number;
  minimumOrderQuantity: number;
  expectedMonthlyUnits?: number | undefined;
  currency: string;
  reportingExchangeRate?: number | undefined;
}

export interface PaybackResultLike {
  breakEvenUnits?: number | undefined;
  inventoryInvestment: number;
  totalUpfrontCost: number;
  reportingTotalUpfrontCost?: number | undefined;
  paybackMonths?: number | undefined;
  warnings: string[];
  assumptions: string[];
  method: 'unit_economics_payback_v1';
}

/** The narrow profit-engine surface these handlers need. */
export interface ProfitEnginePort {
  calculateProfit(this: void, input: ProfitCalculationInput): ProfitResultLike;
  calculatePayback(this: void, input: PaybackInputLike): PaybackResultLike;
  simulateProfit(this: void, input: ProfitSimulationRequest): ProfitSimulationLike;
}

export interface SaveProfitScenarioInput {
  id: string;
  productId?: string | undefined;
  name: string;
  input: ProfitCalculationInput;
  result: ProfitCalculationResult;
  createdAt?: string | undefined;
}

/** The narrow repository surface the `profit.*` handlers need. */
export interface ProfitScenarioStore {
  saveScenario: (input: SaveProfitScenarioInput) => ProfitScenario;
  findScenario: (id: string) => ProfitScenario | undefined;
  listScenarios: (limit?: number, offset?: number, productId?: string) => ProfitScenario[];
  deleteScenario: (id: string) => boolean;
}

export interface ProfitScoringSource {
  recordProfitability: (productId: string, scenario: ProfitScenario) => unknown;
  replaceProductDimension: (
    productId: string,
    dimension: 'profitability',
    assessment: undefined,
  ) => unknown;
}

export interface ProfitDependencies {
  profitEngine: ProfitEnginePort;
  profits: ProfitScenarioStore;
  /** Writes the profitability dimension assessment after a product scenario saves. */
  scoring?: ProfitScoringSource | undefined;
  /** Deterministic id source for tests; defaults to the shared id generator. */
  createId?: (() => string) | undefined;
}

/** Only contract fields cross the boundary; diagnostics stay in the core. */
export function toProfitResult(result: ProfitResultLike): ProfitCalculationResult {
  return {
    revenue: result.revenue,
    totalVariableCost: result.totalVariableCost,
    grossProfit: result.grossProfit,
    netProfit: result.netProfit,
    grossMargin: result.grossMargin,
    netMargin: result.netMargin,
    breakEvenPrice: result.breakEvenPrice,
    ...(result.breakEvenQuantity === undefined
      ? {}
      : { breakEvenQuantity: result.breakEvenQuantity }),
  };
}

function isNamedError(error: unknown, name: string): error is Error {
  return error instanceof Error && error.name === name;
}

/** Drops absent optional keys so the request matches the core simulator port. */
export function toSimulationRequest(input: ProfitSimulationInput): ProfitSimulationRequest {
  return {
    base: input.base,
    ...(input.sellingPrices === undefined ? {} : { sellingPrices: input.sellingPrices }),
    ...(input.purchaseCosts === undefined ? {} : { purchaseCosts: input.purchaseCosts }),
    ...(input.advertisingCosts === undefined ? {} : { advertisingCosts: input.advertisingCosts }),
    ...(input.refundRates === undefined ? {} : { refundRates: input.refundRates }),
    ...(input.exchangeRates === undefined ? {} : { exchangeRates: input.exchangeRates }),
  };
}

/**
 * Domain guards are user-correctable input problems, not process faults:
 * placeholder fee rules and Temu market scenarios require configuration.
 */
function runEngine<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (
      isNamedError(error, 'FeeRuleRequiresConfigurationError') ||
      isNamedError(error, 'TemuProfileRequiredError')
    ) {
      throw new AppError('INVALID_INPUT', error.message, {
        cause: error,
        context: { reason: error.name },
      });
    }
    // A market without a built-in fee rule (e.g. SG for Etsy/Temu) needs a
    // configured rule. Surface it as correctable input instead of an
    // unhandled engine fault; no rate is invented here.
    if (isNamedError(error, 'FeeRuleNotFoundError')) {
      throw new AppError('INVALID_INPUT', `FEE_RULE_REQUIRES_CONFIGURATION: ${error.message}`, {
        cause: error,
        context: { reason: error.name },
      });
    }
    throw error;
  }
}

const PRODUCT_SCENARIO_PAGE_SIZE = 100;

function listProductScenarios(profits: ProfitScenarioStore, productId: string): ProfitScenario[] {
  const scenarios: ProfitScenario[] = [];
  for (let offset = 0; ; offset += PRODUCT_SCENARIO_PAGE_SIZE) {
    const page = profits.listScenarios(PRODUCT_SCENARIO_PAGE_SIZE, offset, productId);
    scenarios.push(...page);
    if (page.length < PRODUCT_SCENARIO_PAGE_SIZE) {
      return scenarios;
    }
  }
}

/**
 * Picks the newest remaining product scenario whose margin is backed by a
 * non-blank quote evidence id. Scenarios without usable evidence are ignored
 * rather than allowed to keep an older assessment alive.
 */
function latestQuoteBackedScenario(
  productId: string,
  scenarios: readonly ProfitScenario[],
): ProfitScenario | undefined {
  return scenarios
    .filter((scenario) => {
      if (scenario.productId !== productId) return false;
      const evidenceId = scenario.input.quoteEvidenceId?.trim();
      return (
        evidenceId !== undefined &&
        evidenceId.length > 0 &&
        Number.isFinite(scenario.result.netMargin)
      );
    })
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id),
    )[0];
}

function buildProfitService(dependencies: ProfitDependencies): ProfitServiceHandlers {
  const createId = dependencies.createId ?? newId;

  const reconcileProfitability = (productId: string): void => {
    const scoring = dependencies.scoring;
    if (scoring === undefined) return;
    try {
      const scenarios = listProductScenarios(dependencies.profits, productId);
      const latest = latestQuoteBackedScenario(productId, scenarios);
      if (latest === undefined) {
        scoring.replaceProductDimension(productId, 'profitability', undefined);
      } else {
        scoring.recordProfitability(productId, latest);
      }
    } catch (error) {
      // Scoring is derivative and must never roll back or block scenario writes.
      console.warn('[profit] failed to sync profitability assessment', error);
    }
  };

  return {
    calculate: async (input) => {
      const result = runEngine(() => dependencies.profitEngine.calculateProfit(input));
      return toProfitResult(result);
    },
    calculatePayback: async (input) => dependencies.profitEngine.calculatePayback(input),
    simulate: async (input) => {
      const simulation = runEngine(() =>
        dependencies.profitEngine.simulateProfit(toSimulationRequest(input)),
      );
      // The engine always includes the base scenario first; every returned
      // scenario is a real calculation, so the array is returned unfiltered.
      return simulation.scenarios.map((scenario) => ({
        label: scenario.label,
        input: scenario.input,
        result: toProfitResult(scenario.result),
      }));
    },
    saveScenario: async (input) => {
      const result = runEngine(() => dependencies.profitEngine.calculateProfit(input.input));
      // `pricingStrategy` is not part of the persisted scenario contract and is
      // intentionally not stored or echoed back.
      const saved = dependencies.profits.saveScenario({
        id: createId(),
        ...(input.productId === undefined ? {} : { productId: input.productId }),
        name: input.name,
        input: input.input,
        result: toProfitResult(result),
      });
      if (saved.productId !== undefined) {
        reconcileProfitability(saved.productId);
      }
      return saved;
    },
    listScenarios: async (input) => {
      const limit = input.limit ?? 50;
      const offset = input.offset ?? 0;
      if (input.productId === undefined) {
        return dependencies.profits.listScenarios(limit, offset);
      }
      return dependencies.profits.listScenarios(limit, offset, input.productId);
    },
    deleteScenario: async (input) => {
      const existing = dependencies.profits.findScenario(input.id);
      const deleted = dependencies.profits.deleteScenario(input.id);
      if (deleted && existing?.productId !== undefined) {
        reconcileProfitability(existing.productId);
      }
      return { deleted };
    },
  };
}

export class ProfitService {
  readonly calculate: ProfitServiceHandlers['calculate'];
  readonly calculatePayback: ProfitServiceHandlers['calculatePayback'];
  readonly simulate: ProfitServiceHandlers['simulate'];
  readonly saveScenario: ProfitServiceHandlers['saveScenario'];
  readonly listScenarios: ProfitServiceHandlers['listScenarios'];
  readonly deleteScenario: ProfitServiceHandlers['deleteScenario'];
  constructor(dependencies: ProfitDependencies) {
    const impl = buildProfitService(dependencies);
    this.calculate = impl.calculate;
    this.calculatePayback = impl.calculatePayback;
    this.simulate = impl.simulate;
    this.saveScenario = impl.saveScenario;
    this.listScenarios = impl.listScenarios;
    this.deleteScenario = impl.deleteScenario;
  }
}
