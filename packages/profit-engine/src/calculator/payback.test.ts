import { describe, expect, it } from 'vitest';

import { calculatePayback } from './payback.ts';

const base = {
  netProfitPerUnit: 5,
  purchaseCostPerUnit: 8,
  fixedCosts: 1000,
  minimumOrderQuantity: 100,
  expectedMonthlyUnits: 40,
  currency: 'USD',
};

describe('calculatePayback', () => {
  it('computes break-even units, upfront inventory and payback months', () => {
    const result = calculatePayback(base);
    expect(result.breakEvenUnits).toBe(200); // ceil(1000 / 5)
    expect(result.inventoryInvestment).toBe(800);
    expect(result.totalUpfrontCost).toBe(1800);
    expect(result.paybackMonths).toBeCloseTo(9); // 1800 / (40 * 5) = 9 months
    expect(result.method).toBe('unit_economics_payback_v1');
  });

  it('returns warnings and no payback when unit contribution is not positive', () => {
    const result = calculatePayback({ ...base, netProfitPerUnit: 0 });
    expect(result.breakEvenUnits).toBeUndefined();
    expect(result.paybackMonths).toBeUndefined();
    expect(result.warnings.join(' ')).toContain('net profit per unit');
  });

  it('flags reporting exchange rate as an explicit display-only assumption', () => {
    const result = calculatePayback({ ...base, reportingExchangeRate: 0.9 });
    expect(result.assumptions.join(' ')).toContain('reportingExchangeRate');
    expect(result.totalUpfrontCost).toBe(1800);
    expect(result.reportingTotalUpfrontCost).toBeCloseTo(1620);
  });

  it('warns but does not convert when reporting exchange rate is not positive', () => {
    const result = calculatePayback({ ...base, reportingExchangeRate: 0 });
    expect(result.reportingTotalUpfrontCost).toBeUndefined();
    expect(result.warnings.join(' ')).toContain('reportingExchangeRate');
  });
});
