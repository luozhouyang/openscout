package profit

import (
	"fmt"

	"github.com/shopspring/decimal"
)

const PaybackMethod = "unit_economics_payback_v1"

// CalculatePayback mirrors calculatePayback from packages/profit-engine.
func CalculatePayback(input ProfitPaybackInput) ProfitPaybackResult {
	warnings := make([]string, 0)
	assumptions := make([]string, 0)

	netProfitPerUnit := input.NetProfitPerUnit
	fixedCosts := input.FixedCosts

	if netProfitPerUnit.LessThanOrEqual(zero) {
		warnings = append(warnings, "net profit per unit must be positive to compute break-even units and payback")
	}
	if fixedCosts.IsNegative() {
		warnings = append(warnings, "fixed costs must be a non-negative number")
	}
	if input.MinimumOrderQuantity <= 0 {
		warnings = append(warnings, "minimum order quantity must be a positive integer")
	}

	maxZero := func(d decimal.Decimal) decimal.Decimal {
		if d.IsNegative() {
			return zero
		}
		return d
	}

	inventoryInvestment := zero
	if input.MinimumOrderQuantity > 0 {
		inventoryInvestment = maxZero(input.PurchaseCostPerUnit).
			Mul(decimal.NewFromInt(int64(input.MinimumOrderQuantity)))
	}
	totalUpfrontCost := inventoryInvestment.Add(maxZero(fixedCosts))

	var breakEvenUnits *decimal.Decimal
	if netProfitPerUnit.IsPositive() && fixedCosts.IsPositive() {
		v := fixedCosts.Div(netProfitPerUnit).Ceil()
		breakEvenUnits = &v
	}

	var monthly *decimal.Decimal
	if input.ExpectedMonthlyUnits != nil && input.ExpectedMonthlyUnits.IsPositive() {
		v := *input.ExpectedMonthlyUnits
		monthly = &v
	}
	if monthly == nil {
		warnings = append(warnings, "expected monthly units is required to estimate payback months")
	}

	var paybackMonths *decimal.Decimal
	if netProfitPerUnit.IsPositive() && monthly != nil {
		denom := netProfitPerUnit.Mul(*monthly)
		if denom.IsPositive() {
			v := totalUpfrontCost.Div(denom)
			paybackMonths = &v
		}
	}

	var reportingTotalUpfrontCost *decimal.Decimal
	if input.ReportingExchangeRate != nil {
		rate := *input.ReportingExchangeRate
		if rate.LessThanOrEqual(zero) {
			warnings = append(warnings, "reportingExchangeRate must be a positive finite number; no display conversion was applied")
		} else {
			v := totalUpfrontCost.Mul(rate)
			reportingTotalUpfrontCost = &v
			assumptions = append(assumptions, fmt.Sprintf(
				"reportingExchangeRate=%s is an explicit display assumption only; costs remain in %s and are not converted implicitly",
				formatDecimalNumber(rate), input.Currency,
			))
		}
	}
	assumptions = append(assumptions, "unit payback ignores taxes beyond entered costs, demand uncertainty and time value of money")

	return ProfitPaybackResult{
		BreakEvenUnits:            breakEvenUnits,
		InventoryInvestment:       inventoryInvestment,
		TotalUpfrontCost:          totalUpfrontCost,
		ReportingTotalUpfrontCost: reportingTotalUpfrontCost,
		PaybackMonths:             paybackMonths,
		Warnings:                  warnings,
		Assumptions:               assumptions,
		Method:                    PaybackMethod,
	}
}
