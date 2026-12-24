package profit

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/shopspring/decimal"
)

type FeeRuleConfidence string

const (
	ConfidenceDefaultEstimate FeeRuleConfidence = "default-estimate"
	ConfidenceVerified        FeeRuleConfidence = "verified"
)

type TemuFeeProfile string

const (
	TemuProfileFullyManaged TemuFeeProfile = "fully-managed"
	TemuProfileSemiManaged  TemuFeeProfile = "semi-managed"
	TemuProfileLocalSeller  TemuFeeProfile = "local-seller"
	DefaultTemuFeeProfile                  = TemuProfileFullyManaged
)

// FeeRuleRequiresConfigurationError is raised when a caller tries to calculate
// with a rule that explicitly declares its rates are placeholders.
type FeeRuleRequiresConfigurationError struct {
	Platform string
	Market   string
}

func (e *FeeRuleRequiresConfigurationError) Error() string {
	return fmt.Sprintf(
		"Fee rule for platform %q, market %q requires configuration; its rates are placeholders and must not be treated as final.",
		e.Platform, e.Market,
	)
}

// FeeRuleNotFoundError is raised when no rule is effective for a
// platform/market/date combination.
type FeeRuleNotFoundError struct {
	Message string
}

func (e *FeeRuleNotFoundError) Error() string { return e.Message }

func feeRuleRequiresConfiguration(rule PlatformFeeRule) bool {
	return rule.RequiresConfiguration
}

func feeRuleConfidence(rule PlatformFeeRule) *FeeRuleConfidence {
	switch FeeRuleConfidence(rule.Confidence) {
	case ConfidenceDefaultEstimate:
		c := ConfidenceDefaultEstimate
		return &c
	case ConfidenceVerified:
		c := ConfidenceVerified
		return &c
	default:
		return nil
	}
}

// EffectiveFeeModel is the normalized precedence-resolved fee model shared by
// the calculator and break-even helper.
type EffectiveFeeModel struct {
	TransactionFeeRate         decimal.Decimal
	PaymentFeeRate             decimal.Decimal
	ReferralFeeRate            decimal.Decimal
	PercentageFeeRate          decimal.Decimal
	FixedPaymentFee            decimal.Decimal
	ListingFee                 decimal.Decimal
	PlatformFeeOverridePerUnit *decimal.Decimal
	PaymentFeeOverridePerUnit  *decimal.Decimal
	UsesRulePlatformFees       bool
	UsesRulePaymentFees        bool
}

// resolveEffectiveFeeModel applies percentage/fixed/listing rule components
// unless explicit non-zero per-unit platformFees/paymentFees override them.
func resolveEffectiveFeeModel(costs ProductCostProfile, feeRule PlatformFeeRule) EffectiveFeeModel {
	platformOverride := perUnitMoney(costs.PlatformFees)
	paymentOverride := perUnitMoney(costs.PaymentFees)
	usesRulePlatformFees := platformOverride.IsZero()
	usesRulePaymentFees := paymentOverride.IsZero()

	model := EffectiveFeeModel{
		UsesRulePlatformFees: usesRulePlatformFees,
		UsesRulePaymentFees:  usesRulePaymentFees,
	}

	if usesRulePlatformFees {
		model.TransactionFeeRate = finiteRatePtr(feeRule.TransactionFeeRate)
		model.ReferralFeeRate = finiteRatePtr(feeRule.ReferralFeeRate)
		model.ListingFee = finiteMoneyPtr(feeRule.ListingFee)
	} else {
		override := platformOverride
		model.PlatformFeeOverridePerUnit = &override
	}

	if usesRulePaymentFees {
		model.PaymentFeeRate = finiteRatePtr(feeRule.PaymentFeeRate)
		model.FixedPaymentFee = finiteMoneyPtr(feeRule.FixedPaymentFee)
	} else {
		override := paymentOverride
		model.PaymentFeeOverridePerUnit = &override
	}

	model.PercentageFeeRate = model.TransactionFeeRate.Add(model.ReferralFeeRate).Add(model.PaymentFeeRate)
	return model
}

type ResolveFeeRuleOptions struct {
	// Profile is the Temu cooperation model. Ignored for other platforms.
	Profile string
	// Rules replaces the built-in catalog when non-nil (an empty non-nil
	// slice means no rules are available, matching TS options.rules = []).
	Rules []PlatformFeeRule
}

type ResolvedFeeRule struct {
	Rule                  PlatformFeeRule
	RequiresConfiguration bool
	Confidence            *FeeRuleConfidence
}

var (
	etsyMarkets = []string{"US", "GB", "DE", "FR", "CA", "AU"}
	temuMarkets = []string{"US", "GB", "DE", "FR", "CA", "AU"}
)

const (
	etsyFeesURL      = "https://www.etsy.com/legal/fees/"
	temuSellerURL    = "https://seller.temu.com/"
	defaultEtsyNotes = "Default estimate from the architecture example, not an independently verified " +
		"Etsy rate card for this market. `verifiedAt` records when the estimate was " +
		"recorded, not independent verification. Replace with a verified rule from the " +
		"fee_profiles table."
	defaultTemuNotes = "Temu economics are settlement-based rather than a simple percentage of the listing " +
		"price. Defaults are intentionally zero to avoid fabricating official rates; replace " +
		"this rule or use explicit per-unit platformFees/paymentFees before relying on results."
)

func dec(s string) *decimal.Decimal {
	d := decimal.RequireFromString(s)
	return &d
}

func makeEtsyRule(market, effectiveFrom, effectiveTo, verifiedAt string) PlatformFeeRule {
	return PlatformFeeRule{
		PlatformID:         "etsy",
		MarketID:           market,
		EffectiveFrom:      effectiveFrom,
		EffectiveTo:        effectiveTo,
		TransactionFeeRate: dec("0.065"),
		PaymentFeeRate:     dec("0.03"),
		FixedPaymentFee:    dec("0.25"),
		ListingFee:         dec("0.2"),
		SourceURL:          etsyFeesURL,
		VerifiedAt:         verifiedAt,
		Confidence:         string(ConfidenceDefaultEstimate),
		Notes:              defaultEtsyNotes,
	}
}

type temuProfileConfig struct {
	profile          string
	settlementModel  string
	fulfillmentModel string
}

var temuProfileConfigs = []temuProfileConfig{
	{profile: string(TemuProfileFullyManaged), settlementModel: "platform-settled", fulfillmentModel: "platform-fulfilled"},
	{profile: string(TemuProfileSemiManaged), settlementModel: "seller-settled", fulfillmentModel: "seller-fulfilled"},
	{profile: string(TemuProfileLocalSeller), settlementModel: "seller-settled", fulfillmentModel: "seller-fulfilled"},
}

func makeTemuRule(market string, profile temuProfileConfig, effectiveFrom, effectiveTo, verifiedAt string) PlatformFeeRule {
	return PlatformFeeRule{
		PlatformID:            "temu",
		MarketID:              market,
		Profile:               profile.profile,
		SettlementModel:       profile.settlementModel,
		FulfillmentModel:      profile.fulfillmentModel,
		RequiresConfiguration: true,
		EffectiveFrom:         effectiveFrom,
		EffectiveTo:           effectiveTo,
		TransactionFeeRate:    dec("0"),
		PaymentFeeRate:        dec("0"),
		FixedPaymentFee:       dec("0"),
		ListingFee:            dec("0"),
		ReferralFeeRate:       dec("0"),
		SourceURL:             temuSellerURL,
		VerifiedAt:            verifiedAt,
		Confidence:            string(ConfidenceDefaultEstimate),
		Notes:                 defaultTemuNotes,
	}
}

var builtInFeeRules = func() []PlatformFeeRule {
	rules := make([]PlatformFeeRule, 0, len(etsyMarkets)*2+len(temuMarkets)*len(temuProfileConfigs)*2)
	for _, market := range etsyMarkets {
		rules = append(rules,
			makeEtsyRule(market, "2024-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z"),
			makeEtsyRule(market, "2026-01-01T00:00:00.000Z", "", "2026-01-01T00:00:00.000Z"),
		)
	}
	for _, market := range temuMarkets {
		for _, profile := range temuProfileConfigs {
			rules = append(rules,
				makeTemuRule(market, profile, "2024-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z"),
				makeTemuRule(market, profile, "2026-01-01T00:00:00.000Z", "", "2026-01-01T00:00:00.000Z"),
			)
		}
	}
	return rules
}()

func normalizePlatform(platform string) string {
	return strings.ToLower(strings.TrimSpace(platform))
}

func normalizeMarket(market string) string {
	return strings.ToUpper(strings.TrimSpace(market))
}

func parseRuleDate(value string) (time.Time, bool) {
	if value == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return t.UTC(), true
	}
	if t, err := time.Parse(time.RFC3339, value); err == nil {
		return t.UTC(), true
	}
	return time.Time{}, false
}

func isRuleEffective(rule PlatformFeeRule, at time.Time) bool {
	from, ok := parseRuleDate(rule.EffectiveFrom)
	if !ok || from.After(at) {
		return false
	}
	if rule.EffectiveTo == "" {
		return true
	}
	to, ok := parseRuleDate(rule.EffectiveTo)
	if !ok {
		return false
	}
	return at.Before(to)
}

// matchesProfile mirrors TS: configured DB rows without a profile are usable
// for any requested Temu profile; only explicit profiles are filtered.
func matchesProfile(rule PlatformFeeRule, platform string, profile string) bool {
	if platform != "temu" {
		return true
	}
	if rule.Profile == "" {
		return true
	}
	return rule.Profile == profile
}

func selectFeeRule(platform, market, at string, options ResolveFeeRuleOptions) (PlatformFeeRule, error) {
	normalizedPlatform := normalizePlatform(platform)
	normalizedMarket := normalizeMarket(market)

	if normalizedPlatform == "" {
		return PlatformFeeRule{}, &FeeRuleNotFoundError{Message: "Fee rule platform must not be empty."}
	}
	if normalizedMarket == "" {
		return PlatformFeeRule{}, &FeeRuleNotFoundError{Message: fmt.Sprintf("Fee rule market must not be empty for platform %q.", normalizedPlatform)}
	}

	atTime, ok := parseRuleDate(at)
	if !ok {
		return PlatformFeeRule{}, &FeeRuleNotFoundError{Message: fmt.Sprintf("Invalid fee-rule effective date %q for platform %q.", at, normalizedPlatform)}
	}

	profile := ""
	if normalizedPlatform == "temu" {
		if options.Profile != "" {
			profile = options.Profile
		} else {
			profile = string(DefaultTemuFeeProfile)
		}
	}

	catalog := options.Rules
	if catalog == nil {
		catalog = builtInFeeRules
	}

	candidates := make([]PlatformFeeRule, 0, len(catalog))
	for _, rule := range catalog {
		if normalizePlatform(rule.PlatformID) != normalizedPlatform {
			continue
		}
		if normalizeMarket(rule.MarketID) != normalizedMarket {
			continue
		}
		if !isRuleEffective(rule, atTime) {
			continue
		}
		if profile != "" && !matchesProfile(rule, normalizedPlatform, profile) {
			continue
		}
		candidates = append(candidates, rule)
	}

	if len(candidates) == 0 {
		profileLabel := ""
		if profile != "" {
			profileLabel = fmt.Sprintf(" (profile %q)", profile)
		}
		return PlatformFeeRule{}, &FeeRuleNotFoundError{Message: fmt.Sprintf(
			"No effective fee rule for platform %q%s, market %q at %q.",
			normalizedPlatform, profileLabel, normalizedMarket, at,
		)}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		left := candidates[i]
		right := candidates[j]
		leftFrom, _ := parseRuleDate(left.EffectiveFrom)
		rightFrom, _ := parseRuleDate(right.EffectiveFrom)
		if !leftFrom.Equal(rightFrom) {
			return rightFrom.After(leftFrom)
		}
		leftVerified, leftOK := parseRuleDate(left.VerifiedAt)
		if !leftOK {
			leftVerified = time.Unix(0, 0).UTC()
		}
		rightVerified, rightOK := parseRuleDate(right.VerifiedAt)
		if !rightOK {
			rightVerified = time.Unix(0, 0).UTC()
		}
		return rightVerified.After(leftVerified)
	})

	return candidates[0], nil
}

func ResolveFeeRuleWithDetails(platform, market, at string, options ResolveFeeRuleOptions) (ResolvedFeeRule, error) {
	rule, err := selectFeeRule(platform, market, at, options)
	if err != nil {
		return ResolvedFeeRule{}, err
	}
	return ResolvedFeeRule{
		Rule:                  rule,
		RequiresConfiguration: feeRuleRequiresConfiguration(rule),
		Confidence:            feeRuleConfidence(rule),
	}, nil
}

func ResolveFeeRule(platform, market, at string, options ResolveFeeRuleOptions) (PlatformFeeRule, error) {
	details, err := ResolveFeeRuleWithDetails(platform, market, at, options)
	if err != nil {
		return PlatformFeeRule{}, err
	}
	return details.Rule, nil
}
