package customer

import "testing"

func TestNormalizeCountry(t *testing.T) {
	cases := map[string]string{
		"":            "",
		"  ":          "",
		"us":          "US",
		" UK ":        "GB",
		"ZZ":          "",
		"unknown":     "",
		"Worldwide":   "",
		"United States": "US",
		"美国":          "US",
		"Japan":       "JP",
		"Atlantis":    "Atlantis",
	}
	for input, want := range cases {
		if got := NormalizeCountry(input); got != want {
			t.Fatalf("%q: got %q want %q", input, got, want)
		}
	}
}