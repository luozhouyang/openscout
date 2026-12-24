package profit

import (
	"fmt"

	"github.com/shopspring/decimal"
)

const WarningFeeRuleRequiresConfiguration = "fee-rule-requires-configuration"

// CalculateProfit performs deterministic single-item profit calculation using
// decimal arithmetic in minor units, matching packages/profit-engine.
//
// Precedence:
//   - non-zero costs.platformFees replaces transaction/referral/listing fees;
//   - non-zero costs.paymentFees replaces payment rate and fixed payment fee;
//   - otherwise the fee rule applies.
func CalculateProfit(input ProfitCalculationInput, opts ...CalculateProfitOptions) (ProfitCalculationResultWithDiagnostics, error) {
	var options CalculateProfitOptions
	if len(opts) > 0 {
		options = opts[0]
	}

	requiresConfiguration := feeRuleRequiresConfiguration(input.FeeRule)
	if requiresConfiguration && !options.AllowPlaceholderFeeRules {
		return ProfitCalculationResultWithDiagnostics{}, &FeeRuleRequiresConfigurationError{
			Platform: input.FeeRule.PlatformID,
			Market:   input.FeeRule.MarketID,
		}
	}

	quantity := decimal.NewFromInt(int64(normalizeQuantity(input.Quantity)))
	sellingPrice := perUnitMoney(input.SellingPrice)
	costs := input.Costs
	feeRule := input.FeeRule
	model := resolveEffectiveFeeModel(costs, feeRule)

	revenueMinor := toMinorUnits(sellingPrice.Mul(quantity))
	nonFeeCostMinor := toMinorUnits(sumPerUnitNonFeeCost(costs)).Mul(quantity)

	var platformFeeMinor decimal.Decimal
	if model.UsesRulePlatformFees {
		percentage := model.TransactionFeeRate.Add(model.ReferralFeeRate)
		platformFeeMinor = toMinorUnits(sellingPrice.Mul(quantity).Mul(percentage)).
			Add(toMinorUnits(model.ListingFee))
	} else {
		platformFeeMinor = toMinorUnits(*model.PlatformFeeOverridePerUnit).Mul(quantity)
	}

	var paymentFeeMinor decimal.Decimal
	if model.UsesRulePaymentFees {
		paymentFeeMinor = toMinorUnits(sellingPrice.Mul(quantity).Mul(model.PaymentFeeRate)).
			Add(toMinorUnits(model.FixedPaymentFee).Mul(quantity))
	} else {
		paymentFeeMinor = toMinorUnits(*model.PaymentFeeOverridePerUnit).Mul(quantity)
	}

	totalVariableCostMinor := nonFeeCostMinor.Add(platformFeeMinor).Add(paymentFeeMinor)
	netProfitMinor := revenueMinor.Sub(totalVariableCostMinor)

	grossCostMinor := toMinorUnits(sumPerUnitGrossCost(costs)).Mul(quantity)
	grossProfitMinor := revenueMinor.Sub(grossCostMinor)

	revenue := toMajor(revenueMinor)
	netProfit := toMajor(netProfitMinor)
	grossProfit := toMajor(grossProfitMinor)

	grossMargin := zero
	netMargin := zero
	if revenue.IsPositive() {
		grossMargin = grossProfit.DivRound(revenue, 16)
		netMargin = netProfit.DivRound(revenue, 16)
	}

	breakEven := CalculateBreakEvenPrice(BreakEvenInput{
		Costs:    costs,
		FeeRule:  feeRule,
		Quantity: input.Quantity,
	})

	warnings := make([]ProfitCalculationWarning, 0)
	if requiresConfiguration {
		warnings = append(warnings, ProfitCalculationWarning{
			Code:     WarningFeeRuleRequiresConfiguration,
			Message:  fmt.Sprintf("Fee rule for platform %q, market %q requires configuration; results are based on placeholder rates.", feeRule.PlatformID, feeRule.MarketID),
			Platform: feeRule.PlatformID,
			Market:   feeRule.MarketID,
		})
	}

	return ProfitCalculationResultWithDiagnostics{
		ProfitCalculationResult: ProfitCalculationResult{
			Revenue:           revenue,
			TotalVariableCost: toMajor(totalVariableCostMinor),
			GrossProfit:       grossProfit,
			NetProfit:         netProfit,
			GrossMargin:       grossMargin,
			NetMargin:         netMargin,
			BreakEvenPrice:    breakEven,
		},
		RequiresConfiguration: requiresConfiguration,
		Warnings:              warnings,
	}, nil
}

type BreakEvenInput struct {
	Costs    ProductCostProfile
	FeeRule  PlatformFeeRule
	Quantity int
}

// CalculateBreakEvenPrice returns the price at which net profit is zero:
//
//	(perUnitNonFeeCost + fixedPaymentFee + listingFee/quantity) / (1 - percentageFeeRate)
//
// Explicit per-unit fees replace the corresponding rule component. If the
// denominator is <= 0, no finite break-even price exists and 0 is returned.
func CalculateBreakEvenPrice(input BreakEvenInput) decimal.Decimal {
	quantity := decimal.NewFromInt(int64(normalizeQuantity(input.Quantity)))
	model := resolveEffectiveFeeModel(input.Costs, input.FeeRule)
	numerator := sumPerUnitNonFeeCost(input.Costs)

	if model.UsesRulePlatformFees {
		numerator = numerator.Add(model.ListingFee.Div(quantity))
	} else {
		numerator = numerator.Add(*model.PlatformFeeOverridePerUnit)
	}

	if model.UsesRulePaymentFees {
		numerator = numerator.Add(model.FixedPaymentFee)
	} else {
		numerator = numerator.Add(*model.PaymentFeeOverridePerUnit)
	}

	denominator := one.Sub(model.PercentageFeeRate)
	if denominator.LessThanOrEqual(zero) {
		return zero
	}

	result := roundCurrency(numerator.Div(denominator))
	if result.IsNegative() {
		return zero
	}
	return result
}
