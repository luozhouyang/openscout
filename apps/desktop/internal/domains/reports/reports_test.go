package reports_test

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/reports"
)

func floatPtr(v float64) *float64 { return &v }

func sampleReport() reports.ReportDocument {
	return reports.ReportDocument{
		Title:            "Opportunity Report",
		GeneratedAt:      "2026-12-07T00:00:00.000Z",
		ExecutiveSummary: "Summary",
		Opportunity:      "Opportunity",
		Customers:        "Customers",
		Market:           "Market",
		Competition:      "Competition",
		Profit:           "Profit",
		Sourcing:         "Sourcing",
		EntryPlan:        "Entry",
		Sources:          []reports.ReportSource{{Title: "https://example.com"}},
		Risks:            []string{"Risk"},
		SectionEvidence: map[string][]string{
			"executiveSummary": {"ev-1"},
			"competition":      {"ev-2"},
		},
		Evidence: []reports.ReportEvidence{
			{
				ID:         "ev-1",
				Title:      "Marketplace observations",
				SourceType: "marketplace",
				SourceURL:  "https://example.com/observations",
				ObservedAt: "2026-12-01T00:00:00.000Z",
				Confidence: floatPtr(0.8),
				Summary:    "Median price and review counts",
			},
			{
				ID:         "ev-2",
				Title:      "Competitor scan",
				SourceType: "third_party",
				SourceURL:  "https://example.com/competitors",
				Confidence: floatPtr(0.6),
			},
		},
		Opportunities: []reports.ReportOpportunity{
			{
				ID:          "opp-1",
				Name:        "Travel organizer",
				Market:      "US",
				Score:       floatPtr(82.5),
				Confidence:  floatPtr(0.75),
				Description: "Packing cube with compression",
			},
		},
		ProfitScenarios: []reports.ReportProfitScenario{
			{
				ID:           "profit-1",
				Name:         "Base case",
				Currency:     "USD",
				SellingPrice: floatPtr(29.99),
				Quantity:     floatPtr(100),
				NetProfit:    floatPtr(410),
				NetMargin:    floatPtr(0.1367),
			},
		},
	}
}

func TestBuildReportSections(t *testing.T) {
	doc := sampleReport()
	sections := reports.BuildReportSections(doc)
	if len(sections) != 10 {
		t.Fatalf("sections = %d, want 10", len(sections))
	}
	for i, definition := range reports.ReportSectionDefinitions {
		if sections[i].Key != definition.Key || sections[i].Heading != definition.Heading {
			t.Fatalf("section %d = %+v, want %+v", i, sections[i], definition)
		}
	}
	if sections[0].Content != "Summary" {
		t.Fatalf("executive content = %q", sections[0].Content)
	}
	if len(sections[0].EvidenceIDs) != 1 || sections[0].EvidenceIDs[0] != "ev-1" {
		t.Fatalf("evidence ids = %v", sections[0].EvidenceIDs)
	}

	empty := reports.BuildReportSections(reports.ReportDocument{Title: "Empty"})
	for _, section := range empty {
		if section.Content != reports.MissingSectionText {
			t.Fatalf("empty section %s content = %q, want missing text", section.Key, section.Content)
		}
	}
	if reports.MissingSectionText != "无可用数据" {
		t.Fatalf("unexpected missing text: %q", reports.MissingSectionText)
	}
}

func TestBuildReportSectionsDanglingEvidence(t *testing.T) {
	doc := sampleReport()
	doc.SectionEvidence = map[string][]string{"executiveSummary": {"ev-1", "ev-9"}}
	sections := reports.BuildReportSections(doc)
	section := sections[0]
	if len(section.EvidenceIDs) != 1 || section.EvidenceIDs[0] != "ev-1" {
		t.Fatalf("known evidence = %v", section.EvidenceIDs)
	}
	if len(section.MissingEvidenceIDs) != 1 || section.MissingEvidenceIDs[0] != "ev-9" {
		t.Fatalf("missing evidence = %v", section.MissingEvidenceIDs)
	}
	if got := reports.FormatSectionEvidence(section); !strings.Contains(got, "缺少证据：ev-9") {
		t.Fatalf("formatted evidence = %q", got)
	}
}

func TestReportDocumentJSONSources(t *testing.T) {
	var doc reports.ReportDocument
	raw := `{"title":"T","sources":["https://example.com",{"title":"Title","url":"https://u","note":"Note"}]}`
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Sources) != 2 {
		t.Fatalf("sources = %+v", doc.Sources)
	}
	sections := reports.BuildReportSections(doc)
	var sources reports.ReportSection
	for _, section := range sections {
		if section.Key == reports.SectionSources {
			sources = section
		}
	}
	if len(sources.List) != 2 || sources.List[0] != "https://example.com" || sources.List[1] != "Title — https://u — Note" {
		t.Fatalf("formatted sources = %v", sources.List)
	}
}

func TestGenerateMarkdown(t *testing.T) {
	doc := sampleReport()
	markdown := reports.GenerateMarkdownReport(doc)
	if markdown != reports.GenerateMarkdownReport(doc) {
		t.Fatal("markdown not deterministic")
	}

	previous := -1
	for _, definition := range reports.ReportSectionDefinitions {
		heading := "## " + definition.Heading
		index := strings.Index(markdown, heading)
		if index <= previous {
			t.Fatalf("heading %q missing or out of order", heading)
		}
		previous = index
	}
	for _, want := range []string{
		"证据：`ev-1`",
		"证据：`ev-2`",
		"### 证据附录",
		"`ev-1` — Marketplace observations",
		"https://example.com/observations",
		"置信度 0.8",
		"生成时间：2026-12-07T00:00:00.000Z",
	} {
		if !strings.Contains(markdown, want) {
			t.Errorf("markdown missing %q", want)
		}
	}

	dangling := sampleReport()
	dangling.SectionEvidence = map[string][]string{"executiveSummary": {"ev-1", "ev-9"}}
	if got := reports.GenerateMarkdownReport(dangling); !strings.Contains(got, "缺少证据：`ev-9`") {
		t.Fatal("markdown missing dangling evidence marker")
	}

	empty := reports.GenerateMarkdownReport(reports.ReportDocument{Title: "Empty"})
	if !strings.Contains(empty, reports.MissingSectionText) {
		t.Fatal("markdown missing explicit no-data text")
	}

	xss := reports.GenerateMarkdownReport(reports.ReportDocument{
		Title:            "<script>alert(1)</script>",
		ExecutiveSummary: "<img src=x onerror=alert(1)>",
	})
	if strings.Contains(xss, "<script>alert(1)</script>") || strings.Contains(xss, "<img src=x") {
		t.Fatal("markdown contains raw HTML")
	}
	if !strings.Contains(xss, "&lt;script&gt;alert(1)&lt;/script&gt;") || !strings.Contains(xss, "&lt;img src=x onerror=alert(1)&gt;") {
		t.Fatal("markdown missing escaped HTML")
	}
}

func TestGenerateHtml(t *testing.T) {
	html, err := reports.GenerateHtmlReport(reports.ReportDocument{
		Title:            "<script>alert(\"title\")</script>",
		ExecutiveSummary: "A & B <img src=x onerror=alert(1)>",
		Risks:            []string{"<b>risk</b>"},
		Sources:          []reports.ReportSource{{Title: "https://example.com/?a=1&b=2"}},
		SectionEvidence:  map[string][]string{"executiveSummary": {"ev-1", "ev-9"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(html, "<script>alert") || strings.Contains(html, "<img src=x") || strings.Contains(html, "<b>risk</b>") {
		t.Fatal("html contains unescaped user content")
	}
	for _, want := range []string{
		"&lt;script&gt;alert(",
		"&lt;/script&gt;",
		"A &amp; B &lt;img src=x onerror=alert(1)&gt;",
		"&lt;b&gt;risk&lt;/b&gt;",
		"缺少证据：",
		"<code>ev-9</code>",
		"https://example.com/?a=1&amp;b=2",
	} {
		if !strings.Contains(html, want) {
			t.Errorf("html missing %q", want)
		}
	}
	if strings.Contains(strings.ToLower(html), "<link") || strings.Contains(strings.ToLower(html), "@import") {
		t.Fatal("html references remote resources")
	}

	doc := sampleReport()
	docHTML, err := reports.GenerateHtmlReport(doc)
	if err != nil {
		t.Fatal(err)
	}
	for _, definition := range reports.ReportSectionDefinitions {
		heading := fmt.Sprintf("<h2>%s</h2>", definition.Heading)
		if !strings.Contains(docHTML, heading) {
			t.Errorf("html missing heading %q", heading)
		}
	}
	for _, want := range []string{"<style>", "lang=\"zh-CN\"", "证据附录", "<code>ev-1</code>", "置信度 0.8"} {
		if !strings.Contains(docHTML, want) {
			t.Errorf("html missing %q", want)
		}
	}
	if docHTML != mustHTML(t, doc) {
		t.Fatal("html not deterministic")
	}
}

func mustHTML(t *testing.T, doc reports.ReportDocument) string {
	t.Helper()
	out, err := reports.GenerateHtmlReport(doc)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestGenerateCsv(t *testing.T) {
	csvText, err := reports.GenerateCsvReport(reports.ReportDocument{
		Title:            "CSV Report",
		ExecutiveSummary: "line one, \"quoted\"\nline two",
		Risks:            []string{"Risk, with comma"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(csvText, "\"line one, \"\"quoted\"\"\nline two\"") {
		t.Fatalf("csv escaping mismatch: %s", csvText)
	}
	if !strings.Contains(csvText, "\"Risk, with comma\"") {
		t.Fatalf("csv comma quoting mismatch: %s", csvText)
	}
	if strings.Split(csvText, "\n")[0] != "section,heading,content,evidence" {
		t.Fatalf("csv header = %q", strings.Split(csvText, "\n")[0])
	}

	rows, err := csv.NewReader(strings.NewReader(csvText)).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 11 {
		t.Fatalf("csv rows = %d, want 11", len(rows))
	}
	if rows[1][0] != "executiveSummary" || rows[1][1] != "执行摘要" || rows[1][2] != "line one, \"quoted\"\nline two" {
		t.Fatalf("unexpected executive row: %+v", rows[1])
	}
	if rows[10][0] != "risks" || rows[10][2] != "Risk, with comma" {
		t.Fatalf("unexpected risk row: %+v", rows[10][2])
	}

	sampleCSV, err := reports.GenerateCsvReport(sampleReport())
	if err != nil {
		t.Fatal(err)
	}
	if sampleCSV != mustCSV(t, sampleReport()) {
		t.Fatal("csv not deterministic")
	}
	sampleRows, err := csv.NewReader(strings.NewReader(sampleCSV)).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(sampleRows) != 11 || !strings.Contains(sampleRows[1][3], "ev-1") {
		t.Fatalf("unexpected sample csv rows: %+v", sampleRows[1])
	}

	dangling := sampleReport()
	dangling.SectionEvidence = map[string][]string{"executiveSummary": {"ev-1", "ev-9"}}
	danglingCSV, err := reports.GenerateCsvReport(dangling)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(danglingCSV, "缺少证据：ev-9") {
		t.Fatal("csv missing dangling marker")
	}

	hyperlink, err := reports.GenerateCsvReport(reports.ReportDocument{
		Title: "Formula",
		Risks: []string{`=HYPERLINK("http://evil.example")`},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(hyperlink, "'=HYPERLINK") {
		t.Fatalf("formula not neutralized: %s", hyperlink)
	}
	for _, formula := range []string{"+SUM(A1:A2)", "-1+1", "@cmd|calc"} {
		out, err := reports.GenerateCsvReport(reports.ReportDocument{Title: "Formula", Risks: []string{formula}})
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out, "'"+formula) {
			t.Errorf("formula %q not neutralized: %s", formula, out)
		}
	}
}

func mustCSV(t *testing.T, doc reports.ReportDocument) string {
	t.Helper()
	out, err := reports.GenerateCsvReport(doc)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestGenerateXLSX(t *testing.T) {
	data, err := reports.GenerateXLSXReport(sampleReport())
	if err != nil {
		t.Fatal(err)
	}
	if len(data) < 2 || string(data[:2]) != "PK" {
		t.Fatal("xlsx output is not a zip archive")
	}
	f, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	gotSheets := f.GetSheetList()
	wantSheets := []string{"Summary", "Opportunities", "Profit Scenarios", "Evidence"}
	if len(gotSheets) != len(wantSheets) {
		t.Fatalf("sheets = %v", gotSheets)
	}
	for i := range wantSheets {
		if gotSheets[i] != wantSheets[i] {
			t.Fatalf("sheets[%d] = %q, want %q", i, gotSheets[i], wantSheets[i])
		}
	}

	summary, err := f.GetRows("Summary")
	if err != nil {
		t.Fatal(err)
	}
	if len(summary) != 11 {
		t.Fatalf("summary rows = %d, want 11", len(summary))
	}
	wantHeader := []string{"Section", "Heading", "Content", "Evidence"}
	for i, want := range wantHeader {
		if summary[0][i] != want {
			t.Fatalf("summary header[%d] = %q, want %q", i, summary[0][i], want)
		}
	}
	for i, definition := range reports.ReportSectionDefinitions {
		if summary[i+1][1] != definition.Heading {
			t.Fatalf("summary row %d heading = %q, want %q", i+1, summary[i+1][1], definition.Heading)
		}
	}
	if !strings.Contains(summary[1][2], "Summary") || !strings.Contains(summary[1][3], "ev-1") {
		t.Fatalf("unexpected executive summary row: %+v", summary[1])
	}
	if !strings.Contains(summary[10][2], "Risk") {
		t.Fatalf("unexpected risks row: %+v", summary[10])
	}

	opportunities, err := f.GetRows("Opportunities")
	if err != nil {
		t.Fatal(err)
	}
	wantOppHeader := []string{"ID", "Name", "Market", "Score", "Confidence", "Description"}
	for i, want := range wantOppHeader {
		if opportunities[0][i] != want {
			t.Fatalf("opportunities header[%d] = %q, want %q", i, opportunities[0][i], want)
		}
	}
	wantOpp := []string{"opp-1", "Travel organizer", "US", "82.5", "0.75", "Packing cube with compression"}
	for i, want := range wantOpp {
		if opportunities[1][i] != want {
			t.Fatalf("opportunity[%d] = %q, want %q", i, opportunities[1][i], want)
		}
	}

	profits, err := f.GetRows("Profit Scenarios")
	if err != nil {
		t.Fatal(err)
	}
	if len(profits) != 2 || profits[1][0] != "profit-1" || profits[1][1] != "Base case" {
		t.Fatalf("unexpected profit rows: %+v", profits)
	}
	if profits[1][3] != "29.99" || profits[1][4] != "100" || profits[1][5] != "410" {
		t.Fatalf("unexpected numeric profit cells: %+v", profits[1])
	}

	evidence, err := f.GetRows("Evidence")
	if err != nil {
		t.Fatal(err)
	}
	wantEvidenceHeader := []string{"ID", "Title", "Type", "URL", "Observed At", "Confidence", "Summary"}
	for i, want := range wantEvidenceHeader {
		if evidence[0][i] != want {
			t.Fatalf("evidence header[%d] = %q, want %q", i, evidence[0][i], want)
		}
	}
	if len(evidence) != 3 || evidence[1][0] != "ev-1" || evidence[2][0] != "ev-2" {
		t.Fatalf("unexpected evidence rows: %+v", evidence)
	}
}

func TestGenerateXLSXEmptyAndLongCells(t *testing.T) {
	empty, err := reports.GenerateXLSXReport(reports.ReportDocument{Title: "Empty"})
	if err != nil {
		t.Fatal(err)
	}
	f, err := excelize.OpenReader(bytes.NewReader(empty))
	if err != nil {
		t.Fatal(err)
	}
	summary, err := f.GetRows("Summary")
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	if len(summary) != 11 {
		t.Fatalf("empty summary rows = %d, want 11", len(summary))
	}
	if summary[1][2] != reports.MissingSectionText {
		t.Fatalf("empty executive content = %q", summary[1][2])
	}
	// Empty analysis sheets still have header rows.
	reopened, err := excelize.OpenReader(bytes.NewReader(empty))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	for _, sheet := range []string{"Opportunities", "Profit Scenarios", "Evidence"} {
		rows, err := reopened.GetRows(sheet)
		if err != nil || len(rows) != 1 {
			t.Fatalf("sheet %s rows = %v, err = %v", sheet, rows, err)
		}
	}

	longData, err := reports.GenerateXLSXReport(reports.ReportDocument{
		Title: "Long cell",
		Opportunities: []reports.ReportOpportunity{
			{Name: "Long opportunity", Description: strings.Repeat("x", 40000)},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	longFile, err := excelize.OpenReader(bytes.NewReader(longData))
	if err != nil {
		t.Fatal(err)
	}
	defer longFile.Close()
	longRows, err := longFile.GetRows("Opportunities")
	if err != nil {
		t.Fatal(err)
	}
	description := longRows[1][5]
	if len([]rune(description)) != reports.MaxXLSXCellLength || !strings.HasSuffix(description, "…") {
		t.Fatalf("description length = %d, suffix ok = %v", len([]rune(description)), strings.HasSuffix(description, "…"))
	}
}

func TestGenerateDispatch(t *testing.T) {
	doc := sampleReport()
	for _, format := range []string{"markdown", "html", "csv", "xlsx"} {
		data, err := reports.Generate(format, doc)
		if err != nil {
			t.Fatalf("%s: %v", format, err)
		}
		if len(data) == 0 {
			t.Fatalf("%s generated empty output", format)
		}
	}
	_, err := reports.Generate("pdf", doc)
	if err == nil {
		t.Fatal("expected unsupported format error")
	}
	var check error = err
	if errors.Is(check, nil) {
		t.Fatal("unreachable")
	}
}
