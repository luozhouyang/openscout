package profit

import (
	"github.com/shopspring/decimal"
)

var (
	zero    = decimal.Zero
	hundred = decimal.NewFromInt(100)
	one     = decimal.NewFromInt(1)
)

// perUnitMoney coerces a possibly missing/invalid amount to a nonnegative
// number, matching TS perUnitMoney. Missing or <= 0 becomes 0.
func perUnitMoney(value decimal.Decimal) decimal.Decimal {
	if value.IsNegative() {
		return zero
	}
	return value
}

// normalizeQuantity uses deterministic integer quantity; invalid values fall
// back to 1.
func normalizeQuantity(quantity int) int {
	if quantity < 1 {
		return 1
	}
	return quantity
}

func sumPerUnitNonFeeCost(costs ProductCostProfile) decimal.Decimal {
	return perUnitMoney(costs.PurchaseCost).
		Add(perUnitMoney(costs.ProductionCost)).
		Add(perUnitMoney(costs.PackagingCost)).
		Add(perUnitMoney(costs.InboundShipping)).
		Add(perUnitMoney(costs.OutboundShipping)).
		Add(perUnitMoney(costs.AdvertisingCost)).
		Add(perUnitMoney(costs.RefundAllowance)).
		Add(perUnitMoney(costs.TaxCost)).
		Add(perUnitMoney(costs.OtherCosts))
}

func sumPerUnitGrossCost(costs ProductCostProfile) decimal.Decimal {
	return perUnitMoney(costs.PurchaseCost).
		Add(perUnitMoney(costs.ProductionCost)).
		Add(perUnitMoney(costs.PackagingCost)).
		Add(perUnitMoney(costs.InboundShipping))
}

// toMinorUnits converts major units to integer minor units (cents) with
// symmetric half-away-from-zero rounding, matching TS toMinorUnits.
func toMinorUnits(amount decimal.Decimal) decimal.Decimal {
	if amount.IsZero() {
		return zero
	}
	return amount.Mul(hundred).Round(0)
}

func fromMinorUnits(minor decimal.Decimal) decimal.Decimal {
	return minor.Div(hundred)
}

func toMajor(minor decimal.Decimal) decimal.Decimal {
	amount := fromMinorUnits(minor)
	if amount.IsZero() {
		return zero
	}
	return amount
}

func roundCurrency(amount decimal.Decimal) decimal.Decimal {
	return fromMinorUnits(toMinorUnits(amount))
}

func finiteRatePtr(value *decimal.Decimal) decimal.Decimal {
	if value == nil || value.IsNegative() || value.IsZero() {
		return zero
	}
	return *value
}

func finiteMoneyPtr(value *decimal.Decimal) decimal.Decimal {
	if value == nil || value.IsNegative() || value.IsZero() {
		return zero
	}
	return *value
}

func finiteRate(value decimal.Decimal) decimal.Decimal {
	if value.IsNegative() || value.IsZero() {
		return zero
	}
	return value
}

func clamp01(value decimal.Decimal) decimal.Decimal {
	if value.LessThan(zero) {
		return zero
	}
	if value.GreaterThan(one) {
		return one
	}
	return value
}

func effectiveExchangeRate(value decimal.Decimal) decimal.Decimal {
	if value.IsNegative() || value.IsZero() {
		return one
	}
	return value
}

func formatDecimalNumber(d decimal.Decimal) string {
	// decimal.String already strips insignificant trailing zeros.
	return d.String()
}
