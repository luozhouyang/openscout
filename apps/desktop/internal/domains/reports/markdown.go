package reports

import "strings"

// EscapeMarkdownText neutralizes raw HTML in user-supplied Markdown text.
func EscapeMarkdownText(value string) string {
	return strings.NewReplacer("<", "&lt;", ">", "&gt;").Replace(value)
}

func GenerateMarkdownReport(document ReportDocument) string {
	lines := []string{"# " + EscapeMarkdownText(strings.TrimSpace(document.Title))}

	generatedAt := strings.TrimSpace(document.GeneratedAt)
	if generatedAt != "" {
		lines = append(lines, "", "生成时间："+EscapeMarkdownText(generatedAt))
	}

	for _, section := range BuildReportSections(document) {
		lines = append(lines, "", "## "+section.Heading)
		if section.Content != "" {
			lines = append(lines, "", EscapeMarkdownText(section.Content))
		}
		if len(section.List) > 0 {
			lines = append(lines, "")
			for _, item := range section.List {
				lines = append(lines, "- "+EscapeMarkdownText(item))
			}
		}
		if len(section.EvidenceIDs) > 0 {
			formatted := make([]string, 0, len(section.EvidenceIDs))
			for _, id := range section.EvidenceIDs {
				formatted = append(formatted, "`"+EscapeMarkdownText(id)+"`")
			}
			lines = append(lines, "", "证据："+strings.Join(formatted, ", "))
		}
		if len(section.MissingEvidenceIDs) > 0 {
			formatted := make([]string, 0, len(section.MissingEvidenceIDs))
			for _, id := range section.MissingEvidenceIDs {
				formatted = append(formatted, "`"+EscapeMarkdownText(id)+"`")
			}
			lines = append(lines, "", "缺少证据："+strings.Join(formatted, ", "))
		}
	}

	if len(document.Evidence) > 0 {
		lines = append(lines, "", "### 证据附录", "")
		for _, entry := range document.Evidence {
			lines = append(lines, "- "+EscapeMarkdownText(FormatEvidence(entry)))
		}
	}

	return strings.Join(lines, "\n") + "\n"
}

// SectionContentWithEvidence returns the content column shared by CSV/XLSX.
func SectionContentWithEvidence(section ReportSection, document ReportDocument) string {
	parts := make([]string, 0, 1+len(section.List))
	if strings.TrimSpace(section.Content) != "" {
		parts = append(parts, section.Content)
	}
	for _, item := range section.List {
		if strings.TrimSpace(item) != "" {
			parts = append(parts, item)
		}
	}
	if section.Key == SectionSources && len(document.Evidence) > 0 {
		parts = append(parts, "证据附录")
		for _, entry := range document.Evidence {
			parts = append(parts, FormatEvidence(entry))
		}
	}
	return strings.Join(parts, "\n")
}
