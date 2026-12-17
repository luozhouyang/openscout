package competition

import (
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

func TokenizeTitle(title string) []string {
	lower := strings.ToLower(title)
	return strings.FieldsFunc(lower, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	})
}

func JaccardSimilarity(left, right map[string]struct{}) float64 {
	if len(left) == 0 || len(right) == 0 {
		return 0
	}
	smaller, larger := left, right
	if len(right) < len(left) {
		smaller, larger = right, left
	}
	intersection := 0
	for token := range smaller {
		if _, ok := larger[token]; ok {
			intersection++
		}
	}
	union := len(left) + len(right) - intersection
	if union == 0 {
		return 0
	}
	return float64(intersection) / float64(union)
}

func ProductSimilarityScore(titles []string) float64 {
	if len(titles) < 2 {
		return 0
	}
	sets := make([]map[string]struct{}, len(titles))
	for i, title := range titles {
		s := map[string]struct{}{}
		for _, tok := range TokenizeTitle(title) {
			s[tok] = struct{}{}
		}
		sets[i] = s
	}
	pairTotal := 0.0
	pairCount := 0
	for i := 0; i < len(sets); i++ {
		for j := i + 1; j < len(sets); j++ {
			pairTotal += JaccardSimilarity(sets[i], sets[j])
			pairCount++
		}
	}
	if pairCount == 0 {
		return 0
	}
	return pairTotal / float64(pairCount)
}

type HhiBreakdown struct {
	HHI        float64   `json:"hhi"`
	Shares     []float64 `json:"shares"`
	Total      float64   `json:"total"`
	Normalized bool      `json:"normalized"`
	Warnings   []string  `json:"warnings"`
}

const shareSumTolerance = 1e-9

var ErrInvalidShares = errors.New("invalid HHI shares")

func ComputeHhiBreakdown(shares []float64) (HhiBreakdown, error) {
	total := 0.0
	for _, share := range shares {
		if math.IsNaN(share) || math.IsInf(share, 0) {
			return HhiBreakdown{}, fmtInvalid("HHI shares must be finite numbers")
		}
		if share < 0 {
			return HhiBreakdown{}, fmtInvalid("HHI shares must be non-negative")
		}
		total += share
	}
	warnings := []string{}
	if len(shares) == 0 || total == 0 {
		warnings = append(warnings, "shares sum to 0; concentration is undefined and reported as 0")
		zeros := make([]float64, len(shares))
		return HhiBreakdown{HHI: 0, Shares: zeros, Total: total, Normalized: false, Warnings: warnings}, nil
	}
	normalized := math.Abs(total-1) > shareSumTolerance
	if normalized {
		warnings = append(warnings, "shares sum to "+formatNumber(total)+"; normalized to 1 before computing HHI")
	}
	normalizedShares := make([]float64, len(shares))
	sumSq := 0.0
	for i, share := range shares {
		normalizedShares[i] = share / total
		sumSq += normalizedShares[i] * normalizedShares[i]
	}
	return HhiBreakdown{
		HHI:        sumSq * 10000,
		Shares:     normalizedShares,
		Total:      total,
		Normalized: normalized,
		Warnings:   warnings,
	}, nil
}

type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }

func fmtInvalid(msg string) error { return &ValidationError{Message: msg} }

func formatNumber(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func ComputeHhi(shares []float64) (float64, error) {
	b, err := ComputeHhiBreakdown(shares)
	if err != nil {
		return 0, err
	}
	return b.HHI, nil
}

type PriceDistribution struct {
	Values   []float64 `json:"values"`
	Count    int       `json:"count"`
	Min      *float64  `json:"min,omitempty"`
	Max      *float64  `json:"max,omitempty"`
	P25      *float64  `json:"p25,omitempty"`
	Median   *float64  `json:"median,omitempty"`
	P75      *float64  `json:"p75,omitempty"`
	Currency string    `json:"currency,omitempty"`
}

func Percentile(sortedValues []float64, p float64) *float64 {
	if len(sortedValues) == 0 {
		return nil
	}
	if len(sortedValues) == 1 {
		v := sortedValues[0]
		return &v
	}
	clamped := math.Min(1, math.Max(0, p))
	position := float64(len(sortedValues)-1) * clamped
	lowerIndex := int(math.Floor(position))
	upperIndex := int(math.Ceil(position))
	lower := sortedValues[lowerIndex]
	upper := sortedValues[upperIndex]
	if lowerIndex == upperIndex {
		return &lower
	}
	v := lower + (upper-lower)*(position-float64(lowerIndex))
	return &v
}

func PriceDistributionOf(values []float64) PriceDistribution {
	finite := make([]float64, 0, len(values))
	for _, v := range values {
		if !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 {
			finite = append(finite, v)
		}
	}
	sort.Float64s(finite)
	dist := PriceDistribution{Values: finite, Count: len(finite)}
	if len(finite) > 0 {
		minV := finite[0]
		maxV := finite[len(finite)-1]
		dist.Min = &minV
		dist.Max = &maxV
	}
	dist.P25 = Percentile(finite, 0.25)
	dist.Median = Percentile(finite, 0.5)
	dist.P75 = Percentile(finite, 0.75)
	return dist
}