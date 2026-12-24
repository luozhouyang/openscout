package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
)

// ProfitCalculationResult mirrors ProfitCalculationResultSchema. Decimals are
// stored with full precision and marshalled as JSON numbers (not strings) so
// the existing frontend contracts keep accepting the payload.
type ProfitCalculationResult struct {
	Revenue           decimal.Decimal  `json:"revenue"`
	TotalVariableCost decimal.Decimal  `json:"totalVariableCost"`
	GrossProfit       decimal.Decimal  `json:"grossProfit"`
	NetProfit         decimal.Decimal  `json:"netProfit"`
	GrossMargin       decimal.Decimal  `json:"grossMargin"`
	NetMargin         decimal.Decimal  `json:"netMargin"`
	BreakEvenPrice    decimal.Decimal  `json:"breakEvenPrice"`
	BreakEvenQuantity *decimal.Decimal `json:"breakEvenQuantity,omitempty"`
}

type profitCalculationResultWire struct {
	Revenue           json.RawMessage  `json:"revenue"`
	TotalVariableCost json.RawMessage  `json:"totalVariableCost"`
	GrossProfit       json.RawMessage  `json:"grossProfit"`
	NetProfit         json.RawMessage  `json:"netProfit"`
	GrossMargin       json.RawMessage  `json:"grossMargin"`
	NetMargin         json.RawMessage  `json:"netMargin"`
	BreakEvenPrice    json.RawMessage  `json:"breakEvenPrice"`
	BreakEvenQuantity *json.RawMessage `json:"breakEvenQuantity,omitempty"`
}

func profitDecimalRaw(value decimal.Decimal) json.RawMessage {
	return json.RawMessage(value.String())
}

func profitDecimalRawPtr(value *decimal.Decimal) *json.RawMessage {
	if value == nil {
		return nil
	}
	raw := profitDecimalRaw(*value)
	return &raw
}

func (r ProfitCalculationResult) MarshalJSON() ([]byte, error) {
	return json.Marshal(profitCalculationResultWire{
		Revenue:           profitDecimalRaw(r.Revenue),
		TotalVariableCost: profitDecimalRaw(r.TotalVariableCost),
		GrossProfit:       profitDecimalRaw(r.GrossProfit),
		NetProfit:         profitDecimalRaw(r.NetProfit),
		GrossMargin:       profitDecimalRaw(r.GrossMargin),
		NetMargin:         profitDecimalRaw(r.NetMargin),
		BreakEvenPrice:    profitDecimalRaw(r.BreakEvenPrice),
		BreakEvenQuantity: profitDecimalRawPtr(r.BreakEvenQuantity),
	})
}

func profitCalculationResultFromDomain(result profit.ProfitCalculationResult) ProfitCalculationResult {
	return ProfitCalculationResult{
		Revenue:           result.Revenue,
		TotalVariableCost: result.TotalVariableCost,
		GrossProfit:       result.GrossProfit,
		NetProfit:         result.NetProfit,
		GrossMargin:       result.GrossMargin,
		NetMargin:         result.NetMargin,
		BreakEvenPrice:    result.BreakEvenPrice,
		BreakEvenQuantity: result.BreakEvenQuantity,
	}
}

// PlatformFeeSummary is returned by CalculatePlatformFees. It exposes the fee
// split without changing the calculator contract.
type PlatformFeeSummary struct {
	PlatformFees          decimal.Decimal                   `json:"platformFees"`
	PaymentFees           decimal.Decimal                   `json:"paymentFees"`
	TotalFees             decimal.Decimal                   `json:"totalFees"`
	RequiresConfiguration bool                              `json:"requiresConfiguration"`
	Warnings              []profit.ProfitCalculationWarning `json:"warnings"`
}

type platformFeeSummaryWire struct {
	PlatformFees          json.RawMessage                   `json:"platformFees"`
	PaymentFees           json.RawMessage                   `json:"paymentFees"`
	TotalFees             json.RawMessage                   `json:"totalFees"`
	RequiresConfiguration bool                              `json:"requiresConfiguration"`
	Warnings              []profit.ProfitCalculationWarning `json:"warnings"`
}

func (s PlatformFeeSummary) MarshalJSON() ([]byte, error) {
	warnings := s.Warnings
	if warnings == nil {
		warnings = []profit.ProfitCalculationWarning{}
	}
	return json.Marshal(platformFeeSummaryWire{
		PlatformFees:          profitDecimalRaw(s.PlatformFees),
		PaymentFees:           profitDecimalRaw(s.PaymentFees),
		TotalFees:             profitDecimalRaw(s.TotalFees),
		RequiresConfiguration: s.RequiresConfiguration,
		Warnings:              warnings,
	})
}

// ProfitSimulationInput mirrors ProfitSimulationInputSchema plus the optional
// resolver knobs accepted by the Go domain simulator.
type ProfitSimulationInput struct {
	Base             profit.ProfitCalculationInput `json:"base"`
	SellingPrices    []decimal.Decimal             `json:"sellingPrices,omitempty"`
	PurchaseCosts    []decimal.Decimal             `json:"purchaseCosts,omitempty"`
	AdvertisingCosts []decimal.Decimal             `json:"advertisingCosts,omitempty"`
	RefundRates      []decimal.Decimal             `json:"refundRates,omitempty"`
	ExchangeRates    []decimal.Decimal             `json:"exchangeRates,omitempty"`
	Markets          []string                      `json:"markets,omitempty"`
	Platforms        []string                      `json:"platforms,omitempty"`
	At               string                        `json:"at,omitempty"`
	TemuProfile      string                        `json:"temuProfile,omitempty"`
	FeeRules         []profit.PlatformFeeRule      `json:"feeRules,omitempty"`
}

// ProfitSimulationScenario mirrors ProfitSimulationResultSchema. The optional
// diagnostics are only emitted when a scenario depends on placeholder rules.
type ProfitSimulationScenario struct {
	Label                 string                            `json:"label"`
	Input                 profit.ProfitCalculationInput     `json:"input"`
	Result                ProfitCalculationResult           `json:"result"`
	RequiresConfiguration bool                              `json:"requiresConfiguration,omitempty"`
	Warnings              []profit.ProfitCalculationWarning `json:"warnings,omitempty"`
}

func profitInputToMap(input profit.ProfitCalculationInput) map[string]any {
	costs := input.Costs
	costMap := map[string]any{
		"purchaseCost":     profitDecimalRaw(costs.PurchaseCost),
		"productionCost":   profitDecimalRaw(costs.ProductionCost),
		"packagingCost":    profitDecimalRaw(costs.PackagingCost),
		"inboundShipping":  profitDecimalRaw(costs.InboundShipping),
		"outboundShipping": profitDecimalRaw(costs.OutboundShipping),
		"platformFees":     profitDecimalRaw(costs.PlatformFees),
		"paymentFees":      profitDecimalRaw(costs.PaymentFees),
		"advertisingCost":  profitDecimalRaw(costs.AdvertisingCost),
		"refundAllowance":  profitDecimalRaw(costs.RefundAllowance),
		"taxCost":          profitDecimalRaw(costs.TaxCost),
		"otherCosts":       profitDecimalRaw(costs.OtherCosts),
		"currency":         costs.Currency,
	}
	if costs.ProductID != "" {
		costMap["productId"] = costs.ProductID
	}

	rule := input.FeeRule
	ruleMap := map[string]any{
		"platformId":    rule.PlatformID,
		"marketId":      rule.MarketID,
		"effectiveFrom": rule.EffectiveFrom,
	}
	if rule.EffectiveTo != "" {
		ruleMap["effectiveTo"] = rule.EffectiveTo
	}
	if rule.TransactionFeeRate != nil {
		ruleMap["transactionFeeRate"] = profitDecimalRaw(*rule.TransactionFeeRate)
	}
	if rule.PaymentFeeRate != nil {
		ruleMap["paymentFeeRate"] = profitDecimalRaw(*rule.PaymentFeeRate)
	}
	if rule.FixedPaymentFee != nil {
		ruleMap["fixedPaymentFee"] = profitDecimalRaw(*rule.FixedPaymentFee)
	}
	if rule.ListingFee != nil {
		ruleMap["listingFee"] = profitDecimalRaw(*rule.ListingFee)
	}
	if rule.ReferralFeeRate != nil {
		ruleMap["referralFeeRate"] = profitDecimalRaw(*rule.ReferralFeeRate)
	}
	if rule.AdvertisingFeeModel != "" {
		ruleMap["advertisingFeeModel"] = rule.AdvertisingFeeModel
	}
	if rule.SourceURL != "" {
		ruleMap["sourceUrl"] = rule.SourceURL
	}
	if rule.VerifiedAt != "" {
		ruleMap["verifiedAt"] = rule.VerifiedAt
	}
	if rule.Confidence != "" {
		ruleMap["confidence"] = rule.Confidence
	}
	if rule.Notes != "" {
		ruleMap["notes"] = rule.Notes
	}
	if rule.RequiresConfiguration {
		ruleMap["requiresConfiguration"] = true
	}
	if rule.Profile != "" {
		ruleMap["profile"] = rule.Profile
	}
	if rule.SettlementModel != "" {
		ruleMap["settlementModel"] = rule.SettlementModel
	}
	if rule.FulfillmentModel != "" {
		ruleMap["fulfillmentModel"] = rule.FulfillmentModel
	}

	out := map[string]any{
		"sellingPrice": profitDecimalRaw(input.SellingPrice),
		"quantity":     input.Quantity,
		"costs":        costMap,
		"feeRule":      ruleMap,
	}
	if input.QuoteID != "" {
		out["quoteId"] = input.QuoteID
	}
	if input.QuoteEvidenceID != "" {
		out["quoteEvidenceId"] = input.QuoteEvidenceID
	}
	return out
}

func (s ProfitSimulationScenario) MarshalJSON() ([]byte, error) {
	payload := map[string]any{
		"label":  s.Label,
		"input":  profitInputToMap(s.Input),
		"result": s.Result,
	}
	if s.RequiresConfiguration {
		payload["requiresConfiguration"] = true
	}
	if len(s.Warnings) > 0 {
		payload["warnings"] = s.Warnings
	}
	return json.Marshal(payload)
}

// ProfitPaybackResult mirrors ProfitPaybackResultSchema with optional fields
// preserved as omitted when the domain could not estimate them.
type ProfitPaybackResult struct {
	BreakEvenUnits            *decimal.Decimal `json:"breakEvenUnits,omitempty"`
	InventoryInvestment       decimal.Decimal  `json:"inventoryInvestment"`
	TotalUpfrontCost          decimal.Decimal  `json:"totalUpfrontCost"`
	ReportingTotalUpfrontCost *decimal.Decimal `json:"reportingTotalUpfrontCost,omitempty"`
	PaybackMonths             *decimal.Decimal `json:"paybackMonths,omitempty"`
	Warnings                  []string         `json:"warnings"`
	Assumptions               []string         `json:"assumptions"`
	Method                    string           `json:"method"`
}

type profitPaybackResultWire struct {
	BreakEvenUnits            *json.RawMessage `json:"breakEvenUnits,omitempty"`
	InventoryInvestment       json.RawMessage  `json:"inventoryInvestment"`
	TotalUpfrontCost          json.RawMessage  `json:"totalUpfrontCost"`
	ReportingTotalUpfrontCost *json.RawMessage `json:"reportingTotalUpfrontCost,omitempty"`
	PaybackMonths             *json.RawMessage `json:"paybackMonths,omitempty"`
	Warnings                  []string         `json:"warnings"`
	Assumptions               []string         `json:"assumptions"`
	Method                    string           `json:"method"`
}

func (r ProfitPaybackResult) MarshalJSON() ([]byte, error) {
	warnings := r.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	assumptions := r.Assumptions
	if assumptions == nil {
		assumptions = []string{}
	}
	return json.Marshal(profitPaybackResultWire{
		BreakEvenUnits:            profitDecimalRawPtr(r.BreakEvenUnits),
		InventoryInvestment:       profitDecimalRaw(r.InventoryInvestment),
		TotalUpfrontCost:          profitDecimalRaw(r.TotalUpfrontCost),
		ReportingTotalUpfrontCost: profitDecimalRawPtr(r.ReportingTotalUpfrontCost),
		PaybackMonths:             profitDecimalRawPtr(r.PaybackMonths),
		Warnings:                  warnings,
		Assumptions:               assumptions,
		Method:                    r.Method,
	})
}

func profitPaybackResultFromDomain(result profit.ProfitPaybackResult) ProfitPaybackResult {
	return ProfitPaybackResult{
		BreakEvenUnits:            result.BreakEvenUnits,
		InventoryInvestment:       result.InventoryInvestment,
		TotalUpfrontCost:          result.TotalUpfrontCost,
		ReportingTotalUpfrontCost: result.ReportingTotalUpfrontCost,
		PaybackMonths:             result.PaybackMonths,
		Warnings:                  result.Warnings,
		Assumptions:               result.Assumptions,
		Method:                    result.Method,
	}
}

// ProfitScenario mirrors ProfitScenarioSchema.
type ProfitScenario struct {
	ID        string                        `json:"id"`
	ProductID string                        `json:"productId,omitempty"`
	Name      string                        `json:"name"`
	Input     profit.ProfitCalculationInput `json:"input"`
	Result    ProfitCalculationResult       `json:"result"`
	CreatedAt string                        `json:"createdAt"`
}

func (s ProfitScenario) MarshalJSON() ([]byte, error) {
	payload := map[string]any{
		"id":        s.ID,
		"name":      s.Name,
		"input":     profitInputToMap(s.Input),
		"result":    s.Result,
		"createdAt": s.CreatedAt,
	}
	if s.ProductID != "" {
		payload["productId"] = s.ProductID
	}
	return json.Marshal(payload)
}

// ProfitSaveScenarioInput mirrors ProfitSaveScenarioInputSchema.
type ProfitSaveScenarioInput struct {
	ProductID string                        `json:"productId,omitempty"`
	Name      string                        `json:"name"`
	Input     profit.ProfitCalculationInput `json:"input"`
}

// ProfitListScenariosInput mirrors the scenario list query.
type ProfitListScenariosInput struct {
	ProductID string `json:"productId,omitempty"`
	Limit     int    `json:"limit,omitempty"`
	Offset    int    `json:"offset,omitempty"`
}

// ProfitScenarioIDInput mirrors ProfitScenarioIdInputSchema.
type ProfitScenarioIDInput struct {
	ID string `json:"id"`
}

// ProfitDeleteScenarioOutput mirrors the deleteScenario result.
type ProfitDeleteScenarioOutput struct {
	Deleted bool `json:"deleted"`
}

// ProfitService exposes profit calculations and persisted scenarios to Wails.
type ProfitService struct {
	scenarios *repositories.ProfitScenarios
	now       func() time.Time
	createID  func() string
}

// ProfitServiceOptions configures ProfitService; mainly useful for tests.
type ProfitServiceOptions struct {
	DB        *sql.DB
	Scenarios *repositories.ProfitScenarios
	Now       func() time.Time
	CreateID  func() string
}

// NewProfitService creates a ProfitService backed by db.
func NewProfitService(db *sql.DB) *ProfitService {
	return NewProfitServiceWithOptions(ProfitServiceOptions{DB: db})
}

// NewProfitServiceWithOptions creates a ProfitService with injected dependencies.
func NewProfitServiceWithOptions(opts ProfitServiceOptions) *ProfitService {
	scenarios := opts.Scenarios
	if scenarios == nil && opts.DB != nil {
		scenarios = repositories.NewProfitScenarios(opts.DB)
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	createID := opts.CreateID
	if createID == nil {
		createID = generateServiceUUID
	}
	return &ProfitService{
		scenarios: scenarios,
		now:       now,
		createID:  createID,
	}
}

func profitInvalid(field, message string) *apperr.Error {
	ctx := map[string]any{}
	if field != "" {
		ctx["field"] = field
	}
	return apperr.New(apperr.CodeInvalidInput, message, apperr.WithContext(ctx))
}

func profitCheckNonNegative(field string, value decimal.Decimal) error {
	if value.IsNegative() {
		return profitInvalid(field, fmt.Sprintf("%s must be a non-negative number", field))
	}
	return nil
}

func profitCheckOptionalNonNegative(field string, value *decimal.Decimal) error {
	if value != nil && value.IsNegative() {
		return profitInvalid(field, fmt.Sprintf("%s must be a non-negative number", field))
	}
	return nil
}

func profitValidateCalculationInput(input profit.ProfitCalculationInput) error {
	if err := profitCheckNonNegative("sellingPrice", input.SellingPrice); err != nil {
		return err
	}
	if input.Quantity <= 0 {
		return profitInvalid("quantity", "quantity must be a positive integer")
	}
	costs := input.Costs
	for _, entry := range []struct {
		field string
		value decimal.Decimal
	}{
		{"costs.purchaseCost", costs.PurchaseCost},
		{"costs.productionCost", costs.ProductionCost},
		{"costs.packagingCost", costs.PackagingCost},
		{"costs.inboundShipping", costs.InboundShipping},
		{"costs.outboundShipping", costs.OutboundShipping},
		{"costs.platformFees", costs.PlatformFees},
		{"costs.paymentFees", costs.PaymentFees},
		{"costs.advertisingCost", costs.AdvertisingCost},
		{"costs.refundAllowance", costs.RefundAllowance},
		{"costs.taxCost", costs.TaxCost},
		{"costs.otherCosts", costs.OtherCosts},
	} {
		if err := profitCheckNonNegative(entry.field, entry.value); err != nil {
			return err
		}
	}
	if strings.TrimSpace(costs.Currency) == "" {
		return profitInvalid("costs.currency", "costs.currency is required")
	}
	rule := input.FeeRule
	if strings.TrimSpace(rule.PlatformID) == "" {
		return profitInvalid("feeRule.platformId", "feeRule.platformId is required")
	}
	if strings.TrimSpace(rule.MarketID) == "" {
		return profitInvalid("feeRule.marketId", "feeRule.marketId is required")
	}
	for _, entry := range []struct {
		field string
		value *decimal.Decimal
	}{
		{"feeRule.transactionFeeRate", rule.TransactionFeeRate},
		{"feeRule.paymentFeeRate", rule.PaymentFeeRate},
		{"feeRule.fixedPaymentFee", rule.FixedPaymentFee},
		{"feeRule.listingFee", rule.ListingFee},
		{"feeRule.referralFeeRate", rule.ReferralFeeRate},
	} {
		if err := profitCheckOptionalNonNegative(entry.field, entry.value); err != nil {
			return err
		}
	}
	return nil
}

func profitValidatePaybackInput(input profit.ProfitPaybackInput) error {
	if err := profitCheckNonNegative("purchaseCostPerUnit", input.PurchaseCostPerUnit); err != nil {
		return err
	}
	if err := profitCheckNonNegative("fixedCosts", input.FixedCosts); err != nil {
		return err
	}
	if input.MinimumOrderQuantity <= 0 {
		return profitInvalid("minimumOrderQuantity", "minimumOrderQuantity must be a positive integer")
	}
	if input.ExpectedMonthlyUnits != nil && !input.ExpectedMonthlyUnits.IsPositive() {
		return profitInvalid("expectedMonthlyUnits", "expectedMonthlyUnits must be a positive number")
	}
	if strings.TrimSpace(input.Currency) == "" {
		return profitInvalid("currency", "currency is required")
	}
	if input.ReportingExchangeRate != nil && !input.ReportingExchangeRate.IsPositive() {
		return profitInvalid("reportingExchangeRate", "reportingExchangeRate must be a positive number")
	}
	return nil
}

func profitMapDomainError(err error) error {
	if err == nil {
		return nil
	}
	var configErr *profit.FeeRuleRequiresConfigurationError
	if errors.As(err, &configErr) {
		return apperr.New(apperr.CodeInvalidInput, err.Error(), apperr.WithContext(map[string]any{
			"reason":                "FeeRuleRequiresConfigurationError",
			"requiresConfiguration": true,
			"platform":              configErr.Platform,
			"market":                configErr.Market,
		}))
	}
	var temuErr *profit.TemuProfileRequiredError
	if errors.As(err, &temuErr) {
		return apperr.New(apperr.CodeInvalidInput, err.Error(), apperr.WithContext(map[string]any{
			"reason": "TemuProfileRequiredError",
			"market": temuErr.Market,
		}))
	}
	var notFoundErr *profit.FeeRuleNotFoundError
	if errors.As(err, &notFoundErr) {
		return apperr.New(apperr.CodeInvalidInput,
			"FEE_RULE_REQUIRES_CONFIGURATION: "+err.Error(),
			apperr.WithContext(map[string]any{"reason": "FeeRuleNotFoundError"}),
		)
	}
	return apperr.New(apperr.CodeInternal, err.Error())
}

// CalculateUnitEconomics mirrors the frontend profit.calculate operation.
func (s *ProfitService) CalculateUnitEconomics(input profit.ProfitCalculationInput) (ProfitCalculationResult, error) {
	if err := profitValidateCalculationInput(input); err != nil {
		return ProfitCalculationResult{}, err
	}
	result, err := profit.CalculateProfit(input)
	if err != nil {
		return ProfitCalculationResult{}, profitMapDomainError(err)
	}
	return profitCalculationResultFromDomain(result.ProfitCalculationResult), nil
}

// CalculateProfit is an alias for CalculateUnitEconomics.
func (s *ProfitService) CalculateProfit(input profit.ProfitCalculationInput) (ProfitCalculationResult, error) {
	return s.CalculateUnitEconomics(input)
}

func profitToMinor(amount decimal.Decimal) decimal.Decimal {
	if amount.IsZero() {
		return decimal.Zero
	}
	return amount.Mul(decimal.NewFromInt(100)).Round(0)
}

func profitToMajor(minor decimal.Decimal) decimal.Decimal {
	return minor.Div(decimal.NewFromInt(100))
}

func profitOrZero(value *decimal.Decimal) decimal.Decimal {
	if value == nil || !value.IsPositive() {
		return decimal.Zero
	}
	return *value
}

// CalculatePlatformFees splits the platform and payment fees for one
// calculation input using the same precedence and cent rounding as the
// calculator. Placeholder rules are flagged instead of being hidden.
func (s *ProfitService) CalculatePlatformFees(input profit.ProfitCalculationInput) (PlatformFeeSummary, error) {
	if err := profitValidateCalculationInput(input); err != nil {
		return PlatformFeeSummary{}, err
	}
	quantity := decimal.NewFromInt(int64(input.Quantity))
	sellingPrice := input.SellingPrice
	if sellingPrice.IsNegative() {
		sellingPrice = decimal.Zero
	}
	revenue := sellingPrice.Mul(quantity)
	costs := input.Costs
	rule := input.FeeRule

	var platformFeeMinor decimal.Decimal
	if costs.PlatformFees.IsPositive() {
		platformFeeMinor = profitToMinor(costs.PlatformFees).Mul(quantity)
	} else {
		percentage := profitOrZero(rule.TransactionFeeRate).Add(profitOrZero(rule.ReferralFeeRate))
		platformFeeMinor = profitToMinor(revenue.Mul(percentage)).
			Add(profitToMinor(profitOrZero(rule.ListingFee)))
	}

	var paymentFeeMinor decimal.Decimal
	if costs.PaymentFees.IsPositive() {
		paymentFeeMinor = profitToMinor(costs.PaymentFees).Mul(quantity)
	} else {
		paymentFeeMinor = profitToMinor(revenue.Mul(profitOrZero(rule.PaymentFeeRate))).
			Add(profitToMinor(profitOrZero(rule.FixedPaymentFee)).Mul(quantity))
	}

	platformFees := profitToMajor(platformFeeMinor)
	paymentFees := profitToMajor(paymentFeeMinor)
	requiresConfiguration := rule.RequiresConfiguration
	warnings := make([]profit.ProfitCalculationWarning, 0)
	if requiresConfiguration {
		warnings = append(warnings, profit.ProfitCalculationWarning{
			Code:     profit.WarningFeeRuleRequiresConfiguration,
			Message:  fmt.Sprintf("Fee rule for platform %q, market %q requires configuration; results are based on placeholder rates.", rule.PlatformID, rule.MarketID),
			Platform: rule.PlatformID,
			Market:   rule.MarketID,
		})
	}
	return PlatformFeeSummary{
		PlatformFees:          platformFees,
		PaymentFees:           paymentFees,
		TotalFees:             platformFees.Add(paymentFees),
		RequiresConfiguration: requiresConfiguration,
		Warnings:              warnings,
	}, nil
}

// SimulatePricing mirrors the frontend profit.simulate operation. It returns
// one row per simulator scenario, including the base scenario first.
func (s *ProfitService) SimulatePricing(input ProfitSimulationInput) ([]ProfitSimulationScenario, error) {
	if err := profitValidateCalculationInput(input.Base); err != nil {
		return nil, err
	}
	result, err := profit.SimulateProfit(profit.SimulationInput{
		Base:             input.Base,
		SellingPrices:    input.SellingPrices,
		PurchaseCosts:    input.PurchaseCosts,
		AdvertisingCosts: input.AdvertisingCosts,
		RefundRates:      input.RefundRates,
		ExchangeRates:    input.ExchangeRates,
		Markets:          input.Markets,
		Platforms:        input.Platforms,
		At:               input.At,
		TemuProfile:      input.TemuProfile,
		FeeRules:         input.FeeRules,
	})
	if err != nil {
		return nil, profitMapDomainError(err)
	}
	scenarios := make([]ProfitSimulationScenario, 0, len(result.Scenarios))
	for _, scenario := range result.Scenarios {
		scenarios = append(scenarios, ProfitSimulationScenario{
			Label:                 scenario.Label,
			Input:                 scenario.Input,
			Result:                profitCalculationResultFromDomain(scenario.Result.ProfitCalculationResult),
			RequiresConfiguration: scenario.Result.RequiresConfiguration,
			Warnings:              scenario.Result.Warnings,
		})
	}
	return scenarios, nil
}

// CalculatePayback mirrors the frontend profit.calculatePayback operation.
func (s *ProfitService) CalculatePayback(input profit.ProfitPaybackInput) (ProfitPaybackResult, error) {
	if err := profitValidatePaybackInput(input); err != nil {
		return ProfitPaybackResult{}, err
	}
	return profitPaybackResultFromDomain(profit.CalculatePayback(input)), nil
}

func profitNowISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func (s *ProfitService) requireScenarios() (*repositories.ProfitScenarios, error) {
	if s == nil || s.scenarios == nil {
		return nil, apperr.New(apperr.CodeInternal, "profit scenarios database is not configured")
	}
	return s.scenarios, nil
}

// SaveScenario mirrors the frontend profit.saveScenario operation.
func (s *ProfitService) SaveScenario(input ProfitSaveScenarioInput) (ProfitScenario, error) {
	if strings.TrimSpace(input.Name) == "" {
		return ProfitScenario{}, profitInvalid("name", "name must be a non-empty string")
	}
	if err := profitValidateCalculationInput(input.Input); err != nil {
		return ProfitScenario{}, err
	}
	repo, err := s.requireScenarios()
	if err != nil {
		return ProfitScenario{}, err
	}
	calc, calcErr := profit.CalculateProfit(input.Input)
	if calcErr != nil {
		return ProfitScenario{}, profitMapDomainError(calcErr)
	}
	result := profitCalculationResultFromDomain(calc.ProfitCalculationResult)
	resultJSON, err := json.Marshal(result)
	if err != nil {
		return ProfitScenario{}, apperr.New(apperr.CodeInternal, err.Error())
	}
	inputJSON, err := json.Marshal(profitInputToMap(input.Input))
	if err != nil {
		return ProfitScenario{}, apperr.New(apperr.CodeInternal, err.Error())
	}
	id := s.createID()
	createdAt := profitNowISO(s.now())

	var productID *string
	if trimmed := strings.TrimSpace(input.ProductID); trimmed != "" {
		value := trimmed
		productID = &value
	}
	record := repositories.ProfitScenario{
		ID:         id,
		Name:       input.Name,
		ProductID:  productID,
		InputJSON:  string(inputJSON),
		ResultJSON: string(resultJSON),
		CreatedAt:  createdAt,
	}
	if err := repo.Save(context.Background(), record); err != nil {
		return ProfitScenario{}, apperr.New(apperr.CodeInternal, err.Error())
	}
	scenario := ProfitScenario{
		ID:        id,
		Name:      input.Name,
		Input:     input.Input,
		Result:    result,
		CreatedAt: createdAt,
	}
	if productID != nil {
		scenario.ProductID = *productID
	}
	return scenario, nil
}

// ListScenarios mirrors the frontend profit.listScenarios operation.
func (s *ProfitService) ListScenarios(input ProfitListScenariosInput) ([]ProfitScenario, error) {
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	if limit < 0 {
		return nil, profitInvalid("limit", "limit must be a positive integer")
	}
	if input.Offset < 0 {
		return nil, profitInvalid("offset", "offset must be a non-negative integer")
	}
	repo, err := s.requireScenarios()
	if err != nil {
		return nil, err
	}
	var productID *string
	if trimmed := strings.TrimSpace(input.ProductID); trimmed != "" {
		value := trimmed
		productID = &value
	}
	rows, err := repo.List(context.Background(), limit, input.Offset, productID)
	if err != nil {
		return nil, apperr.New(apperr.CodeInternal, err.Error())
	}
	scenarios := make([]ProfitScenario, 0, len(rows))
	for _, row := range rows {
		var inputValue profit.ProfitCalculationInput
		if err := json.Unmarshal([]byte(row.InputJSON), &inputValue); err != nil {
			return nil, apperr.New(apperr.CodeInternal, fmt.Sprintf("decode scenario %q input: %v", row.ID, err))
		}
		var result ProfitCalculationResult
		if err := json.Unmarshal([]byte(row.ResultJSON), &result); err != nil {
			return nil, apperr.New(apperr.CodeInternal, fmt.Sprintf("decode scenario %q result: %v", row.ID, err))
		}
		scenario := ProfitScenario{
			ID:        row.ID,
			Name:      row.Name,
			Input:     inputValue,
			Result:    result,
			CreatedAt: row.CreatedAt,
		}
		if row.ProductID != nil {
			scenario.ProductID = *row.ProductID
		}
		scenarios = append(scenarios, scenario)
	}
	return scenarios, nil
}

// DeleteScenario mirrors the frontend profit.deleteScenario operation.
func (s *ProfitService) DeleteScenario(input ProfitScenarioIDInput) (ProfitDeleteScenarioOutput, error) {
	if strings.TrimSpace(input.ID) == "" {
		return ProfitDeleteScenarioOutput{}, profitInvalid("id", "id is required")
	}
	repo, err := s.requireScenarios()
	if err != nil {
		return ProfitDeleteScenarioOutput{}, err
	}
	deleted, err := repo.Delete(context.Background(), input.ID)
	if err != nil {
		return ProfitDeleteScenarioOutput{}, apperr.New(apperr.CodeInternal, err.Error())
	}
	return ProfitDeleteScenarioOutput{Deleted: deleted}, nil
}

func generateServiceUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("id-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
