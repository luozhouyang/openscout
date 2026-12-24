package services

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// ---------------------------------------------------------------------------
// Trend DTOs (camelCase JSON matching @openscout/contracts)
// ---------------------------------------------------------------------------

// TrendImportSource mirrors TrendImportSourceSchema.
type TrendImportSource struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	URL         string `json:"url,omitempty"`
	Methodology string `json:"methodology,omitempty"`
}

// TrendImportRequest mirrors TrendImportRequestSchema.
type TrendImportRequest struct {
	Format  string            `json:"format"`
	Content string            `json:"content"`
	Source  TrendImportSource `json:"source"`
}

// TrendWriteCounts mirrors TrendWriteCountsSchema.
type TrendWriteCounts struct {
	Inserted  int `json:"inserted"`
	Updated   int `json:"updated"`
	Unchanged int `json:"unchanged"`
	Skipped   int `json:"skipped"`
}

// TrendImportError mirrors TrendImportErrorSchema.
type TrendImportError struct {
	Row         *int   `json:"row,omitempty"`
	SeriesIndex *int   `json:"seriesIndex,omitempty"`
	Field       string `json:"field,omitempty"`
	Message     string `json:"message"`
}

// TrendImportResult mirrors TrendImportResultSchema.
type TrendImportResult struct {
	Status              string             `json:"status"`
	SourceID            string             `json:"sourceId"`
	SeriesProcessed     int                `json:"seriesProcessed"`
	KeywordsCreated     int                `json:"keywordsCreated"`
	KeywordObservations TrendWriteCounts   `json:"keywordObservations"`
	TrendObservations   TrendWriteCounts   `json:"trendObservations"`
	Errors              []TrendImportError `json:"errors"`
	Warnings            []string           `json:"warnings"`
}

// TrendSourceDescriptor mirrors TrendSourceDescriptorSchema.
type TrendSourceDescriptor struct {
	ID           string                  `json:"id"`
	Label        string                  `json:"label"`
	Kind         string                  `json:"kind"`
	SubjectKinds []string                `json:"subjectKinds"`
	Capabilities TrendSourceCapabilities `json:"capabilities"`
	AuthRequired bool                    `json:"authRequired"`
	Units        []string                `json:"units"`
	Status       string                  `json:"status"`
}

// TrendSourceCapabilities mirrors TrendSourceDescriptorSchema.capabilities.
type TrendSourceCapabilities struct {
	Search  bool `json:"search"`
	History bool `json:"history"`
	Refresh bool `json:"refresh"`
}

// TrendConsensusSignal mirrors TrendConsensusSignalSchema.
type TrendConsensusSignal struct {
	SourceID    string   `json:"sourceId"`
	SourceType  *string  `json:"sourceType,omitempty"`
	Unit        string   `json:"unit"`
	Direction   string   `json:"direction"`
	PointCount  int      `json:"pointCount"`
	LatestAt    string   `json:"latestAt"`
	EvidenceIDs []string `json:"evidenceIds"`
}

// TrendConsensus mirrors TrendConsensusSchema.
type TrendConsensus struct {
	KeywordID   string                 `json:"keywordId"`
	Keyword     string                 `json:"keyword"`
	Direction   string                 `json:"direction"`
	Agreement   string                 `json:"agreement"`
	SourceCount int                    `json:"sourceCount"`
	Signals     []TrendConsensusSignal `json:"signals"`
	Warnings    []string               `json:"warnings"`
	EvidenceIDs []string               `json:"evidenceIds"`
}

// TrendSourceSummary mirrors TrendSourceSummarySchema.
type TrendSourceSummary struct {
	SourceID     string   `json:"sourceId"`
	SourceType   *string  `json:"sourceType,omitempty"`
	Units        []string `json:"units"`
	KeywordCount int      `json:"keywordCount"`
	PointCount   int      `json:"pointCount"`
	EarliestAt   *string  `json:"earliestAt,omitempty"`
	LatestAt     *string  `json:"latestAt,omitempty"`
}

// TrendMarketViewInput mirrors TrendMarketViewInputSchema.
type TrendMarketViewInput struct {
	MarketID   string   `json:"marketId"`
	KeywordIDs []string `json:"keywordIds,omitempty"`
	From       string   `json:"from,omitempty"`
	To         string   `json:"to,omitempty"`
	Limit      int      `json:"limit,omitempty"`
}

// TrendMarketPoint is one point of a market-view keyword series.
type TrendMarketPoint struct {
	At         string  `json:"at"`
	EndAt      *string `json:"endAt,omitempty"`
	Value      float64 `json:"value"`
	EvidenceID *string `json:"evidenceId,omitempty"`
}

// TrendMarketSeries is one keyword/source/unit series in the market view.
type TrendMarketSeries struct {
	KeywordID  string             `json:"keywordId"`
	Keyword    string             `json:"keyword"`
	SourceID   string             `json:"sourceId"`
	SourceType *string            `json:"sourceType,omitempty"`
	Unit       string             `json:"unit"`
	Points     []TrendMarketPoint `json:"points"`
}

// TrendMarketCoverage mirrors TrendMarketViewSchema.coverage.
type TrendMarketCoverage struct {
	KeywordCount int     `json:"keywordCount"`
	SeriesCount  int     `json:"seriesCount"`
	PointCount   int     `json:"pointCount"`
	EarliestAt   *string `json:"earliestAt,omitempty"`
	LatestAt     *string `json:"latestAt,omitempty"`
}

// TrendMarketView mirrors TrendMarketViewSchema.
type TrendMarketView struct {
	Status    string               `json:"status"`
	MarketID  string               `json:"marketId"`
	Series    []TrendMarketSeries  `json:"series"`
	Sources   []TrendSourceSummary `json:"sources"`
	Consensus []TrendConsensus     `json:"consensus"`
	Coverage  TrendMarketCoverage  `json:"coverage"`
	Warnings  []string             `json:"warnings"`
}

// TrendListingViewInput mirrors TrendListingViewInputSchema.
type TrendListingViewInput struct {
	ListingID string `json:"listingId,omitempty"`
	ProductID string `json:"productId,omitempty"`
	From      string `json:"from,omitempty"`
	To        string `json:"to,omitempty"`
}

// TrendListingRef identifies the listing behind a listing trend view.
type TrendListingRef struct {
	ID         string  `json:"id"`
	PlatformID string  `json:"platformId"`
	ExternalID string  `json:"externalId"`
	Title      *string `json:"title,omitempty"`
}

// TrendListingPoint is one observation point in a listing trend series.
type TrendListingPoint struct {
	At         string  `json:"at"`
	Value      float64 `json:"value"`
	Currency   *string `json:"currency,omitempty"`
	EvidenceID *string `json:"evidenceId,omitempty"`
}

// TrendListingSeries is one metric/source grouping for a listing.
type TrendListingSeries struct {
	Metric   string              `json:"metric"`
	SourceID string              `json:"sourceId"`
	RankKind *string             `json:"rankKind,omitempty"`
	Unit     string              `json:"unit"`
	Points   []TrendListingPoint `json:"points"`
}

// TrendListingCoverage mirrors ListingTrendViewSchema.coverage.
type TrendListingCoverage struct {
	ObservationCount int     `json:"observationCount"`
	EarliestAt       *string `json:"earliestAt,omitempty"`
	LatestAt         *string `json:"latestAt,omitempty"`
}

// TrendListingView mirrors ListingTrendViewSchema.
type TrendListingView struct {
	Status   string               `json:"status"`
	Listing  TrendListingRef      `json:"listing"`
	Series   []TrendListingSeries `json:"series"`
	Coverage TrendListingCoverage `json:"coverage"`
	Warnings []string             `json:"warnings"`
}

// TrendListingViewResult mirrors TrendListingViewResultSchema.
type TrendListingViewResult struct {
	Status   string             `json:"status"`
	Listings []TrendListingView `json:"listings"`
	Warnings []string           `json:"warnings"`
}

// TrendsKeyword is the contract keyword shape used by search/keyword-trend reads.
type TrendsKeyword struct {
	ID             string  `json:"id"`
	Term           string  `json:"term"`
	NormalizedTerm string  `json:"normalizedTerm"`
	MarketID       *string `json:"marketId,omitempty"`
}

// TrendsKeywordSearchInput filters keyword search.
type TrendsKeywordSearchInput struct {
	Query    string `json:"query,omitempty"`
	MarketID string `json:"marketId,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// TrendsKeywordSearchResult is a page of keywords plus total count.
type TrendsKeywordSearchResult struct {
	Items []TrendsKeyword `json:"items"`
	Total int             `json:"total"`
}

// TrendsKeywordObservation mirrors KeywordObservationSchema.
type TrendsKeywordObservation struct {
	ID           string   `json:"id"`
	KeywordID    string   `json:"keywordId"`
	ObservedAt   string   `json:"observedAt"`
	SearchVolume *int     `json:"searchVolume,omitempty"`
	TrendIndex   *float64 `json:"trendIndex,omitempty"`
	SourceID     string   `json:"sourceId"`
	EvidenceID   *string  `json:"evidenceId,omitempty"`
}

// TrendsTrendObservation mirrors TrendObservationSchema.
type TrendsTrendObservation struct {
	ID          string  `json:"id"`
	KeywordID   string  `json:"keywordId"`
	PeriodStart string  `json:"periodStart"`
	PeriodEnd   string  `json:"periodEnd"`
	Value       float64 `json:"value"`
	SourceID    string  `json:"sourceId"`
	EvidenceID  *string `json:"evidenceId,omitempty"`
}

// TrendsKeywordObservationsInput filters keyword observation listing.
type TrendsKeywordObservationsInput struct {
	KeywordIDs []string `json:"keywordIds,omitempty"`
	Limit      int      `json:"limit,omitempty"`
}

// TrendsTrendObservationsInput filters trend observation listing.
type TrendsTrendObservationsInput struct {
	KeywordIDs []string `json:"keywordIds,omitempty"`
	Limit      int      `json:"limit,omitempty"`
}

// TrendsKeywordTrendsInput requests keyword observations, trend points and consensus.
type TrendsKeywordTrendsInput struct {
	Keyword  string `json:"keyword"`
	MarketID string `json:"marketId,omitempty"`
	From     string `json:"from,omitempty"`
	To       string `json:"to,omitempty"`
}

// TrendsKeywordTrendSource describes one source/unit series for one keyword.
type TrendsKeywordTrendSource struct {
	SourceID   string  `json:"sourceId"`
	SourceType *string `json:"sourceType,omitempty"`
	Unit       string  `json:"unit"`
	PointCount int     `json:"pointCount"`
	Earliest   string  `json:"earliest"`
	Latest     string  `json:"latest"`
}

// TrendsKeywordTrendsResult is the keyword-trends read model.
type TrendsKeywordTrendsResult struct {
	Keyword      *TrendsKeyword             `json:"keyword,omitempty"`
	Observations []TrendsKeywordObservation `json:"observations"`
	TrendPoints  []TrendsTrendObservation   `json:"trendPoints"`
	Sources      []TrendsKeywordTrendSource `json:"sources"`
	Directions   []TrendConsensusSignal     `json:"directions"`
	Consensus    TrendConsensus             `json:"consensus"`
}

// TrendsSeasonalityInput requests seasonality analysis for one keyword.
type TrendsSeasonalityInput struct {
	Keyword  string `json:"keyword"`
	MarketID string `json:"marketId,omitempty"`
	From     string `json:"from,omitempty"`
	To       string `json:"to,omitempty"`
	SourceID string `json:"sourceId,omitempty"`
}

// TrendsSeasonalityMonth mirrors MonthSeasonality.
type TrendsSeasonalityMonth struct {
	Month       int     `json:"month"`
	Average     float64 `json:"average"`
	Index       float64 `json:"index"`
	SampleCount int     `json:"sampleCount"`
}

// TrendsSeasonalitySummary mirrors SeasonalityResult.
type TrendsSeasonalitySummary struct {
	MonthlyIndex   []TrendsSeasonalityMonth `json:"monthlyIndex"`
	PeakMonth      int                      `json:"peakMonth"`
	TroughMonth    int                      `json:"troughMonth"`
	Amplitude      *float64                 `json:"amplitude,omitempty"`
	SampleSize     int                      `json:"sampleSize"`
	MonthsObserved int                      `json:"monthsObserved"`
	Methodology    string                   `json:"methodology"`
	Confidence     float64                  `json:"confidence"`
	EvidenceIDs    []string                 `json:"evidenceIds"`
}

// TrendsSeasonalityResult mirrors SeasonalityReport.
type TrendsSeasonalityResult struct {
	Status      string                    `json:"status"`
	Result      *TrendsSeasonalitySummary `json:"result,omitempty"`
	Warnings    []string                  `json:"warnings"`
	EvidenceIDs []string                  `json:"evidenceIds"`
}

// TrendsServiceOptions configures TrendsService; mainly useful for tests.
type TrendsServiceOptions struct {
	DB                 *sql.DB
	Repository         *repositories.Trends
	Now                func() time.Time
	ExtensionConnected func() bool
}

// TrendsService exposes trend import/view/keyword analysis operations to Wails.
type TrendsService struct {
	repo               *repositories.Trends
	now                func() time.Time
	extensionConnected func() bool
}

// NewTrendsService creates a TrendsService backed by db.
func NewTrendsService(db *sql.DB) *TrendsService {
	return NewTrendsServiceWithOptions(TrendsServiceOptions{DB: db})
}

// NewTrendsServiceWithOptions creates a TrendsService with injected dependencies.
func NewTrendsServiceWithOptions(opts TrendsServiceOptions) *TrendsService {
	repo := opts.Repository
	if repo == nil && opts.DB != nil {
		repo = repositories.NewTrends(opts.DB)
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &TrendsService{
		repo:               repo,
		now:                now,
		extensionConnected: opts.ExtensionConnected,
	}
}

func (s *TrendsService) trendsRepo() (*repositories.Trends, error) {
	if s == nil || s.repo == nil {
		return nil, apperr.New(apperr.CodeInternal, "trends service is not configured")
	}
	return s.repo, nil
}

func trendsNowString(s *TrendsService) string {
	return s.now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func trendsIsoFromMs(ms int64) string {
	return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z")
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

const (
	trendsMaxPoints = 20000
	trendsMaxSeries = 500
)

var trendsDateOnlyPattern = regexp.MustCompile("^\\d{4}-\\d{2}-\\d{2}$")
var trendsDateTimePattern = regexp.MustCompile("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-]\\d{2}:\\d{2})$")
var trendsSourceIDPattern = regexp.MustCompile("^[a-z0-9][a-z0-9._-]{0,63}$")

func trendsInvalid(message string) error {
	return apperr.New(apperr.CodeInvalidInput, message)
}

func trendsUpperMarket(marketID string) string {
	trimmed := strings.TrimSpace(marketID)
	if trimmed == "" {
		return ""
	}
	return strings.ToUpper(trimmed)
}

func trendsNormalizeDate(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	if trendsDateOnlyPattern.MatchString(trimmed) {
		parsed, err := time.Parse("2006-01-02", trimmed)
		if err != nil {
			return "", false
		}
		return parsed.UTC().Format("2006-01-02T15:04:05.000Z"), true
	}
	if !trendsDateTimePattern.MatchString(trimmed) {
		return "", false
	}
	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return "", false
	}
	return parsed.UTC().Format("2006-01-02T15:04:05.000Z"), true
}

func trendsIsoNormalize(value string) (string, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", false
	}
	if normalized, ok := trendsNormalizeDate(trimmed); ok {
		return normalized, true
	}
	if parsed, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return parsed.UTC().Format("2006-01-02T15:04:05.000Z"), true
	}
	return "", false
}

func trendsParseTimeMs(value string) (int64, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0, false
	}
	if parsed, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return parsed.UTC().UnixMilli(), true
	}
	if parsed, err := time.Parse("2006-01-02", trimmed); err == nil {
		return parsed.UTC().UnixMilli(), true
	}
	return 0, false
}

type trendsRange struct {
	fromMs *int64
	toMs   *int64
}

func trendsNormalizeRange(from, to string) trendsRange {
	var out trendsRange
	if raw := strings.TrimSpace(from); raw != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			ms := parsed.UTC().UnixMilli()
			out.fromMs = &ms
		} else if parsed, err := time.Parse("2006-01-02", raw); err == nil {
			ms := parsed.UTC().UnixMilli()
			out.fromMs = &ms
		}
	}
	if raw := strings.TrimSpace(to); raw != "" {
		if trendsDateOnlyPattern.MatchString(raw) {
			if parsed, err := time.Parse("2006-01-02", raw); err == nil {
				ms := parsed.UTC().UnixMilli() + 86400000 - 1
				out.toMs = &ms
			}
		} else if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			ms := parsed.UTC().UnixMilli()
			out.toMs = &ms
		}
	}
	return out
}

func (r trendsRange) includes(value string) bool {
	ms, ok := trendsParseTimeMs(value)
	if !ok {
		return false
	}
	if r.fromMs != nil && ms < *r.fromMs {
		return false
	}
	if r.toMs != nil && ms > *r.toMs {
		return false
	}
	return true
}

func trendsSanitizeSourceURL(raw string) *string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil
	}
	sanitized := parsed.Scheme + "://" + parsed.Host + parsed.Path
	return &sanitized
}

type trendsParsedKeywordPoint struct {
	ObservedAt   string
	SearchVolume *int
	TrendIndex   *float64
}

type trendsParsedPeriodPoint struct {
	PeriodStart string
	PeriodEnd   string
	Value       float64
}

type trendsParsedSeries struct {
	Kind          string
	Keyword       string
	MarketID      string
	KeywordPoints []trendsParsedKeywordPoint
	PeriodPoints  []trendsParsedPeriodPoint
}

type trendsParsedImport struct {
	Source   TrendImportSource
	Series   []trendsParsedSeries
	Errors   []TrendImportError
	Warnings []string
}

func trendsIntPtr(v int) *int             { return &v }
func trendsFloat64Ptr(v float64) *float64 { return &v }

func trendsNumberValue(raw any) (float64, bool) {
	switch value := raw.(type) {
	case json.Number:
		f, err := value.Float64()
		return f, err == nil
	case float64:
		return value, true
	case int:
		return float64(value), true
	case int64:
		return float64(value), true
	default:
		return 0, false
	}
}

func trendsParseNumber(raw string, integer bool) (float64, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, false
	}
	value, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
		return 0, false
	}
	if integer && math.Trunc(value) != value {
		return 0, false
	}
	return value, true
}

func trendsParseCSVRows(content string) [][]string {
	rows := make([][]string, 0)
	row := make([]string, 0)
	var cell strings.Builder
	quoted := false
	for i := 0; i < len(content); i++ {
		ch := content[i]
		if quoted {
			if ch == '"' && i+1 < len(content) && content[i+1] == '"' {
				cell.WriteByte('"')
				i++
			} else if ch == '"' {
				quoted = false
			} else {
				cell.WriteByte(ch)
			}
			continue
		}
		switch ch {
		case '"':
			quoted = true
		case ',':
			row = append(row, cell.String())
			cell.Reset()
		case '\n':
			row = append(row, cell.String())
			rows = append(rows, row)
			row = make([]string, 0)
			cell.Reset()
		case '\r':
		default:
			cell.WriteByte(ch)
		}
	}
	if cell.Len() > 0 || len(row) > 0 {
		row = append(row, cell.String())
		rows = append(rows, row)
	}
	filtered := make([][]string, 0, len(rows))
	for _, entry := range rows {
		nonEmpty := false
		for _, value := range entry {
			if strings.TrimSpace(value) != "" {
				nonEmpty = true
				break
			}
		}
		if nonEmpty {
			filtered = append(filtered, entry)
		}
	}
	return filtered
}

func trendsParseSeriesEnvelope(raw any, seriesIndex int) (trendsParsedSeries, *TrendImportError) {
	record, ok := raw.(map[string]any)
	if !ok {
		return trendsParsedSeries{}, &TrendImportError{
			SeriesIndex: trendsIntPtr(seriesIndex), Field: "series", Message: "invalid series",
		}
	}
	kind, _ := record["kind"].(string)
	if kind != "keyword" && kind != "period" {
		return trendsParsedSeries{}, &TrendImportError{
			SeriesIndex: trendsIntPtr(seriesIndex), Field: "kind", Message: "kind must be keyword or period",
		}
	}
	keywordRaw, _ := record["keyword"].(string)
	keyword := strings.TrimSpace(keywordRaw)
	if keyword == "" || len([]rune(keyword)) > 200 {
		return trendsParsedSeries{}, &TrendImportError{
			SeriesIndex: trendsIntPtr(seriesIndex), Field: "keyword", Message: "keyword must be 1-200 characters",
		}
	}
	marketID := ""
	if rawMarket, exists := record["marketId"]; exists && rawMarket != nil {
		marketText, isString := rawMarket.(string)
		trimmed := strings.TrimSpace(marketText)
		if !isString || trimmed == "" || len([]rune(trimmed)) > 16 {
			return trendsParsedSeries{}, &TrendImportError{
				SeriesIndex: trendsIntPtr(seriesIndex), Field: "marketId", Message: "marketId must be 1-16 characters",
			}
		}
		marketID = strings.ToUpper(trimmed)
	}
	pointsRaw, ok := record["points"].([]any)
	if !ok || len(pointsRaw) == 0 {
		return trendsParsedSeries{}, &TrendImportError{
			SeriesIndex: trendsIntPtr(seriesIndex), Field: "points", Message: "points must be a non-empty array",
		}
	}
	return trendsParsedSeries{Kind: kind, Keyword: keyword, MarketID: marketID}, nil
}

func trendsParseImport(request TrendImportRequest) (trendsParsedImport, error) {
	if request.Format != "json" && request.Format != "csv" {
		return trendsParsedImport{}, trendsInvalid("Invalid trend import request: format must be json or csv")
	}
	if len(request.Content) == 0 || len(request.Content) > 5*1024*1024 {
		return trendsParsedImport{}, trendsInvalid("Invalid trend import request: content must be 1 byte to 5 MB")
	}
	sourceID := strings.TrimSpace(request.Source.ID)
	if !trendsSourceIDPattern.MatchString(sourceID) {
		return trendsParsedImport{}, trendsInvalid("Invalid trend import request: source.id must be a lowercase slug")
	}
	if request.Source.Type != "third_party" && request.Source.Type != "user_provided" {
		return trendsParsedImport{}, trendsInvalid("Invalid trend import request: source.type must be third_party or user_provided")
	}
	methodology := strings.TrimSpace(request.Source.Methodology)
	if len([]rune(methodology)) > 500 {
		return trendsParsedImport{}, trendsInvalid("Invalid trend import request: source.methodology must be at most 500 characters")
	}
	source := TrendImportSource{
		ID:          sourceID,
		Type:        request.Source.Type,
		Methodology: methodology,
	}
	if strings.TrimSpace(request.Source.URL) != "" {
		sanitized := trendsSanitizeSourceURL(strings.TrimSpace(request.Source.URL))
		if sanitized == nil {
			return trendsParsedImport{}, trendsInvalid("Invalid trend import request: source.url must be a valid http(s) URL")
		}
		source.URL = *sanitized
	}

	if request.Format == "json" {
		parsed, err := trendsParseJSONImport(request.Content, source)
		if err != nil {
			return trendsParsedImport{}, err
		}
		return parsed, nil
	}
	parsed, err := trendsParseCSVImport(request.Content, source)
	if err != nil {
		return trendsParsedImport{}, err
	}
	return parsed, nil
}

func trendsParseJSONImport(content string, source TrendImportSource) (trendsParsedImport, error) {
	decoder := json.NewDecoder(strings.NewReader(content))
	decoder.UseNumber()
	var rootRaw any
	if err := decoder.Decode(&rootRaw); err != nil {
		return trendsParsedImport{}, trendsInvalid("Invalid JSON trend import file")
	}
	root, ok := rootRaw.(map[string]any)
	if !ok {
		return trendsParsedImport{}, trendsInvalid("Trend import JSON must contain version: 1 and a series array")
	}
	version, versionOK := trendsNumberValue(root["version"])
	seriesRaw, seriesOK := root["series"].([]any)
	if !versionOK || version != 1 || !seriesOK {
		return trendsParsedImport{}, trendsInvalid("Trend import JSON must contain version: 1 and a series array")
	}
	if len(seriesRaw) == 0 {
		return trendsParsedImport{}, trendsInvalid("Trend import JSON must contain at least one series")
	}
	if len(seriesRaw) > trendsMaxSeries {
		return trendsParsedImport{}, trendsInvalid("Trend import supports at most 500 series")
	}
	parsed := trendsParsedImport{Source: source, Series: make([]trendsParsedSeries, 0), Errors: make([]TrendImportError, 0), Warnings: make([]string, 0)}
	totalPoints := 0
	for seriesIndex, rawSeries := range seriesRaw {
		envelope, envelopeErr := trendsParseSeriesEnvelope(rawSeries, seriesIndex)
		if envelopeErr != nil {
			parsed.Errors = append(parsed.Errors, *envelopeErr)
			continue
		}
		record := rawSeries.(map[string]any)
		pointsRaw, _ := record["points"].([]any)
		keywordPoints := make([]trendsParsedKeywordPoint, 0)
		periodPoints := make([]trendsParsedPeriodPoint, 0)
		for pointIndex, rawPoint := range pointsRaw {
			fieldPrefix := fmt.Sprintf("points.%d", pointIndex)
			point, isMap := rawPoint.(map[string]any)
			if !isMap {
				parsed.Errors = append(parsed.Errors, TrendImportError{
					SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "invalid point",
				})
				continue
			}
			if envelope.Kind == "keyword" {
				observedRaw, _ := point["observedAt"].(string)
				observedAt, ok := trendsNormalizeDate(observedRaw)
				if !ok {
					parsed.Errors = append(parsed.Errors, TrendImportError{
						SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix + ".observedAt", Message: "invalid observedAt",
					})
					continue
				}
				var searchVolume *int
				var trendIndex *float64
				pointErr := false
				if rawValue, exists := point["searchVolume"]; exists && rawValue != nil {
					value, ok := trendsNumberValue(rawValue)
					if !ok || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || math.Trunc(value) != value {
						parsed.Errors = append(parsed.Errors, TrendImportError{
							SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "searchVolume must be a non-negative integer",
						})
						pointErr = true
					} else {
						v := int(value)
						searchVolume = &v
					}
				}
				if !pointErr {
					if rawValue, exists := point["trendIndex"]; exists && rawValue != nil {
						value, ok := trendsNumberValue(rawValue)
						if !ok || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
							parsed.Errors = append(parsed.Errors, TrendImportError{
								SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "trendIndex must be a non-negative number",
							})
							pointErr = true
						} else {
							v := value
							trendIndex = &v
						}
					}
				}
				if pointErr {
					continue
				}
				if searchVolume == nil && trendIndex == nil {
					parsed.Errors = append(parsed.Errors, TrendImportError{
						SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "searchVolume or trendIndex is required",
					})
					continue
				}
				keywordPoints = append(keywordPoints, trendsParsedKeywordPoint{
					ObservedAt: observedAt, SearchVolume: searchVolume, TrendIndex: trendIndex,
				})
			} else {
				startRaw, _ := point["periodStart"].(string)
				endRaw, _ := point["periodEnd"].(string)
				periodStart, startOK := trendsNormalizeDate(startRaw)
				periodEnd, endOK := trendsNormalizeDate(endRaw)
				if !startOK || !endOK || periodStart > periodEnd {
					parsed.Errors = append(parsed.Errors, TrendImportError{
						SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "invalid period range",
					})
					continue
				}
				valueRaw, exists := point["value"]
				value, ok := trendsNumberValue(valueRaw)
				if !exists || !ok || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
					parsed.Errors = append(parsed.Errors, TrendImportError{
						SeriesIndex: trendsIntPtr(seriesIndex), Field: fieldPrefix, Message: "value must be a non-negative number",
					})
					continue
				}
				periodPoints = append(periodPoints, trendsParsedPeriodPoint{
					PeriodStart: periodStart, PeriodEnd: periodEnd, Value: value,
				})
			}
		}
		if envelope.Kind == "keyword" {
			if len(keywordPoints) == 0 {
				continue
			}
			envelope.KeywordPoints = keywordPoints
			totalPoints += len(keywordPoints)
		} else {
			if len(periodPoints) == 0 {
				continue
			}
			envelope.PeriodPoints = periodPoints
			totalPoints += len(periodPoints)
		}
		parsed.Series = append(parsed.Series, envelope)
	}
	if totalPoints > trendsMaxPoints {
		return trendsParsedImport{}, trendsInvalid("Trend import supports at most 20000 points")
	}
	return parsed, nil
}

func trendsCell(row []string, index int) string {
	if index < 0 || index >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[index])
}

func trendsParseCSVImport(content string, source TrendImportSource) (trendsParsedImport, error) {
	rows := trendsParseCSVRows(content)
	if len(rows) == 0 {
		return trendsParsedImport{}, trendsInvalid("CSV trend import is empty")
	}
	header := make([]string, len(rows[0]))
	headerIndex := map[string]int{}
	for i, column := range rows[0] {
		trimmed := strings.TrimSpace(column)
		header[i] = trimmed
		if _, exists := headerIndex[trimmed]; !exists {
			headerIndex[trimmed] = i
		}
	}
	required := []string{"kind", "keyword", "observedAt", "periodStart", "periodEnd", "searchVolume", "trendIndex", "value"}
	for _, column := range required {
		if _, exists := headerIndex[column]; !exists {
			return trendsParsedImport{}, trendsInvalid("CSV trend import is missing required column: " + column)
		}
	}
	if len(rows)-1 > trendsMaxPoints {
		return trendsParsedImport{}, trendsInvalid("Trend import supports at most 20000 points")
	}
	groupIndex := map[string]int{}
	series := make([]trendsParsedSeries, 0)
	ensureSeries := func(kind, keyword, marketID string) int {
		key := kind + "\x00" + strings.ToLower(keyword) + "\x00" + marketID
		if idx, exists := groupIndex[key]; exists {
			return idx
		}
		idx := len(series)
		groupIndex[key] = idx
		series = append(series, trendsParsedSeries{Kind: kind, Keyword: keyword, MarketID: marketID})
		return idx
	}
	errorsOut := make([]TrendImportError, 0)
	for rowIndex := 1; rowIndex < len(rows); rowIndex++ {
		row := rows[rowIndex]
		line := rowIndex + 1
		kind := trendsCell(row, headerIndex["kind"])
		keyword := trendsCell(row, headerIndex["keyword"])
		marketRaw := ""
		if idx, ok := headerIndex["market"]; ok {
			marketRaw = trendsCell(row, idx)
		}
		if (kind != "keyword" && kind != "period") || keyword == "" {
			field := "keyword"
			if kind == "" {
				field = "kind"
			}
			errorsOut = append(errorsOut, TrendImportError{
				Row: trendsIntPtr(line), Field: field, Message: "kind must be keyword|period and keyword is required",
			})
			continue
		}
		marketID := ""
		if trimmed := strings.TrimSpace(marketRaw); trimmed != "" {
			marketID = strings.ToUpper(trimmed)
		}
		if kind == "keyword" {
			observedAt, ok := trendsNormalizeDate(trendsCell(row, headerIndex["observedAt"]))
			if !ok {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "observedAt", Message: "invalid observedAt",
				})
				continue
			}
			searchRaw := trendsCell(row, headerIndex["searchVolume"])
			trendRaw := trendsCell(row, headerIndex["trendIndex"])
			var searchVolume *int
			var trendIndex *float64
			bad := false
			if searchRaw != "" {
				value, ok := trendsParseNumber(searchRaw, true)
				if !ok {
					errorsOut = append(errorsOut, TrendImportError{
						Row: trendsIntPtr(line), Field: "searchVolume", Message: "invalid searchVolume",
					})
					bad = true
				} else {
					v := int(value)
					searchVolume = &v
				}
			}
			if bad {
				continue
			}
			if trendRaw != "" {
				value, ok := trendsParseNumber(trendRaw, false)
				if !ok {
					errorsOut = append(errorsOut, TrendImportError{
						Row: trendsIntPtr(line), Field: "trendIndex", Message: "invalid trendIndex",
					})
					continue
				}
				v := value
				trendIndex = &v
			}
			if searchVolume == nil && trendIndex == nil {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "value", Message: "searchVolume or trendIndex is required",
				})
				continue
			}
			idx := ensureSeries("keyword", keyword, marketID)
			series[idx].KeywordPoints = append(series[idx].KeywordPoints, trendsParsedKeywordPoint{
				ObservedAt: observedAt, SearchVolume: searchVolume, TrendIndex: trendIndex,
			})
		} else {
			periodStart, startOK := trendsNormalizeDate(trendsCell(row, headerIndex["periodStart"]))
			if !startOK {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "periodStart", Message: "invalid periodStart",
				})
				continue
			}
			periodEnd, endOK := trendsNormalizeDate(trendsCell(row, headerIndex["periodEnd"]))
			if !endOK {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "periodEnd", Message: "invalid periodEnd",
				})
				continue
			}
			if periodStart > periodEnd {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "periodStart", Message: "periodStart must not be after periodEnd",
				})
				continue
			}
			value, ok := trendsParseNumber(trendsCell(row, headerIndex["value"]), false)
			if !ok {
				errorsOut = append(errorsOut, TrendImportError{
					Row: trendsIntPtr(line), Field: "value", Message: "invalid value",
				})
				continue
			}
			idx := ensureSeries("period", keyword, marketID)
			series[idx].PeriodPoints = append(series[idx].PeriodPoints, trendsParsedPeriodPoint{
				PeriodStart: periodStart, PeriodEnd: periodEnd, Value: value,
			})
		}
	}
	return trendsParsedImport{
		Source: source, Series: series, Errors: errorsOut, Warnings: make([]string, 0),
	}, nil
}

// ---------------------------------------------------------------------------
// Import + series recording
// ---------------------------------------------------------------------------

type trendsSeriesWriteResult struct {
	Counts  repositories.TrendWriteCounts
	Skipped int
	Errors  []string
}

func trendsSHA(value string, length int) string {
	sum := sha256.Sum256([]byte(value))
	encoded := hex.EncodeToString(sum[:])
	if length > len(encoded) {
		length = len(encoded)
	}
	return encoded[:length]
}

func trendsEvidenceWrite(
	observationID, fieldPath, sourceID, sourceType, sourceURL, methodology string,
	observedAt string,
	normalizedValue string,
	rawValue string,
	metadata map[string]any,
	now string,
) (string, repositories.TrendEvidenceWrite) {
	evidenceID := "ev-" + observationID[4:] + "-" + trendsSHA(observationID+"\x00"+fieldPath+"\x00"+normalizedValue, 12)
	metadataJSON := "{}"
	if encoded, err := json.Marshal(metadata); err == nil {
		metadataJSON = string(encoded)
	}
	collectedAt := now
	evidence := repositories.TrendEvidenceWrite{
		ID:           evidenceID,
		SourceType:   sourceType,
		CollectedAt:  collectedAt,
		MetadataJSON: metadataJSON,
	}
	if sourceID != "" {
		value := sourceID
		evidence.SourceID = &value
	}
	if sourceURL != "" {
		value := sourceURL
		evidence.SourceURL = &value
	}
	if observedAt != "" {
		value := observedAt
		evidence.ObservedAt = &value
	}
	if fieldPath != "" {
		value := fieldPath
		evidence.FieldPath = &value
	}
	if rawValue != "" {
		value := rawValue
		evidence.RawValue = &value
	}
	if normalizedValue != "" {
		value := normalizedValue
		evidence.NormalizedValue = &value
	}
	if methodology != "" {
		value := methodology
		evidence.Methodology = &value
	}
	return evidenceID, evidence
}

func trendsKeywordNormalizedJSON(searchVolume *int, trendIndex *float64) string {
	parts := make([]string, 0, 2)
	if searchVolume != nil {
		parts = append(parts, fmt.Sprintf("\"searchVolume\":%d", *searchVolume))
	}
	if trendIndex != nil {
		parts = append(parts, "\"trendIndex\":"+strconv.FormatFloat(*trendIndex, 'f', -1, 64))
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func trendsKeywordRawJSON(point trendsParsedKeywordPoint) string {
	parts := []string{fmt.Sprintf("\"observedAt\":%q", point.ObservedAt)}
	if point.SearchVolume != nil {
		parts = append(parts, fmt.Sprintf("\"searchVolume\":%d", *point.SearchVolume))
	}
	if point.TrendIndex != nil {
		parts = append(parts, "\"trendIndex\":"+strconv.FormatFloat(*point.TrendIndex, 'f', -1, 64))
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func trendsRecordKeywordSeries(
	ctx context.Context,
	repo *repositories.Trends,
	input struct {
		Keyword     string
		MarketID    string
		SourceID    string
		SourceType  string
		SourceURL   string
		Methodology string
		Points      []trendsParsedKeywordPoint
	},
	now string,
) (trendsSeriesWriteResult, error) {
	result := trendsSeriesWriteResult{Errors: make([]string, 0)}
	marketID := trendsUpperMarket(input.MarketID)
	keyword, _, err := repo.EnsureKeyword(ctx, input.Keyword, marketID, now)
	if err != nil {
		return result, err
	}
	sourceType := input.SourceType
	if sourceType != "user_provided" {
		sourceType = "third_party"
	}
	entries := make([]repositories.TrendKeywordObservationWrite, 0, len(input.Points))
	for _, point := range input.Points {
		observedAt, ok := trendsIsoNormalize(point.ObservedAt)
		var searchVolume *int
		if point.SearchVolume != nil && *point.SearchVolume >= 0 {
			value := *point.SearchVolume
			searchVolume = &value
		}
		var trendIndex *float64
		if point.TrendIndex != nil && !math.IsNaN(*point.TrendIndex) && !math.IsInf(*point.TrendIndex, 0) && *point.TrendIndex >= 0 {
			value := *point.TrendIndex
			trendIndex = &value
		}
		if !ok || (searchVolume == nil && trendIndex == nil) {
			result.Errors = append(result.Errors, "invalid keyword observation point: "+trendsKeywordRawJSON(point))
			continue
		}
		observationID := "kwo-" + trendsSHA(keyword.ID+"\x00"+input.SourceID+"\x00"+observedAt, 32)
		normalized := trendsKeywordNormalizedJSON(searchVolume, trendIndex)
		raw := trendsKeywordRawJSON(point)
		pointJSON := map[string]any{"observedAt": observedAt}
		if searchVolume != nil {
			pointJSON["searchVolume"] = *searchVolume
		}
		if trendIndex != nil {
			pointJSON["trendIndex"] = *trendIndex
		}
		metadata := map[string]any{"keyword": keyword.Term, "point": pointJSON}
		if marketID != "" {
			metadata["marketId"] = marketID
		}
		evidenceID, evidence := trendsEvidenceWrite(
			observationID, "keyword_observation", input.SourceID, sourceType,
			input.SourceURL, input.Methodology, observedAt, normalized, raw, metadata, now,
		)
		entries = append(entries, repositories.TrendKeywordObservationWrite{
			ID:           observationID,
			KeywordID:    keyword.ID,
			ObservedAt:   observedAt,
			SearchVolume: searchVolume,
			TrendIndex:   trendIndex,
			SourceID:     input.SourceID,
			EvidenceID:   evidenceID,
			CreatedAt:    now,
			Evidence:     evidence,
		})
	}
	counts, err := repo.UpsertKeywordObservations(ctx, entries)
	if err != nil {
		return result, err
	}
	result.Counts = counts
	result.Skipped = len(result.Errors)
	return result, nil
}

func trendsPeriodRawJSON(point trendsParsedPeriodPoint) string {
	return fmt.Sprintf("{\"periodStart\":%q,\"periodEnd\":%q,\"value\":%s}",
		point.PeriodStart, point.PeriodEnd, strconv.FormatFloat(point.Value, 'f', -1, 64))
}

func trendsRecordTrendSeries(
	ctx context.Context,
	repo *repositories.Trends,
	input struct {
		Keyword     string
		MarketID    string
		SourceID    string
		SourceType  string
		SourceURL   string
		Methodology string
		Points      []trendsParsedPeriodPoint
	},
	now string,
) (trendsSeriesWriteResult, error) {
	result := trendsSeriesWriteResult{Errors: make([]string, 0)}
	marketID := trendsUpperMarket(input.MarketID)
	keyword, _, err := repo.EnsureKeyword(ctx, input.Keyword, marketID, now)
	if err != nil {
		return result, err
	}
	sourceType := input.SourceType
	if sourceType != "user_provided" {
		sourceType = "third_party"
	}
	entries := make([]repositories.TrendPointObservationWrite, 0, len(input.Points))
	for _, point := range input.Points {
		periodStart, startOK := trendsIsoNormalize(point.PeriodStart)
		periodEnd, endOK := trendsIsoNormalize(point.PeriodEnd)
		if !startOK || !endOK || periodStart > periodEnd || math.IsNaN(point.Value) || math.IsInf(point.Value, 0) || point.Value < 0 {
			result.Errors = append(result.Errors, "invalid trend observation point: "+trendsPeriodRawJSON(point))
			continue
		}
		observationID := "tro-" + trendsSHA(keyword.ID+"\x00"+input.SourceID+"\x00"+periodStart+"\x00"+periodEnd, 32)
		normalized := fmt.Sprintf("{\"value\":%s}", strconv.FormatFloat(point.Value, 'f', -1, 64))
		raw := trendsPeriodRawJSON(point)
		pointJSON := map[string]any{
			"periodStart": periodStart, "periodEnd": periodEnd, "value": point.Value,
		}
		metadata := map[string]any{"keyword": keyword.Term, "point": pointJSON}
		if marketID != "" {
			metadata["marketId"] = marketID
		}
		evidenceID, evidence := trendsEvidenceWrite(
			observationID, "trend.value", input.SourceID, sourceType,
			input.SourceURL, input.Methodology, periodStart, normalized, raw, metadata, now,
		)
		entries = append(entries, repositories.TrendPointObservationWrite{
			ID:          observationID,
			KeywordID:   keyword.ID,
			PeriodStart: periodStart,
			PeriodEnd:   periodEnd,
			Value:       point.Value,
			SourceID:    input.SourceID,
			EvidenceID:  evidenceID,
			CreatedAt:   now,
			Evidence:    evidence,
		})
	}
	counts, err := repo.UpsertTrendObservations(ctx, entries)
	if err != nil {
		return result, err
	}
	result.Counts = counts
	result.Skipped = len(result.Errors)
	return result, nil
}

// Import parses a JSON or CSV trend import document and persists all valid
// observations idempotently, returning per-row diagnostics.
func (s *TrendsService) Import(request TrendImportRequest) (TrendImportResult, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendImportResult{}, err
	}
	parsed, err := trendsParseImport(request)
	if err != nil {
		return TrendImportResult{}, err
	}
	ctx := context.Background()
	now := trendsNowString(s)
	keywordCounts := TrendWriteCounts{}
	trendCounts := TrendWriteCounts{}
	errorsOut := make([]TrendImportError, len(parsed.Errors))
	copy(errorsOut, parsed.Errors)
	warnings := make([]string, len(parsed.Warnings))
	copy(warnings, parsed.Warnings)
	keywordsCreated := 0
	for _, series := range parsed.Series {
		marketID := trendsUpperMarket(series.MarketID)
		existing, err := repo.FindKeywordByTerm(ctx, series.Keyword, marketID)
		if err != nil {
			return TrendImportResult{}, internalError(err)
		}
		if existing == nil {
			keywordsCreated++
		}
		if series.Kind == "keyword" {
			result, err := trendsRecordKeywordSeries(ctx, repo, struct {
				Keyword     string
				MarketID    string
				SourceID    string
				SourceType  string
				SourceURL   string
				Methodology string
				Points      []trendsParsedKeywordPoint
			}{
				Keyword:     series.Keyword,
				MarketID:    series.MarketID,
				SourceID:    parsed.Source.ID,
				SourceType:  parsed.Source.Type,
				SourceURL:   parsed.Source.URL,
				Methodology: parsed.Source.Methodology,
				Points:      series.KeywordPoints,
			}, now)
			if err != nil {
				return TrendImportResult{}, internalError(err)
			}
			keywordCounts.Inserted += result.Counts.Inserted
			keywordCounts.Updated += result.Counts.Updated
			keywordCounts.Unchanged += result.Counts.Unchanged
			keywordCounts.Skipped += result.Skipped
			for _, message := range result.Errors {
				errorsOut = append(errorsOut, TrendImportError{Message: message})
			}
		} else {
			result, err := trendsRecordTrendSeries(ctx, repo, struct {
				Keyword     string
				MarketID    string
				SourceID    string
				SourceType  string
				SourceURL   string
				Methodology string
				Points      []trendsParsedPeriodPoint
			}{
				Keyword:     series.Keyword,
				MarketID:    series.MarketID,
				SourceID:    parsed.Source.ID,
				SourceType:  parsed.Source.Type,
				SourceURL:   parsed.Source.URL,
				Methodology: parsed.Source.Methodology,
				Points:      series.PeriodPoints,
			}, now)
			if err != nil {
				return TrendImportResult{}, internalError(err)
			}
			trendCounts.Inserted += result.Counts.Inserted
			trendCounts.Updated += result.Counts.Updated
			trendCounts.Unchanged += result.Counts.Unchanged
			trendCounts.Skipped += result.Skipped
			for _, message := range result.Errors {
				errorsOut = append(errorsOut, TrendImportError{Message: message})
			}
		}
	}
	accepted := keywordCounts.Inserted + keywordCounts.Updated + keywordCounts.Unchanged +
		trendCounts.Inserted + trendCounts.Updated + trendCounts.Unchanged
	if accepted == 0 && len(errorsOut) > 0 && len(warnings) == 0 {
		warnings = append(warnings, "no valid trend points were imported")
	}
	status := "ok"
	if accepted == 0 {
		status = "failed"
	} else if len(errorsOut) > 0 {
		status = "partial"
	}
	if errorsOut == nil {
		errorsOut = make([]TrendImportError, 0)
	}
	if warnings == nil {
		warnings = make([]string, 0)
	}
	return TrendImportResult{
		Status:              status,
		SourceID:            parsed.Source.ID,
		SeriesProcessed:     len(parsed.Series),
		KeywordsCreated:     keywordsCreated,
		KeywordObservations: keywordCounts,
		TrendObservations:   trendCounts,
		Errors:              errorsOut,
		Warnings:            warnings,
	}, nil
}

// ---------------------------------------------------------------------------
// Analysis series, consensus and seasonality
// ---------------------------------------------------------------------------

type trendsAnalysisPoint struct {
	KeywordID    string
	ObservedAt   string
	EndAt        *string
	SearchVolume *int
	TrendIndex   *float64
	SourceID     string
	SourceType   string
	EvidenceIDs  []string
}

func trendsGetAnalysisSeries(ctx context.Context, repo *repositories.Trends, keywordIDs []string, from, to string) ([]trendsAnalysisPoint, error) {
	ids := make([]string, 0, len(keywordIDs))
	seenIDs := map[string]bool{}
	for _, id := range keywordIDs {
		if strings.TrimSpace(id) == "" || seenIDs[id] {
			continue
		}
		seenIDs[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return []trendsAnalysisPoint{}, nil
	}
	rangeSpec := trendsNormalizeRange(from, to)
	observations, err := repo.ListKeywordObservations(ctx, ids, 0)
	if err != nil {
		return nil, err
	}
	trends, err := repo.ListTrendObservations(ctx, ids, 0)
	if err != nil {
		return nil, err
	}
	evidenceIDList := make([]string, 0)
	for _, row := range observations {
		if rangeSpec.includes(row.ObservedAt) && row.EvidenceID != nil && *row.EvidenceID != "" {
			evidenceIDList = append(evidenceIDList, *row.EvidenceID)
		}
	}
	for _, row := range trends {
		if rangeSpec.includes(row.PeriodStart) && row.EvidenceID != nil && *row.EvidenceID != "" {
			evidenceIDList = append(evidenceIDList, *row.EvidenceID)
		}
	}
	sourceTypes, err := repo.FindEvidenceSourceTypes(ctx, evidenceIDList)
	if err != nil {
		return nil, err
	}
	sourceTypeOf := func(evidenceID *string) string {
		if evidenceID != nil && sourceTypes[*evidenceID] == "user_provided" {
			return "user_provided"
		}
		return "third_party"
	}
	points := make([]trendsAnalysisPoint, 0)
	indexByKey := map[string]int{}
	setPoint := func(key string, point trendsAnalysisPoint) {
		if idx, exists := indexByKey[key]; exists {
			points[idx] = point
			return
		}
		indexByKey[key] = len(points)
		points = append(points, point)
	}
	for _, row := range observations {
		if !rangeSpec.includes(row.ObservedAt) {
			continue
		}
		key := row.KeywordID + "\x00" + row.SourceID + "\x00" + row.ObservedAt
		evidenceIDs := make([]string, 0)
		if row.EvidenceID != nil && *row.EvidenceID != "" {
			evidenceIDs = append(evidenceIDs, *row.EvidenceID)
		}
		setPoint(key, trendsAnalysisPoint{
			KeywordID:    row.KeywordID,
			ObservedAt:   row.ObservedAt,
			SearchVolume: row.SearchVolume,
			TrendIndex:   row.TrendIndex,
			SourceID:     row.SourceID,
			SourceType:   sourceTypeOf(row.EvidenceID),
			EvidenceIDs:  evidenceIDs,
		})
	}
	for _, row := range trends {
		if !rangeSpec.includes(row.PeriodStart) {
			continue
		}
		key := row.KeywordID + "\x00" + row.SourceID + "\x00" + row.PeriodStart
		if _, exists := indexByKey[key]; exists {
			continue
		}
		evidenceIDs := make([]string, 0)
		if row.EvidenceID != nil && *row.EvidenceID != "" {
			evidenceIDs = append(evidenceIDs, *row.EvidenceID)
		}
		endAt := row.PeriodEnd
		value := row.Value
		setPoint(key, trendsAnalysisPoint{
			KeywordID:   row.KeywordID,
			ObservedAt:  row.PeriodStart,
			EndAt:       &endAt,
			TrendIndex:  &value,
			SourceID:    row.SourceID,
			SourceType:  sourceTypeOf(row.EvidenceID),
			EvidenceIDs: evidenceIDs,
		})
	}
	sort.SliceStable(points, func(i, j int) bool { return points[i].ObservedAt < points[j].ObservedAt })
	return points, nil
}

type trendsConsensusPoint struct {
	At          string
	Value       float64
	EvidenceIDs []string
}

type trendsConsensusSeriesInput struct {
	SourceID   string
	SourceType string
	Unit       string
	Points     []trendsConsensusPoint
}

func trendsDirectionFromPoints(points []trendsConsensusPoint) string {
	valid := make([]struct {
		at    time.Time
		value float64
	}, 0, len(points))
	for _, point := range points {
		if math.IsNaN(point.Value) || math.IsInf(point.Value, 0) {
			continue
		}
		parsed, err := time.Parse(time.RFC3339Nano, point.At)
		if err != nil {
			continue
		}
		valid = append(valid, struct {
			at    time.Time
			value float64
		}{at: parsed.UTC(), value: point.Value})
	}
	if len(valid) < 2 {
		return "unknown"
	}
	return trendsClassifyTrend(valid)
}

const (
	trendsRelativeSlopeThreshold = 0.05
	trendsMsPerMonth             = 30.4375 * 24 * 60 * 60 * 1000
)

func trendsClassifyTrend(points []struct {
	at    time.Time
	value float64
}) string {
	if len(points) < 2 {
		return "unknown"
	}
	sorted := make([]struct {
		at    time.Time
		value float64
	}, len(points))
	copy(sorted, points)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].at.Before(sorted[j].at) })
	first := sorted[0].at
	positions := make([]float64, len(sorted))
	values := make([]float64, len(sorted))
	sumPos := 0.0
	sumVal := 0.0
	for i, point := range sorted {
		positions[i] = float64(point.at.Sub(first).Milliseconds()) / trendsMsPerMonth
		values[i] = point.value
		sumPos += positions[i]
		sumVal += point.value
	}
	meanPos := sumPos / float64(len(sorted))
	meanVal := sumVal / float64(len(sorted))
	covariance := 0.0
	variance := 0.0
	for i := range sorted {
		posDelta := positions[i] - meanPos
		valueDelta := values[i] - meanVal
		covariance += posDelta * valueDelta
		variance += posDelta * posDelta
	}
	if variance == 0 {
		return "unknown"
	}
	slope := covariance / variance
	if meanVal == 0 {
		if slope == 0 {
			return "stable"
		}
		return "unknown"
	}
	relative := slope / meanVal
	if relative > trendsRelativeSlopeThreshold {
		return "rising"
	}
	if relative < -trendsRelativeSlopeThreshold {
		return "declining"
	}
	return "stable"
}

func trendsDerefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func trendsStringPtr(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func trendsComputeConsensus(keywordID, keyword string, signals []TrendConsensusSignal) TrendConsensus {
	warnings := make([]string, 0)
	votesBySource := map[string]map[string]bool{}
	for _, signal := range signals {
		if signal.Direction == "unknown" {
			continue
		}
		set := votesBySource[signal.SourceID]
		if set == nil {
			set = map[string]bool{}
			votesBySource[signal.SourceID] = set
		}
		set[signal.Direction] = true
	}
	sourceIDs := make([]string, 0, len(votesBySource))
	for sourceID := range votesBySource {
		sourceIDs = append(sourceIDs, sourceID)
	}
	sort.Strings(sourceIDs)
	votes := make([]string, 0)
	for _, sourceID := range sourceIDs {
		directions := votesBySource[sourceID]
		if len(directions) == 1 {
			for direction := range directions {
				votes = append(votes, direction)
			}
		} else {
			warnings = append(warnings, "source_direction_conflict:"+sourceID)
		}
	}
	evidenceIDs := make([]string, 0)
	seenEvidence := map[string]bool{}
	for _, signal := range signals {
		for _, id := range signal.EvidenceIDs {
			if !seenEvidence[id] {
				seenEvidence[id] = true
				evidenceIDs = append(evidenceIDs, id)
			}
		}
	}
	allSources := map[string]bool{}
	for _, signal := range signals {
		allSources[signal.SourceID] = true
	}
	base := TrendConsensus{
		KeywordID:   keywordID,
		Keyword:     keyword,
		SourceCount: len(allSources),
		Signals:     signals,
		Warnings:    warnings,
		EvidenceIDs: evidenceIDs,
	}
	if len(votes) < 2 {
		base.Direction = "unknown"
		base.Agreement = "insufficient_data"
		base.Warnings = append(base.Warnings, "insufficient_directional_sources")
		return base
	}
	counts := map[string]int{}
	for _, vote := range votes {
		counts[vote]++
	}
	type directionCount struct {
		direction string
		count     int
	}
	ordered := make([]directionCount, 0, len(counts))
	for direction, count := range counts {
		ordered = append(ordered, directionCount{direction: direction, count: count})
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].count != ordered[j].count {
			return ordered[i].count > ordered[j].count
		}
		return ordered[i].direction < ordered[j].direction
	})
	top := ordered[0]
	if top.count == len(votes) {
		base.Direction = top.direction
		base.Agreement = "unanimous"
		return base
	}
	if top.count > len(votes)/2 {
		base.Direction = top.direction
		base.Agreement = "majority"
		return base
	}
	base.Direction = "mixed"
	base.Agreement = "mixed"
	base.Warnings = append(base.Warnings, "no_strict_majority")
	return base
}

func trendsBuildKeywordConsensus(keywordID, keyword string, rows []trendsConsensusSeriesInput, rangeSpec trendsRange) (signals []TrendConsensusSignal, consensus TrendConsensus, coverageMismatch bool) {
	type span struct{ earliest, latest string }
	spans := make([]span, 0, len(rows))
	for _, row := range rows {
		if len(row.Points) == 0 {
			spans = append(spans, span{})
			continue
		}
		dates := make([]string, len(row.Points))
		for i, point := range row.Points {
			dates[i] = point.At
		}
		sort.Strings(dates)
		spans = append(spans, span{earliest: dates[0], latest: dates[len(dates)-1]})
	}
	var common *struct{ fromMs, toMs int64 }
	validSpans := make([]span, 0, len(spans))
	for _, sp := range spans {
		if sp.earliest == "" || sp.latest == "" {
			continue
		}
		if _, ok := trendsParseTimeMs(sp.earliest); !ok {
			continue
		}
		if _, ok := trendsParseTimeMs(sp.latest); !ok {
			continue
		}
		validSpans = append(validSpans, sp)
	}
	if len(validSpans) > 0 {
		maxEarliest, _ := trendsParseTimeMs(validSpans[0].earliest)
		minLatest, _ := trendsParseTimeMs(validSpans[0].latest)
		for _, sp := range validSpans[1:] {
			earliest, _ := trendsParseTimeMs(sp.earliest)
			latest, _ := trendsParseTimeMs(sp.latest)
			if earliest > maxEarliest {
				maxEarliest = earliest
			}
			if latest < minLatest {
				minLatest = latest
			}
		}
		if maxEarliest <= minLatest {
			fromMs := maxEarliest
			toMs := minLatest
			if rangeSpec.fromMs != nil && *rangeSpec.fromMs > fromMs {
				fromMs = *rangeSpec.fromMs
			}
			if rangeSpec.toMs != nil && *rangeSpec.toMs < toMs {
				toMs = *rangeSpec.toMs
			}
			if fromMs <= toMs {
				common = &struct{ fromMs, toMs int64 }{fromMs: fromMs, toMs: toMs}
			}
		}
	}
	type coveredRow struct {
		row          trendsConsensusSeriesInput
		points       []trendsConsensusPoint
		sourceLatest string
	}
	coveredRows := make([]coveredRow, 0, len(rows))
	for _, row := range rows {
		if len(row.Points) == 0 {
			continue
		}
		dates := make([]string, len(row.Points))
		for i, point := range row.Points {
			dates[i] = point.At
		}
		sort.Strings(dates)
		sourceLatest := dates[len(dates)-1]
		filtered := make([]trendsConsensusPoint, 0)
		if common != nil {
			for _, point := range row.Points {
				ms, ok := trendsParseTimeMs(point.At)
				if ok && ms >= common.fromMs && ms <= common.toMs {
					filtered = append(filtered, point)
				}
			}
		}
		coveredRows = append(coveredRows, coveredRow{row: row, points: filtered, sourceLatest: sourceLatest})
	}
	coverageMismatch = len(coveredRows) > 1 && (common == nil || common.fromMs == common.toMs || func() bool {
		for _, entry := range coveredRows {
			if len(entry.points) < 2 {
				return true
			}
		}
		return false
	}())
	signals = make([]TrendConsensusSignal, 0, len(coveredRows))
	for _, entry := range coveredRows {
		pointCount := len(entry.points)
		latestAt := entry.sourceLatest
		if pointCount > 0 {
			dates := make([]string, 0, pointCount)
			for _, point := range entry.points {
				dates = append(dates, point.At)
			}
			sort.Strings(dates)
			latestAt = dates[len(dates)-1]
		}
		evidenceIDs := make([]string, 0)
		seen := map[string]bool{}
		for _, point := range entry.points {
			for _, id := range point.EvidenceIDs {
				if !seen[id] {
					seen[id] = true
					evidenceIDs = append(evidenceIDs, id)
				}
			}
		}
		signals = append(signals, TrendConsensusSignal{
			SourceID:    entry.row.SourceID,
			SourceType:  trendsStringPtr(entry.row.SourceType),
			Unit:        entry.row.Unit,
			Direction:   trendsDirectionFromPoints(entry.points),
			PointCount:  pointCount,
			LatestAt:    latestAt,
			EvidenceIDs: evidenceIDs,
		})
	}
	consensus = trendsComputeConsensus(keywordID, keyword, signals)
	if coverageMismatch {
		warning := "coverage_mismatch:" + keywordID
		seen := false
		for _, existing := range consensus.Warnings {
			if existing == warning {
				seen = true
				break
			}
		}
		if !seen {
			consensus.Warnings = append(consensus.Warnings, warning)
		}
	}
	return signals, consensus, coverageMismatch
}

func trendsKeywordDTO(keyword repositories.TrendKeyword) TrendsKeyword {
	return TrendsKeyword{
		ID:             keyword.ID,
		Term:           keyword.Term,
		NormalizedTerm: keyword.NormalizedTerm,
		MarketID:       keyword.MarketID,
	}
}

func trendsKeywordObservationDTO(row repositories.TrendKeywordObservation) TrendsKeywordObservation {
	return TrendsKeywordObservation{
		ID:           row.ID,
		KeywordID:    row.KeywordID,
		ObservedAt:   row.ObservedAt,
		SearchVolume: row.SearchVolume,
		TrendIndex:   row.TrendIndex,
		SourceID:     row.SourceID,
		EvidenceID:   row.EvidenceID,
	}
}

func trendsTrendObservationDTO(row repositories.TrendPointObservation) TrendsTrendObservation {
	return TrendsTrendObservation{
		ID:          row.ID,
		KeywordID:   row.KeywordID,
		PeriodStart: row.PeriodStart,
		PeriodEnd:   row.PeriodEnd,
		Value:       row.Value,
		SourceID:    row.SourceID,
		EvidenceID:  row.EvidenceID,
	}
}

func trendsKeywordTrendsRead(ctx context.Context, repo *repositories.Trends, input TrendsKeywordTrendsInput) (TrendsKeywordTrendsResult, map[string]bool, error) {
	result := TrendsKeywordTrendsResult{
		Observations: make([]TrendsKeywordObservation, 0),
		TrendPoints:  make([]TrendsTrendObservation, 0),
		Sources:      make([]TrendsKeywordTrendSource, 0),
		Directions:   make([]TrendConsensusSignal, 0),
	}
	keyword, err := repo.FindKeywordByTerm(ctx, input.Keyword, trendsUpperMarket(input.MarketID))
	if err != nil {
		return result, nil, err
	}
	if keyword == nil {
		result.Consensus = trendsComputeConsensus("unknown", input.Keyword, make([]TrendConsensusSignal, 0))
		return result, map[string]bool{}, nil
	}
	rangeSpec := trendsNormalizeRange(input.From, input.To)
	observations, err := repo.ListKeywordObservations(ctx, []string{keyword.ID}, 0)
	if err != nil {
		return result, nil, err
	}
	trendPoints, err := repo.ListTrendObservations(ctx, []string{keyword.ID}, 0)
	if err != nil {
		return result, nil, err
	}
	filteredObservations := make([]repositories.TrendKeywordObservation, 0, len(observations))
	for _, row := range observations {
		if rangeSpec.includes(row.ObservedAt) {
			filteredObservations = append(filteredObservations, row)
		}
	}
	filteredTrends := make([]repositories.TrendPointObservation, 0, len(trendPoints))
	for _, row := range trendPoints {
		if rangeSpec.includes(row.PeriodStart) {
			filteredTrends = append(filteredTrends, row)
		}
	}
	series, err := trendsGetAnalysisSeries(ctx, repo, []string{keyword.ID}, input.From, input.To)
	if err != nil {
		return result, nil, err
	}
	type group struct {
		sourceID   string
		sourceType string
		unit       string
		points     []trendsConsensusPoint
	}
	groupIndex := map[string]int{}
	groups := make([]group, 0)
	for _, point := range series {
		units := make([]struct {
			unit  string
			value float64
		}, 0, 2)
		if point.SearchVolume != nil {
			units = append(units, struct {
				unit  string
				value float64
			}{unit: "searchVolume", value: float64(*point.SearchVolume)})
		}
		if point.TrendIndex != nil {
			units = append(units, struct {
				unit  string
				value float64
			}{unit: "trendIndex", value: *point.TrendIndex})
		}
		for _, entry := range units {
			key := point.SourceID + "\x00" + entry.unit
			idx, exists := groupIndex[key]
			if !exists {
				idx = len(groups)
				groupIndex[key] = idx
				groups = append(groups, group{
					sourceID: point.SourceID, sourceType: point.SourceType, unit: entry.unit,
				})
			}
			groups[idx].points = append(groups[idx].points, trendsConsensusPoint{
				At: point.ObservedAt, Value: entry.value, EvidenceIDs: point.EvidenceIDs,
			})
		}
	}
	consensusRows := make([]trendsConsensusSeriesInput, 0, len(groups))
	for _, grp := range groups {
		if len(grp.points) == 0 {
			continue
		}
		consensusRows = append(consensusRows, trendsConsensusSeriesInput{
			SourceID: grp.sourceID, SourceType: grp.sourceType, Unit: grp.unit, Points: grp.points,
		})
		dates := make([]string, 0, len(grp.points))
		for _, point := range grp.points {
			dates = append(dates, point.At)
		}
		sort.Strings(dates)
		result.Sources = append(result.Sources, TrendsKeywordTrendSource{
			SourceID:   grp.sourceID,
			SourceType: trendsStringPtr(grp.sourceType),
			Unit:       grp.unit,
			PointCount: len(grp.points),
			Earliest:   dates[0],
			Latest:     dates[len(dates)-1],
		})
	}
	signals, consensus, _ := trendsBuildKeywordConsensus(keyword.ID, keyword.Term, consensusRows, rangeSpec)
	result.Keyword = &TrendsKeyword{
		ID:             keyword.ID,
		Term:           keyword.Term,
		NormalizedTerm: keyword.NormalizedTerm,
		MarketID:       keyword.MarketID,
	}
	for _, row := range filteredObservations {
		result.Observations = append(result.Observations, trendsKeywordObservationDTO(row))
	}
	for _, row := range filteredTrends {
		result.TrendPoints = append(result.TrendPoints, trendsTrendObservationDTO(row))
	}
	result.Directions = signals
	result.Consensus = consensus
	sourceSet := map[string]bool{}
	for _, source := range result.Sources {
		sourceSet[source.SourceID+"\x00"+source.Unit] = true
	}
	return result, sourceSet, nil
}

// GetKeywordTrends returns persisted observations, trend points, source
// summaries and consensus for one keyword. Unknown keywords return the
// explicit insufficient-data consensus instead of fabricated values.
func (s *TrendsService) GetKeywordTrends(input TrendsKeywordTrendsInput) (TrendsKeywordTrendsResult, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendsKeywordTrendsResult{}, err
	}
	if strings.TrimSpace(input.Keyword) == "" {
		return TrendsKeywordTrendsResult{}, trendsInvalid("keyword is required")
	}
	result, _, err := trendsKeywordTrendsRead(context.Background(), repo, input)
	if err != nil {
		return TrendsKeywordTrendsResult{}, internalError(err)
	}
	return result, nil
}

// AnalyzeSeasonality computes observation-weighted monthly seasonality for one
// keyword. Mixed sources/value kinds or fewer than 12 calendar months return
// status insufficient_data with an explicit warning.
func (s *TrendsService) AnalyzeSeasonality(input TrendsSeasonalityInput) (TrendsSeasonalityResult, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendsSeasonalityResult{}, err
	}
	if strings.TrimSpace(input.Keyword) == "" {
		return TrendsSeasonalityResult{}, trendsInvalid("keyword is required")
	}
	ctx := context.Background()
	keyword, err := repo.FindKeywordByTerm(ctx, input.Keyword, trendsUpperMarket(input.MarketID))
	if err != nil {
		return TrendsSeasonalityResult{}, internalError(err)
	}
	if keyword == nil {
		return TrendsSeasonalityResult{
			Status:      "insufficient_data",
			Warnings:    []string{"keyword has no persisted observations"},
			EvidenceIDs: make([]string, 0),
		}, nil
	}
	series, err := trendsGetAnalysisSeries(ctx, repo, []string{keyword.ID}, input.From, input.To)
	if err != nil {
		return TrendsSeasonalityResult{}, internalError(err)
	}
	sourceIDs := map[string]bool{}
	for _, row := range series {
		sourceIDs[row.SourceID] = true
	}
	if len(sourceIDs) > 1 && strings.TrimSpace(input.SourceID) == "" {
		return TrendsSeasonalityResult{
			Status:      "insufficient_data",
			Warnings:    []string{"seasonality unavailable: mixed_sources"},
			EvidenceIDs: make([]string, 0),
		}, nil
	}
	if strings.TrimSpace(input.SourceID) != "" {
		filtered := make([]trendsAnalysisPoint, 0, len(series))
		for _, row := range series {
			if row.SourceID == input.SourceID {
				filtered = append(filtered, row)
			}
		}
		series = filtered
	}
	if len(series) == 0 {
		return TrendsSeasonalityResult{
			Status:      "insufficient_data",
			Warnings:    []string{"keyword has no persisted observations"},
			EvidenceIDs: make([]string, 0),
		}, nil
	}
	kinds := map[string]bool{}
	for _, row := range series {
		if row.SearchVolume != nil {
			kinds["searchVolume"] = true
		} else if row.TrendIndex != nil {
			kinds["trendIndex"] = true
		}
	}
	if len(kinds) > 1 {
		return TrendsSeasonalityResult{
			Status:      "insufficient_data",
			Warnings:    []string{"seasonality unavailable: mixed_value_kinds"},
			EvidenceIDs: make([]string, 0),
		}, nil
	}
	type seasonalObservation struct {
		observedAt  string
		value       float64
		kind        string
		sourceType  string
		evidenceIDs []string
	}
	seasonal := make([]seasonalObservation, 0, len(series))
	for _, row := range series {
		if row.SearchVolume != nil {
			seasonal = append(seasonal, seasonalObservation{
				observedAt: row.ObservedAt, value: float64(*row.SearchVolume),
				kind: "searchVolume", sourceType: row.SourceType, evidenceIDs: row.EvidenceIDs,
			})
		} else if row.TrendIndex != nil {
			seasonal = append(seasonal, seasonalObservation{
				observedAt: row.ObservedAt, value: *row.TrendIndex,
				kind: "trendIndex", sourceType: row.SourceType, evidenceIDs: row.EvidenceIDs,
			})
		}
	}
	byMonth := map[int][]float64{}
	kindSet := map[string]bool{}
	sourceTypeSet := map[string]bool{}
	evidenceIDs := make([]string, 0)
	total := 0.0
	sampleSize := 0
	for _, obs := range seasonal {
		if math.IsNaN(obs.value) || math.IsInf(obs.value, 0) || obs.value < 0 {
			continue
		}
		ms, ok := trendsParseTimeMs(obs.observedAt)
		if !ok {
			continue
		}
		month := int(time.UnixMilli(ms).UTC().Month())
		byMonth[month] = append(byMonth[month], obs.value)
		kindSet[obs.kind] = true
		sourceTypeSet[obs.sourceType] = true
		evidenceIDs = append(evidenceIDs, obs.evidenceIDs...)
		total += obs.value
		sampleSize++
	}
	failure := ""
	if sampleSize == 0 {
		failure = "no_valid_observations"
	} else if len(kindSet) > 1 {
		failure = "mixed_value_kinds"
	} else if len(sourceTypeSet) > 1 {
		failure = "mixed_source_types"
	} else if len(byMonth) < 12 {
		failure = "insufficient_months"
	} else if !(total/float64(sampleSize) > 0) {
		failure = "non_positive_baseline"
	}
	if failure != "" {
		return TrendsSeasonalityResult{
			Status:      "insufficient_data",
			Warnings:    []string{"seasonality unavailable: " + failure},
			EvidenceIDs: make([]string, 0),
		}, nil
	}
	overallAverage := total / float64(sampleSize)
	months := make([]int, 0, len(byMonth))
	for month := range byMonth {
		months = append(months, month)
	}
	sort.Ints(months)
	monthly := make([]TrendsSeasonalityMonth, 0, len(months))
	for _, month := range months {
		bucket := byMonth[month]
		sum := 0.0
		for _, value := range bucket {
			sum += value
		}
		average := sum / float64(len(bucket))
		monthly = append(monthly, TrendsSeasonalityMonth{
			Month: month, Average: average, Index: average / overallAverage, SampleCount: len(bucket),
		})
	}
	peak := monthly[0]
	trough := monthly[0]
	for _, entry := range monthly[1:] {
		if entry.Index > peak.Index {
			peak = entry
		}
		if entry.Index < trough.Index {
			trough = entry
		}
	}
	dedupedEvidence := make([]string, 0)
	seenEvidence := map[string]bool{}
	for _, id := range evidenceIDs {
		if id == "" || seenEvidence[id] {
			continue
		}
		seenEvidence[id] = true
		dedupedEvidence = append(dedupedEvidence, id)
	}
	summary := &TrendsSeasonalitySummary{
		MonthlyIndex:   monthly,
		PeakMonth:      peak.Month,
		TroughMonth:    trough.Month,
		SampleSize:     sampleSize,
		MonthsObserved: len(months),
		Methodology: fmt.Sprintf(
			"observation-weighted monthly average relative to the overall average (%d observations across %d months)",
			sampleSize, len(months),
		),
		Confidence:  trendsClamp01(trendsConfidenceForSample(sampleSize, 24)),
		EvidenceIDs: dedupedEvidence,
	}
	if trough.Index > 0 {
		amplitude := peak.Index / trough.Index
		summary.Amplitude = &amplitude
	}
	return TrendsSeasonalityResult{
		Status:      "ok",
		Result:      summary,
		Warnings:    make([]string, 0),
		EvidenceIDs: dedupedEvidence,
	}, nil
}

func trendsClamp01(value float64) float64 {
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

func trendsConfidenceForSample(sampleSize, sufficientSample int) float64 {
	if sampleSize <= 0 {
		return 0
	}
	ratio := float64(sampleSize) / float64(sufficientSample)
	if ratio > 1 {
		ratio = 1
	}
	value := 0.3 + 0.6*ratio
	if value > 0.9 {
		return 0.9
	}
	return value
}

// ---------------------------------------------------------------------------
// Market view
// ---------------------------------------------------------------------------

func trendsDedupeStrings(values []string) []string {
	out := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		if seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
	}
	return out
}

type trendsMarketSeriesAccumulator struct {
	keywordID  string
	keyword    string
	sourceID   string
	sourceType string
	unit       string
	points     []TrendMarketPoint
}

// GetMarketView returns market-scoped keyword/trend series, source summaries,
// per-keyword consensus and coverage. Empty markets return insufficient_data
// with explicit warnings instead of fabricated growth.
func (s *TrendsService) GetMarketView(input TrendMarketViewInput) (TrendMarketView, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendMarketView{}, err
	}
	marketID := trendsUpperMarket(input.MarketID)
	if marketID == "" {
		return TrendMarketView{}, trendsInvalid("marketId is required")
	}
	if input.Limit < 0 || input.Limit > 2000 {
		return TrendMarketView{}, trendsInvalid("limit must be between 1 and 2000")
	}
	ctx := context.Background()
	keywords, err := repo.ListKeywords(ctx, marketID)
	if err != nil {
		return TrendMarketView{}, internalError(err)
	}
	allowed := map[string]bool{}
	for _, keyword := range keywords {
		allowed[keyword.ID] = true
	}
	var keywordIDs []string
	if input.KeywordIDs == nil {
		keywordIDs = make([]string, 0, len(keywords))
		for _, keyword := range keywords {
			keywordIDs = append(keywordIDs, keyword.ID)
		}
	} else {
		keywordIDs = make([]string, 0, len(input.KeywordIDs))
		for _, id := range input.KeywordIDs {
			if allowed[id] {
				keywordIDs = append(keywordIDs, id)
			}
		}
	}
	warnings := make([]string, 0)
	if len(keywords) == 0 {
		warnings = append(warnings, "no keywords tagged with this market")
	}
	rangeSpec := trendsNormalizeRange(input.From, input.To)
	seriesRows, err := trendsGetAnalysisSeries(ctx, repo, keywordIDs, input.From, input.To)
	if err != nil {
		return TrendMarketView{}, internalError(err)
	}
	keywordByID := map[string]repositories.TrendKeyword{}
	for _, keyword := range keywords {
		keywordByID[keyword.ID] = keyword
	}
	groupIndex := map[string]int{}
	grouped := make([]*trendsMarketSeriesAccumulator, 0)
	for _, row := range seriesRows {
		units := make([]struct {
			unit  string
			value float64
		}, 0, 2)
		if row.SearchVolume != nil {
			units = append(units, struct {
				unit  string
				value float64
			}{unit: "searchVolume", value: float64(*row.SearchVolume)})
		}
		if row.TrendIndex != nil {
			units = append(units, struct {
				unit  string
				value float64
			}{unit: "trendIndex", value: *row.TrendIndex})
		}
		for _, entry := range units {
			key := row.KeywordID + "\x00" + row.SourceID + "\x00" + entry.unit
			idx, exists := groupIndex[key]
			if !exists {
				keywordTerm := row.KeywordID
				if keyword, ok := keywordByID[row.KeywordID]; ok {
					keywordTerm = keyword.Term
				}
				idx = len(grouped)
				groupIndex[key] = idx
				grouped = append(grouped, &trendsMarketSeriesAccumulator{
					keywordID: row.KeywordID, keyword: keywordTerm,
					sourceID: row.SourceID, sourceType: row.SourceType, unit: entry.unit,
				})
			}
			point := TrendMarketPoint{At: row.ObservedAt, Value: entry.value}
			if row.EndAt != nil {
				endAt := *row.EndAt
				point.EndAt = &endAt
			}
			if len(row.EvidenceIDs) > 0 && row.EvidenceIDs[0] != "" {
				evidenceID := row.EvidenceIDs[0]
				point.EvidenceID = &evidenceID
			}
			grouped[idx].points = append(grouped[idx].points, point)
		}
	}
	sort.SliceStable(grouped, func(i, j int) bool {
		if grouped[i].keyword != grouped[j].keyword {
			return grouped[i].keyword < grouped[j].keyword
		}
		if grouped[i].sourceID != grouped[j].sourceID {
			return grouped[i].sourceID < grouped[j].sourceID
		}
		return grouped[i].unit < grouped[j].unit
	})
	series := make([]TrendMarketSeries, 0, len(grouped))
	for _, row := range grouped {
		series = append(series, TrendMarketSeries{
			KeywordID:  row.keywordID,
			Keyword:    row.keyword,
			SourceID:   row.sourceID,
			SourceType: trendsStringPtr(row.sourceType),
			Unit:       row.unit,
			Points:     row.points,
		})
	}
	if input.Limit > 0 && len(series) > input.Limit {
		series = series[:input.Limit]
	}
	type sourceAccumulator struct {
		summary  TrendSourceSummary
		units    map[string]bool
		keywords map[string]bool
	}
	sourceMap := map[string]*sourceAccumulator{}
	sourceOrder := make([]string, 0)
	for _, row := range series {
		acc, exists := sourceMap[row.SourceID]
		if !exists {
			acc = &sourceAccumulator{
				summary: TrendSourceSummary{
					SourceID: row.SourceID, SourceType: row.SourceType,
					Units: make([]string, 0),
				},
				units:    map[string]bool{},
				keywords: map[string]bool{},
			}
			sourceMap[row.SourceID] = acc
			sourceOrder = append(sourceOrder, row.SourceID)
		}
		if !acc.units[row.Unit] {
			acc.units[row.Unit] = true
			acc.summary.Units = append(acc.summary.Units, row.Unit)
		}
		acc.summary.PointCount += len(row.Points)
		acc.keywords[row.KeywordID] = true
		for _, point := range row.Points {
			if acc.summary.EarliestAt == nil || point.At < *acc.summary.EarliestAt {
				value := point.At
				acc.summary.EarliestAt = &value
			}
			if acc.summary.LatestAt == nil || point.At > *acc.summary.LatestAt {
				value := point.At
				acc.summary.LatestAt = &value
			}
		}
	}
	sources := make([]TrendSourceSummary, 0, len(sourceOrder))
	for _, sourceID := range sourceOrder {
		acc := sourceMap[sourceID]
		acc.summary.KeywordCount = len(acc.keywords)
		sources = append(sources, acc.summary)
	}
	sort.SliceStable(sources, func(i, j int) bool { return sources[i].SourceID < sources[j].SourceID })
	consensus := make([]TrendConsensus, 0)
	for _, keyword := range keywords {
		rows := make([]trendsMarketSeriesAccumulator, 0)
		for _, row := range series {
			if row.KeywordID == keyword.ID {
				rows = append(rows, trendsMarketSeriesAccumulator{
					keywordID: row.KeywordID, keyword: row.Keyword,
					sourceID: row.SourceID, sourceType: trendsDerefString(row.SourceType),
					unit: row.Unit, points: row.Points,
				})
			}
		}
		if len(rows) == 0 {
			continue
		}
		consensusRows := make([]trendsConsensusSeriesInput, 0, len(rows))
		for _, row := range rows {
			points := make([]trendsConsensusPoint, 0, len(row.points))
			for _, point := range row.points {
				evidenceIDs := make([]string, 0)
				if point.EvidenceID != nil {
					evidenceIDs = append(evidenceIDs, *point.EvidenceID)
				}
				points = append(points, trendsConsensusPoint{
					At: point.At, Value: point.Value, EvidenceIDs: evidenceIDs,
				})
			}
			sourceType := ""
			if row.sourceType != "" {
				sourceType = row.sourceType
			}
			consensusRows = append(consensusRows, trendsConsensusSeriesInput{
				SourceID: row.sourceID, SourceType: sourceType, Unit: row.unit, Points: points,
			})
		}
		_, result, coverageMismatch := trendsBuildKeywordConsensus(keyword.ID, keyword.Term, consensusRows, rangeSpec)
		if coverageMismatch {
			warnings = append(warnings, "coverage_mismatch:"+keyword.ID)
		}
		consensus = append(consensus, result)
	}
	if len(series) == 0 {
		warnings = append(warnings, "no persisted keyword trend data; import JSON/CSV first")
	}
	allPoints := make([]TrendMarketPoint, 0)
	keywordCountSet := map[string]bool{}
	for _, row := range series {
		keywordCountSet[row.KeywordID] = true
		allPoints = append(allPoints, row.Points...)
	}
	coverage := TrendMarketCoverage{
		KeywordCount: len(keywordCountSet),
		SeriesCount:  len(series),
		PointCount:   len(allPoints),
	}
	if len(allPoints) > 0 {
		dates := make([]string, 0, len(allPoints))
		for _, point := range allPoints {
			dates = append(dates, point.At)
		}
		sort.Strings(dates)
		earliest := dates[0]
		latest := dates[len(dates)-1]
		coverage.EarliestAt = &earliest
		coverage.LatestAt = &latest
	}
	status := "ok"
	if len(series) == 0 {
		status = "insufficient_data"
	}
	return TrendMarketView{
		Status:    status,
		MarketID:  marketID,
		Series:    series,
		Sources:   sources,
		Consensus: consensus,
		Coverage:  coverage,
		Warnings:  trendsDedupeStrings(warnings),
	}, nil
}

// ---------------------------------------------------------------------------
// Listing trend view
// ---------------------------------------------------------------------------

type trendsListingSeriesBuilder struct {
	metric   string
	sourceID string
	rankKind string
	unit     string
	points   []TrendListingPoint
}

func trendsUsableFloat(value *float64) bool {
	return value != nil && !math.IsNaN(*value) && !math.IsInf(*value, 0) && *value >= 0
}

func trendsCompareListingPoints(left, right TrendListingPoint) int {
	if left.At != right.At {
		if left.At < right.At {
			return -1
		}
		return 1
	}
	leftEvidence := ""
	if left.EvidenceID != nil {
		leftEvidence = *left.EvidenceID
	}
	rightEvidence := ""
	if right.EvidenceID != nil {
		rightEvidence = *right.EvidenceID
	}
	return strings.Compare(leftEvidence, rightEvidence)
}

func trendsBuildListingView(ctx context.Context, repo *repositories.Trends, listing repositories.TrendListingRecord, input TrendListingViewInput) (TrendListingView, error) {
	from := strings.TrimSpace(input.From)
	to := strings.TrimSpace(input.To)
	all, err := repo.ListListingObservations(ctx, listing.ID, from, to)
	if err != nil {
		return TrendListingView{}, err
	}
	backed := make([]repositories.TrendListingObservationRecord, 0, len(all))
	for _, row := range all {
		if row.EvidenceID != nil && strings.TrimSpace(*row.EvidenceID) != "" {
			backed = append(backed, row)
		}
	}
	warningsOrder := []string{"local_observations"}
	warningSet := map[string]bool{"local_observations": true}
	addWarning := func(warning string) {
		if !warningSet[warning] {
			warningSet[warning] = true
			warningsOrder = append(warningsOrder, warning)
		}
	}
	if len(backed) < len(all) {
		addWarning("observations_without_evidence_excluded")
	}
	evidenceIDs := make([]string, 0)
	seenEvidence := map[string]bool{}
	for _, row := range backed {
		id := *row.EvidenceID
		if !seenEvidence[id] {
			seenEvidence[id] = true
			evidenceIDs = append(evidenceIDs, id)
		}
	}
	metadataByID, err := repo.FindEvidenceMetadata(ctx, evidenceIDs)
	if err != nil {
		return TrendListingView{}, err
	}
	groupIndex := map[string]int{}
	groups := make([]*trendsListingSeriesBuilder, 0)
	addPoint := func(metric, sourceID, unit, at string, value float64, evidenceID string, options struct {
		rankKind string
		currency string
	}) {
		key := metric + "\x00" + sourceID + "\x00" + unit + "\x00" + options.rankKind
		idx, exists := groupIndex[key]
		if !exists {
			idx = len(groups)
			groupIndex[key] = idx
			groups = append(groups, &trendsListingSeriesBuilder{
				metric: metric, sourceID: sourceID, rankKind: options.rankKind, unit: unit,
			})
		}
		point := TrendListingPoint{At: at, Value: value}
		evidence := evidenceID
		point.EvidenceID = &evidence
		if options.currency != "" {
			currency := options.currency
			point.Currency = &currency
		}
		groups[idx].points = append(groups[idx].points, point)
	}
	currencies := map[string]bool{}
	for _, row := range backed {
		evidenceID := *row.EvidenceID
		metadata := metadataByID[evidenceID]
		rankKind := "unknown"
		if rawRankKind, exists := metadata["rankKind"]; exists {
			if text, ok := rawRankKind.(string); ok && strings.TrimSpace(text) != "" {
				rankKind = strings.TrimSpace(text)
			}
		}
		sourceID := row.SourceID
		at := row.ObservedAt
		if trendsUsableFloat(row.Price) {
			trimmedCurrency := ""
			if row.Currency != nil {
				trimmedCurrency = strings.TrimSpace(*row.Currency)
			}
			currency := "unknown"
			if trimmedCurrency != "" {
				currency = trimmedCurrency
				currencies[trimmedCurrency] = true
			}
			addPoint("price", sourceID, currency, at, *row.Price, evidenceID, struct {
				rankKind string
				currency string
			}{currency: currency})
		}
		if trendsUsableFloat(row.Rating) {
			addPoint("rating", sourceID, "score", at, *row.Rating, evidenceID, struct {
				rankKind string
				currency string
			}{})
		}
		if row.ReviewCount != nil && *row.ReviewCount >= 0 {
			addPoint("reviewCount", sourceID, "count", at, float64(*row.ReviewCount), evidenceID, struct {
				rankKind string
				currency string
			}{})
		}
		if row.Rank != nil && *row.Rank > 0 {
			addPoint("rank", sourceID, "position", at, float64(*row.Rank), evidenceID, struct {
				rankKind string
				currency string
			}{rankKind: rankKind})
		}
	}
	if len(currencies) > 1 {
		addWarning("mixed_currencies")
	}
	series := make([]TrendListingSeries, 0, len(groups))
	for _, grp := range groups {
		points := grp.points
		sort.SliceStable(points, func(i, j int) bool { return trendsCompareListingPoints(points[i], points[j]) < 0 })
		var rankKind *string
		if grp.rankKind != "" {
			value := grp.rankKind
			rankKind = &value
		}
		series = append(series, TrendListingSeries{
			Metric: grp.metric, SourceID: grp.sourceID, RankKind: rankKind, Unit: grp.unit, Points: points,
		})
	}
	sort.SliceStable(series, func(i, j int) bool {
		if series[i].Metric != series[j].Metric {
			return series[i].Metric < series[j].Metric
		}
		if series[i].SourceID != series[j].SourceID {
			return series[i].SourceID < series[j].SourceID
		}
		if series[i].Unit != series[j].Unit {
			return series[i].Unit < series[j].Unit
		}
		leftRank, rightRank := "", ""
		if series[i].RankKind != nil {
			leftRank = *series[i].RankKind
		}
		if series[j].RankKind != nil {
			rightRank = *series[j].RankKind
		}
		return leftRank < rightRank
	})
	hasTrend := false
	for _, item := range series {
		if len(item.Points) >= 2 {
			hasTrend = true
			break
		}
	}
	if !hasTrend {
		addWarning("needs_at_least_two_observations")
	}
	for _, item := range series {
		if len(item.Points) < 2 {
			addWarning(fmt.Sprintf("%s_needs_two_points:%s", item.Metric, item.SourceID))
		}
	}
	timestamps := make([]string, 0, len(backed))
	for _, row := range backed {
		timestamps = append(timestamps, row.ObservedAt)
	}
	sort.Strings(timestamps)
	var earliestAt, latestAt *string
	if len(timestamps) > 0 {
		earliest := timestamps[0]
		latest := timestamps[len(timestamps)-1]
		earliestAt = &earliest
		latestAt = &latest
	}
	status := "insufficient_data"
	if hasTrend {
		status = "ok"
	}
	title := listing.Title
	if title != nil {
		value := *title
		title = &value
	}
	return TrendListingView{
		Status: status,
		Listing: TrendListingRef{
			ID: listing.ID, PlatformID: listing.PlatformID, ExternalID: listing.ExternalID, Title: title,
		},
		Series: series,
		Coverage: TrendListingCoverage{
			ObservationCount: len(backed), EarliestAt: earliestAt, LatestAt: latestAt,
		},
		Warnings: warningsOrder,
	}, nil
}

// GetListingView returns per-listing price/rating/review/rank series built from
// persisted listing observations. A trend needs at least two evidence-backed
// points; anything shorter reports insufficient_data with explicit warnings.
func (s *TrendsService) GetListingView(input TrendListingViewInput) (TrendListingViewResult, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendListingViewResult{}, err
	}
	listingID := strings.TrimSpace(input.ListingID)
	productID := strings.TrimSpace(input.ProductID)
	if (listingID == "") == (productID == "") {
		return TrendListingViewResult{}, trendsInvalid("exactly one of listingId or productId is required")
	}
	ctx := context.Background()
	listings := make([]repositories.TrendListingRecord, 0)
	if listingID != "" {
		listing, err := repo.FindListingByID(ctx, listingID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return TrendListingViewResult{}, apperr.New(
					apperr.CodeInvalidInput,
					fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not exist", listingID),
					apperr.WithContext(map[string]any{"listingId": listingID}),
				)
			}
			return TrendListingViewResult{}, internalError(err)
		}
		listings = append(listings, *listing)
	} else {
		rows, err := repo.ListListingsByProduct(ctx, productID)
		if err != nil {
			return TrendListingViewResult{}, internalError(err)
		}
		listings = rows
	}
	views := make([]TrendListingView, 0, len(listings))
	anyOK := false
	for _, listing := range listings {
		view, err := trendsBuildListingView(ctx, repo, listing, TrendListingViewInput{
			ListingID: listingID, ProductID: productID, From: input.From, To: input.To,
		})
		if err != nil {
			return TrendListingViewResult{}, internalError(err)
		}
		if view.Status == "ok" {
			anyOK = true
		}
		views = append(views, view)
	}
	status := "insufficient_data"
	if anyOK {
		status = "ok"
	}
	return TrendListingViewResult{
		Status:   status,
		Listings: views,
		Warnings: []string{"local_observations", "listing_observation_proxy"},
	}, nil
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

var trendsBrowserSourceLabels = map[string]string{
	"amazon": "Amazon (browser capture)",
	"etsy":   "Etsy (browser capture)",
	"temu":   "Temu (browser capture)",
}

// ListSources returns the import-source catalog plus browser capture sources
// for enabled platforms. Browser sources wait for a connected extension unless
// configured otherwise.
func (s *TrendsService) ListSources() ([]TrendSourceDescriptor, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	summaries, err := repo.SummarizeTrendSources(ctx)
	if err != nil {
		return nil, internalError(err)
	}
	descriptors := make([]TrendSourceDescriptor, 0, len(summaries)+1)
	for _, row := range summaries {
		units := row.Units
		if units == nil {
			units = make([]string, 0)
		}
		descriptors = append(descriptors, TrendSourceDescriptor{
			ID:           row.SourceID,
			Label:        row.SourceID,
			Kind:         "import",
			SubjectKinds: []string{"keyword"},
			Capabilities: TrendSourceCapabilities{Search: false, History: true, Refresh: false},
			AuthRequired: false,
			Units:        units,
			Status:       "available",
		})
	}
	hasManual := false
	for _, descriptor := range descriptors {
		if descriptor.ID == "manual" {
			hasManual = true
			break
		}
	}
	if !hasManual {
		descriptors = append([]TrendSourceDescriptor{{
			ID:           "manual",
			Label:        "Manual import",
			Kind:         "import",
			SubjectKinds: []string{"keyword"},
			Capabilities: TrendSourceCapabilities{Search: false, History: true, Refresh: false},
			AuthRequired: false,
			Units:        []string{"searchVolume", "trendIndex"},
			Status:       "available",
		}}, descriptors...)
	}
	platforms, err := repo.ListEnabledPlatforms(ctx)
	if err != nil {
		return nil, internalError(err)
	}
	connected := false
	if s.extensionConnected != nil {
		connected = s.extensionConnected()
	}
	browserStatus := "waiting_for_browser"
	if connected {
		browserStatus = "available"
	}
	seen := map[string]bool{}
	for _, raw := range platforms {
		platform := strings.ToLower(strings.TrimSpace(raw))
		label, supported := trendsBrowserSourceLabels[platform]
		if !supported || seen[platform] {
			continue
		}
		seen[platform] = true
		descriptors = append(descriptors, TrendSourceDescriptor{
			ID:           platform,
			Label:        label,
			Kind:         "browser_capture",
			SubjectKinds: []string{"listing"},
			Capabilities: TrendSourceCapabilities{Search: true, History: false, Refresh: true},
			AuthRequired: false,
			Units:        []string{"price", "rating", "reviewCount", "rank"},
			Status:       browserStatus,
		})
	}
	return descriptors, nil
}

// ---------------------------------------------------------------------------
// Extra keyword read/search methods
// ---------------------------------------------------------------------------

// SearchKeywords searches persisted keywords by case-insensitive term text.
func (s *TrendsService) SearchKeywords(input TrendsKeywordSearchInput) (TrendsKeywordSearchResult, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return TrendsKeywordSearchResult{}, err
	}
	query := strings.TrimSpace(input.Query)
	if len([]rune(query)) > 200 {
		return TrendsKeywordSearchResult{}, trendsInvalid("query must be at most 200 characters")
	}
	if input.Limit < 0 || input.Offset < 0 {
		return TrendsKeywordSearchResult{}, trendsInvalid("limit and offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	rows, total, err := repo.SearchKeywords(context.Background(), query, trendsUpperMarket(input.MarketID), limit, input.Offset)
	if err != nil {
		return TrendsKeywordSearchResult{}, internalError(err)
	}
	items := make([]TrendsKeyword, 0, len(rows))
	for _, row := range rows {
		items = append(items, trendsKeywordDTO(row))
	}
	return TrendsKeywordSearchResult{Items: items, Total: total}, nil
}

// ListKeywordObservations lists persisted keyword observations.
func (s *TrendsService) ListKeywordObservations(input TrendsKeywordObservationsInput) ([]TrendsKeywordObservation, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return nil, err
	}
	if input.Limit < 0 {
		return nil, trendsInvalid("limit must be positive")
	}
	rows, err := repo.ListKeywordObservations(context.Background(), input.KeywordIDs, input.Limit)
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]TrendsKeywordObservation, 0, len(rows))
	for _, row := range rows {
		out = append(out, trendsKeywordObservationDTO(row))
	}
	return out, nil
}

// ListTrendObservations lists persisted period trend observations.
func (s *TrendsService) ListTrendObservations(input TrendsTrendObservationsInput) ([]TrendsTrendObservation, error) {
	repo, err := s.trendsRepo()
	if err != nil {
		return nil, err
	}
	if input.Limit < 0 {
		return nil, trendsInvalid("limit must be positive")
	}
	rows, err := repo.ListTrendObservations(context.Background(), input.KeywordIDs, input.Limit)
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]TrendsTrendObservation, 0, len(rows))
	for _, row := range rows {
		out = append(out, trendsTrendObservationDTO(row))
	}
	return out, nil
}
