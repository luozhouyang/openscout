package profit

import "github.com/shopspring/decimal"

// ProductCostProfile mirrors packages/contracts ProductCostProfile.
// Monetary values use decimal.Decimal; JSON marshal/unmarshal follows
// shopspring/decimal (numbers and numeric strings are accepted on input).
type ProductCostProfile struct {
	ProductID        string          `json:"productId,omitempty"`
	PurchaseCost     decimal.Decimal `json:"purchaseCost"`
	ProductionCost   decimal.Decimal `json:"productionCost"`
	PackagingCost    decimal.Decimal `json:"packagingCost"`
	InboundShipping  decimal.Decimal `json:"inboundShipping"`
	OutboundShipping decimal.Decimal `json:"outboundShipping"`
	PlatformFees     decimal.Decimal `json:"platformFees"`
	PaymentFees      decimal.Decimal `json:"paymentFees"`
	AdvertisingCost  decimal.Decimal `json:"advertisingCost"`
	RefundAllowance  decimal.Decimal `json:"refundAllowance"`
	TaxCost          decimal.Decimal `json:"taxCost"`
	OtherCosts       decimal.Decimal `json:"otherCosts"`
	Currency         string          `json:"currency"`
}

// PlatformFeeRule mirrors packages/contracts PlatformFeeRule and also carries
// the optional versioned-rule provenance fields used by the built-in catalog.
type PlatformFeeRule struct {
	PlatformID          string           `json:"platformId"`
	MarketID            string           `json:"marketId"`
	EffectiveFrom       string           `json:"effectiveFrom"`
	EffectiveTo         string           `json:"effectiveTo,omitempty"`
	TransactionFeeRate  *decimal.Decimal `json:"transactionFeeRate,omitempty"`
	PaymentFeeRate      *decimal.Decimal `json:"paymentFeeRate,omitempty"`
	FixedPaymentFee     *decimal.Decimal `json:"fixedPaymentFee,omitempty"`
	ListingFee          *decimal.Decimal `json:"listingFee,omitempty"`
	ReferralFeeRate     *decimal.Decimal `json:"referralFeeRate,omitempty"`
	AdvertisingFeeModel string           `json:"advertisingFeeModel,omitempty"`
	SourceURL           string           `json:"sourceUrl,omitempty"`
	VerifiedAt          string           `json:"verifiedAt,omitempty"`

	// Versioned / Temu-specific metadata.
	Confidence            string `json:"confidence,omitempty"`
	Notes                 string `json:"notes,omitempty"`
	RequiresConfiguration bool   `json:"requiresConfiguration,omitempty"`
	Profile               string `json:"profile,omitempty"`
	SettlementModel       string `json:"settlementModel,omitempty"`
	FulfillmentModel      string `json:"fulfillmentModel,omitempty"`
}

type ProfitCalculationInput struct {
	SellingPrice    decimal.Decimal    `json:"sellingPrice"`
	Quantity        int                `json:"quantity"`
	Costs           ProductCostProfile `json:"costs"`
	FeeRule         PlatformFeeRule    `json:"feeRule"`
	QuoteID         string             `json:"quoteId,omitempty"`
	QuoteEvidenceID string             `json:"quoteEvidenceId,omitempty"`
}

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

type ProfitCalculationWarning struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	Platform string `json:"platform"`
	Market   string `json:"market"`
}

// ProfitCalculationResultWithDiagnostics is the calculator output including
// placeholder-rule diagnostics. Field names align with the TS contract.
type ProfitCalculationResultWithDiagnostics struct {
	ProfitCalculationResult
	RequiresConfiguration bool                       `json:"requiresConfiguration"`
	Warnings              []ProfitCalculationWarning `json:"warnings"`
}

type CalculateProfitOptions struct {
	// AllowPlaceholderFeeRules opts in to computing with rules whose rates are
	// placeholders. Without it the calculator returns FeeRuleRequiresConfigurationError.
	AllowPlaceholderFeeRules bool
}

type ProfitPaybackInput struct {
	NetProfitPerUnit      decimal.Decimal  `json:"netProfitPerUnit"`
	PurchaseCostPerUnit   decimal.Decimal  `json:"purchaseCostPerUnit"`
	FixedCosts            decimal.Decimal  `json:"fixedCosts"`
	MinimumOrderQuantity  int              `json:"minimumOrderQuantity"`
	ExpectedMonthlyUnits  *decimal.Decimal `json:"expectedMonthlyUnits,omitempty"`
	Currency              string           `json:"currency"`
	ReportingExchangeRate *decimal.Decimal `json:"reportingExchangeRate,omitempty"`
}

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
