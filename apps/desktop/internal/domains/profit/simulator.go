package profit

import (
	"fmt"
	"strings"

	"github.com/shopspring/decimal"
)

// TemuProfileRequiredError is returned when a Temu market/platform scenario
// requires an explicit cooperation profile.
type TemuProfileRequiredError struct {
	Market string
}

func (e *TemuProfileRequiredError) Error() string {
	return fmt.Sprintf(
		"simulateProfit: resolving a Temu market/platform scenario requires an explicit `temuProfile`, "+
			"because the base fee rule does not declare one. Requested market: %q.",
		e.Market,
	)
}

type SimulationDimension string

const (
	DimensionSellingPrice SimulationDimension = "sellingPrice"
	DimensionPurchaseCost SimulationDimension = "purchaseCost"
	DimensionAdvertising  SimulationDimension = "advertisingCost"
	DimensionRefundRate   SimulationDimension = "refundRate"
	DimensionExchangeRate SimulationDimension = "exchangeRate"
	DimensionMarket       SimulationDimension = "market"
	DimensionPlatform     SimulationDimension = "platform"
)

type SimulationInput struct {
	Base             ProfitCalculationInput
	SellingPrices    []decimal.Decimal
	PurchaseCosts    []decimal.Decimal
	AdvertisingCosts []decimal.Decimal
	RefundRates      []decimal.Decimal
	ExchangeRates    []decimal.Decimal
	Markets          []string
	Platforms        []string
	At               string
	TemuProfile      string
	FeeRules         []PlatformFeeRule
}

type SimulationScenario struct {
	Label  string
	Input  ProfitCalculationInput
	Result ProfitCalculationResultWithDiagnostics
}

type SensitivityRow struct {
	Dimension             SimulationDimension
	Value                 any
	NetProfit             decimal.Decimal
	NetMargin             decimal.Decimal
	RequiresConfiguration bool
}

type ProfitSimulationResult struct {
	Base                  SimulationScenario
	Scenarios             []SimulationScenario
	Sensitivity           []SensitivityRow
	RequiresConfiguration bool
}

func createScenario(label string, input ProfitCalculationInput) SimulationScenario {
	result, _ := CalculateProfit(input, CalculateProfitOptions{AllowPlaceholderFeeRules: true})
	return SimulationScenario{Label: label, Input: input, Result: result}
}

func isTemuPlatform(platform string) bool {
	return strings.ToLower(strings.TrimSpace(platform)) == "temu"
}

func baseTemuProfile(rule PlatformFeeRule) string {
	if !isTemuPlatform(rule.PlatformID) {
		return ""
	}
	switch TemuFeeProfile(rule.Profile) {
	case TemuProfileFullyManaged, TemuProfileSemiManaged, TemuProfileLocalSeller:
		return rule.Profile
	default:
		return ""
	}
}

// SimulateProfit generates one-dimensional what-if scenarios. Every scenario
// is calculated by CalculateProfit; the simulator never re-implements the
// profit formula.
func SimulateProfit(input SimulationInput) (ProfitSimulationResult, error) {
	baseScenario := createScenario("base", input.Base)
	scenarios := []SimulationScenario{baseScenario}
	sensitivity := make([]SensitivityRow, 0)

	at := input.At
	if at == "" {
		at = input.Base.FeeRule.EffectiveFrom
	}

	resolutionPlatforms := make(map[string]struct{})
	if len(input.Markets) > 0 {
		resolutionPlatforms[normalizePlatform(input.Base.FeeRule.PlatformID)] = struct{}{}
	}
	for _, platform := range input.Platforms {
		resolutionPlatforms[normalizePlatform(platform)] = struct{}{}
	}

	profile := input.TemuProfile
	if profile == "" {
		profile = baseTemuProfile(input.Base.FeeRule)
	}
	if _, needsTemu := resolutionPlatforms["temu"]; needsTemu && profile == "" {
		return ProfitSimulationResult{}, &TemuProfileRequiredError{Market: input.Base.FeeRule.MarketID}
	}

	resolverOptions := ResolveFeeRuleOptions{
		Profile: profile,
		Rules:   input.FeeRules,
	}

	record := func(dimension SimulationDimension, value any, label string, next ProfitCalculationInput) {
		scenario := createScenario(label, next)
		scenarios = append(scenarios, scenario)
		sensitivity = append(sensitivity, SensitivityRow{
			Dimension:             dimension,
			Value:                 value,
			NetProfit:             scenario.Result.NetProfit,
			NetMargin:             scenario.Result.NetMargin,
			RequiresConfiguration: scenario.Result.RequiresConfiguration,
		})
	}

	for _, price := range input.SellingPrices {
		next := input.Base
		next.SellingPrice = perUnitMoney(price)
		record(DimensionSellingPrice, price, fmt.Sprintf("sellingPrice=%s", formatDecimalNumber(price)), next)
	}

	for _, purchaseCost := range input.PurchaseCosts {
		next := input.Base
		next.Costs.PurchaseCost = perUnitMoney(purchaseCost)
		record(DimensionPurchaseCost, purchaseCost, fmt.Sprintf("purchaseCost=%s", formatDecimalNumber(purchaseCost)), next)
	}

	for _, advertisingCost := range input.AdvertisingCosts {
		next := input.Base
		next.Costs.AdvertisingCost = perUnitMoney(advertisingCost)
		record(DimensionAdvertising, advertisingCost, fmt.Sprintf("advertisingCost=%s", formatDecimalNumber(advertisingCost)), next)
	}

	for _, refundRate := range input.RefundRates {
		rate := clamp01(refundRate)
		next := input.Base
		next.Costs.RefundAllowance = roundCurrency(input.Base.SellingPrice.Mul(rate))
		record(DimensionRefundRate, rate, fmt.Sprintf("refundRate=%s", formatDecimalNumber(rate)), next)
	}

	for _, exchangeRate := range input.ExchangeRates {
		rate := effectiveExchangeRate(exchangeRate)
		next := input.Base
		next.SellingPrice = roundCurrency(input.Base.SellingPrice.Mul(rate))
		record(DimensionExchangeRate, rate, fmt.Sprintf("exchangeRate=%s", formatDecimalNumber(rate)), next)
	}

	for _, market := range input.Markets {
		feeRule, err := ResolveFeeRule(input.Base.FeeRule.PlatformID, market, at, resolverOptions)
		if err != nil {
			return ProfitSimulationResult{}, err
		}
		next := input.Base
		next.FeeRule = feeRule
		record(DimensionMarket, market, fmt.Sprintf("market=%s", market), next)
	}

	for _, platform := range input.Platforms {
		feeRule, err := ResolveFeeRule(platform, input.Base.FeeRule.MarketID, at, resolverOptions)
		if err != nil {
			return ProfitSimulationResult{}, err
		}
		next := input.Base
		next.FeeRule = feeRule
		record(DimensionPlatform, platform, fmt.Sprintf("platform=%s", platform), next)
	}

	requiresConfiguration := false
	for _, scenario := range scenarios {
		if scenario.Result.RequiresConfiguration {
			requiresConfiguration = true
			break
		}
	}

	return ProfitSimulationResult{
		Base:                  baseScenario,
		Scenarios:             scenarios,
		Sensitivity:           sensitivity,
		RequiresConfiguration: requiresConfiguration,
	}, nil
}
