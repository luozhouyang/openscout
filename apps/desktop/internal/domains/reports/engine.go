package reports

import (
	"fmt"
	"strings"
)

// Generate dispatches report generation by format: markdown, html, csv or xlsx.
func Generate(format string, document ReportDocument) ([]byte, error) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "markdown", "md":
		return []byte(GenerateMarkdownReport(document)), nil
	case "html":
		out, err := GenerateHtmlReport(document)
		if err != nil {
			return nil, err
		}
		return []byte(out), nil
	case "csv":
		out, err := GenerateCsvReport(document)
		if err != nil {
			return nil, err
		}
		return []byte(out), nil
	case "xlsx":
		return GenerateXLSXReport(document)
	default:
		return nil, fmt.Errorf("unsupported report format %q", format)
	}
}
