package reports

import (
	"fmt"
	"strconv"
	"strings"
)

const (
	SectionExecutiveSummary = "executiveSummary"
	SectionOpportunity      = "opportunity"
	SectionCustomers        = "customers"
	SectionMarket           = "market"
	SectionCompetition      = "competition"
	SectionProfit           = "profit"
	SectionSourcing         = "sourcing"
	SectionEntryPlan        = "entryPlan"
	SectionSources          = "sources"
	SectionRisks            = "risks"
)

const MissingSectionText = "无可用数据"

type SectionDefinition struct {
	Key     string
	Heading string
	Field   string
}

var ReportSectionDefinitions = []SectionDefinition{
	{Key: SectionExecutiveSummary, Heading: "执行摘要", Field: "executiveSummary"},
	{Key: SectionOpportunity, Heading: "商品机会概述", Field: "opportunity"},
	{Key: SectionCustomers, Heading: "目标消费者", Field: "customers"},
	{Key: SectionMarket, Heading: "市场表现", Field: "market"},
	{Key: SectionCompetition, Heading: "竞争格局", Field: "competition"},
	{Key: SectionProfit, Heading: "利润测算", Field: "profit"},
	{Key: SectionSourcing, Heading: "采购和差异化建议", Field: "sourcing"},
	{Key: SectionEntryPlan, Heading: "市场进入计划", Field: "entryPlan"},
	{Key: SectionSources, Heading: "数据来源", Field: "sources"},
	{Key: SectionRisks, Heading: "风险和不确定性", Field: "risks"},
}

type ReportSection struct {
	Key                string   `json:"key"`
	Heading            string   `json:"heading"`
	Content            string   `json:"content"`
	List               []string `json:"list"`
	EvidenceIDs        []string `json:"evidenceIds"`
	MissingEvidenceIDs []string `json:"missingEvidenceIds"`
}

func uniqueNonBlank(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	return result
}

func formatSource(source ReportSource) string {
	title := strings.TrimSpace(source.Title)
	url := strings.TrimSpace(source.URL)
	note := strings.TrimSpace(source.Note)
	parts := make([]string, 0, 3)
	for _, part := range []string{title, url, note} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	return strings.Join(parts, " — ")
}

func sectionText(document ReportDocument, key string) string {
	var value string
	switch key {
	case SectionExecutiveSummary:
		value = document.ExecutiveSummary
	case SectionOpportunity:
		value = document.Opportunity
	case SectionCustomers:
		value = document.Customers
	case SectionMarket:
		value = document.Market
	case SectionCompetition:
		value = document.Competition
	case SectionProfit:
		value = document.Profit
	case SectionSourcing:
		value = document.Sourcing
	case SectionEntryPlan:
		value = document.EntryPlan
	default:
		value = ""
	}
	return strings.TrimSpace(value)
}

func sectionList(document ReportDocument, key string) []string {
	switch key {
	case SectionSources:
		formatted := make([]string, 0, len(document.Sources))
		for _, source := range document.Sources {
			formatted = append(formatted, formatSource(source))
		}
		return uniqueNonBlank(formatted)
	case SectionRisks:
		return uniqueNonBlank(document.Risks)
	default:
		return nil
	}
}

// BuildReportSections builds the ten required sections in canonical order.
// A section with neither body nor bullets gets MissingSectionText rather than
// being omitted.
func BuildReportSections(document ReportDocument) []ReportSection {
	knownEvidenceIDs := make(map[string]struct{}, len(document.Evidence))
	for _, entry := range document.Evidence {
		id := strings.TrimSpace(entry.ID)
		if id != "" {
			knownEvidenceIDs[id] = struct{}{}
		}
	}

	sections := make([]ReportSection, 0, len(ReportSectionDefinitions))
	for _, definition := range ReportSectionDefinitions {
		content := sectionText(document, definition.Key)
		list := sectionList(document, definition.Key)
		if list == nil {
			list = []string{}
		}
		requested := uniqueNonBlank(document.SectionEvidence[definition.Key])
		evidenceIDs := make([]string, 0, len(requested))
		missingEvidenceIDs := make([]string, 0)
		for _, id := range requested {
			if _, ok := knownEvidenceIDs[id]; ok {
				evidenceIDs = append(evidenceIDs, id)
			} else {
				missingEvidenceIDs = append(missingEvidenceIDs, id)
			}
		}

		if content == "" {
			if len(list) == 0 {
				content = MissingSectionText
			} else {
				content = ""
			}
		}

		sections = append(sections, ReportSection{
			Key:                definition.Key,
			Heading:            definition.Heading,
			Content:            content,
			List:               list,
			EvidenceIDs:        evidenceIDs,
			MissingEvidenceIDs: missingEvidenceIDs,
		})
	}
	return sections
}

func FormatSectionEvidence(section ReportSection) string {
	known := strings.Join(section.EvidenceIDs, "; ")
	missing := ""
	if len(section.MissingEvidenceIDs) > 0 {
		missing = "缺少证据：" + strings.Join(section.MissingEvidenceIDs, "; ")
	}
	parts := make([]string, 0, 2)
	if known != "" {
		parts = append(parts, known)
	}
	if missing != "" {
		parts = append(parts, missing)
	}
	return strings.Join(parts, "; ")
}

func FormatEvidence(evidence ReportEvidence) string {
	id := strings.TrimSpace(evidence.ID)
	title := strings.TrimSpace(evidence.Title)
	sourceType := strings.TrimSpace(evidence.SourceType)
	sourceURL := strings.TrimSpace(evidence.SourceURL)
	observedAt := strings.TrimSpace(evidence.ObservedAt)
	summary := strings.TrimSpace(evidence.Summary)

	details := make([]string, 0, 5)
	if sourceType != "" {
		details = append(details, sourceType)
	}
	if sourceURL != "" {
		details = append(details, sourceURL)
	}
	if observedAt != "" {
		details = append(details, "观测于 "+observedAt)
	}
	if evidence.Confidence != nil && !isNonFinite(*evidence.Confidence) {
		details = append(details, "置信度 "+strconv.FormatFloat(*evidence.Confidence, 'f', -1, 64))
	}
	if summary != "" {
		details = append(details, summary)
	}

	parts := make([]string, 0, 3)
	if id != "" {
		parts = append(parts, fmt.Sprintf("`%s`", id))
	}
	if title != "" {
		parts = append(parts, title)
	}
	if len(details) > 0 {
		parts = append(parts, strings.Join(details, " — "))
	}
	return strings.Join(parts, " — ")
}

func isNonFinite(value float64) bool {
	return value != value || value > 1e308 || value < -1e308
}
