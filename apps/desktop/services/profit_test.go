package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
)

func profitTestOpenDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "openscout.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func profitTestDecimal(value string) decimal.Decimal {
	return decimal.RequireFromString(value)
}

func profitTestDecimalPtr(value string) *decimal.Decimal {
	v := profitTestDecimal(value)
	return &v
}

func profitTestCosts() profit.ProductCostProfile {
	return profit.ProductCostProfile{
		PurchaseCost:     profitTestDecimal("5"),
		ProductionCost:   profitTestDecimal("0"),
		PackagingCost:    profitTestDecimal("0.5"),
		InboundShipping:  profitTestDecimal("1"),
		OutboundShipping: profitTestDecimal("2"),
		PlatformFees:     profitTestDecimal("0"),
		PaymentFees:      profitTestDecimal("0"),
		AdvertisingCost:  profitTestDecimal("0"),
		RefundAllowance:  profitTestDecimal("0"),
		TaxCost:          profitTestDecimal("0"),
		OtherCosts:       profitTestDecimal("0"),
		Currency:         "USD",
	}
}

func profitTestEtsyRule() profit.PlatformFeeRule {
	return profit.PlatformFeeRule{
		PlatformID:         "etsy",
		MarketID:           "US",
		EffectiveFrom:      "2026-01-01T00:00:00.000Z",
		TransactionFeeRate: profitTestDecimalPtr("0.065"),
		PaymentFeeRate:     profitTestDecimalPtr("0.03"),
		FixedPaymentFee:    profitTestDecimalPtr("0.25"),
		ListingFee:         profitTestDecimalPtr("0.2"),
	}
}

func profitTestInput() profit.ProfitCalculationInput {
	return profit.ProfitCalculationInput{
		SellingPrice: profitTestDecimal("20"),
		Quantity:     1,
		Costs:        profitTestCosts(),
		FeeRule:      profitTestEtsyRule(),
	}
}

func profitTestRequireAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, code, err)
	}
	return appErr
}

func TestProfitServiceCalculateUnitEconomicsAndJSONNumbers(t *testing.T) {
	svc := NewProfitService(nil)
	result, err := svc.CalculateUnitEconomics(profitTestInput())
	if err != nil {
		t.Fatal(err)
	}
	if !result.Revenue.Equal(profitTestDecimal("20")) {
		t.Fatalf("revenue = %s", result.Revenue)
	}
	if !result.TotalVariableCost.Equal(profitTestDecimal("10.85")) {
		t.Fatalf("totalVariableCost = %s", result.TotalVariableCost)
	}
	if !result.NetProfit.Equal(profitTestDecimal("9.15")) {
		t.Fatalf("netProfit = %s", result.NetProfit)
	}
	if result.NetMargin.StringFixed(6) != "0.457500" {
		t.Fatalf("netMargin = %s", result.NetMargin.StringFixed(6))
	}

	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "\"netProfit\":\"") {
		t.Fatalf("decimal values must serialize as JSON numbers, got %s", raw)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if netProfit, ok := decoded["netProfit"].(float64); !ok || netProfit != 9.15 {
		t.Fatalf("netProfit JSON = %#v", decoded["netProfit"])
	}

	invalid := profitTestInput()
	invalid.Quantity = 0
	_, err = svc.CalculateUnitEconomics(invalid)
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	negative := profitTestInput()
	negative.Costs.PurchaseCost = profitTestDecimal("-1")
	_, err = svc.CalculateUnitEconomics(negative)
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestProfitServiceRequiresConfigurationSemantics(t *testing.T) {
	rule, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	input := profitTestInput()
	input.FeeRule = rule
	svc := NewProfitService(nil)

	_, err = svc.CalculateUnitEconomics(input)
	appErr := profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "FeeRuleRequiresConfigurationError" {
		t.Fatalf("context = %#v", appErr.Context)
	}

	summary, err := svc.CalculatePlatformFees(input)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.RequiresConfiguration {
		t.Fatal("expected requiresConfiguration=true")
	}
	if len(summary.Warnings) != 1 || summary.Warnings[0].Code != profit.WarningFeeRuleRequiresConfiguration {
		t.Fatalf("warnings = %#v", summary.Warnings)
	}
	if !summary.TotalFees.IsZero() {
		t.Fatalf("placeholder fees = %s, want 0", summary.TotalFees)
	}
}

func TestProfitServiceCalculatePlatformFees(t *testing.T) {
	svc := NewProfitService(nil)
	input := profitTestInput()
	summary, err := svc.CalculatePlatformFees(input)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.PlatformFees.Equal(profitTestDecimal("1.5")) {
		t.Fatalf("platformFees = %s, want 1.5", summary.PlatformFees)
	}
	if !summary.PaymentFees.Equal(profitTestDecimal("0.85")) {
		t.Fatalf("paymentFees = %s, want 0.85", summary.PaymentFees)
	}
	if !summary.TotalFees.Equal(profitTestDecimal("2.35")) {
		t.Fatalf("totalFees = %s, want 2.35", summary.TotalFees)
	}
	if summary.RequiresConfiguration || len(summary.Warnings) != 0 {
		t.Fatalf("unexpected diagnostics: %#v", summary)
	}

	override := profitTestInput()
	override.Quantity = 2
	override.Costs.PlatformFees = profitTestDecimal("1")
	override.Costs.PaymentFees = profitTestDecimal("0.5")
	summary, err = svc.CalculatePlatformFees(override)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.PlatformFees.Equal(profitTestDecimal("2")) || !summary.PaymentFees.Equal(profitTestDecimal("1")) {
		t.Fatalf("override summary = %+v", summary)
	}
}

func TestProfitServiceSimulatePricing(t *testing.T) {
	svc := NewProfitService(nil)
	input := ProfitSimulationInput{
		Base:          profitTestInput(),
		SellingPrices: []decimal.Decimal{profitTestDecimal("19.99"), profitTestDecimal("29.99")},
		PurchaseCosts: []decimal.Decimal{profitTestDecimal("4.20")},
		RefundRates:   []decimal.Decimal{profitTestDecimal("0.1"), profitTestDecimal("1.5")},
	}
	rows, err := svc.SimulatePricing(input)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 6 {
		t.Fatalf("rows = %d, want 6", len(rows))
	}
	if rows[0].Label != "base" {
		t.Fatalf("first label = %q", rows[0].Label)
	}
	if rows[1].Label != "sellingPrice=19.99" {
		t.Fatalf("second label = %q", rows[1].Label)
	}
	if rows[4].Input.Costs.RefundAllowance.String() != "2" || rows[5].Input.Costs.RefundAllowance.String() != "20" {
		t.Fatalf("refund allowances = %s, %s; want 2, 20", rows[4].Input.Costs.RefundAllowance, rows[5].Input.Costs.RefundAllowance)
	}

	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "\"sellingPrice\":\"") {
		t.Fatalf("simulation input decimals must be JSON numbers: %s", raw)
	}

	// Temu platform resolution requires an explicit profile.
	temuInput := ProfitSimulationInput{
		Base:      profitTestInput(),
		Platforms: []string{"temu"},
	}
	_, err = svc.SimulatePricing(temuInput)
	appErr := profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "TemuProfileRequiredError" {
		t.Fatalf("context = %#v", appErr.Context)
	}

	// Placeholder base rules are reported via diagnostics in simulation rows.
	rule, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	placeholder := profitTestInput()
	placeholder.FeeRule = rule
	rows, err = svc.SimulatePricing(ProfitSimulationInput{Base: placeholder, SellingPrices: []decimal.Decimal{profitTestDecimal("25")}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || !rows[0].RequiresConfiguration {
		t.Fatalf("placeholder rows = %#v", rows)
	}
}

func TestProfitServicePayback(t *testing.T) {
	svc := NewProfitService(nil)
	result, err := svc.CalculatePayback(profit.ProfitPaybackInput{
		NetProfitPerUnit:     profitTestDecimal("5"),
		PurchaseCostPerUnit:  profitTestDecimal("8"),
		FixedCosts:           profitTestDecimal("1000"),
		MinimumOrderQuantity: 100,
		ExpectedMonthlyUnits: profitTestDecimalPtr("40"),
		Currency:             "USD",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.BreakEvenUnits == nil || result.BreakEvenUnits.String() != "200" {
		t.Fatalf("breakEvenUnits = %v", result.BreakEvenUnits)
	}
	if result.PaybackMonths == nil || result.PaybackMonths.String() != "9" {
		t.Fatalf("paybackMonths = %v", result.PaybackMonths)
	}
	if result.Method != profit.PaybackMethod {
		t.Fatalf("method = %q", result.Method)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "\"paybackMonths\":\"") {
		t.Fatalf("payback decimals must be JSON numbers: %s", raw)
	}

	_, err = svc.CalculatePayback(profit.ProfitPaybackInput{
		NetProfitPerUnit:     profitTestDecimal("5"),
		PurchaseCostPerUnit:  profitTestDecimal("8"),
		FixedCosts:           profitTestDecimal("1000"),
		MinimumOrderQuantity: 0,
		Currency:             "USD",
	})
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestProfitServiceScenarios(t *testing.T) {
	db := profitTestOpenDB(t)
	gdsoEnsureProduct(t, db, "p1")
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	ids := []string{"sc-1", "sc-2", "sc-3"}
	index := 0
	svc := NewProfitServiceWithOptions(ProfitServiceOptions{
		DB: db,
		Now: func() time.Time {
			return now
		},
		CreateID: func() string {
			id := ids[index]
			index++
			return id
		},
	})

	first, err := svc.SaveScenario(ProfitSaveScenarioInput{
		ProductID: "p1",
		Name:      "Base case",
		Input:     profitTestInput(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if first.ID != "sc-1" || first.ProductID != "p1" || first.Name != "Base case" {
		t.Fatalf("first scenario = %+v", first)
	}
	if first.CreatedAt != "2026-12-17T10:00:00.000Z" {
		t.Fatalf("createdAt = %q", first.CreatedAt)
	}
	if !first.Result.NetProfit.Equal(profitTestDecimal("9.15")) {
		t.Fatalf("saved netProfit = %s", first.Result.NetProfit)
	}
	raw, err := json.Marshal(first)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "\"netProfit\":\"") || strings.Contains(string(raw), "\"sellingPrice\":\"") {
		t.Fatalf("scenario decimals must be JSON numbers: %s", raw)
	}

	now = now.Add(time.Minute)
	second, err := svc.SaveScenario(ProfitSaveScenarioInput{
		ProductID: "p1",
		Name:      "Higher price",
		Input:     profitTestSimulationBase(profitTestDecimal("25")),
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != "sc-2" {
		t.Fatalf("second id = %q", second.ID)
	}
	now = now.Add(time.Minute)
	_, err = svc.SaveScenario(ProfitSaveScenarioInput{
		Name:  "Global case",
		Input: profitTestInput(),
	})
	if err != nil {
		t.Fatal(err)
	}

	list, err := svc.ListScenarios(ProfitListScenariosInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 || list[0].ID != "sc-3" || list[1].ID != "sc-2" || list[2].ID != "sc-1" {
		t.Fatalf("list order = %#v", list)
	}

	productList, err := svc.ListScenarios(ProfitListScenariosInput{ProductID: "p1", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(productList) != 1 || productList[0].ID != "sc-1" {
		t.Fatalf("product page = %#v", productList)
	}

	// The row is physically stored with JSON input/result snapshots.
	var inputJSON, resultJSON string
	if err := db.QueryRowContext(context.Background(),
		"SELECT input_json, result_json FROM profit_scenarios WHERE id = ?", "sc-1",
	).Scan(&inputJSON, &resultJSON); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(inputJSON, "\"sellingPrice\":20") || !strings.Contains(resultJSON, "\"netProfit\":9.15") {
		t.Fatalf("stored JSON input=%s result=%s", inputJSON, resultJSON)
	}

	deleted, err := svc.DeleteScenario(ProfitScenarioIDInput{ID: "sc-2"})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected deleted=true")
	}
	deleted, err = svc.DeleteScenario(ProfitScenarioIDInput{ID: "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if deleted.Deleted {
		t.Fatal("expected deleted=false for missing scenario")
	}
	_, err = svc.DeleteScenario(ProfitScenarioIDInput{ID: ""})
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	_, err = svc.SaveScenario(ProfitSaveScenarioInput{Name: " ", Input: profitTestInput()})
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func profitTestSimulationBase(sellingPrice decimal.Decimal) profit.ProfitCalculationInput {
	input := profitTestInput()
	input.SellingPrice = sellingPrice
	return input
}

func TestProfitServiceValidationAndNilDB(t *testing.T) {
	svc := NewProfitService(nil)
	bad := profitTestInput()
	bad.FeeRule.PlatformID = ""
	_, err := svc.CalculateUnitEconomics(bad)
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	bad = profitTestInput()
	bad.Costs.Currency = ""
	_, err = svc.CalculatePlatformFees(bad)
	profitTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	_, err = svc.ListScenarios(ProfitListScenariosInput{})
	profitTestRequireAppErr(t, err, apperr.CodeInternal)
}
