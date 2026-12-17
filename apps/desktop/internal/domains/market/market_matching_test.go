package market

import "testing"

func TestResolveMarketDefinition(t *testing.T) {
	sg, ok := Resolve(" sg ")
	if !ok || sg.ID != "SG" || sg.Currency != "SGD" {
		t.Fatalf("unexpected SG: %+v ok=%v", sg, ok)
	}
	uk, ok := Resolve("UK")
	if !ok || uk.ID != "UK" || uk.CountryCode != "GB" || uk.Currency != "GBP" {
		t.Fatalf("unexpected UK: %+v", uk)
	}
	for _, raw := range []string{"", "   ", "JP"} {
		if _, ok := Resolve(raw); ok {
			t.Fatalf("expected %q to be unresolved", raw)
		}
	}
}

func TestMatchesListing(t *testing.T) {
	sg, _ := Resolve("SG")
	us, _ := Resolve("US")
	ca, _ := Resolve("CA")
	gb, _ := Resolve("GB")
	uk, _ := Resolve("UK")

	cases := []struct {
		name    string
		listing Listing
		market  Definition
		want    Match
	}{
		{"sg tagged", Listing{MarketID: "sg", Currency: "SGD"}, sg, MatchMatched},
		{"sg legacy", Listing{Currency: "SGD"}, sg, MatchLegacy},
		{"sg usd legacy", Listing{Currency: "USD"}, sg, MatchOther},
		{"sg wrong tag", Listing{MarketID: "US", Currency: "SGD"}, sg, MatchOther},
		{"ca tag in us", Listing{MarketID: "CA", Currency: "USD"}, us, MatchOther},
		{"us tag in ca", Listing{MarketID: "US", Currency: "CAD"}, ca, MatchOther},
		{"us matched", Listing{MarketID: "US", Currency: "USD"}, us, MatchMatched},
		{"ca matched", Listing{MarketID: "CA", Currency: "CAD"}, ca, MatchMatched},
		{"legacy usd in ca", Listing{Currency: "USD"}, ca, MatchOther},
		{"uk alias in gb", Listing{MarketID: "UK", Currency: "GBP"}, gb, MatchMatched},
		{"gb alias in uk", Listing{MarketID: "GB", Currency: "GBP"}, uk, MatchMatched},
		{"gb legacy", Listing{Currency: "GBP"}, gb, MatchLegacy},
		{"empty", Listing{}, us, MatchOther},
		{"blank currency", Listing{Currency: "   "}, us, MatchOther},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := MatchesListing(tc.listing, tc.market); got != tc.want {
				t.Fatalf("got %s want %s", got, tc.want)
			}
		})
	}
}