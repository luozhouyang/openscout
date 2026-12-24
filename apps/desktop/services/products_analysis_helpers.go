package services

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/competition"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/customer"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/market"
)

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

func paUniqueStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func paUniqueStringsPtr(values []*string) []string {
	flat := make([]string, 0, len(values))
	for _, value := range values {
		if value != nil {
			flat = append(flat, *value)
		}
	}
	return paUniqueStrings(flat)
}

func paUniqueEvidenceIDs(values []string) []string {
	return paUniqueStrings(values)
}

func paHasEvidence(values []string) bool {
	return len(paUniqueEvidenceIDs(values)) > 0
}

func paFirstEvidenceID(values []string) *string {
	ids := paUniqueEvidenceIDs(values)
	if len(ids) == 0 {
		return nil
	}
	id := ids[0]
	return &id
}

func paRound(value float64, digits int) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	factor := math.Pow10(digits)
	return math.Round((value+math.SmallestNonzeroFloat64*float64(value))*factor) / factor
}

func paClamp01(value float64) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
}

func paParseMillis(raw string) (int64, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, false
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999999Z07:00",
		"2006-01-02T15:04:05.000Z",
		"2006-01-02",
	} {
		if t, err := time.Parse(layout, trimmed); err == nil {
			return t.UnixMilli(), true
		}
	}
	return 0, false
}

func paFormatNumber(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

// ---------------------------------------------------------------------------
// Suggestion ranking (mirrors product-link-suggestions.ts)
// ---------------------------------------------------------------------------

func paSuggestionTokens(value string) []string {
	lower := strings.ToLower(value)
	var out []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 1 {
			out = append(out, cur.String())
		}
		cur.Reset()
	}
	for _, r := range lower {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			cur.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return out
}

func paSuggestionTokenSet(values []string) map[string]struct{} {
	set := map[string]struct{}{}
	for _, value := range values {
		for _, token := range paSuggestionTokens(value) {
			set[token] = struct{}{}
		}
	}
	return set
}

func paSuggestionConfidence(value float64) float64 {
	return math.Min(1, math.Round(value*10000)/10000)
}

// ---------------------------------------------------------------------------
// Review theme extraction (mirrors intelligence customer/themes.ts)
// ---------------------------------------------------------------------------

type paThemeInput struct {
	ID          string
	Content     string
	Rating      *float64
	EvidenceIDs []string
}

type paThemeResult struct {
	Theme       string
	Sentiment   string
	Count       int
	EvidenceIDs []string
}

var paThemeStopwords = func() map[string]struct{} {
	words := strings.Fields(`a about after again all also am an and any are as at be because been before being both but by can could did do does doing done down during each even ever every few for from further get got had has have having he her here hers him his how i if in into is it its just me more most much my no nor not now of off on once only or other our ours out over own same she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who why will with would you your yours
buy bought item items order ordered product products purchase purchased seller thing things`)
	m := make(map[string]struct{}, len(words))
	for _, w := range words {
		m[w] = struct{}{}
	}
	return m
}()

var paPositiveWords = map[string]struct{}{
	"amazing": {}, "awesome": {}, "beautiful": {}, "best": {}, "comfortable": {},
	"cozy": {}, "cute": {}, "durable": {}, "easy": {}, "excellent": {},
	"favorite": {}, "fine": {}, "gift": {}, "gorgeous": {}, "great": {},
	"happy": {}, "love": {}, "lovely": {}, "loved": {}, "loving": {},
	"nice": {}, "perfect": {}, "pleased": {}, "quality": {}, "recommend": {},
	"satisfied": {}, "soft": {}, "sturdy": {}, "warm": {}, "well": {}, "work": {},
}

var paNegativeWords = map[string]struct{}{
	"awful": {}, "bad": {}, "break": {}, "broke": {}, "broken": {}, "cheap": {},
	"damaged": {}, "defect": {}, "defective": {}, "disappointed": {}, "faded": {},
	"flimsy": {}, "hate": {}, "horrible": {}, "loose": {}, "missing": {}, "poor": {},
	"returned": {}, "rip": {}, "ripped": {}, "rough": {}, "scratch": {},
	"scratched": {}, "smell": {}, "smelled": {}, "smells": {}, "tear": {},
	"terrible": {}, "tight": {}, "torn": {}, "uncomfortable": {}, "waste": {},
	"weak": {}, "wrong": {},
}

var paNegators = map[string]struct{}{
	"barely": {}, "cannot": {}, "cant": {}, "couldnt": {}, "didnt": {}, "doesnt": {},
	"dont": {}, "hardly": {}, "hasnt": {}, "havent": {}, "isnt": {}, "never": {},
	"none": {}, "not": {}, "nothing": {}, "shouldnt": {}, "wasnt": {}, "werent": {},
	"without": {}, "wont": {}, "wouldnt": {},
}

var paPluralExceptions = map[string]struct{}{
	"jeans": {}, "leggings": {}, "news": {}, "pants": {}, "scissors": {},
	"series": {}, "shorts": {}, "species": {},
}

func paNormalizeThemeWord(word string) string {
	if _, ok := paPluralExceptions[word]; ok {
		return word
	}
	if len(word) > 4 && strings.HasSuffix(word, "ies") {
		return word[:len(word)-3] + "y"
	}
	for _, suffix := range []string{"ches", "shes", "xes", "zes", "ses"} {
		if strings.HasSuffix(word, suffix) {
			return word[:len(word)-2]
		}
	}
	if strings.HasSuffix(word, "ss") || strings.HasSuffix(word, "us") || strings.HasSuffix(word, "is") {
		return word
	}
	if len(word) > 3 && strings.HasSuffix(word, "s") {
		return word[:len(word)-1]
	}
	return word
}

func paThemeTokenize(content string) [][]string {
	lower := strings.ToLower(content)
	lower = strings.ReplaceAll(lower, "'", "")
	lower = strings.ReplaceAll(lower, "’", "")
	sentences := strings.FieldsFunc(lower, func(r rune) bool {
		switch r {
		case '.', '!', '?', ';', ':', '\n', '\r':
			return true
		}
		return false
	})
	out := make([][]string, 0, len(sentences))
	for _, sentence := range sentences {
		rawTokens := strings.FieldsFunc(sentence, func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		})
		tokens := make([]string, 0, len(rawTokens))
		for _, token := range rawTokens {
			if len([]rune(token)) < 3 {
				continue
			}
			hasLetter := false
			for _, r := range token {
				if unicode.IsLetter(r) {
					hasLetter = true
					break
				}
			}
			if !hasLetter {
				continue
			}
			tokens = append(tokens, paNormalizeThemeWord(token))
		}
		out = append(out, tokens)
	}
	return out
}

func paTextSentiment(content string) string {
	score := 0
	for _, sentence := range paThemeTokenize(content) {
		negationsLeft := 0
		for _, word := range sentence {
			if _, ok := paNegators[word]; ok {
				negationsLeft = 3
				continue
			}
			polarity := 0
			if _, ok := paPositiveWords[word]; ok {
				polarity = 1
			} else if _, ok := paNegativeWords[word]; ok {
				polarity = -1
			}
			if polarity != 0 {
				if negationsLeft > 0 {
					score -= polarity
				} else {
					score += polarity
				}
			}
			if negationsLeft > 0 {
				negationsLeft--
			}
		}
	}
	if score > 0 {
		return "positive"
	}
	if score < 0 {
		return "negative"
	}
	return "neutral"
}

func paThemeSentiment(input paThemeInput) string {
	if input.Rating != nil {
		rating := *input.Rating
		if !math.IsNaN(rating) && !math.IsInf(rating, 0) && rating >= 0 && rating <= 5 {
			if rating <= 2 {
				return "negative"
			}
			if rating >= 4 {
				return "positive"
			}
			return "neutral"
		}
	}
	return paTextSentiment(input.Content)
}

func paMergeThemeSentiments(sentiments []string) string {
	positive, negative := 0, 0
	for _, sentiment := range sentiments {
		if sentiment == "positive" {
			positive++
		}
		if sentiment == "negative" {
			negative++
		}
	}
	if positive > 0 && negative > 0 {
		total := positive + negative
		majority := positive
		if negative > majority {
			majority = negative
		}
		if float64(majority)/float64(total) >= 2.0/3.0 {
			if positive > negative {
				return "positive"
			}
			return "negative"
		}
		return "mixed"
	}
	if positive > 0 {
		return "positive"
	}
	if negative > 0 {
		return "negative"
	}
	return "neutral"
}

type paThemeCandidate struct {
	text          string
	size          int
	reviewIndexes map[int]struct{}
}

func paAddThemeCandidate(candidates map[string]*paThemeCandidate, text string, size, reviewIndex int) {
	key := fmt.Sprintf("%d:%s", size, text)
	existing, ok := candidates[key]
	if !ok {
		existing = &paThemeCandidate{text: text, size: size, reviewIndexes: map[int]struct{}{}}
		candidates[key] = existing
	}
	existing.reviewIndexes[reviewIndex] = struct{}{}
}

func paExtractReviewThemes(inputs []paThemeInput) []paThemeResult {
	type groundedReview struct {
		review      paThemeInput
		evidenceIDs []string
	}
	grounded := make([]groundedReview, 0, len(inputs))
	for _, input := range inputs {
		evidenceIDs := paUniqueEvidenceIDs(input.EvidenceIDs)
		if len(evidenceIDs) == 0 {
			continue
		}
		grounded = append(grounded, groundedReview{review: input, evidenceIDs: evidenceIDs})
	}
	if len(grounded) == 0 {
		return make([]paThemeResult, 0)
	}
	stopwords := make(map[string]struct{}, len(paThemeStopwords)+len(paNegators))
	for word := range paThemeStopwords {
		stopwords[word] = struct{}{}
	}
	for word := range paNegators {
		stopwords[word] = struct{}{}
	}
	candidates := map[string]*paThemeCandidate{}
	sentiments := make([]string, 0, len(grounded))
	for index, entry := range grounded {
		sentiments = append(sentiments, paThemeSentiment(entry.review))
		unigrams := map[string]struct{}{}
		bigrams := map[string]struct{}{}
		for _, sentence := range paThemeTokenize(entry.review.Content) {
			for _, word := range sentence {
				if _, stop := stopwords[word]; !stop {
					unigrams[word] = struct{}{}
				}
			}
			for i := 0; i+1 < len(sentence); i++ {
				first, second := sentence[i], sentence[i+1]
				if _, stop := stopwords[first]; stop {
					continue
				}
				if _, stop := stopwords[second]; stop {
					continue
				}
				bigrams[first+" "+second] = struct{}{}
			}
		}
		for unigram := range unigrams {
			paAddThemeCandidate(candidates, unigram, 1, index)
		}
		for bigram := range bigrams {
			paAddThemeCandidate(candidates, bigram, 2, index)
		}
	}
	const minCount = 2
	suppressedUnigrams := map[string]struct{}{}
	for _, candidate := range candidates {
		if candidate.size != 2 || len(candidate.reviewIndexes) < minCount {
			continue
		}
		for _, word := range strings.Split(candidate.text, " ") {
			unigram, ok := candidates["1:"+word]
			if ok && len(unigram.reviewIndexes) == len(candidate.reviewIndexes) {
				suppressedUnigrams[word] = struct{}{}
			}
		}
	}
	qualified := make([]*paThemeCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		if len(candidate.reviewIndexes) < minCount {
			continue
		}
		if candidate.size == 1 {
			if _, suppressed := suppressedUnigrams[candidate.text]; suppressed {
				continue
			}
		}
		qualified = append(qualified, candidate)
	}
	sort.SliceStable(qualified, func(i, j int) bool {
		if len(qualified[i].reviewIndexes) != len(qualified[j].reviewIndexes) {
			return len(qualified[i].reviewIndexes) > len(qualified[j].reviewIndexes)
		}
		if qualified[i].size != qualified[j].size {
			return qualified[i].size > qualified[j].size
		}
		return qualified[i].text < qualified[j].text
	})
	themes := make([]paThemeResult, 0, 20)
	for _, candidate := range qualified {
		if len(themes) >= 20 {
			break
		}
		indexes := make([]int, 0, len(candidate.reviewIndexes))
		for index := range candidate.reviewIndexes {
			indexes = append(indexes, index)
		}
		sort.Ints(indexes)
		evidenceSet := map[string]struct{}{}
		evidenceIDs := make([]string, 0)
		sentimentValues := make([]string, 0, len(indexes))
		for _, index := range indexes {
			if index < 0 || index >= len(grounded) {
				continue
			}
			for _, evidenceID := range grounded[index].evidenceIDs {
				if evidenceID != "" {
					if _, ok := evidenceSet[evidenceID]; !ok {
						evidenceSet[evidenceID] = struct{}{}
						evidenceIDs = append(evidenceIDs, evidenceID)
					}
				}
			}
			if index < len(sentiments) {
				sentimentValues = append(sentimentValues, sentiments[index])
			}
		}
		if len(evidenceIDs) == 0 {
			continue
		}
		sort.Strings(evidenceIDs)
		themes = append(themes, paThemeResult{
			Theme:       candidate.text,
			Sentiment:   paMergeThemeSentiments(sentimentValues),
			Count:       len(candidate.reviewIndexes),
			EvidenceIDs: evidenceIDs,
		})
	}
	return themes
}

// ---------------------------------------------------------------------------
// Customer segment analysis (mirrors intelligence customer/engine.ts)
// ---------------------------------------------------------------------------

type paCountrySignal struct {
	Country     string
	Count       int
	EvidenceIDs []string
}

type paKeywordSignal struct {
	Keyword     string
	Count       int
	EvidenceIDs []string
	Kind        string
}

type paCustomerInput struct {
	Countries []paCountrySignal
	Themes    []paThemeResult
	Keywords  []paKeywordSignal
}

type paCustomerSegment struct {
	Name                string
	TargetCountries     []string
	Interests           []string
	PurchaseScenarios   []string
	PurchaseMotivations []string
	PainPoints          []string
	PriceSensitivity    string
	EvidenceIDs         []string
	Confidence          float64
}

type paCustomerResult struct {
	Segments []paCustomerSegment
	Warnings []string
}

type paRankedLabel struct {
	label       string
	count       int
	evidenceIDs map[string]struct{}
	source      string
	sentiment   string
	kind        string
}

func paNormalizeThemeLabel(label string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(label)), " ")
}

func paNormalizeEvidenceSet(ids []string) map[string]struct{} {
	result := map[string]struct{}{}
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" {
			result[trimmed] = struct{}{}
		}
	}
	return result
}

func paAddLabelEvidence(target map[string]struct{}, source map[string]struct{}) {
	for id := range source {
		target[id] = struct{}{}
	}
}

func paSelectLabels(labels []paRankedLabel, limit int) []paRankedLabel {
	seen := map[string]struct{}{}
	out := make([]paRankedLabel, 0)
	for _, label := range labels {
		if len(out) >= limit {
			break
		}
		key := strings.ToLower(label.label)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, label)
	}
	return out
}

func paLabelEvidence(labels []paRankedLabel) []string {
	evidence := map[string]struct{}{}
	for _, label := range labels {
		for id := range label.evidenceIDs {
			evidence[id] = struct{}{}
		}
	}
	out := make([]string, 0, len(evidence))
	for id := range evidence {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

func paVolumeOf(labels []paRankedLabel, source string) int {
	total := 0
	for _, label := range labels {
		if label.source == source {
			total += label.count
		}
	}
	return total
}

func paAnalyzeCustomerSegments(input paCustomerInput) paCustomerResult {
	warnings := make([]string, 0)
	// Countries
	countryByLabel := map[string]*paRankedLabel{}
	malformed, unsourced := 0, 0
	for _, signal := range input.Countries {
		country := customer.NormalizeCountry(signal.Country)
		if signal.Count <= 0 || country == "" {
			malformed++
			continue
		}
		evidence := paNormalizeEvidenceSet(signal.EvidenceIDs)
		if len(evidence) == 0 {
			unsourced++
			continue
		}
		key := strings.ToLower(country)
		if existing, ok := countryByLabel[key]; ok {
			existing.count += signal.Count
			paAddLabelEvidence(existing.evidenceIDs, evidence)
		} else {
			countryByLabel[key] = &paRankedLabel{
				label: country, count: signal.Count, evidenceIDs: evidence, source: "country",
			}
		}
	}
	countries := make([]paRankedLabel, 0, len(countryByLabel))
	for _, label := range countryByLabel {
		countries = append(countries, *label)
	}
	sort.SliceStable(countries, func(i, j int) bool {
		if countries[i].count != countries[j].count {
			return countries[i].count > countries[j].count
		}
		return countries[i].label < countries[j].label
	})
	if len(input.Countries) == 0 {
		warnings = append(warnings, "No sourced country signals were provided; target countries were not inferred.")
	} else {
		if malformed > 0 {
			warnings = append(warnings, "Country signals with invalid counts or placeholder countries were ignored.")
		}
		if unsourced > 0 {
			warnings = append(warnings, "Country signals carried no evidence ids and were ignored.")
		}
	}

	// Themes
	themeByLabel := map[string]*paRankedLabel{}
	malformedThemes, unsourcedThemes := 0, 0
	for _, theme := range input.Themes {
		label := paNormalizeThemeLabel(theme.Theme)
		if label == "" || theme.Count <= 0 || (theme.Sentiment != "positive" && theme.Sentiment != "negative" && theme.Sentiment != "neutral" && theme.Sentiment != "mixed") {
			malformedThemes++
			continue
		}
		evidence := paNormalizeEvidenceSet(theme.EvidenceIDs)
		if len(evidence) == 0 {
			unsourcedThemes++
			continue
		}
		key := strings.ToLower(label)
		if existing, ok := themeByLabel[key]; ok {
			existing.count += theme.Count
			if existing.sentiment != theme.Sentiment {
				existing.sentiment = "mixed"
			}
			paAddLabelEvidence(existing.evidenceIDs, evidence)
		} else {
			themeByLabel[key] = &paRankedLabel{
				label: label, count: theme.Count, evidenceIDs: evidence,
				source: "theme", sentiment: theme.Sentiment,
			}
		}
	}
	themes := make([]paRankedLabel, 0, len(themeByLabel))
	for _, label := range themeByLabel {
		themes = append(themes, *label)
	}
	sort.SliceStable(themes, func(i, j int) bool {
		if themes[i].count != themes[j].count {
			return themes[i].count > themes[j].count
		}
		return themes[i].label < themes[j].label
	})
	if len(input.Themes) == 0 {
		warnings = append(warnings, "No review themes were provided; interests, pain points and motivations stay empty.")
	} else {
		if malformedThemes > 0 {
			warnings = append(warnings, "Review themes with invalid counts or unknown sentiment were ignored.")
		}
		if unsourcedThemes > 0 {
			warnings = append(warnings, "Review themes carried no evidence ids and were ignored.")
		}
	}

	// Keywords
	keywordByKey := map[string]*paRankedLabel{}
	malformedKeywords, unsourcedKeywords := 0, 0
	for _, signal := range input.Keywords {
		label := paNormalizeThemeLabel(signal.Keyword)
		kind := signal.Kind
		if kind == "" {
			kind = "interest"
		}
		if label == "" || signal.Count <= 0 || (kind != "interest" && kind != "scenario" && kind != "motivation" && kind != "pain_point") {
			malformedKeywords++
			continue
		}
		evidence := paNormalizeEvidenceSet(signal.EvidenceIDs)
		if len(evidence) == 0 {
			unsourcedKeywords++
			continue
		}
		key := kind + ":" + strings.ToLower(label)
		if existing, ok := keywordByKey[key]; ok {
			existing.count += signal.Count
			paAddLabelEvidence(existing.evidenceIDs, evidence)
		} else {
			keywordByKey[key] = &paRankedLabel{
				label: label, count: signal.Count, evidenceIDs: evidence,
				source: "keyword", kind: kind,
			}
		}
	}
	keywords := make([]paRankedLabel, 0, len(keywordByKey))
	for _, label := range keywordByKey {
		keywords = append(keywords, *label)
	}
	sort.SliceStable(keywords, func(i, j int) bool {
		if keywords[i].count != keywords[j].count {
			return keywords[i].count > keywords[j].count
		}
		return keywords[i].label < keywords[j].label
	})
	if malformedKeywords > 0 {
		warnings = append(warnings, "Keyword signals with invalid counts or unknown kinds were ignored.")
	}
	if unsourcedKeywords > 0 {
		warnings = append(warnings, "Keyword signals carried no evidence ids and were ignored.")
	}

	positiveThemes := make([]paRankedLabel, 0)
	negativeThemes := make([]paRankedLabel, 0)
	for _, theme := range themes {
		if theme.sentiment == "positive" {
			positiveThemes = append(positiveThemes, theme)
		}
		if theme.sentiment == "negative" {
			negativeThemes = append(negativeThemes, theme)
		}
	}
	interestKeywords := make([]paRankedLabel, 0)
	scenarioKeywords := make([]paRankedLabel, 0)
	motivationKeywords := make([]paRankedLabel, 0)
	painKeywords := make([]paRankedLabel, 0)
	for _, keyword := range keywords {
		switch keyword.kind {
		case "interest":
			interestKeywords = append(interestKeywords, keyword)
		case "scenario":
			scenarioKeywords = append(scenarioKeywords, keyword)
		case "motivation":
			motivationKeywords = append(motivationKeywords, keyword)
		case "pain_point":
			painKeywords = append(painKeywords, keyword)
		}
	}
	const maxCountries = 10
	const maxItems = 10
	selectedCountries := paSelectLabels(countries, maxCountries)
	selectedInterests := paSelectLabels(append(append([]paRankedLabel{}, positiveThemes...), interestKeywords...), maxItems)
	selectedScenarios := paSelectLabels(scenarioKeywords, maxItems)
	selectedMotivations := paSelectLabels(motivationKeywords, maxItems)
	selectedPain := paSelectLabels(append(append([]paRankedLabel{}, negativeThemes...), painKeywords...), maxItems)

	targetCountries := make([]string, 0, len(selectedCountries))
	for _, label := range selectedCountries {
		targetCountries = append(targetCountries, label.label)
	}
	interests := make([]string, 0, len(selectedInterests))
	for _, label := range selectedInterests {
		interests = append(interests, label.label)
	}
	scenarios := make([]string, 0, len(selectedScenarios))
	for _, label := range selectedScenarios {
		scenarios = append(scenarios, label.label)
	}
	motivations := make([]string, 0, len(selectedMotivations))
	for _, label := range selectedMotivations {
		motivations = append(motivations, label.label)
	}
	pains := make([]string, 0, len(selectedPain))
	for _, label := range selectedPain {
		pains = append(pains, label.label)
	}
	if len(targetCountries) == 0 && len(interests) == 0 && len(scenarios) == 0 && len(motivations) == 0 && len(pains) == 0 {
		warnings = append(warnings, "No evidence-backed customer signals were available; no segment was created.")
		return paCustomerResult{Segments: make([]paCustomerSegment, 0), Warnings: warnings}
	}
	contributing := make([]paRankedLabel, 0,
		len(selectedCountries)+len(selectedInterests)+len(selectedScenarios)+len(selectedMotivations)+len(selectedPain))
	contributing = append(contributing, selectedCountries...)
	contributing = append(contributing, selectedInterests...)
	contributing = append(contributing, selectedScenarios...)
	contributing = append(contributing, selectedMotivations...)
	contributing = append(contributing, selectedPain...)
	evidenceIDs := paLabelEvidence(contributing)
	hasReviewEvidence := false
	for _, label := range append(append([]paRankedLabel{}, selectedInterests...), selectedPain...) {
		if label.source == "theme" {
			hasReviewEvidence = true
			break
		}
	}
	name := "Evidence-backed customer segment"
	if len(targetCountries) > 0 {
		name = "Customers in " + strings.Join(targetCountries, ", ")
	} else if hasReviewEvidence {
		name = "Review-driven customer segment"
	}
	ratio := func(volume, target float64) float64 {
		if volume <= 0 {
			return 0
		}
		return math.Min(1, volume/target)
	}
	confidence := 0.3*ratio(float64(paVolumeOf(contributing, "country")), 50) +
		0.25*ratio(float64(paVolumeOf(contributing, "theme")), 40) +
		0.15*ratio(float64(paVolumeOf(contributing, "keyword")), 30) +
		0.2*ratio(float64(len(evidenceIDs)), 5)
	confidence = math.Round(math.Min(0.95, confidence)*100) / 100
	segment := paCustomerSegment{
		Name:                name,
		TargetCountries:     targetCountries,
		Interests:           interests,
		PurchaseScenarios:   scenarios,
		PurchaseMotivations: motivations,
		PainPoints:          pains,
		PriceSensitivity:    "unknown",
		EvidenceIDs:         evidenceIDs,
		Confidence:          confidence,
	}
	return paCustomerResult{Segments: []paCustomerSegment{segment}, Warnings: warnings}
}

// ---------------------------------------------------------------------------
// Competition analysis engine (mirrors intelligence competition/engine.ts)
// ---------------------------------------------------------------------------

type paCompetitionListing struct {
	ID          string
	Platform    string
	ExternalID  string
	Title       string
	Price       *float64
	Currency    *string
	ReviewCount *int
	SellerID    *string
	Attributes  map[string]any
}

type paCompetitionReview struct {
	ID        string
	ListingID string
	Content   string
}

type paCompetitionInput struct {
	Listings    []paCompetitionListing
	Reviews     []paCompetitionReview
	EvidenceIDs []string
}

type paCompetitionPriceDistribution struct {
	Currency    string
	HasCurrency bool
	Values      []float64
	Count       int
	Min         *float64
	Max         *float64
	P25         *float64
	Median      *float64
	P75         *float64
}

type paCompetitionConcentration struct {
	VolumeBasis string
	HHI         float64
	TopShare    float64
	Normalized  bool
}

type paCompetitionResult struct {
	ListingCount                 int
	SellerCount                  int
	PriceDistribution            paCompetitionPriceDistribution
	TopProducts                  []string
	TopSellers                   []string
	Concentration                *paCompetitionConcentration
	ProductSimilarity            float64
	DifferentiationOpportunities []string
	Confidence                   float64
	EvidenceIDs                  []string
	Warnings                     []string
}

var paReviewStopwords = func() map[string]struct{} {
	words := strings.Fields(`a about after again all also am an and any are as at be because been before being both but buy bought by can could did do does doing done down each even for from get got had has have he her here him his how i if in into is it its just like love made make many me more most much my no not of on one only or other our out over own really same she should so some such than that the their them then there these they this those through to too two up us use used using very was we were what when where which while who why will with would you your`)
	m := make(map[string]struct{}, len(words))
	for _, w := range words {
		m[w] = struct{}{}
	}
	return m
}()

func paTopKeys(items []struct {
	key      string
	volume   int
	title    string
	observed bool
}, limit int) []string {
	filtered := make([]struct {
		key      string
		volume   int
		title    string
		observed bool
	}, 0, len(items))
	for _, item := range items {
		if item.observed {
			filtered = append(filtered, item)
		}
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		if filtered[i].volume != filtered[j].volume {
			return filtered[i].volume > filtered[j].volume
		}
		if filtered[i].title != filtered[j].title {
			return filtered[i].title < filtered[j].title
		}
		return filtered[i].key < filtered[j].key
	})
	out := make([]string, 0)
	for i := 0; i < len(filtered) && i < limit; i++ {
		out = append(out, filtered[i].key)
	}
	return out
}

func paPriceBandGaps(prices []float64, currency string, hasCurrency bool) []string {
	if len(prices) < 2 {
		return make([]string, 0)
	}
	minPrice, maxPrice := prices[0], prices[0]
	for _, p := range prices {
		if p < minPrice {
			minPrice = p
		}
		if p > maxPrice {
			maxPrice = p
		}
	}
	priceRange := maxPrice - minPrice
	if priceRange <= 0 {
		return make([]string, 0)
	}
	bandWidth := priceRange / 5
	counts := make([]int, 5)
	for _, amount := range prices {
		rawIndex := int(math.Floor((amount - minPrice) / bandWidth))
		index := rawIndex
		if index < 0 {
			index = 0
		}
		if index > 4 {
			index = 4
		}
		counts[index]++
	}
	prefix := ""
	if hasCurrency && currency != "" {
		prefix = currency + " "
	}
	formatAmount := func(value float64) string {
		return paFormatNumber(math.Round(value*100) / 100)
	}
	out := make([]string, 0)
	for band := 0; band < 5; band++ {
		if counts[band] > 0 {
			continue
		}
		low := math.Min(maxPrice, minPrice+bandWidth*float64(band))
		high := maxPrice
		if band != 4 {
			high = minPrice + bandWidth*float64(band+1)
		}
		if high <= low {
			continue
		}
		out = append(out, fmt.Sprintf(
			"Price band %s%s-%s has no listings across %d priced listings (evidence: price observations; observed range %s%s-%s)",
			prefix, formatAmount(low), formatAmount(high), len(prices),
			prefix, formatAmount(minPrice), formatAmount(maxPrice),
		))
		if len(out) >= 2 {
			break
		}
	}
	return out
}

func paAttributeFacts(attributes map[string]any) map[string]struct{} {
	facts := map[string]struct{}{}
	addValue := func(key string, value any) {
		switch typed := value.(type) {
		case string:
			normalized := strings.ToLower(strings.TrimSpace(typed))
			if normalized != "" {
				facts[key+"="+normalized] = struct{}{}
			}
		case float64:
			val := typed
			if val == math.Trunc(val) {
				facts[key+"="+strconv.FormatInt(int64(val), 10)] = struct{}{}
			} else {
				facts[key+"="+strconv.FormatFloat(val, 'f', -1, 64)] = struct{}{}
			}
		case bool:
			facts[key+"="+strconv.FormatBool(typed)] = struct{}{}
		case int:
			facts[key+"="+strconv.Itoa(typed)] = struct{}{}
		}
	}
	for rawKey, rawValue := range attributes {
		key := strings.ToLower(strings.TrimSpace(rawKey))
		if key == "" {
			continue
		}
		switch typed := rawValue.(type) {
		case []any:
			for _, value := range typed {
				addValue(key, value)
			}
		case []string:
			for _, value := range typed {
				addValue(key, value)
			}
		default:
			addValue(key, typed)
		}
	}
	return facts
}

func paAttributeGapOpportunities(listings []paCompetitionListing) []string {
	if len(listings) < 2 {
		return make([]string, 0)
	}
	factsByListing := make([]map[string]struct{}, len(listings))
	frequencies := map[string]int{}
	for i, listing := range listings {
		facts := paAttributeFacts(listing.Attributes)
		factsByListing[i] = facts
		for fact := range facts {
			frequencies[fact]++
		}
	}
	frequent := make([]string, 0)
	for fact, count := range frequencies {
		if count >= 2 {
			frequent = append(frequent, fact)
		}
	}
	sort.SliceStable(frequent, func(i, j int) bool {
		ci, cj := frequencies[frequent[i]], frequencies[frequent[j]]
		if ci != cj {
			return ci > cj
		}
		return frequent[i] < frequent[j]
	})
	if len(frequent) > 40 {
		frequent = frequent[:40]
	}
	if len(frequent) < 2 {
		return make([]string, 0)
	}
	type gapCandidate struct {
		left  string
		right string
		score int
	}
	candidates := make([]gapCandidate, 0)
	attributeName := func(fact string) string {
		if idx := strings.Index(fact, "="); idx >= 0 {
			return fact[:idx]
		}
		return fact
	}
	coOccurs := func(left, right string) bool {
		for _, facts := range factsByListing {
			_, hasLeft := facts[left]
			_, hasRight := facts[right]
			if hasLeft && hasRight {
				return true
			}
		}
		return false
	}
	for i := 0; i < len(frequent); i++ {
		for j := i + 1; j < len(frequent); j++ {
			leftFact, rightFact := frequent[i], frequent[j]
			if attributeName(leftFact) == attributeName(rightFact) {
				continue
			}
			if coOccurs(leftFact, rightFact) {
				continue
			}
			candidates = append(candidates, gapCandidate{
				left: leftFact, right: rightFact,
				score: frequencies[leftFact] + frequencies[rightFact],
			})
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].left != candidates[j].left {
			return candidates[i].left < candidates[j].left
		}
		return candidates[i].right < candidates[j].right
	})
	out := make([]string, 0)
	for i := 0; i < len(candidates) && i < 3; i++ {
		candidate := candidates[i]
		out = append(out, fmt.Sprintf(
			"Attribute combination \"%s\" + \"%s\" is offered by none of the %d listings although both are common (evidence: \"%s\" in %d listings, \"%s\" in %d listings)",
			candidate.left, candidate.right, len(listings),
			candidate.left, frequencies[candidate.left],
			candidate.right, frequencies[candidate.right],
		))
	}
	return out
}

func paReviewThemeGapOpportunities(reviews []paCompetitionReview, listings []paCompetitionListing) []string {
	if len(reviews) < 2 {
		return make([]string, 0)
	}
	titleTokens := map[string]struct{}{}
	for _, listing := range listings {
		for _, token := range competition.TokenizeTitle(listing.Title) {
			titleTokens[token] = struct{}{}
		}
	}
	themeCounts := map[string]int{}
	themeListings := map[string]map[string]struct{}{}
	for _, review := range reviews {
		seen := map[string]struct{}{}
		for _, token := range competition.TokenizeTitle(review.Content) {
			if _, stop := paReviewStopwords[token]; stop {
				continue
			}
			if _, ok := seen[token]; ok {
				continue
			}
			seen[token] = struct{}{}
			themeCounts[token]++
			if themeListings[token] == nil {
				themeListings[token] = map[string]struct{}{}
			}
			themeListings[token][review.ListingID] = struct{}{}
		}
	}
	threshold := int(math.Ceil(float64(len(reviews)) * 0.2))
	if threshold < 2 {
		threshold = 2
	}
	type candidate struct {
		token string
		count int
	}
	candidates := make([]candidate, 0)
	for token, count := range themeCounts {
		if count < threshold {
			continue
		}
		if _, inTitle := titleTokens[token]; inTitle {
			continue
		}
		candidates = append(candidates, candidate{token: token, count: count})
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].count != candidates[j].count {
			return candidates[i].count > candidates[j].count
		}
		return candidates[i].token < candidates[j].token
	})
	if len(candidates) > 3 {
		candidates = candidates[:3]
	}
	out := make([]string, 0, len(candidates))
	for _, cand := range candidates {
		listingIDs := make([]string, 0)
		for id := range themeListings[cand.token] {
			listingIDs = append(listingIDs, id)
		}
		sort.Strings(listingIDs)
		shown := listingIDs
		if len(shown) > 3 {
			shown = shown[:3]
		}
		out = append(out, fmt.Sprintf(
			"Review theme \"%s\" appears in %d of %d reviews but in no listing title (evidence: %d review observations; listings %s)",
			cand.token, cand.count, len(reviews), cand.count, strings.Join(shown, ", "),
		))
	}
	return out
}

func paAnalyzeCompetition(input paCompetitionInput) paCompetitionResult {
	evidenceIDs := paUniqueEvidenceIDs(input.EvidenceIDs)
	warnings := make([]string, 0)
	listings := input.Listings
	reviews := input.Reviews

	if len(listings) == 0 {
		warnings = append(warnings, "no listings supplied; competition is unknown")
	}

	// Dedupe review rows by id.
	dedupedReviews := make([]paCompetitionReview, 0, len(reviews))
	seenReviewIDs := map[string]struct{}{}
	duplicateCount := 0
	for _, review := range reviews {
		if review.ID != "" {
			if _, ok := seenReviewIDs[review.ID]; ok {
				duplicateCount++
				continue
			}
			seenReviewIDs[review.ID] = struct{}{}
		}
		dedupedReviews = append(dedupedReviews, review)
	}
	if duplicateCount > 0 {
		warnings = append(warnings, fmt.Sprintf("%d duplicate review row(s) removed by review id", duplicateCount))
	}

	// Review aliases to listing indexes.
	byAlias := map[string]int{}
	ambiguous := map[string]struct{}{}
	keys := make([]string, len(listings))
	for i, listing := range listings {
		key := listing.ID
		if key == "" {
			if listing.Platform != "" && listing.ExternalID != "" {
				key = listing.Platform + ":" + listing.ExternalID
			} else if listing.ExternalID != "" {
				key = listing.ExternalID
			} else {
				key = fmt.Sprintf("listing#%d", i+1)
			}
		}
		keys[i] = key
		aliases := map[string]struct{}{key: {}}
		if listing.ID != "" {
			aliases[listing.ID] = struct{}{}
		}
		if listing.ExternalID != "" {
			aliases[listing.ExternalID] = struct{}{}
			if listing.Platform != "" {
				aliases[listing.Platform+":"+listing.ExternalID] = struct{}{}
			}
		}
		for alias := range aliases {
			if existing, ok := byAlias[alias]; ok && existing != i {
				ambiguous[alias] = struct{}{}
			} else if !ok {
				byAlias[alias] = i
			}
		}
	}
	if len(ambiguous) > 0 {
		names := make([]string, 0, len(ambiguous))
		for alias := range ambiguous {
			names = append(names, alias)
			delete(byAlias, alias)
		}
		sort.Strings(names)
		warnings = append(warnings, fmt.Sprintf(
			"review rows reference ambiguous listing identifiers (%s); those rows are ignored",
			strings.Join(names, ", "),
		))
	}
	rowCounts := make([]int, len(listings))
	linkedReviews := make([]paCompetitionReview, 0)
	unmatched := 0
	for _, review := range dedupedReviews {
		index, ok := byAlias[review.ListingID]
		if !ok {
			unmatched++
			continue
		}
		rowCounts[index]++
		linkedReviews = append(linkedReviews, review)
	}
	if unmatched > 0 {
		warnings = append(warnings, fmt.Sprintf(
			"%d of %d review rows reference unknown listings and were ignored",
			unmatched, len(dedupedReviews),
		))
	}

	// Volume basis.
	hasDeclared := false
	rowOnlyWithRows := 0
	declared := make([]*int, len(listings))
	hasRows := false
	for i, listing := range listings {
		if listing.ReviewCount != nil {
			count := *listing.ReviewCount
			if count >= 0 {
				v := count
				declared[i] = &v
				hasDeclared = true
			}
		}
	}
	for i := range listings {
		if rowCounts[i] > 0 {
			hasRows = true
			if declared[i] == nil {
				rowOnlyWithRows++
			}
		}
	}
	volumeBasis := ""
	volumes := make([]int, len(listings))
	observed := make([]bool, len(listings))
	if hasDeclared {
		volumeBasis = "declared_review_count"
		if rowOnlyWithRows > 0 {
			warnings = append(warnings, fmt.Sprintf(
				"%d listing(s) report only supplied review rows while declared review counts are available; concentration uses declared counts and excludes row-only listings",
				rowOnlyWithRows,
			))
		}
		for i := range listings {
			if declared[i] != nil {
				volumes[i] = *declared[i]
				observed[i] = true
			}
		}
	} else if hasRows {
		volumeBasis = "supplied_review_rows"
		for i := range listings {
			if rowCounts[i] > 0 {
				volumes[i] = rowCounts[i]
				observed[i] = true
			}
		}
	}
	observedListingCount := 0
	reviewCountTotal := 0
	for i := range listings {
		if observed[i] {
			observedListingCount++
			reviewCountTotal += volumes[i]
		}
	}
	volumeItems := make([]struct {
		key      string
		volume   int
		title    string
		observed bool
	}, len(listings))
	for i, listing := range listings {
		volumeItems[i] = struct {
			key      string
			volume   int
			title    string
			observed bool
		}{key: keys[i], volume: volumes[i], title: listing.Title, observed: observed[i]}
	}
	topProducts := paTopKeys(volumeItems, 5)

	// Sellers.
	allSellerIDs := map[string]struct{}{}
	sellerTotals := map[string]int{}
	listingsWithSeller := 0
	for i, listing := range listings {
		if listing.SellerID == nil || strings.TrimSpace(*listing.SellerID) == "" {
			continue
		}
		listingsWithSeller++
		identity := strings.TrimSpace(*listing.SellerID)
		platform := strings.TrimSpace(listing.Platform)
		if platform != "" {
			identity = platform + ":" + identity
		}
		allSellerIDs[identity] = struct{}{}
		if observed[i] {
			sellerTotals[identity] += volumes[i]
		}
	}
	type sellerEntry struct {
		id     string
		volume int
	}
	sellerEntries := make([]sellerEntry, 0, len(sellerTotals))
	for id, volume := range sellerTotals {
		sellerEntries = append(sellerEntries, sellerEntry{id: id, volume: volume})
	}
	sort.SliceStable(sellerEntries, func(i, j int) bool {
		if sellerEntries[i].volume != sellerEntries[j].volume {
			return sellerEntries[i].volume > sellerEntries[j].volume
		}
		return sellerEntries[i].id < sellerEntries[j].id
	})
	topSellers := make([]string, 0)
	for i := 0; i < len(sellerEntries) && i < 5; i++ {
		topSellers = append(topSellers, sellerEntries[i].id)
	}

	// Prices.
	type priceObservation struct {
		amount      float64
		currency    string
		hasCurrency bool
	}
	priceObservations := make([]priceObservation, 0)
	for _, listing := range listings {
		if listing.Price == nil {
			continue
		}
		amount := *listing.Price
		if math.IsNaN(amount) || math.IsInf(amount, 0) || amount < 0 {
			continue
		}
		currency := ""
		hasCurrency := false
		if listing.Currency != nil {
			currency = strings.ToUpper(strings.TrimSpace(*listing.Currency))
			if currency != "" {
				hasCurrency = true
			}
		}
		priceObservations = append(priceObservations, priceObservation{
			amount: amount, currency: currency, hasCurrency: hasCurrency,
		})
	}
	currencyCounts := map[string]int{}
	knownCurrencies := make([]string, 0)
	for _, obs := range priceObservations {
		if obs.hasCurrency {
			if _, ok := currencyCounts[obs.currency]; !ok {
				knownCurrencies = append(knownCurrencies, obs.currency)
			}
			currencyCounts[obs.currency]++
		}
	}
	sort.Strings(knownCurrencies)
	analysisCurrency := ""
	hasAnalysisCurrency := false
	analysisPrices := make([]priceObservation, 0)
	if len(knownCurrencies) == 0 {
		analysisPrices = priceObservations
		if len(priceObservations) > 0 {
			warnings = append(warnings, "no listing prices declare a currency; amounts are compared without a currency label")
		}
	} else {
		bestCurrency := ""
		bestCount := -1
		for currency, count := range currencyCounts {
			if count > bestCount || (count == bestCount && (bestCurrency == "" || currency < bestCurrency)) {
				bestCurrency = currency
				bestCount = count
			}
		}
		analysisCurrency = bestCurrency
		hasAnalysisCurrency = true
		withoutCurrency := 0
		for _, obs := range priceObservations {
			if !obs.hasCurrency {
				withoutCurrency++
				continue
			}
			if obs.currency == analysisCurrency {
				analysisPrices = append(analysisPrices, obs)
			}
		}
		if withoutCurrency > 0 {
			warnings = append(warnings, fmt.Sprintf("%d price(s) without a currency were excluded from price analysis", withoutCurrency))
		}
		if len(knownCurrencies) > 1 {
			warnings = append(warnings, fmt.Sprintf(
				"listings price in multiple currencies (%s); price analysis uses %s",
				strings.Join(knownCurrencies, ", "), analysisCurrency,
			))
		}
	}
	if len(listings) > 0 && len(priceObservations) == 0 {
		warnings = append(warnings, "no valid listing prices; price distribution is unavailable")
	}
	priceValues := make([]float64, 0, len(analysisPrices))
	for _, obs := range analysisPrices {
		priceValues = append(priceValues, obs.amount)
	}
	dist := competition.PriceDistributionOf(priceValues)
	priceDistribution := paCompetitionPriceDistribution{
		Currency: analysisCurrency, HasCurrency: hasAnalysisCurrency,
		Values: dist.Values, Count: dist.Count,
		Min: dist.Min, Max: dist.Max, P25: dist.P25, Median: dist.Median, P75: dist.P75,
	}

	// Concentration.
	var concentration *paCompetitionConcentration
	if len(listings) > 0 && reviewCountTotal > 0 && volumeBasis != "" {
		shares := make([]float64, 0, observedListingCount)
		counts := make([]int, 0, observedListingCount)
		for i := range listings {
			if observed[i] {
				shares = append(shares, float64(volumes[i])/float64(reviewCountTotal))
				counts = append(counts, volumes[i])
			}
		}
		breakdown, err := competition.ComputeHhiBreakdown(shares)
		if err == nil {
			sortedCounts := append([]int(nil), counts...)
			sort.Sort(sort.Reverse(sort.IntSlice(sortedCounts)))
			topN := 5
			if observedListingCount < topN {
				topN = observedListingCount
			}
			topVolume := 0
			for i := 0; i < topN && i < len(sortedCounts); i++ {
				topVolume += sortedCounts[i]
			}
			concentration = &paCompetitionConcentration{
				VolumeBasis: volumeBasis,
				HHI:         paRound(breakdown.HHI, 4),
				TopShare:    paRound(float64(topVolume)/float64(reviewCountTotal), 6),
				Normalized:  breakdown.Normalized,
			}
			if breakdown.Normalized {
				warnings = append(warnings, "normalized-review-shares: "+strings.Join(breakdown.Warnings, "; "))
			}
			if observedListingCount < len(listings) {
				warnings = append(warnings, fmt.Sprintf(
					"review volume observed for %d of %d listings; concentration covers only the observed listings",
					observedListingCount, len(listings),
				))
			}
		}
	} else if len(listings) > 0 {
		warnings = append(warnings, "no observable review volume; concentration and top lists are unavailable")
	}

	// Differentiation opportunities.
	differentiation := make([]string, 0)
	differentiation = append(differentiation, paPriceBandGaps(priceValues, analysisCurrency, hasAnalysisCurrency)...)
	differentiation = append(differentiation, paAttributeGapOpportunities(listings)...)
	differentiation = append(differentiation, paReviewThemeGapOpportunities(linkedReviews, listings)...)

	titles := make([]string, len(listings))
	for i, listing := range listings {
		titles[i] = listing.Title
	}
	productSimilarity := paRound(competition.ProductSimilarityScore(titles), 4)
	// TS engine does not round productSimilarity itself; keep the raw value rounded
	// only to avoid floating noise? Actually it returns raw score. Preserve raw.
	productSimilarity = competition.ProductSimilarityScore(titles)

	priceCoverage := 0.0
	reviewCoverage := 0.0
	sellerCoverage := 0.0
	confidence := 0.0
	if len(listings) > 0 {
		priceCoverage = float64(len(priceObservations)) / float64(len(listings))
		reviewCoverage = float64(observedListingCount) / float64(len(listings))
		sellerCoverage = float64(listingsWithSeller) / float64(len(listings))
		confidence = paRound(paClamp01(0.4*priceCoverage+0.4*reviewCoverage+0.2*sellerCoverage), 4)
	}
	return paCompetitionResult{
		ListingCount:                 len(listings),
		SellerCount:                  len(allSellerIDs),
		PriceDistribution:            priceDistribution,
		TopProducts:                  topProducts,
		TopSellers:                   topSellers,
		Concentration:                concentration,
		ProductSimilarity:            productSimilarity,
		DifferentiationOpportunities: nonNilStrings(differentiation),
		Confidence:                   confidence,
		EvidenceIDs:                  evidenceIDs,
		Warnings:                     warnings,
	}
}

func nonNilStrings(values []string) []string {
	if values == nil {
		return make([]string, 0)
	}
	return values
}

// ---------------------------------------------------------------------------
// Market validation engine (mirrors intelligence market/engine.ts for the
// demand analysis subset: no sales estimates, no seasonality sales metrics)
// ---------------------------------------------------------------------------

type paMarketListing struct {
	ReviewCount *int
	Price       *float64
	EvidenceIDs []string
}

type paKeywordObservation struct {
	KeywordID    string
	ObservedAt   string
	SearchVolume *float64
	TrendIndex   *float64
	SourceID     string
	SourceType   string
	EvidenceIDs  []string
}

type paMarketInput struct {
	Period              struct{ Start, End string }
	Listings            []paMarketListing
	KeywordObservations []paKeywordObservation
	EvidenceIDs         []string
	Currency            string
}

type paMarketResult struct {
	SearchDemand      *ProductMetric
	ListingCount      *ProductMetric
	ReviewCount       *ProductMetric
	GrowthRate        *ProductMetric
	MedianPrice       *ProductMetric
	PriceDistribution *ProductPriceDistribution
	Seasonality       *ProductSeasonality
	Status            string
	Warnings          []string
}

func paBuildMetric(value float64, unit, methodology string, confidence float64, evidenceIDs []string, sourceType string) *ProductMetric {
	confidence = paClamp01(confidence)
	return &ProductMetric{
		Value:       value,
		Unit:        unit,
		Confidence:  confidence,
		EvidenceIDs: market.DedupeIDs(evidenceIDs),
		Method:      methodology,
	}
}

func paRoundMetric(value float64, unit, methodology string, confidence float64, evidenceIDs []string, sourceType string) *ProductMetric {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return nil
	}
	return paBuildMetric(value, unit, methodology, confidence, evidenceIDs, sourceType)
}

func paValidateMarket(input paMarketInput) paMarketResult {
	warnings := make([]string, 0)
	currency := strings.TrimSpace(input.Currency)
	knownCurrency := currency != ""
	monetaryUnit := "currency"
	if knownCurrency {
		monetaryUnit = currency
	}
	result := paMarketResult{Warnings: warnings}

	// Period scoping.
	start, okStart := paParseMillis(input.Period.Start)
	end, okEnd := paParseMillis(input.Period.End)
	validPeriod := okStart && okEnd && start <= end
	scoped := make([]paKeywordObservation, 0, len(input.KeywordObservations))
	excluded, unparseable := 0, 0
	for _, obs := range input.KeywordObservations {
		observedAt, ok := paParseMillis(obs.ObservedAt)
		if !ok {
			unparseable++
			continue
		}
		if validPeriod && (observedAt < start || observedAt > end) {
			excluded++
			continue
		}
		scoped = append(scoped, obs)
	}
	if excluded > 0 {
		warnings = append(warnings, fmt.Sprintf("excluded %d observations outside declared period", excluded))
	}
	if unparseable > 0 {
		suffix := "s"
		if unparseable == 1 {
			suffix = ""
		}
		warnings = append(warnings, fmt.Sprintf("ignored %d observation%s with an unparseable observedAt", unparseable, suffix))
	}
	if !validPeriod {
		warnings = append(warnings, "invalid period bounds: keyword observations were not filtered")
	}
	observationEvidence := make([]string, 0)
	for _, obs := range scoped {
		observationEvidence = append(observationEvidence, obs.EvidenceIDs...)
	}

	// Search demand.
	type latestVolume struct {
		value      float64
		observedAt int64
		validTime  bool
	}
	latest := map[string]latestVolume{}
	ignoredWithoutKeywordID := 0
	for _, obs := range scoped {
		if obs.SearchVolume == nil {
			continue
		}
		value := *obs.SearchVolume
		if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
			continue
		}
		keywordID := strings.TrimSpace(obs.KeywordID)
		if keywordID == "" {
			ignoredWithoutKeywordID++
			continue
		}
		ts, ok := paParseMillis(obs.ObservedAt)
		current, exists := latest[keywordID]
		if !exists || (!current.validTime && ok) || (ok && ts > current.observedAt) {
			latest[keywordID] = latestVolume{value: value, observedAt: ts, validTime: ok}
		}
	}
	if ignoredWithoutKeywordID > 0 {
		suffix := "s"
		if ignoredWithoutKeywordID == 1 {
			suffix = ""
		}
		warnings = append(warnings, fmt.Sprintf("search demand ignored %d observation%s without keywordId", ignoredWithoutKeywordID, suffix))
	}
	if len(latest) == 0 {
		warnings = append(warnings, "search demand unavailable: no keyword search volume observations")
	} else {
		total := 0.0
		for _, entry := range latest {
			total += entry.value
		}
		suffix := "s"
		if len(latest) == 1 {
			suffix = ""
		}
		result.SearchDemand = paBuildMetric(
			total, "searches",
			fmt.Sprintf("latest search volume per keyword summed across %d keyword%s", len(latest), suffix),
			market.ConfidenceForSample(float64(len(latest)), 3),
			observationEvidence, "",
		)
	}

	// Growth rate (stable keyword panel at both endpoints).
	type growthPoint struct {
		kind        string
		value       float64
		evidenceIDs []string
	}
	type growthSeries struct {
		points    map[int64]growthPoint
		kinds     map[string]struct{}
		sourceIDs map[string]struct{}
	}
	series := map[string]*growthSeries{}
	for _, obs := range scoped {
		keywordID := strings.TrimSpace(obs.KeywordID)
		if keywordID == "" {
			continue
		}
		kind := ""
		value := 0.0
		if obs.SearchVolume != nil && !math.IsNaN(*obs.SearchVolume) && !math.IsInf(*obs.SearchVolume, 0) && *obs.SearchVolume >= 0 {
			kind = "searchVolume"
			value = *obs.SearchVolume
		} else if obs.TrendIndex != nil && !math.IsNaN(*obs.TrendIndex) && !math.IsInf(*obs.TrendIndex, 0) && *obs.TrendIndex >= 0 {
			kind = "trendIndex"
			value = *obs.TrendIndex
		}
		if kind == "" {
			continue
		}
		ts, ok := paParseMillis(obs.ObservedAt)
		if !ok {
			continue
		}
		entry, exists := series[keywordID]
		if !exists {
			entry = &growthSeries{
				points: map[int64]growthPoint{}, kinds: map[string]struct{}{}, sourceIDs: map[string]struct{}{},
			}
			series[keywordID] = entry
		}
		entry.points[ts] = growthPoint{kind: kind, value: value, evidenceIDs: append([]string{}, obs.EvidenceIDs...)}
		entry.kinds[kind] = struct{}{}
		if strings.TrimSpace(obs.SourceID) != "" {
			entry.sourceIDs[strings.TrimSpace(obs.SourceID)] = struct{}{}
		}
	}
	seriesWithPoints := make([]*growthSeries, 0)
	for _, entry := range series {
		if len(entry.points) > 0 {
			seriesWithPoints = append(seriesWithPoints, entry)
		}
	}
	allKinds := map[string]struct{}{}
	allSourceIDs := map[string]struct{}{}
	for _, entry := range seriesWithPoints {
		for kind := range entry.kinds {
			allKinds[kind] = struct{}{}
		}
		for source := range entry.sourceIDs {
			allSourceIDs[source] = struct{}{}
		}
	}
	if len(allKinds) > 1 {
		warnings = append(warnings, "growth rate omitted: mixed value kinds (searchVolume vs trendIndex)")
	} else if len(allSourceIDs) > 1 {
		warnings = append(warnings, "growth rate omitted: mixed sources")
	} else {
		timestamps := make([]int64, 0)
		for _, entry := range seriesWithPoints {
			for ts := range entry.points {
				timestamps = append(timestamps, ts)
			}
		}
		if len(timestamps) == 0 {
			warnings = append(warnings, "growth rate unavailable: no observations with a usable value")
		} else {
			sort.Slice(timestamps, func(i, j int) bool { return timestamps[i] < timestamps[j] })
			firstTS, lastTS := timestamps[0], timestamps[len(timestamps)-1]
			if firstTS == lastTS {
				warnings = append(warnings, "growth rate unavailable: fewer than two observation time points")
			} else {
				rates := make([]float64, 0)
				rateEvidence := make([]string, 0)
				zeroBaseline := 0
				for _, entry := range seriesWithPoints {
					first, okFirst := entry.points[firstTS]
					last, okLast := entry.points[lastTS]
					if !okFirst || !okLast {
						continue
					}
					if first.value == 0 {
						zeroBaseline++
						continue
					}
					rates = append(rates, (last.value-first.value)/math.Abs(first.value))
					for _, point := range entry.points {
						rateEvidence = append(rateEvidence, point.evidenceIDs...)
					}
				}
				if zeroBaseline > 0 {
					suffix := "s"
					if zeroBaseline == 1 {
						suffix = ""
					}
					warnings = append(warnings, fmt.Sprintf("growth rate excluded %d keyword%s with zero baseline", zeroBaseline, suffix))
				}
				medianRate, okMedian := market.Median(rates)
				if !okMedian {
					if zeroBaseline > 0 {
						warnings = append(warnings, "growth rate unavailable: all matched keywords had a zero baseline")
					} else {
						warnings = append(warnings, "growth rate unavailable: no keyword observed at both period endpoints")
					}
				} else {
					coverage := float64(len(rates)) / float64(len(seriesWithPoints))
					kind := "trendIndex"
					for k := range allKinds {
						kind = k
						break
					}
					suffix := "s"
					if len(rates) == 1 {
						suffix = ""
					}
					confidence := paClamp01(market.ConfidenceForSample(float64(len(rates)), 4) * (0.5 + 0.5*coverage))
					result.GrowthRate = paBuildMetric(
						medianRate, "ratio",
						fmt.Sprintf("median first-to-last relative change across %d keyword%s observed at both period endpoints (coverage %d/%d keywords, %s)",
							len(rates), suffix, len(rates), len(seriesWithPoints), kind),
						confidence, rateEvidence, "",
					)
				}
			}
		}
	}

	// Seasonality.
	type seasonalityObservation struct {
		observedAt  string
		value       float64
		kind        string
		sourceType  string
		evidenceIDs []string
	}
	negativeSeasonality := 0
	seasonalityObservations := make([]seasonalityObservation, 0)
	seasonalitySourceIDs := map[string]struct{}{}
	for _, obs := range scoped {
		kind := ""
		value := 0.0
		if obs.SearchVolume != nil {
			if !math.IsNaN(*obs.SearchVolume) && !math.IsInf(*obs.SearchVolume, 0) && *obs.SearchVolume >= 0 {
				kind = "searchVolume"
				value = *obs.SearchVolume
			} else if !math.IsNaN(*obs.SearchVolume) && *obs.SearchVolume < 0 {
				negativeSeasonality++
				continue
			}
		} else if obs.TrendIndex != nil {
			if !math.IsNaN(*obs.TrendIndex) && !math.IsInf(*obs.TrendIndex, 0) && *obs.TrendIndex >= 0 {
				kind = "trendIndex"
				value = *obs.TrendIndex
			} else if !math.IsNaN(*obs.TrendIndex) && *obs.TrendIndex < 0 {
				negativeSeasonality++
				continue
			}
		}
		if kind == "" {
			continue
		}
		seasonalityObservations = append(seasonalityObservations, seasonalityObservation{
			observedAt: obs.ObservedAt, value: value, kind: kind,
			sourceType: obs.SourceType, evidenceIDs: append([]string{}, obs.EvidenceIDs...),
		})
		if strings.TrimSpace(obs.SourceID) != "" {
			seasonalitySourceIDs[strings.TrimSpace(obs.SourceID)] = struct{}{}
		}
	}
	if negativeSeasonality > 0 {
		suffix := "s"
		if negativeSeasonality == 1 {
			suffix = ""
		}
		warnings = append(warnings, fmt.Sprintf("seasonality ignored %d negative observation%s", negativeSeasonality, suffix))
	}
	// Compute seasonality failure details.
	byMonth := map[int][]float64{}
	kinds := map[string]struct{}{}
	sourceTypes := map[string]struct{}{}
	seasonEvidence := make([]string, 0)
	sampleSize := 0
	overallTotal := 0.0
	for _, obs := range seasonalityObservations {
		ts, ok := paParseMillis(obs.observedAt)
		if !ok {
			continue
		}
		month := int(time.UnixMilli(ts).UTC().Month())
		byMonth[month] = append(byMonth[month], obs.value)
		kind := obs.kind
		if kind == "" {
			kind = "unknown"
		}
		kinds[kind] = struct{}{}
		sourceType := obs.sourceType
		if sourceType == "" {
			sourceType = "unknown"
		}
		sourceTypes[sourceType] = struct{}{}
		seasonEvidence = append(seasonEvidence, obs.evidenceIDs...)
		overallTotal += obs.value
		sampleSize++
	}
	seasonalityIssue := ""
	if sampleSize == 0 {
		seasonalityIssue = "no_valid_observations"
	} else if len(kinds) > 1 {
		seasonalityIssue = "mixed_value_kinds"
	} else if len(sourceTypes) > 1 {
		seasonalityIssue = "mixed_source_types"
	} else if len(byMonth) < 12 {
		seasonalityIssue = "insufficient_months"
	} else if !(overallTotal/float64(sampleSize) > 0) {
		seasonalityIssue = "non_positive_baseline"
	}
	if len(seasonalitySourceIDs) > 1 {
		warnings = append(warnings, "seasonality omitted: mixed sources")
	} else if seasonalityIssue == "" {
		overallAverage := overallTotal / float64(sampleSize)
		months := make([]int, 0, len(byMonth))
		for month := range byMonth {
			months = append(months, month)
		}
		sort.Ints(months)
		monthlyIndex := make([]ProductSeasonalityMonth, 0, len(months))
		for _, month := range months {
			bucket := byMonth[month]
			sum := 0.0
			for _, v := range bucket {
				sum += v
			}
			average := sum / float64(len(bucket))
			monthlyIndex = append(monthlyIndex, ProductSeasonalityMonth{
				Month: month, Average: average, Index: average / overallAverage, SampleCount: len(bucket),
			})
		}
		peak := monthlyIndex[0]
		trough := monthlyIndex[0]
		for _, item := range monthlyIndex[1:] {
			if item.Index > peak.Index {
				peak = item
			}
			if item.Index < trough.Index {
				trough = item
			}
		}
		seasonality := &ProductSeasonality{
			MonthlyIndex:   monthlyIndex,
			PeakMonth:      peak.Month,
			TroughMonth:    trough.Month,
			SampleSize:     sampleSize,
			MonthsObserved: len(months),
			Methodology:    fmt.Sprintf("observation-weighted monthly average relative to the overall average (%d observations across %d months)", sampleSize, len(months)),
			Confidence:     market.Clamp01(market.ConfidenceForSample(float64(sampleSize), 24)),
			EvidenceIDs:    market.DedupeIDs(seasonEvidence),
		}
		if trough.Index > 0 {
			amplitude := peak.Index / trough.Index
			seasonality.Amplitude = &amplitude
		}
		result.Seasonality = seasonality
	} else if seasonalityIssue == "mixed_value_kinds" {
		warnings = append(warnings, "seasonality omitted: mixed value kinds (searchVolume vs trendIndex)")
	} else if seasonalityIssue == "mixed_source_types" {
		warnings = append(warnings, "seasonality omitted: mixed source types")
	} else if seasonalityIssue == "insufficient_months" {
		warnings = append(warnings, "seasonality requires at least 12 months of observations")
	} else if seasonalityIssue == "non_positive_baseline" {
		warnings = append(warnings, "seasonality omitted: non-positive baseline")
	} else {
		warnings = append(warnings, "seasonality unavailable: no valid observations")
	}

	// Listings.
	listingEvidenceFlat := append([]string{}, input.EvidenceIDs...)
	for _, listing := range input.Listings {
		listingEvidenceFlat = append(listingEvidenceFlat, listing.EvidenceIDs...)
	}
	listingEvidence := market.DedupeIDs(listingEvidenceFlat)
	if len(input.Listings) == 0 {
		warnings = append(warnings, "listing count unavailable: no observed listings")
	} else {
		result.ListingCount = paBuildMetric(
			float64(len(input.Listings)), "listings",
			"count of observed listing pages supplied by caller",
			market.ConfidenceForSample(float64(len(input.Listings)), 10),
			listingEvidence, "",
		)
	}
	reviewCounts := make([]int, 0)
	negativeReviewCounts := 0
	for _, listing := range input.Listings {
		if listing.ReviewCount == nil {
			continue
		}
		count := *listing.ReviewCount
		if math.IsNaN(float64(count)) || math.IsInf(float64(count), 0) {
			continue
		}
		if count < 0 {
			negativeReviewCounts++
			continue
		}
		reviewCounts = append(reviewCounts, count)
	}
	if negativeReviewCounts > 0 {
		suffix := "s"
		if negativeReviewCounts == 1 {
			suffix = ""
		}
		warnings = append(warnings, fmt.Sprintf("ignored %d negative review count%s", negativeReviewCounts, suffix))
	}
	if len(reviewCounts) == 0 {
		warnings = append(warnings, "review count unavailable: no observed listing review counts")
	} else {
		total := 0
		for _, count := range reviewCounts {
			total += count
		}
		result.ReviewCount = paBuildMetric(
			float64(total), "reviews",
			fmt.Sprintf("sum of review counts across %d observed listings", len(reviewCounts)),
			market.ConfidenceForSample(float64(len(reviewCounts)), 10),
			listingEvidence, "",
		)
	}
	prices := make([]float64, 0)
	for _, listing := range input.Listings {
		if listing.Price == nil {
			continue
		}
		price := *listing.Price
		if math.IsNaN(price) || math.IsInf(price, 0) || price < 0 {
			continue
		}
		prices = append(prices, price)
	}
	if len(prices) == 0 {
		warnings = append(warnings, "price metrics unavailable: no observed listing prices")
	} else {
		medianPrice, okMedian := market.Median(prices)
		p25, okP25 := market.Quantile(prices, 0.25)
		p75, okP75 := market.Quantile(prices, 0.75)
		minPrice, maxPrice := prices[0], prices[0]
		for _, price := range prices {
			if price < minPrice {
				minPrice = price
			}
			if price > maxPrice {
				maxPrice = price
			}
		}
		if !okMedian || !okP25 || !okP75 {
			warnings = append(warnings, "price metrics unavailable: no observed listing prices")
		} else {
			confidence := market.ConfidenceForSample(float64(len(prices)), 10)
			result.PriceDistribution = &ProductPriceDistribution{
				Currency: monetaryUnit, SampleSize: len(prices),
				Min: minPrice, Max: maxPrice, Median: medianPrice,
				P25: p25, P75: p75, Confidence: confidence,
				EvidenceIDs: listingEvidence,
			}
			result.MedianPrice = paBuildMetric(
				medianPrice, monetaryUnit,
				fmt.Sprintf("median of %d observed listing prices", len(prices)),
				confidence, listingEvidence, "",
			)
		}
	}

	// Status and overall evidence.
	contributions := 0
	for _, metric := range []*ProductMetric{
		result.SearchDemand, result.ListingCount, result.ReviewCount,
		result.MedianPrice, result.GrowthRate,
	} {
		if metric != nil {
			contributions++
		}
	}
	if result.Seasonality != nil {
		contributions++
	}
	uniqueWarnings := paUniqueStrings(warnings)
	result.Warnings = uniqueWarnings
	if contributions == 0 {
		result.Status = "insufficient_data"
	} else if len(uniqueWarnings) > 0 {
		result.Status = "partial"
	} else {
		result.Status = "ok"
	}
	return result
}

// ---------------------------------------------------------------------------
// Review aspect aggregation (mirrors customer/review-aspects.ts aggregate)
// ---------------------------------------------------------------------------

var paAspectLabels = map[string]string{
	"quality_material":  "Material & quality",
	"size_fit":          "Size & fit",
	"color_appearance":  "Color & appearance",
	"durability":        "Durability",
	"function_ease":     "Function & ease of use",
	"packaging":         "Packaging",
	"shipping":          "Shipping & delivery",
	"value_price":       "Value & price",
	"gift":              "Gift suitability",
	"description_match": "Matches description",
	"seller_service":    "Seller service",
}

type paAspectMentionInput struct {
	ReviewID   string
	AspectID   string
	Sentiment  string
	Confidence float64
	Quote      string
}

type paAspectQuoteInput struct {
	reviewID   string
	text       string
	sentiment  string
	confidence float64
}

func paAggregateReviewAspects(mentions []paAspectMentionInput, maxAspects int) []ReviewAspectSummary {
	type aspectGroup struct {
		positive, negative, neutral, mixed int
		confidences                        []float64
		reviewIDs                          map[string]struct{}
		quotes                             map[string]paAspectQuoteInput
	}
	seen := map[string]struct{}{}
	groups := map[string]*aspectGroup{}
	for _, mention := range mentions {
		if _, known := paAspectLabels[mention.AspectID]; !known {
			continue
		}
		key := mention.ReviewID + "\x00" + mention.AspectID
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		sentiment := mention.Sentiment
		if sentiment != "positive" && sentiment != "negative" && sentiment != "neutral" && sentiment != "mixed" {
			sentiment = "neutral"
		}
		group, ok := groups[mention.AspectID]
		if !ok {
			group = &aspectGroup{
				reviewIDs: map[string]struct{}{},
				quotes:    map[string]paAspectQuoteInput{},
			}
			groups[mention.AspectID] = group
		}
		group.reviewIDs[mention.ReviewID] = struct{}{}
		confidence := mention.Confidence
		if math.IsNaN(confidence) || math.IsInf(confidence, 0) {
			confidence = 0
		}
		group.confidences = append(group.confidences, confidence)
		switch sentiment {
		case "positive":
			group.positive++
		case "negative":
			group.negative++
		case "mixed":
			group.mixed++
		default:
			group.neutral++
		}
		quote := strings.TrimSpace(mention.Quote)
		if quote != "" {
			existing, exists := group.quotes[mention.ReviewID]
			if !exists || confidence > existing.confidence {
				group.quotes[mention.ReviewID] = paAspectQuoteInput{
					reviewID: mention.ReviewID, text: quote, sentiment: sentiment, confidence: confidence,
				}
			}
		}
	}
	result := make([]ReviewAspectSummary, 0, len(groups))
	for aspectID, group := range groups {
		total := group.positive + group.negative + group.neutral + group.mixed
		if total == 0 {
			continue
		}
		quotes := make([]paAspectQuoteInput, 0, len(group.quotes))
		for _, quote := range group.quotes {
			quotes = append(quotes, quote)
		}
		sort.SliceStable(quotes, func(i, j int) bool {
			if quotes[i].confidence != quotes[j].confidence {
				return quotes[i].confidence > quotes[j].confidence
			}
			if quotes[i].reviewID != quotes[j].reviewID {
				return quotes[i].reviewID < quotes[j].reviewID
			}
			return quotes[i].text < quotes[j].text
		})
		if len(quotes) > 3 {
			quotes = quotes[:3]
		}
		outQuotes := make([]ReviewAspectQuote, 0, len(quotes))
		for _, quote := range quotes {
			outQuotes = append(outQuotes, ReviewAspectQuote{
				ReviewID: quote.reviewID, Text: quote.text, Sentiment: quote.sentiment,
			})
		}
		sumConfidence := 0.0
		for _, confidence := range group.confidences {
			sumConfidence += confidence
		}
		reviewCount := len(group.reviewIDs)
		confidenceAvg := 0.0
		if len(group.confidences) > 0 {
			confidenceAvg = paRound(sumConfidence/float64(len(group.confidences)), 2)
		}
		result = append(result, ReviewAspectSummary{
			AspectID:      aspectID,
			Label:         paAspectLabels[aspectID],
			MentionCount:  total,
			ReviewCount:   reviewCount,
			PositiveCount: group.positive,
			NegativeCount: group.negative,
			NeutralCount:  group.neutral,
			MixedCount:    group.mixed,
			PositiveScore: paRound(float64(group.positive)/float64(total)*100, 1),
			NegativeScore: paRound(float64(group.negative)/float64(total)*100, 1),
			NetScore:      paRound(float64(group.positive-group.negative)/float64(total)*100, 1),
			Confidence:    confidenceAvg,
			Quotes:        outQuotes,
		})
	}
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].ReviewCount != result[j].ReviewCount {
			return result[i].ReviewCount > result[j].ReviewCount
		}
		if result[i].Confidence != result[j].Confidence {
			return result[i].Confidence > result[j].Confidence
		}
		return result[i].AspectID < result[j].AspectID
	})
	if maxAspects <= 0 {
		maxAspects = 8
	}
	if len(result) > maxAspects {
		result = result[:maxAspects]
	}
	return result
}
