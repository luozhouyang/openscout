export interface PaybackInput {
  netProfitPerUnit: number;
  purchaseCostPerUnit: number;
  fixedCosts: number;
  minimumOrderQuantity: number;
  expectedMonthlyUnits?: number | undefined;
  currency: string;
  reportingExchangeRate?: number | undefined;
}

export interface PaybackResult {
  breakEvenUnits?: number | undefined;
  inventoryInvestment: number;
  totalUpfrontCost: number;
  /** Display-only conversion of totalUpfrontCost when reportingExchangeRate is supplied. */
  reportingTotalUpfrontCost?: number | undefined;
  paybackMonths?: number | undefined;
  warnings: string[];
  assumptions: string[];
  method: 'unit_economics_payback_v1';
}

export function calculatePayback(input: PaybackInput): PaybackResult {
  const warnings: string[] = [];
  const assumptions: string[] = [];
  const { netProfitPerUnit, purchaseCostPerUnit, fixedCosts, minimumOrderQuantity } = input;

  if (!Number.isFinite(netProfitPerUnit)) {
    return {
      inventoryInvestment: 0,
      totalUpfrontCost: 0,
      warnings: ['net profit per unit is not finite'],
      assumptions,
      method: 'unit_economics_payback_v1',
    };
  }
  if (netProfitPerUnit <= 0) {
    warnings.push('net profit per unit must be positive to compute break-even units and payback');
  }
  if (!Number.isFinite(fixedCosts) || fixedCosts < 0)
    warnings.push('fixed costs must be a non-negative number');
  if (!Number.isInteger(minimumOrderQuantity) || minimumOrderQuantity <= 0) {
    warnings.push('minimum order quantity must be a positive integer');
  }
  const inventoryInvestment = Math.max(0, purchaseCostPerUnit) * Math.max(0, minimumOrderQuantity);
  const totalUpfrontCost = inventoryInvestment + Math.max(0, fixedCosts);
  const breakEvenUnits =
    netProfitPerUnit > 0 && fixedCosts > 0 ? Math.ceil(fixedCosts / netProfitPerUnit) : undefined;
  const monthly =
    input.expectedMonthlyUnits !== undefined &&
    Number.isFinite(input.expectedMonthlyUnits) &&
    input.expectedMonthlyUnits > 0
      ? input.expectedMonthlyUnits
      : undefined;
  if (monthly === undefined)
    warnings.push('expected monthly units is required to estimate payback months');
  const paybackMonths =
    netProfitPerUnit > 0 && monthly !== undefined
      ? totalUpfrontCost / (netProfitPerUnit * monthly)
      : undefined;

  let reportingTotalUpfrontCost: number | undefined;
  if (input.reportingExchangeRate !== undefined) {
    if (!Number.isFinite(input.reportingExchangeRate) || input.reportingExchangeRate <= 0) {
      warnings.push(
        'reportingExchangeRate must be a positive finite number; no display conversion was applied',
      );
    } else {
      reportingTotalUpfrontCost = totalUpfrontCost * input.reportingExchangeRate;
      assumptions.push(
        `reportingExchangeRate=${input.reportingExchangeRate} is an explicit display assumption only; costs remain in ${input.currency} and are not converted implicitly`,
      );
    }
  }
  assumptions.push(
    'unit payback ignores taxes beyond entered costs, demand uncertainty and time value of money',
  );
  return {
    ...(breakEvenUnits === undefined ? {} : { breakEvenUnits }),
    inventoryInvestment,
    totalUpfrontCost,
    ...(reportingTotalUpfrontCost === undefined ? {} : { reportingTotalUpfrontCost }),
    ...(paybackMonths === undefined ? {} : { paybackMonths }),
    warnings,
    assumptions,
    method: 'unit_economics_payback_v1',
  };
}
