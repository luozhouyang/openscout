package data

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
)

func floatPtr(v float64) *float64 { return &v }
func intPtr(v int) *int           { return &v }

func TestCleanTextAndWhitespace(t *testing.T) {
	tests := []struct {
		name string
		in   string
		opts TextNormalizeOptions
		want string
	}{
		{
			name: "collapse unicode whitespace",
			in:   " \t Botanical\u00a0\u00a0Wall\n\nArt  ",
			opts: TextNormalizeOptions{CollapseWhitespace: true},
			want: "Botanical Wall Art",
		},
		{
			name: "nfkc and case fold",
			in:   "  Cafe\u0301  BETA  ",
			opts: TextNormalizeOptions{NormalizeUnicode: true, CaseFold: true, CollapseWhitespace: true},
			want: "café beta",
		},
		{
			name: "full case fold sharp s",
			in:   "Straße",
			opts: TextNormalizeOptions{NormalizeUnicode: true, CaseFold: true},
			want: "strasse",
		},
		{
			name: "line endings and control stripping",
			in:   "line1\r\nline2\rline3\x00\x07",
			opts: TextNormalizeOptions{NormalizeLineEndings: true, StripControl: true},
			want: "line1\nline2\nline3",
		},
		{
			name: "clean display text",
			in:   "  Cafe\u0301\t Wall  ",
			opts: TextNormalizeOptions{NormalizeLineEndings: true, StripControl: true, NormalizeUnicode: true, CollapseWhitespace: true},
			want: "Café Wall",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CleanText(tc.in, tc.opts); got != tc.want {
				t.Fatalf("CleanText() = %q, want %q", got, tc.want)
			}
		})
	}
	if got := NormalizeKey("  STRASSE\tStraße "); got != "strasse strasse" {
		t.Fatalf("NormalizeKey() = %q", got)
	}
	if got := NormalizeKey("   "); got != "" {
		t.Fatalf("blank NormalizeKey() = %q, want empty", got)
	}
}

func TestParsePrice(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		hint string
		want *ParsedPrice
	}{
		{"dollar", "$19.99", "", &ParsedPrice{19.99, "USD"}},
		{"usd thousands", "US$1,234.56", "", &ParsedPrice{1234.56, "USD"}},
		{"euro locale", "1.234,56 €", "", &ParsedPrice{1234.56, "EUR"}},
		{"pound", "£12.00", "", &ParsedPrice{12, "GBP"}},
		{"yen grouping", "¥1,200", "", &ParsedPrice{1200, "JPY"}},
		{"hint upper", "19.99", "eur", &ParsedPrice{19.99, "EUR"}},
		{"three decimals usd", "$19.999", "", &ParsedPrice{19.999, "USD"}},
		{"three decimals hint usd", "1.234", "usd", &ParsedPrice{1.234, "USD"}},
		{"three digits eur grouping", "1.234", "eur", &ParsedPrice{1234, "EUR"}},
		{"comma grouping", "$1,234", "", &ParsedPrice{1234, "USD"}},
		{"repeated dot grouping", "$1.234.567", "", &ParsedPrice{1234567, "USD"}},
		{"repeated dot hint", "1.234.567", "usd", &ParsedPrice{1234567, "USD"}},
		{"yen dot grouping", "¥1.200", "", &ParsedPrice{1200, "JPY"}},
		{"non price", "Free shipping", "", nil},
		{"negative", "$-5.00", "", nil},
		{"empty", "", "", nil},
		{"unknown hint", "19.99", "zzz", nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := ParsePrice(tc.raw, tc.hint)
			if tc.want == nil {
				if ok {
					t.Fatalf("ParsePrice(%q) = %+v, want not ok", tc.raw, got)
				}
				return
			}
			if !ok {
				t.Fatalf("ParsePrice(%q) not ok", tc.raw)
			}
			if got.Currency != tc.want.Currency || math.Abs(got.Amount-tc.want.Amount) > 1e-9 {
				t.Fatalf("ParsePrice(%q) = %+v, want %+v", tc.raw, got, *tc.want)
			}
		})
	}
}

func TestCanonicalizeURL(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"https://www.example.com/products/42?utm_source=newsletter&utm_medium=email&gclid=abc&fbclid=def&color=red#reviews", "https://www.example.com/products/42?color=red"},
		{"https://example.com/p?UTM_Source=a&utm_source=b&gclid=1&fbclid=2&tag=x&tag=y", "https://example.com/p?tag=x&tag=y"},
		{"https://example.com/p?utm_source=x", "https://example.com/p"},
		{"https://example.com/search?q=desk+lamp&page=2", "https://example.com/search?q=desk+lamp&page=2"},
		{"https://Example.COM:443", "https://example.com/"},
		{"https://example.com:8443/p#frag", "https://example.com:8443/p"},
		{"not a url", "not a url"},
	}
	for _, tc := range tests {
		if got := CanonicalizeURL(tc.in); got != tc.want {
			t.Errorf("CanonicalizeURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if IsHTTPURL("not a url") || IsHTTPURL("ftp://example.com/a") || !IsHTTPURL("https://example.com/a") {
		t.Fatal("IsHTTPURL mismatch")
	}
}

func TestNormalizeListing(t *testing.T) {
	raw := AdapterListing{
		Platform:    "Etsy",
		ExternalID:  " 123 ",
		Title:       "  Botanical   Wall   Art ",
		Description: "  A printable   poster.  ",
		URL:         "https://www.etsy.com/listing/123?utm_source=newsletter&utm_medium=email#gallery",
		Price:       StringPrice("1.234,56 €"),
		Currency:    "eur",
		Rating:      floatPtr(4.8),
		ReviewCount: intPtr(91),
		Seller:      &AdapterSeller{ExternalID: " shop-1 ", Name: " Green Studio "},
		Images: []string{
			"https://img.example.com/a.jpg?utm_source=x",
			"https://img.example.com/a.jpg?utm_source=x",
			"https://img.example.com/b.jpg",
			"not-a-url",
		},
		Category:       " Wall Decor ",
		Attributes:     map[string]any{"tags": []string{"botanical"}},
		PlatformFields: map[string]any{"shopName": "Green Studio"},
		Source: &AdapterSource{
			SourceURL:        "https://www.etsy.com/listing/123?utm_source=newsletter",
			CollectedAt:      "2026-12-07T00:00:00.000Z",
			ExtractionMethod: "dom",
		},
	}
	listing := NormalizeListing(raw, NormalizeOptions{})
	checks := []struct {
		name string
		got  any
		want any
	}{
		{"platform", listing.Platform, "etsy"},
		{"externalId", listing.ExternalID, "123"},
		{"title", listing.Title, "Botanical Wall Art"},
		{"description", listing.Description, "A printable poster."},
		{"url", listing.URL, "https://www.etsy.com/listing/123"},
		{"price", listing.Price, &ListingPrice{Amount: 1234.56, Currency: "EUR"}},
		{"category", listing.Category, "Wall Decor"},
		{"seller", listing.Seller, &ListingSellerRef{ExternalID: "shop-1", Name: "Green Studio"}},
		{"sourceUrl", listing.Source.SourceURL, "https://www.etsy.com/listing/123"},
		{"collectedAt", listing.Source.CollectedAt, "2026-12-07T00:00:00.000Z"},
		{"extractionMethod", listing.Source.ExtractionMethod, "dom"},
		{"images", listing.Images, []string{"https://img.example.com/a.jpg", "https://img.example.com/b.jpg"}},
		{"rating", *listing.Rating, 4.8},
		{"reviewCount", *listing.ReviewCount, 91},
	}
	for _, check := range checks {
		if !reflect.DeepEqual(check.got, check.want) {
			t.Errorf("%s = %#v, want %#v", check.name, check.got, check.want)
		}
	}
	if got := listing.Attributes["tags"]; !reflect.DeepEqual(got, []any{"botanical"}) {
		t.Errorf("attributes.tags = %#v", got)
	}
	if got := listing.Attributes["shopName"]; got != "Green Studio" {
		t.Errorf("attributes.shopName = %#v", got)
	}
}

func TestNormalizeListingSupportsNumericAndNestedObjectPricesFromJSON(t *testing.T) {
	var numeric AdapterListing
	if err := json.Unmarshal([]byte(`{"platform":"ebay","externalId":"x1","title":"Camera","url":"https://www.ebay.com/itm/x1","price":19.99,"currency":"usd"}`), &numeric); err != nil {
		t.Fatal(err)
	}
	listing := NormalizeListing(numeric, NormalizeOptions{})
	if listing.Price == nil || listing.Price.Amount != 19.99 || listing.Price.Currency != "USD" {
		t.Fatalf("numeric price = %+v", listing.Price)
	}
	if listing.Images == nil || len(listing.Images) != 0 {
		t.Fatalf("images = %#v, want empty non-nil", listing.Images)
	}
	if listing.Attributes == nil || len(listing.Attributes) != 0 {
		t.Fatalf("attributes = %#v, want empty map", listing.Attributes)
	}
	if listing.Source.ExtractionMethod != "adapter" {
		t.Fatalf("extractionMethod = %q", listing.Source.ExtractionMethod)
	}

	var nested AdapterListing
	if err := json.Unmarshal([]byte(`{"platform":"etsy","externalId":"123","title":"Wall art","url":"https://www.etsy.com/listing/123","price":{"amount":24,"currency":"USD"}}`), &nested); err != nil {
		t.Fatal(err)
	}
	if got := NormalizeListing(nested, NormalizeOptions{}).Price; got == nil || *got != (ListingPrice{24, "USD"}) {
		t.Fatalf("nested price = %+v", got)
	}
}

func TestNormalizeListingDropsInvalidOptionalFieldsAndPreservesExplicitZero(t *testing.T) {
	raw := AdapterListing{
		Platform:    "etsy",
		ExternalID:  "x2",
		Title:       "Poster",
		URL:         "https://www.etsy.com/listing/x2",
		Rating:      floatPtr(9),
		ReviewCount: intPtr(-1),
		Price:       StringPrice("Free shipping"),
	}
	listing := NormalizeListing(raw, NormalizeOptions{})
	if listing.Rating != nil || listing.ReviewCount != nil || listing.Price != nil {
		t.Fatalf("expected invalid optional fields omitted: %+v", listing)
	}
	encoded, err := json.Marshal(listing)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{`"price"`, `"rating"`, `"reviewCount"`} {
		if strings.Contains(string(encoded), field) {
			t.Errorf("JSON %s should omit missing %s", encoded, field)
		}
	}

	zero := NormalizeListing(AdapterListing{
		Platform:    "etsy",
		ExternalID:  "zero",
		Title:       "Explicit zero",
		URL:         "https://www.etsy.com/listing/zero",
		Price:       NumberPrice(0),
		Rating:      floatPtr(0),
		ReviewCount: intPtr(0),
	}, NormalizeOptions{})
	if zero.Price == nil || zero.Price.Amount != 0 || zero.Rating == nil || *zero.Rating != 0 || zero.ReviewCount == nil || *zero.ReviewCount != 0 {
		t.Fatalf("explicit zero was lost: %+v", zero)
	}
}

func TestNormalizeListingRejectsInvalidPriceShapes(t *testing.T) {
	base := AdapterListing{
		Platform:   "etsy",
		ExternalID: "123",
		Title:      "Wall art",
		URL:        "https://www.etsy.com/listing/123",
	}
	variants := []*PriceInput{
		nil,
		{Kind: PriceKindObject, Amount: 10, AmountValid: true},
		ObjectPrice(math.Inf(1), "USD"),
		{Kind: PriceKindObject, AmountValid: false},
		{Kind: PriceKindInvalid},
	}
	for i, price := range variants {
		raw := base
		raw.Price = price
		if got := NormalizeListing(raw, NormalizeOptions{}).Price; got != nil {
			t.Errorf("variant %d produced price %+v", i, got)
		}
	}
	var fromJSON AdapterListing
	if err := json.Unmarshal([]byte(`{"platform":"etsy","externalId":"123","title":"Wall art","url":"https://www.etsy.com/listing/123","price":{"amount":"10","currency":"USD"}}`), &fromJSON); err != nil {
		t.Fatal(err)
	}
	if got := NormalizeListing(fromJSON, NormalizeOptions{}).Price; got != nil {
		t.Fatalf("invalid object amount produced %+v", got)
	}
	var nullPrice AdapterListing
	if err := json.Unmarshal([]byte(`{"platform":"etsy","externalId":"123","title":"Wall art","url":"https://www.etsy.com/listing/123","price":null}`), &nullPrice); err != nil {
		t.Fatal(err)
	}
	if got := NormalizeListing(nullPrice, NormalizeOptions{}).Price; got != nil {
		t.Fatalf("null price produced %+v", got)
	}
}

func TestSyntheticExternalIDStableAcrossPriceAndBlankIds(t *testing.T) {
	raw := AdapterListing{
		Platform: "Etsy",
		Title:    "  Botanical   Wall   Art ",
		URL:      "https://www.etsy.com/listing/123?utm_source=x",
		Price:    StringPrice("1.234,56 €"),
		Currency: "eur",
		Seller:   &AdapterSeller{ExternalID: " shop-1 "},
	}
	first := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	raw.ExternalID = "   "
	second := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	raw.Price = NumberPrice(99)
	repriced := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	raw.URL = "https://www.etsy.com/listing/999"
	other := NormalizeListing(raw, NormalizeOptions{Now: "2026-12-07T00:00:00.000Z"})
	if !strings.HasPrefix(first.ExternalID, "synth-") || len(first.ExternalID) != len("synth-")+32 {
		t.Fatalf("synthetic id shape = %q", first.ExternalID)
	}
	if second.ExternalID != first.ExternalID || repriced.ExternalID != first.ExternalID {
		t.Fatalf("synthetic id not stable: %q %q %q", first.ExternalID, second.ExternalID, repriced.ExternalID)
	}
	if other.ExternalID == first.ExternalID {
		t.Fatalf("different URL collapsed to same synthetic id %q", other.ExternalID)
	}
	// Hard-coded golden to keep the SHA-256 field order aligned with TS.
	expectedIdentity := "etsy\u0001https://www.etsy.com/listing/123\u0001botanical wall art\u0001shop-1"
	sum := sha256.Sum256([]byte(expectedIdentity))
	want := "synth-" + hex.EncodeToString(sum[:])[:32]
	if first.ExternalID != want {
		t.Fatalf("synthetic id = %q, want %q", first.ExternalID, want)
	}
}

func TestNormalizeRankKindAndSearchFields(t *testing.T) {
	raw := AdapterListing{
		Platform:         "etsy",
		ExternalID:       "x",
		Title:            "T",
		URL:              "https://www.etsy.com/listing/x",
		SearchPosition:   intPtr(2),
		SearchResultType: "organic",
		RankKind:         "search_position",
	}
	listing := NormalizeListing(raw, NormalizeOptions{})
	if listing.RankKind != "search_position" || listing.SearchPosition == nil || *listing.SearchPosition != 2 || listing.SearchResultType != "organic" {
		t.Fatalf("rank fields = %+v", listing)
	}
	raw.RankKind = "guessed_rank"
	if got := NormalizeListing(raw, NormalizeOptions{}).RankKind; got != "" {
		t.Fatalf("unknown rankKind kept: %q", got)
	}
	raw.RankKind = "   "
	if got := NormalizeListing(raw, NormalizeOptions{}).RankKind; got != "" {
		t.Fatalf("blank rankKind kept: %q", got)
	}
	raw.SearchPosition = intPtr(0)
	if got := NormalizeListing(raw, NormalizeOptions{}).SearchPosition; got != nil {
		t.Fatalf("non-positive searchPosition kept: %v", *got)
	}
}
