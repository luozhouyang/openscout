package keywords

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var DefaultStopWords = map[string]struct{}{
	"a": {}, "an": {}, "and": {}, "are": {}, "as": {}, "at": {}, "be": {}, "by": {},
	"for": {}, "from": {}, "in": {}, "into": {}, "is": {}, "it": {}, "its": {}, "of": {},
	"on": {}, "or": {}, "our": {}, "that": {}, "the": {}, "their": {}, "this": {}, "to": {},
	"with": {}, "your": {},
}

func SingularizeToken(token string) string {
	if len(token) <= 3 {
		return token
	}
	if strings.HasSuffix(token, "ies") && len(token) > 4 {
		return token[:len(token)-3] + "y"
	}
	for _, suffix := range []string{"sses", "shes", "ches", "xes", "zes"} {
		if strings.HasSuffix(token, suffix) {
			return token[:len(token)-2]
		}
	}
	for _, suffix := range []string{"ss", "us", "is"} {
		if strings.HasSuffix(token, suffix) {
			return token
		}
	}
	if strings.HasSuffix(token, "s") {
		return token[:len(token)-1]
	}
	return token
}

func foldASCII(text string) string {
	lower := strings.ToLower(text)
	decomposed := norm.NFKD.String(lower)
	var b strings.Builder
	for _, r := range decomposed {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func splitTokens(text string) []string {
	folded := foldASCII(text)
	var tokens []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			tokens = append(tokens, cur.String())
			cur.Reset()
		}
	}
	for _, r := range folded {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			cur.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return tokens
}

func KeywordTokens(text string, extraStopWords ...string) []string {
	stop := DefaultStopWords
	if len(extraStopWords) > 0 {
		stop = make(map[string]struct{}, len(DefaultStopWords)+len(extraStopWords))
		for k := range DefaultStopWords {
			stop[k] = struct{}{}
		}
		for _, w := range extraStopWords {
			stop[strings.ToLower(w)] = struct{}{}
		}
	}
	raw := splitTokens(text)
	out := make([]string, 0, len(raw))
	for _, token := range raw {
		if _, skip := stop[token]; skip {
			continue
		}
		out = append(out, SingularizeToken(token))
	}
	return out
}

func NormalizeKey(text string) string {
	return strings.Join(KeywordTokens(text), " ")
}

func NormalizeDisplay(term string) string {
	return strings.Join(strings.Fields(term), " ")
}