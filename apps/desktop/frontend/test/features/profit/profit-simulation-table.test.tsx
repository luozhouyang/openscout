import type {
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitSimulationResult,
} from '@openscout/contracts';
import { render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  ProfitSimulationTable,
  formatMoney,
  formatPercent,
} from '../../../src/features/profit/profit-simulation-table';

const BASE_INPUT: ProfitCalculationInput = {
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
    advertisingCost: 1.5,
    refundAllowance: 0,
    taxCost: 0,
    otherCosts: 0,
    currency: 'USD',
  },
  feeRule: {
    platformId: 'Etsy',
    marketId: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

const BASE_RESULT: ProfitCalculationResult = {
  revenue: 24.99,
  totalVariableCost: 9.5,
  grossProfit: 15.49,
  netProfit: 12.25,
  grossMargin: 0.62,
  netMargin: 0.49,
  breakEvenPrice: 13.5,
};

function row(label: string, input: ProfitCalculationInput): ProfitSimulationResult {
  return { label, input, result: BASE_RESULT };
}

function renderTable(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('ProfitSimulationTable', () => {
  it('renders only the rows returned by the simulation', () => {
    renderTable(
      <ProfitSimulationTable
        rows={[
          row('sellingPrice=29.99', { ...BASE_INPUT, sellingPrice: 29.99 }),
          row('purchaseCost=6', {
            ...BASE_INPUT,
            costs: { ...BASE_INPUT.costs, purchaseCost: 6 },
          }),
        ]}
      />,
    );

    const table = screen.getByRole('table', { name: 'Profit simulation results' });
    expect(within(table).getByText('sellingPrice=29.99')).toBeInTheDocument();
    expect(within(table).getByText('purchaseCost=6')).toBeInTheDocument();
    expect(within(table).getByText('USD 29.99')).toBeInTheDocument();
    expect(within(table).getByText('USD 6.00')).toBeInTheDocument();
    expect(within(table).getAllByText('USD 12.25')).toHaveLength(2);
    expect(within(table).getAllByText('49.0%')).toHaveLength(2);
  });

  it('shows an explicit empty state when no rows are returned', () => {
    renderTable(<ProfitSimulationTable rows={[]} />);

    expect(screen.getByText('No simulation rows returned')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows loading, not-run and error states honestly', () => {
    const { rerender } = renderTable(<ProfitSimulationTable isLoading />);
    expect(screen.getByText('Running simulation…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ProfitSimulationTable />
      </I18nProvider>,
    );
    expect(screen.getByText('No simulation yet')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ProfitSimulationTable rows={[]} error="Simulation request failed." />
      </I18nProvider>,
    );
    expect(screen.getByText('Simulation unavailable')).toBeInTheDocument();
    expect(screen.getByText('Simulation request failed.')).toBeInTheDocument();
  });

  it('renders Chinese copy by default', () => {
    render(<ProfitSimulationTable rows={[]} />);

    expect(screen.getByText('未返回模拟结果')).toBeInTheDocument();
  });

  it('formats money and percentages deterministically', () => {
    expect(formatMoney(12.5, 'EUR')).toBe('EUR 12.50');
    expect(formatMoney(-3, 'USD')).toBe('USD -3.00');
    expect(formatPercent(0.4)).toBe('40.0%');
    expect(formatPercent(-0.125)).toBe('-12.5%');
  });
});
