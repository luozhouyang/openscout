package reports

import (
	"bytes"
	"math"

	"github.com/xuri/excelize/v2"
)

const MaxXLSXCellLength = 32767

func truncateCell(value string) string {
	runes := []rune(value)
	if len(runes) <= MaxXLSXCellLength {
		return value
	}
	return string(runes[:MaxXLSXCellLength-1]) + "…"
}

func normalizeCell(value any) any {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return truncateCell(v)
	case *float64:
		if v == nil || math.IsNaN(*v) || math.IsInf(*v, 0) {
			return ""
		}
		return *v
	case *int:
		if v == nil {
			return ""
		}
		return *v
	default:
		return v
	}
}

func writeSheet(f *excelize.File, sheet string, rows [][]any, widths []float64, boldStyle int) error {
	for i, width := range widths {
		if i >= 26 {
			break
		}
		colName, err := excelize.ColumnNumberToName(i + 1)
		if err != nil {
			return err
		}
		if err := f.SetColWidth(sheet, colName, colName, width); err != nil {
			return err
		}
	}

	for rowIndex, row := range rows {
		for colIndex, raw := range row {
			cellName, err := excelize.CoordinatesToCellName(colIndex+1, rowIndex+1)
			if err != nil {
				return err
			}
			if err := f.SetCellValue(sheet, cellName, normalizeCell(raw)); err != nil {
				return err
			}
			if rowIndex == 0 && boldStyle > 0 {
				if err := f.SetCellStyle(sheet, cellName, cellName, boldStyle); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// GenerateXLSXReport produces a workbook with the canonical Summary sheet and
// fixed Opportunities, Profit Scenarios and Evidence sheets. Empty tables still
// get their header row.
func GenerateXLSXReport(document ReportDocument) ([]byte, error) {
	f := excelize.NewFile()
	defer f.Close()

	if err := f.SetSheetName("Sheet1", "Summary"); err != nil {
		return nil, err
	}
	for _, name := range []string{"Opportunities", "Profit Scenarios", "Evidence"} {
		if _, err := f.NewSheet(name); err != nil {
			return nil, err
		}
	}

	boldStyle, err := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	if err != nil {
		return nil, err
	}

	summaryRows := [][]any{{"Section", "Heading", "Content", "Evidence"}}
	for _, section := range BuildReportSections(document) {
		summaryRows = append(summaryRows, []any{
			section.Key,
			section.Heading,
			SectionContentWithEvidence(section, document),
			FormatSectionEvidence(section),
		})
	}
	if err := writeSheet(f, "Summary", summaryRows, []float64{22, 20, 80, 24}, boldStyle); err != nil {
		return nil, err
	}

	opportunityRows := [][]any{{"ID", "Name", "Market", "Score", "Confidence", "Description"}}
	for _, opportunity := range document.Opportunities {
		opportunityRows = append(opportunityRows, []any{
			opportunity.ID,
			opportunity.Name,
			opportunity.Market,
			opportunity.Score,
			opportunity.Confidence,
			opportunity.Description,
		})
	}
	if err := writeSheet(f, "Opportunities", opportunityRows, []float64{28, 32, 10, 10, 12, 48}, boldStyle); err != nil {
		return nil, err
	}

	profitRows := [][]any{{"ID", "Name", "Currency", "Selling Price", "Quantity", "Net Profit", "Net Margin"}}
	for _, scenario := range document.ProfitScenarios {
		profitRows = append(profitRows, []any{
			scenario.ID,
			scenario.Name,
			scenario.Currency,
			scenario.SellingPrice,
			scenario.Quantity,
			scenario.NetProfit,
			scenario.NetMargin,
		})
	}
	if err := writeSheet(f, "Profit Scenarios", profitRows, []float64{28, 28, 10, 14, 10, 12, 12}, boldStyle); err != nil {
		return nil, err
	}

	evidenceRows := [][]any{{"ID", "Title", "Type", "URL", "Observed At", "Confidence", "Summary"}}
	for _, evidence := range document.Evidence {
		evidenceRows = append(evidenceRows, []any{
			evidence.ID,
			evidence.Title,
			evidence.SourceType,
			evidence.SourceURL,
			evidence.ObservedAt,
			evidence.Confidence,
			evidence.Summary,
		})
	}
	if err := writeSheet(f, "Evidence", evidenceRows, []float64{24, 36, 16, 48, 26, 12, 56}, boldStyle); err != nil {
		return nil, err
	}

	buffer, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return bytes.Clone(buffer.Bytes()), nil
}
