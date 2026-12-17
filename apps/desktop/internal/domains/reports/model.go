package reports

import (
	"bytes"
	"encoding/json"
	"errors"
)

// ReportSource represents either a plain source URL/string or a structured
// source with title/url/note. JSON unmarshalling accepts both forms, matching
// the TS ReportSourceInput union.
type ReportSource struct {
	Title string
	URL   string
	Note  string
}

func (s *ReportSource) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil
	}
	if trimmed[0] == '"' {
		var value string
		if err := json.Unmarshal(trimmed, &value); err != nil {
			return err
		}
		s.Title = value
		return nil
	}
	if trimmed[0] == '{' {
		var raw struct {
			Title string `json:"title"`
			URL   string `json:"url"`
			Note  string `json:"note"`
		}
		if err := json.Unmarshal(trimmed, &raw); err != nil {
			return err
		}
		s.Title = raw.Title
		s.URL = raw.URL
		s.Note = raw.Note
		return nil
	}
	return errors.New("report source must be a string or object")
}

func (s ReportSource) MarshalJSON() ([]byte, error) {
	if s.URL == "" && s.Note == "" {
		return json.Marshal(s.Title)
	}
	return json.Marshal(struct {
		Title string `json:"title,omitempty"`
		URL   string `json:"url,omitempty"`
		Note  string `json:"note,omitempty"`
	}{Title: s.Title, URL: s.URL, Note: s.Note})
}

type ReportEvidence struct {
	ID         string   `json:"id"`
	Title      string   `json:"title,omitempty"`
	SourceType string   `json:"sourceType,omitempty"`
	SourceURL  string   `json:"sourceUrl,omitempty"`
	ObservedAt string   `json:"observedAt,omitempty"`
	Confidence *float64 `json:"confidence,omitempty"`
	Summary    string   `json:"summary,omitempty"`
}

type ReportOpportunity struct {
	ID          string   `json:"id,omitempty"`
	Name        string   `json:"name"`
	Market      string   `json:"market,omitempty"`
	Score       *float64 `json:"score,omitempty"`
	Confidence  *float64 `json:"confidence,omitempty"`
	Description string   `json:"description,omitempty"`
}

type ReportProfitScenario struct {
	ID           string   `json:"id,omitempty"`
	Name         string   `json:"name"`
	Currency     string   `json:"currency,omitempty"`
	SellingPrice *float64 `json:"sellingPrice,omitempty"`
	Quantity     *float64 `json:"quantity,omitempty"`
	NetProfit    *float64 `json:"netProfit,omitempty"`
	NetMargin    *float64 `json:"netMargin,omitempty"`
}

type ReportDocument struct {
	Title            string                 `json:"title"`
	GeneratedAt      string                 `json:"generatedAt,omitempty"`
	ExecutiveSummary string                 `json:"executiveSummary,omitempty"`
	Opportunity      string                 `json:"opportunity,omitempty"`
	Customers        string                 `json:"customers,omitempty"`
	Market           string                 `json:"market,omitempty"`
	Competition      string                 `json:"competition,omitempty"`
	Profit           string                 `json:"profit,omitempty"`
	Sourcing         string                 `json:"sourcing,omitempty"`
	EntryPlan        string                 `json:"entryPlan,omitempty"`
	Sources          []ReportSource         `json:"sources,omitempty"`
	Risks            []string               `json:"risks,omitempty"`
	SectionEvidence  map[string][]string    `json:"sectionEvidence,omitempty"`
	Evidence         []ReportEvidence       `json:"evidence,omitempty"`
	Opportunities    []ReportOpportunity    `json:"opportunities,omitempty"`
	ProfitScenarios  []ReportProfitScenario `json:"profitScenarios,omitempty"`
}
