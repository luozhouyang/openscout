package keywords

import (
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

const (
	SourceTitle       = "title_extract"
	SourceCategory    = "category_extract"
	SourceDescription = "description_extract"

	DefaultCandidateLimit = 20
	maxPhraseTokens       = 4
)

var sourceBaseConfidence = map[string]float64{
	SourceTitle:       0.65,
	SourceCategory:    0.55,
	SourceDescription: 0.42,
}

var sourcePriority = map[string]int{
	SourceTitle:       0,
	SourceCategory:    1,
	SourceDescription: 2,
}

type KeywordCandidate struct {
	Term       string  `json:"term"`
	SourceKind string  `json:"sourceKind"`
	Confidence float64 `json:"confidence"`
}

type KeywordListingFields struct {
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Category    string `json:"category,omitempty"`
}

type KeywordCandidateInput struct {
	Titles       []string               `json:"titles,omitempty"`
	Descriptions []string               `json:"descriptions,omitempty"`
	Categories   []string               `json:"categories,omitempty"`
	Title        string                 `json:"title,omitempty"`
	Description  string                 `json:"description,omitempty"`
	Category     string                 `json:"category,omitempty"`
	Listings     []KeywordListingFields `json:"listings,omitempty"`
}

type ExtractOptions struct {
	Limit *int `json:"limit,omitempty"`
}

type candidateAccumulator struct {
	tokens  []string
	counts  map[string]int
	total   int
}

func isMeaningfulToken(token string) bool {
	if len(token) <= 1 {
		return false
	}
	for _, r := range token {
		if !unicode.IsDigit(r) {
			return true
		}
	}
	return false
}

func splitSegments(text string, category bool) []string {
	var seps map[rune]bool
	if category {
		seps = map[rune]bool{'>': true, '/': true, '|': true, ',': true, ';': true, '\n': true, '\r': true}
	} else {
		seps = map[rune]bool{'.': true, '!': true, '?': true, ';': true, ':': true, '|': true, ',': true, '\n': true, '\r': true}
	}
	return strings.FieldsFunc(text, func(r rune) bool { return seps[r] })
}

func textSegments(text string, category bool) [][]string {
	var out [][]string
	for _, seg := range splitSegments(text, category) {
		var tokens []string
		for _, token := range KeywordTokens(seg) {
			if isMeaningfulToken(token) {
				tokens = append(tokens, token)
			}
		}
		if len(tokens) > 0 {
			out = append(out, tokens)
		}
	}
	return out
}

func collectInputTexts(input KeywordCandidateInput) map[string][]string {
	titles := []string{}
	descs := []string{}
	cats := []string{}
	add := func(dst *[]string, v string) {
		if v != "" {
			*dst = append(*dst, v)
		}
	}
	add(&titles, input.Title)
	add(&descs, input.Description)
	add(&cats, input.Category)
	titles = append(titles, input.Titles...)
	descs = append(descs, input.Descriptions...)
	cats = append(cats, input.Categories...)
	for _, l := range input.Listings {
		add(&titles, l.Title)
		add(&descs, l.Description)
		add(&cats, l.Category)
	}
	return map[string][]string{
		SourceTitle:       titles,
		SourceCategory:    cats,
		SourceDescription: descs,
	}
}

func addNgrams(acc map[string]*candidateAccumulator, tokens []string, sourceKind string) {
	maxLen := maxPhraseTokens
	if len(tokens) < maxLen {
		maxLen = len(tokens)
	}
	for length := 1; length <= maxLen; length++ {
		for start := 0; start+length <= len(tokens); start++ {
			phrase := append([]string(nil), tokens[start:start+length]...)
			key := strings.Join(phrase, " ")
			a, ok := acc[key]
			if !ok {
				a = &candidateAccumulator{
					tokens: phrase,
					counts: map[string]int{SourceTitle: 0, SourceCategory: 0, SourceDescription: 0},
				}
				acc[key] = a
			}
			a.counts[sourceKind]++
			a.total++
		}
	}
}

func roundConfidence(v float64) float64 {
	return math.Min(1, math.Round(v*10000)/10000)
}

func dominantSource(counts map[string]int) string {
	var present []string
	for _, kind := range []string{SourceTitle, SourceCategory, SourceDescription} {
		if counts[kind] > 0 {
			present = append(present, kind)
		}
	}
	if len(present) == 0 {
		return SourceDescription
	}
	sort.Slice(present, func(i, j int) bool {
		a, b := present[i], present[j]
		if sourcePriority[a] != sourcePriority[b] {
			return sourcePriority[a] < sourcePriority[b]
		}
		if counts[a] != counts[b] {
			return counts[a] > counts[b]
		}
		return a < b
	})
	return present[0]
}

func isProperSubset(tokens, supersetTokens []string) bool {
	if len(tokens) >= len(supersetTokens) {
		return false
	}
	set := make(map[string]struct{}, len(supersetTokens))
	for _, t := range supersetTokens {
		set[t] = struct{}{}
	}
	for _, t := range tokens {
		if _, ok := set[t]; !ok {
			return false
		}
	}
	return true
}

type scoredCandidate struct {
	*candidateAccumulator
	sourceKind string
	confidence float64
	term       string
}

func ExtractCandidates(input KeywordCandidateInput, opts ExtractOptions) []KeywordCandidate {
	limit := DefaultCandidateLimit
	if opts.Limit != nil && !math.IsNaN(float64(*opts.Limit)) && !math.IsInf(float64(*opts.Limit), 0) {
		limit = *opts.Limit
		if limit < 0 {
			limit = 0
		}
	}
	if limit == 0 {
		return []KeywordCandidate{}
	}
	texts := collectInputTexts(input)
	acc := map[string]*candidateAccumulator{}
	for _, sourceKind := range []string{SourceTitle, SourceCategory, SourceDescription} {
		for _, text := range texts[sourceKind] {
			if strings.TrimSpace(text) == "" {
				continue
			}
			for _, tokens := range textSegments(text, sourceKind == SourceCategory) {
				addNgrams(acc, tokens, sourceKind)
			}
		}
	}
	scored := make([]scoredCandidate, 0, len(acc))
	for _, a := range acc {
		kind := dominantSource(a.counts)
		base := sourceBaseConfidence[kind]
		occBonus := math.Min(0.2, 0.05*float64(a.total-1))
		lenBonus := math.Min(0.05, 0.01*float64(len(a.tokens)-1))
		scored = append(scored, scoredCandidate{
			candidateAccumulator: a,
			sourceKind:           kind,
			confidence:           roundConfidence(base + occBonus + lenBonus),
			term:                 strings.Join(a.tokens, " "),
		})
	}
	retained := make([]scoredCandidate, 0, len(scored))
	for _, c := range scored {
		drop := false
		for _, other := range scored {
			if other == c {
				continue
			}
			if other.total >= c.total && isProperSubset(c.tokens, other.tokens) {
				drop = true
				break
			}
		}
		if !drop {
			retained = append(retained, c)
		}
	}
	sort.Slice(retained, func(i, j int) bool {
		a, b := retained[i], retained[j]
		if a.confidence != b.confidence {
			return a.confidence > b.confidence
		}
		if len(a.tokens) != len(b.tokens) {
			return len(a.tokens) > len(b.tokens)
		}
		return a.term < b.term
	})
	seen := map[string]struct{}{}
	results := make([]KeywordCandidate, 0, limit)
	for _, c := range retained {
		key := NormalizeKey(c.term)
		if key == "" {
			continue
		}
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		results = append(results, KeywordCandidate{Term: c.term, SourceKind: c.sourceKind, Confidence: c.confidence})
		if len(results) >= limit {
			break
		}
	}
	return results
}

func IntPtr(v int) *int { return &v }

// avoid unused import if strconv not used elsewhere
var _ = strconv.Itoa