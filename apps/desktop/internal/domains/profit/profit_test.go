package profit_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
)

func d(s string) decimal.Decimal { return decimal.RequireFromString(s) }

func baseCosts() profit.ProductCostProfile {
	return profit.ProductCostProfile{
		PurchaseCost:     d("5"),
		ProductionCost:   d("0"),
		PackagingCost:    d("0.5"),
		InboundShipping:  d("1"),
		OutboundShipping: d("2"),
		PlatformFees:     d("0"),
		PaymentFees:      d("0"),
		AdvertisingCost:  d("0"),
		RefundAllowance:  d("0"),
		TaxCost:          d("0"),
		OtherCosts:       d("0"),
		Currency:         "USD",
	}
}

func etsyRule() profit.PlatformFeeRule {
	return profit.PlatformFeeRule{
		PlatformID:         "etsy",
		MarketID:           "US",
		EffectiveFrom:      "2026-01-01T00:00:00.000Z",
		TransactionFeeRate: decPtr("0.065"),
		PaymentFeeRate:     decPtr("0.03"),
		FixedPaymentFee:    decPtr("0.25"),
		ListingFee:         decPtr("0.2"),
	}
}

func decPtr(s string) *decimal.Decimal {
	v := d(s)
	return &v
}

func requireDec(t *testing.T, name string, got decimal.Decimal, want string) {
	t.Helper()
	if !got.Equal(d(want)) {
		t.Fatalf("%s = %s, want %s", name, got.String(), want)
	}
}

func TestCalculateProfitUsesDecimal(t *testing.T) {
	got, err := profit.CalculateProfit(profit.ProfitCalculationInput{
		SellingPrice: d("19.99"),
		Quantity:     1,
		Costs: profit.ProductCostProfile{
			PurchaseCost: d("4.20"),
			Currency:     "USD",
		},
		FeeRule: profit.PlatformFeeRule{
			PlatformID: "etsy", MarketID: "US", EffectiveFrom: "2026-01-01T00:00:00.000Z",
			TransactionFeeRate: decPtr("0.065"),
			PaymentFeeRate:     decPtr("0.03"),
			FixedPaymentFee:    decPtr("0.25"),
			ListingFee:         decPtr("0.20"),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Independent exact decimal expectation for 19.99 with 6.5% + 3% + .25 + .20.
	// transaction: 19.99*0.065 = 1.29935 -> 1.30; payment: 19.99*0.03 = .5997 -> .60
	// fixed .25; listing .20; net = 19.99 - 4.20 - 1.30 - .60 - .25 - .20 = 13.44
	requireDec(t, "revenue", got.Revenue, "19.99")
	requireDec(t, "totalVariableCost", got.TotalVariableCost, "6.55")
	requireDec(t, "netProfit", got.NetProfit, "13.44")
	requireDec(t, "grossProfit", got.GrossProfit, "15.79")
	requireDec(t, "breakEvenPrice", got.BreakEvenPrice, "5.14")
	if got.RequiresConfiguration {
		t.Fatal("expected Etsy rule not to require configuration")
	}
	if len(got.Warnings) != 0 {
		t.Fatalf("unexpected warnings: %+v", got.Warnings)
	}
}

func TestCalculateProfitTable(t *testing.T) {
	type testCase struct {
		name              string
		input             profit.ProfitCalculationInput
		revenue           string
		totalVariableCost string
		grossProfit       string
		netProfit         string
		grossMargin       string
		netMargin         string
		breakEvenPrice    string
	}

	qty3 := profit.ProfitCalculationInput{
		SellingPrice: d("20"), Quantity: 3, Costs: baseCosts(), FeeRule: etsyRule(),
	}
	lossCosts := baseCosts()
	lossCosts.PurchaseCost = d("20")
	explicitBoth := baseCosts()
	explicitBoth.PlatformFees = d("1")
	explicitBoth.PaymentFees = d("0.5")
	paymentOverride := baseCosts()
	paymentOverride.PaymentFees = d("0.5")
	platformOverride := baseCosts()
	platformOverride.PlatformFees = d("1")
	referralRule := etsyRule()
	referralRule.ReferralFeeRate = decPtr("0.02")
	unreachableRule := etsyRule()
	unreachableRule.TransactionFeeRate = decPtr("1")

	cases := []testCase{
		{
			name:    "base single unit",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: etsyRule()},
			revenue: "20", totalVariableCost: "10.85", grossProfit: "13.5", netProfit: "9.15",
			grossMargin: "0.675000", netMargin: "0.457500", breakEvenPrice: "9.89",
		},
		{
			name:    "quantity 3 applies fixed fee per unit and listing once",
			input:   qty3,
			revenue: "60", totalVariableCost: "32.15", grossProfit: "40.5", netProfit: "27.85",
			grossMargin: "0.675000", netMargin: "0.464167", breakEvenPrice: "9.74",
		},
		{
			name:    "explicit platform and payment fees replace rule rates",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 2, Costs: explicitBoth, FeeRule: etsyRule()},
			revenue: "40", totalVariableCost: "20", grossProfit: "27", netProfit: "20",
			grossMargin: "0.675000", netMargin: "0.500000", breakEvenPrice: "10",
		},
		{
			name:    "only payment override keeps platform rule fees",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 1, Costs: paymentOverride, FeeRule: etsyRule()},
			revenue: "20", totalVariableCost: "10.5", grossProfit: "13.5", netProfit: "9.5",
			grossMargin: "0.675000", netMargin: "0.475000", breakEvenPrice: "9.84",
		},
		{
			name:    "only platform override keeps payment rule fees",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 2, Costs: platformOverride, FeeRule: etsyRule()},
			revenue: "40", totalVariableCost: "20.7", grossProfit: "27", netProfit: "19.3",
			grossMargin: "0.675000", netMargin: "0.482500", breakEvenPrice: "10.05",
		},
		{
			name:    "referral fee included in percentage rate",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: referralRule},
			revenue: "20", totalVariableCost: "11.25", grossProfit: "13.5", netProfit: "8.75",
			grossMargin: "0.675000", netMargin: "0.437500", breakEvenPrice: "10.11",
		},
		{
			name:    "zero revenue avoids NaN",
			input:   profit.ProfitCalculationInput{SellingPrice: d("0"), Quantity: 1, Costs: baseCosts(), FeeRule: etsyRule()},
			revenue: "0", totalVariableCost: "8.95", grossProfit: "-6.5", netProfit: "-8.95",
			grossMargin: "0.000000", netMargin: "0.000000", breakEvenPrice: "9.89",
		},
		{
			name:    "negative margin when percentage fees make break-even unreachable",
			input:   profit.ProfitCalculationInput{SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: unreachableRule},
			revenue: "20", totalVariableCost: "29.55", grossProfit: "13.5", netProfit: "-9.55",
			grossMargin: "0.675000", netMargin: "-0.477500", breakEvenPrice: "0",
		},
		{
			name:    "loss case with half-up cent rounding",
			input:   profit.ProfitCalculationInput{SellingPrice: d("5"), Quantity: 1, Costs: lossCosts, FeeRule: etsyRule()},
			revenue: "5", totalVariableCost: "24.43", grossProfit: "-16.5", netProfit: "-19.43",
			grossMargin: "-3.300000", netMargin: "-3.886000", breakEvenPrice: "26.46",
		},
		{
			name:    "invalid quantity falls back to 1 and negative price to 0",
			input:   profit.ProfitCalculationInput{SellingPrice: d("-5"), Quantity: 0, Costs: baseCosts(), FeeRule: etsyRule()},
			revenue: "0", totalVariableCost: "8.95", grossProfit: "-6.5", netProfit: "-8.95",
			grossMargin: "0.000000", netMargin: "0.000000", breakEvenPrice: "9.89",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := profit.CalculateProfit(tc.input)
			if err != nil {
				t.Fatal(err)
			}
			requireDec(t, "revenue", got.Revenue, tc.revenue)
			requireDec(t, "totalVariableCost", got.TotalVariableCost, tc.totalVariableCost)
			requireDec(t, "grossProfit", got.GrossProfit, tc.grossProfit)
			requireDec(t, "netProfit", got.NetProfit, tc.netProfit)
			if got.GrossMargin.StringFixed(6) != tc.grossMargin {
				t.Fatalf("grossMargin = %s, want %s", got.GrossMargin.StringFixed(6), tc.grossMargin)
			}
			if got.NetMargin.StringFixed(6) != tc.netMargin {
				t.Fatalf("netMargin = %s, want %s", got.NetMargin.StringFixed(6), tc.netMargin)
			}
			requireDec(t, "breakEvenPrice", got.BreakEvenPrice, tc.breakEvenPrice)
		})
	}
}

func TestCalculateProfitRequiresConfigurationForTemuPlaceholder(t *testing.T) {
	rule, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	input := profit.ProfitCalculationInput{
		SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: rule,
	}

	_, err = profit.CalculateProfit(input)
	var configErr *profit.FeeRuleRequiresConfigurationError
	if !errors.As(err, &configErr) {
		t.Fatalf("expected FeeRuleRequiresConfigurationError, got %v", err)
	}
	if configErr.Platform != "temu" || configErr.Market != "US" {
		t.Fatalf("unexpected error metadata: %+v", configErr)
	}

	allowed, err := profit.CalculateProfit(input, profit.CalculateProfitOptions{AllowPlaceholderFeeRules: true})
	if err != nil {
		t.Fatal(err)
	}
	if !allowed.RequiresConfiguration {
		t.Fatal("expected requiresConfiguration=true")
	}
	if len(allowed.Warnings) != 1 {
		t.Fatalf("warnings = %+v", allowed.Warnings)
	}
	if allowed.Warnings[0].Code != profit.WarningFeeRuleRequiresConfiguration || allowed.Warnings[0].Platform != "temu" {
		t.Fatalf("unexpected warning: %+v", allowed.Warnings[0])
	}
	// Temu built-in placeholder rates are zero rather than invented.
	requireDec(t, "netProfit", allowed.NetProfit, "11.5")

	etsy, err := profit.CalculateProfit(profit.ProfitCalculationInput{
		SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: etsyRule(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if etsy.RequiresConfiguration || len(etsy.Warnings) != 0 {
		t.Fatalf("unexpected diagnostics: %+v", etsy)
	}
}

func TestResolveFeeRule(t *testing.T) {
	current, err := profit.ResolveFeeRule("etsy", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if current.EffectiveFrom != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("effectiveFrom = %s", current.EffectiveFrom)
	}
	if current.TransactionFeeRate == nil || current.TransactionFeeRate.String() != "0.065" {
		t.Fatalf("unexpected transaction fee rate: %v", current.TransactionFeeRate)
	}

	previous, err := profit.ResolveFeeRule("etsy", "US", "2025-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if previous.EffectiveFrom != "2024-01-01T00:00:00.000Z" {
		t.Fatalf("effectiveFrom = %s", previous.EffectiveFrom)
	}

	temu, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if temu.PlatformID != "temu" || strings.Contains(temu.SourceURL, "etsy.com") {
		t.Fatalf("unexpected temu rule: %+v", temu)
	}

	fullyManaged, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{Profile: "fully-managed"})
	if err != nil {
		t.Fatal(err)
	}
	if fullyManaged.Profile != "fully-managed" || fullyManaged.FulfillmentModel != "platform-fulfilled" || !fullyManaged.RequiresConfiguration {
		t.Fatalf("unexpected fully-managed rule: %+v", fullyManaged)
	}
	localSeller, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{Profile: "local-seller"})
	if err != nil {
		t.Fatal(err)
	}
	if localSeller.Profile != "local-seller" || localSeller.FulfillmentModel != "seller-fulfilled" {
		t.Fatalf("unexpected local-seller rule: %+v", localSeller)
	}

	// SG has no rule in the built-in catalog: must fail instead of inventing rates.
	for _, platform := range []string{"etsy", "temu"} {
		_, err := profit.ResolveFeeRule(platform, "SG", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
		var notFound *profit.FeeRuleNotFoundError
		if !errors.As(err, &notFound) {
			t.Fatalf("%s SG: expected FeeRuleNotFoundError, got %v", platform, err)
		}
	}

	for _, tc := range []struct {
		platform, market, at string
	}{
		{"amazon", "US", "2026-06-01T00:00:00.000Z"},
		{"etsy", "US", "2020-01-01T00:00:00.000Z"},
		{"", "US", "2026-06-01T00:00:00.000Z"},
		{"etsy", "", "2026-06-01T00:00:00.000Z"},
		{"etsy", "US", "not-a-date"},
	} {
		_, err := profit.ResolveFeeRule(tc.platform, tc.market, tc.at, profit.ResolveFeeRuleOptions{})
		var notFound *profit.FeeRuleNotFoundError
		if !errors.As(err, &notFound) {
			t.Errorf("%+v: expected FeeRuleNotFoundError, got %v", tc, err)
		}
	}
}

func TestResolveFeeRuleCustomCatalogAndDetails(t *testing.T) {
	dbRule := profit.PlatformFeeRule{
		PlatformID:      "temu",
		MarketID:        "US",
		EffectiveFrom:   "2026-01-01T00:00:00.000Z",
		ReferralFeeRate: decPtr("0.1"),
		SourceURL:       "https://example.com/temu-fees",
		VerifiedAt:      "2026-02-01T00:00:00.000Z",
	}
	options := profit.ResolveFeeRuleOptions{Rules: []profit.PlatformFeeRule{dbRule}, Profile: "semi-managed"}
	rule, err := profit.ResolveFeeRule("temu", "US", "2026-06-01T00:00:00.000Z", options)
	if err != nil {
		t.Fatal(err)
	}
	if rule.ReferralFeeRate == nil || rule.ReferralFeeRate.String() != "0.1" {
		t.Fatalf("unexpected rule: %+v", rule)
	}
	details, err := profit.ResolveFeeRuleWithDetails("temu", "US", "2026-06-01T00:00:00.000Z", options)
	if err != nil {
		t.Fatal(err)
	}
	if details.RequiresConfiguration || details.Confidence != nil {
		t.Fatalf("unexpected details: %+v", details)
	}

	temuDetails, err := profit.ResolveFeeRuleWithDetails("temu", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{Profile: "fully-managed"})
	if err != nil {
		t.Fatal(err)
	}
	if !temuDetails.RequiresConfiguration || temuDetails.Confidence == nil || *temuDetails.Confidence != profit.ConfidenceDefaultEstimate {
		t.Fatalf("unexpected Temu details: %+v", temuDetails)
	}
	etsyDetails, err := profit.ResolveFeeRuleWithDetails("etsy", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if etsyDetails.RequiresConfiguration || etsyDetails.Confidence == nil || *etsyDetails.Confidence != profit.ConfidenceDefaultEstimate {
		t.Fatalf("unexpected Etsy details: %+v", etsyDetails)
	}

	// Empty custom catalog means no rule.
	_, err = profit.ResolveFeeRule("etsy", "US", "2026-06-01T00:00:00.000Z", profit.ResolveFeeRuleOptions{Rules: []profit.PlatformFeeRule{}})
	var notFound *profit.FeeRuleNotFoundError
	if !errors.As(err, &notFound) {
		t.Fatalf("expected FeeRuleNotFoundError for empty catalog, got %v", err)
	}
}

func TestCalculatePayback(t *testing.T) {
	base := profit.ProfitPaybackInput{
		NetProfitPerUnit:     d("5"),
		PurchaseCostPerUnit:  d("8"),
		FixedCosts:           d("1000"),
		MinimumOrderQuantity: 100,
		ExpectedMonthlyUnits: decPtr("40"),
		Currency:             "USD",
	}

	result := profit.CalculatePayback(base)
	if result.BreakEvenUnits == nil {
		t.Fatal("expected break-even units")
	}
	requireDec(t, "breakEvenUnits", *result.BreakEvenUnits, "200")
	requireDec(t, "inventoryInvestment", result.InventoryInvestment, "800")
	requireDec(t, "totalUpfrontCost", result.TotalUpfrontCost, "1800")
	if result.PaybackMonths == nil {
		t.Fatal("expected payback months")
	}
	requireDec(t, "paybackMonths", *result.PaybackMonths, "9")
	if result.Method != profit.PaybackMethod {
		t.Fatalf("method = %s", result.Method)
	}
	if len(result.Warnings) != 0 {
		t.Fatalf("unexpected warnings: %v", result.Warnings)
	}

	withRate := base
	withRate.ReportingExchangeRate = decPtr("0.9")
	rateResult := profit.CalculatePayback(withRate)
	requireDec(t, "totalUpfrontCost", rateResult.TotalUpfrontCost, "1800")
	if rateResult.ReportingTotalUpfrontCost == nil {
		t.Fatal("expected reporting total")
	}
	requireDec(t, "reportingTotalUpfrontCost", *rateResult.ReportingTotalUpfrontCost, "1620")
	foundReportingAssumption := false
	for _, a := range rateResult.Assumptions {
		if strings.Contains(a, "reportingExchangeRate") {
			foundReportingAssumption = true
		}
	}
	if !foundReportingAssumption {
		t.Fatalf("assumptions missing reportingExchangeRate: %v", rateResult.Assumptions)
	}

	zeroRate := base
	zeroRate.ReportingExchangeRate = decPtr("0")
	zeroRateResult := profit.CalculatePayback(zeroRate)
	if zeroRateResult.ReportingTotalUpfrontCost != nil {
		t.Fatal("expected no reporting conversion for zero rate")
	}
	if !strings.Contains(strings.Join(zeroRateResult.Warnings, " "), "reportingExchangeRate") {
		t.Fatalf("expected reportingExchangeRate warning, got %v", zeroRateResult.Warnings)
	}

	zeroProfit := base
	zeroProfit.NetProfitPerUnit = d("0")
	zeroProfitResult := profit.CalculatePayback(zeroProfit)
	if zeroProfitResult.BreakEvenUnits != nil || zeroProfitResult.PaybackMonths != nil {
		t.Fatal("expected nil break-even/payback for non-positive unit contribution")
	}
	if !strings.Contains(strings.Join(zeroProfitResult.Warnings, " "), "net profit per unit") {
		t.Fatalf("expected unit profit warning, got %v", zeroProfitResult.Warnings)
	}

	noMonthly := base
	noMonthly.ExpectedMonthlyUnits = nil
	noMonthlyResult := profit.CalculatePayback(noMonthly)
	if noMonthlyResult.PaybackMonths != nil {
		t.Fatal("expected nil payback months without monthly demand")
	}
	if noMonthlyResult.BreakEvenUnits == nil || !noMonthlyResult.BreakEvenUnits.Equal(d("200")) {
		t.Fatalf("breakEvenUnits = %v", noMonthlyResult.BreakEvenUnits)
	}
	if !strings.Contains(strings.Join(noMonthlyResult.Warnings, " "), "expected monthly units") {
		t.Fatalf("expected monthly warning, got %v", noMonthlyResult.Warnings)
	}

	invalid := profit.ProfitPaybackInput{
		NetProfitPerUnit:     d("5"),
		PurchaseCostPerUnit:  d("-2"),
		FixedCosts:           d("-10"),
		MinimumOrderQuantity: 0,
		Currency:             "USD",
	}
	invalidResult := profit.CalculatePayback(invalid)
	requireDec(t, "inventoryInvestment", invalidResult.InventoryInvestment, "0")
	requireDec(t, "totalUpfrontCost", invalidResult.TotalUpfrontCost, "0")
	if invalidResult.BreakEvenUnits != nil {
		t.Fatal("expected nil break-even units when fixed costs are not positive")
	}
	joined := strings.Join(invalidResult.Warnings, " | ")
	for _, want := range []string{"fixed costs", "minimum order quantity", "expected monthly units"} {
		if !strings.Contains(joined, want) {
			t.Errorf("warnings %q missing %q", joined, want)
		}
	}
}

func TestSimulateProfit(t *testing.T) {
	base := profit.SimulationInput{
		Base: profit.ProfitCalculationInput{
			SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: etsyRule(),
		},
		SellingPrices: []decimal.Decimal{d("19.99"), d("29.99")},
		PurchaseCosts: []decimal.Decimal{d("4.20")},
		RefundRates:   []decimal.Decimal{d("0.1"), d("1.5")},
		ExchangeRates: []decimal.Decimal{d("0.9"), d("0")},
		Markets:       []string{"GB"},
		Platforms:     []string{"etsy"},
	}
	result, err := profit.SimulateProfit(base)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Scenarios) != 10 {
		t.Fatalf("scenarios = %d, want 10", len(result.Scenarios))
	}
	if len(result.Sensitivity) != 9 {
		t.Fatalf("sensitivity rows = %d, want 9", len(result.Sensitivity))
	}
	requireDec(t, "base net profit", result.Base.Result.NetProfit, "9.15")
	if result.RequiresConfiguration {
		t.Fatal("expected no placeholder rules")
	}
	if result.Sensitivity[0].Dimension != profit.DimensionSellingPrice || result.Sensitivity[0].Value.(decimal.Decimal).String() != "19.99" {
		t.Fatalf("unexpected first sensitivity row: %+v", result.Sensitivity[0])
	}

	// refund rate 1.5 clamps to 1 and refund allowance equals selling price.
	refundRows := make([]profit.SensitivityRow, 0)
	for _, row := range result.Sensitivity {
		if row.Dimension == profit.DimensionRefundRate {
			refundRows = append(refundRows, row)
		}
	}
	if len(refundRows) != 2 || refundRows[1].Value.(decimal.Decimal).String() != "1" {
		t.Fatalf("unexpected refund rows: %+v", refundRows)
	}

	exchangeRows := make([]profit.SensitivityRow, 0)
	for _, row := range result.Sensitivity {
		if row.Dimension == profit.DimensionExchangeRate {
			exchangeRows = append(exchangeRows, row)
		}
	}
	if len(exchangeRows) != 2 || exchangeRows[1].Value.(decimal.Decimal).String() != "1" {
		t.Fatalf("unexpected exchange rows: %+v", exchangeRows)
	}

	// Temu platform scenarios require an explicit profile.
	temuInput := profit.SimulationInput{
		Base: profit.ProfitCalculationInput{
			SellingPrice: d("20"), Quantity: 1, Costs: baseCosts(), FeeRule: etsyRule(),
		},
		Platforms: []string{"temu"},
	}
	_, err = profit.SimulateProfit(temuInput)
	var profileErr *profit.TemuProfileRequiredError
	if !errors.As(err, &profileErr) {
		t.Fatalf("expected TemuProfileRequiredError, got %v", err)
	}
	temuInput.TemuProfile = "fully-managed"
	temuResult, err := profit.SimulateProfit(temuInput)
	if err != nil {
		t.Fatal(err)
	}
	if !temuResult.RequiresConfiguration {
		t.Fatal("expected Temu placeholder rule to mark requiresConfiguration")
	}

	// Context cancellation is observable by injected fetch callers; guard the
	// context import is used (compile-time check for future fetch tests).
	_ = context.Background()
}
