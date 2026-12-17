package reports

import (
	"bytes"
	"encoding/csv"
	"strings"
)

func escapeCsvField(value string) string {
	if value == "" {
		return value
	}
	switch value[0] {
	case '=', '+', '-', '@', '\t', '\r':
		value = "'" + value
	}
	return value
}

func GenerateCsvReport(document ReportDocument) (string, error) {
	var buffer bytes.Buffer
	writer := csv.NewWriter(&buffer)
	writer.UseCRLF = false

	rows := [][]string{{"section", "heading", "content", "evidence"}}
	for _, section := range BuildReportSections(document) {
		rows = append(rows, []string{
			section.Key,
			section.Heading,
			SectionContentWithEvidence(section, document),
			FormatSectionEvidence(section),
		})
	}

	for _, row := range rows {
		escaped := make([]string, len(row))
		for i, field := range row {
			escaped[i] = escapeCsvField(field)
		}
		if err := writer.Write(escaped); err != nil {
			return "", err
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return "", err
	}
	return strings.TrimSuffix(buffer.String(), "\n"), nil
}
