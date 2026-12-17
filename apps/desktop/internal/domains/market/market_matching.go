package market

import "strings"

type Definition struct {
	ID          string `json:"id"`
	CountryCode string `json:"countryCode"`
	Name        string `json:"name"`
	Currency    string `json:"currency"`
	Language    string `json:"language,omitempty"`
}

var Definitions = map[string]Definition{
	"US": {CountryCode: "US", Name: "United States", Currency: "USD", Language: "en"},
	"GB": {CountryCode: "GB", Name: "United Kingdom", Currency: "GBP", Language: "en"},
	"UK": {CountryCode: "GB", Name: "United Kingdom", Currency: "GBP", Language: "en"},
	"DE": {CountryCode: "DE", Name: "Germany", Currency: "EUR", Language: "de"},
	"FR": {CountryCode: "FR", Name: "France", Currency: "EUR", Language: "fr"},
	"CA": {CountryCode: "CA", Name: "Canada", Currency: "CAD", Language: "en"},
	"AU": {CountryCode: "AU", Name: "Australia", Currency: "AUD", Language: "en"},
	"SG": {CountryCode: "SG", Name: "Singapore", Currency: "SGD", Language: "en"},
}

func Resolve(raw string) (Definition, bool) {
	key := strings.ToUpper(strings.TrimSpace(raw))
	if key == "" {
		return Definition{}, false
	}
	def, ok := Definitions[key]
	if !ok {
		return Definition{}, false
	}
	def.ID = key
	return def, true
}

type Listing struct {
	MarketID string `json:"marketId,omitempty"`
	Currency string `json:"currency,omitempty"`
}

type Match string

const (
	MatchMatched Match = "matched"
	MatchLegacy  Match = "legacy"
	MatchOther   Match = "other"
)

// MatchesListing mirrors the TS shared resolver: tagged listings must match the
// market (GB/UK alias); untagged rows fall back by currency.
func MatchesListing(listing Listing, market Definition) Match {
	code := strings.ToUpper(strings.TrimSpace(listing.MarketID))
	if code == "" {
		if strings.EqualFold(strings.TrimSpace(listing.Currency), strings.TrimSpace(market.Currency)) {
			return MatchLegacy
		}
		return MatchOther
	}
	marketKey := strings.ToUpper(strings.TrimSpace(market.ID))
	var aliases []string
	if marketKey == "GB" || marketKey == "UK" {
		aliases = []string{"GB", "UK"}
	} else {
		country := market.CountryCode
		if strings.TrimSpace(country) == "" {
			country = market.ID
		}
		aliases = []string{strings.ToUpper(strings.TrimSpace(country))}
	}
	for _, alias := range aliases {
		if code == alias {
			return MatchMatched
		}
	}
	return MatchOther
}