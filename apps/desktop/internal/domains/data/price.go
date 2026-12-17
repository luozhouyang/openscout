package data

import (
	"math"
	"strconv"
	"strings"
	"unicode"
)

// ParsedPrice is a locale-aware price parse result.
type ParsedPrice struct {
	Amount   float64 `json:"amount"`
	Currency string  `json:"currency"`
}

var currencyCodes = []string{
	"USD", "EUR", "GBP", "JPY", "CNY", "CAD", "AUD", "NZD", "INR", "BRL",
	"MXN", "KRW", "SEK", "NOK", "DKK", "CHF", "PLN", "SGD", "HKD", "TWD",
	"TRY", "ZAR",
}

var symbolCurrencies = []struct {
	symbol   string
	currency string
}{
	{"US$", "USD"},
	{"CA$", "CAD"},
	{"C$", "CAD"},
	{"A$", "AUD"},
	{"AU$", "AUD"},
	{"NZ$", "NZD"},
	{"R$", "BRL"},
	{"MX$", "MXN"},
	{"HK$", "HKD"},
	{"S$", "SGD"},
	{"€", "EUR"},
	{"£", "GBP"},
	{"¥", "JPY"},
	{"￥", "CNY"},
	{"₹", "INR"},
	{"₩", "KRW"},
	{"₽", "RUB"},
	{"₺", "TRY"},
	{"$", "USD"},
}

var zeroDecimalCurrencies = map[string]bool{"JPY": true, "KRW": true}

var commaDecimalCurrencies = map[string]bool{
	"EUR": true, "BRL": true, "TRY": true, "PLN": true,
	"SEK": true, "NOK": true, "DKK": true, "RUB": true,
}

func isValidCurrencyCode(value string) bool {
	if len(value) != 3 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
			return false
		}
	}
	return true
}

func currencyFromCode(text string) string {
	upper := strings.ToUpper(text)
	for _, code := range currencyCodes {
		if containsCodeToken(upper, code) {
			return code
		}
	}
	return ""
}

func containsCodeToken(upper, code string) bool {
	start := 0
	for {
		idx := strings.Index(upper[start:], code)
		if idx < 0 {
			return false
		}
		idx += start
		beforeOK := idx == 0 || !isASCIIUpper(upper[idx-1])
		afterIdx := idx + len(code)
		afterOK := afterIdx >= len(upper) || !isASCIIUpper(upper[afterIdx])
		if beforeOK && afterOK {
			return true
		}
		start = idx + 1
	}
}

func isASCIIUpper(c byte) bool {
	return c >= 'A' && c <= 'Z'
}

func currencyFromSymbol(text string) string {
	for _, entry := range symbolCurrencies {
		if strings.Contains(text, entry.symbol) {
			return entry.currency
		}
	}
	return ""
}

func decimalSeparatorFor(currency string) byte {
	if commaDecimalCurrencies[currency] {
		return ','
	}
	return '.'
}

func parseAmount(digits, currency string) (float64, bool) {
	cleaned := make([]byte, 0, len(digits))
	hasDigit := false
	for i := 0; i < len(digits); i++ {
		c := digits[i]
		switch {
		case c >= '0' && c <= '9':
			hasDigit = true
			cleaned = append(cleaned, c)
		case c == '.' || c == ',':
			cleaned = append(cleaned, c)
		}
	}
	if !hasDigit {
		return 0, false
	}
	s := string(cleaned)
	lastDot := strings.LastIndexByte(s, '.')
	lastComma := strings.LastIndexByte(s, ',')

	parse := func(text string) (float64, bool) {
		v, err := strconv.ParseFloat(text, 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	}

	if lastDot != -1 && lastComma != -1 {
		separatorIndex := lastDot
		if lastComma > lastDot {
			separatorIndex = lastComma
		}
		fraction := s[separatorIndex+1:]
		integer := strings.NewReplacer(".", "", ",", "").Replace(s[:separatorIndex])
		if len(fraction) == 0 || len(fraction) > 4 {
			return 0, false
		}
		return parse(integer + "." + fraction)
	}

	separatorIndex := lastDot
	if lastComma > separatorIndex {
		separatorIndex = lastComma
	}
	if separatorIndex == -1 {
		return parse(s)
	}
	separator := s[separatorIndex]
	fraction := s[separatorIndex+1:]
	groups := strings.Split(s, string(separator))
	if len(groups) > 2 {
		for _, group := range groups[1:] {
			if len(group) != 3 {
				return 0, false
			}
		}
		return parse(strings.Join(groups, ""))
	}
	integer := groups[0]
	if len(fraction) == 0 {
		return parse(integer)
	}
	if len(fraction) <= 2 {
		return parse(integer + "." + fraction)
	}
	if len(fraction) == 3 {
		if zeroDecimalCurrencies[currency] {
			return parse(integer + fraction)
		}
		if separator == decimalSeparatorFor(currency) {
			return parse(integer + "." + fraction)
		}
		return parse(integer + fraction)
	}
	if len(fraction) <= 4 {
		return parse(integer + "." + fraction)
	}
	return 0, false
}

// ParsePrice parses a free-text price such as "$19.99" or "1.234,56 €" into
// a major-unit amount and ISO-4217 currency. It refuses text without a
// currency signal (code, symbol, or valid hint) so phrases such as
// "Free shipping" are not read as prices.
func ParsePrice(raw string, currencyHint string) (ParsedPrice, bool) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ParsedPrice{}, false
	}
	normalizedHint := strings.ToUpper(strings.TrimSpace(currencyHint))
	hinted := ""
	if containsCurrency(normalizedHint) {
		hinted = normalizedHint
	}
	code := currencyFromCode(text)
	symbol := currencyFromSymbol(text)
	currency := code
	if currency == "" {
		currency = symbol
	}
	if currency == "" {
		currency = hinted
	}
	if currency == "" {
		return ParsedPrice{}, false
	}

	replacements := make([]string, 0, len(symbolCurrencies)*2)
	for _, entry := range symbolCurrencies {
		replacements = append(replacements, entry.symbol, " ")
	}
	amountText := strings.NewReplacer(replacements...).Replace(text)
	var b strings.Builder
	b.Grow(len(amountText))
	for _, r := range amountText {
		if unicode.IsSpace(r) || r == '\u00a0' || r == '\u202f' {
			b.WriteByte(' ')
		} else {
			b.WriteRune(r)
		}
	}
	amountText = strings.TrimSpace(b.String())
	if strings.Contains(amountText, "-") {
		return ParsedPrice{}, false
	}
	amount, ok := parseAmount(amountText, currency)
	if !ok || math.IsNaN(amount) || math.IsInf(amount, 0) || amount < 0 {
		return ParsedPrice{}, false
	}
	return ParsedPrice{Amount: amount, Currency: currency}, true
}

func containsCurrency(code string) bool {
	for _, candidate := range currencyCodes {
		if candidate == code {
			return true
		}
	}
	return false
}
