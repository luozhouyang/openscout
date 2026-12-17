package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/reports"
	"github.com/luozhouyang/openscout/apps/desktop/internal/files"
)

// ResearchReport mirrors ResearchReportSchema.
type ResearchReport struct {
	ID             string   `json:"id"`
	TaskID         string   `json:"taskId"`
	OpportunityIDs []string `json:"opportunityIds"`
	ProductIDs     []string `json:"productIds"`
	Format         string   `json:"format"`
	FilePath       string   `json:"filePath"`
	GeneratedAt    string   `json:"generatedAt"`
	EvidenceIDs    []string `json:"evidenceIds"`
}

// ReportsListInput mirrors ReportsListInputSchema.
type ReportsListInput struct {
	TaskID        string `json:"taskId,omitempty"`
	OpportunityID string `json:"opportunityId,omitempty"`
	ProductID     string `json:"productId,omitempty"`
	Format        string `json:"format,omitempty"`
	Limit         int    `json:"limit,omitempty"`
	Offset        int    `json:"offset,omitempty"`
}

// ReportsExportInput mirrors ReportsExportInputSchema.
type ReportsExportInput struct {
	ReportID   string   `json:"reportId"`
	ProductIDs []string `json:"productIds,omitempty"`
	Format     string   `json:"format"`
}

// ReportsGenerateForProductInput mirrors ReportsGenerateForProductInputSchema.
type ReportsGenerateForProductInput struct {
	ProductID string `json:"productId"`
	MarketID  string `json:"marketId"`
	Format    string `json:"format"`
}

// ReportsReportIDInput mirrors ReportsIdInputSchema.
type ReportsReportIDInput struct {
	ReportID string `json:"reportId"`
}

// ReportsDeleteOutput mirrors the reports.delete result.
type ReportsDeleteOutput struct {
	Deleted bool `json:"deleted"`
}

// ReportsOpenOutput mirrors the reports.open result.
type ReportsOpenOutput struct {
	Opened bool `json:"opened"`
}

// ReportsServiceOptions configures ReportsService; mainly useful for tests.
type ReportsServiceOptions struct {
	DB         *sql.DB
	ReportsDir string
	OpenPath   func(string) error
	Now        func() time.Time
	CreateID   func() string
}

// ReportsService exposes report generation/export/listing to Wails.
type ReportsService struct {
	reports    *repositories.Reports
	products   *repositories.Products
	profits    *repositories.ProfitScenarios
	reportsDir string
	openPath   func(string) error
	now        func() time.Time
	createID   func() string
}

// NewReportsService creates a ReportsService backed by db and writes files
// under reportsDir.
func NewReportsService(db *sql.DB, reportsDir string) *ReportsService {
	return NewReportsServiceWithOptions(ReportsServiceOptions{DB: db, ReportsDir: reportsDir})
}

// NewReportsServiceWithOptions creates a ReportsService with injected dependencies.
func NewReportsServiceWithOptions(opts ReportsServiceOptions) *ReportsService {
	dir := strings.TrimSpace(opts.ReportsDir)
	if dir == "" {
		dir = defaultPaths().Reports
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	createID := opts.CreateID
	if createID == nil {
		createID = generateServiceUUID
	}
	service := &ReportsService{
		reportsDir: dir,
		openPath:   opts.OpenPath,
		now:        now,
		createID:   createID,
	}
	if opts.DB != nil {
		service.reports = repositories.NewReports(opts.DB)
		service.products = repositories.NewProducts(opts.DB)
		service.profits = repositories.NewProfitScenarios(opts.DB)
	}
	return service
}

func reportsInvalid(field, message string) *apperr.Error {
	ctx := map[string]any{}
	if field != "" {
		ctx["field"] = field
	}
	return apperr.New(apperr.CodeInvalidInput, message, apperr.WithContext(ctx))
}

func reportsInternal(err error, message string) error {
	if message == "" {
		message = err.Error()
	}
	return apperr.New(apperr.CodeInternal, message, apperr.WithContext(map[string]any{"cause": err.Error()}))
}

func reportsRequireStore(s *ReportsService) (*repositories.Reports, error) {
	if s == nil || s.reports == nil {
		return nil, apperr.New(apperr.CodeInternal, "reports database is not configured")
	}
	return s.reports, nil
}

type reportsFormat struct {
	canonical string
	ext       string
}

func reportsNormalizeFormat(raw string) (reportsFormat, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "markdown", "md":
		return reportsFormat{canonical: "markdown", ext: "md"}, nil
	case "html", "htm":
		return reportsFormat{canonical: "html", ext: "html"}, nil
	case "csv":
		return reportsFormat{canonical: "csv", ext: "csv"}, nil
	case "xlsx":
		return reportsFormat{canonical: "xlsx", ext: "xlsx"}, nil
	case "pdf":
		return reportsFormat{}, apperr.New("NOT_IMPLEMENTED", "PDF export requires a print renderer and is not available", apperr.WithContext(map[string]any{
			"reason": "pdf_unavailable",
			"format": "pdf",
		}))
	default:
		return reportsFormat{}, reportsInvalid("format", fmt.Sprintf("unsupported report format: %s", raw))
	}
}

func reportsNormalizeListFormat(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "", nil
	}
	switch trimmed {
	case "markdown", "md":
		return "markdown", nil
	case "html", "htm":
		return "html", nil
	case "csv":
		return "csv", nil
	case "xlsx":
		return "xlsx", nil
	case "pdf":
		return "pdf", nil
	default:
		return "", reportsInvalid("format", fmt.Sprintf("unsupported report format: %s", raw))
	}
}

func reportsUniqueNonBlank(values []string) []string {
	seen := make(map[string]struct{}, len(values))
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

func reportsParseIDs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var ids []string
	if err := json.Unmarshal([]byte(raw), &ids); err != nil || ids == nil {
		return []string{}
	}
	return ids
}

func reportsJSONString(values []string) string {
	if values == nil {
		values = []string{}
	}
	raw, _ := json.Marshal(values)
	return string(raw)
}

func reportsNowISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func reportsSafeID(value string) string {
	trimmed := strings.TrimSpace(value)
	var b strings.Builder
	lastDash := false
	for _, r := range trimmed {
		allowed := (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-'
		if allowed {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash {
			b.WriteByte('-')
			lastDash = true
		}
	}
	result := strings.Trim(b.String(), "-.")
	if len(result) > 120 {
		result = strings.Trim(result[:120], "-.")
	}
	if result == "" {
		return "report"
	}
	return result
}

func reportsRecordToDTO(record *repositories.ResearchReportRecord) ResearchReport {
	return ResearchReport{
		ID:             record.ID,
		TaskID:         record.TaskID,
		OpportunityIDs: reportsParseIDs(record.OpportunityIDsJSON),
		ProductIDs:     reportsParseIDs(record.ProductIDsJSON),
		Format:         record.Format,
		FilePath:       record.FilePath,
		GeneratedAt:    record.GeneratedAt,
		EvidenceIDs:    reportsParseIDs(record.EvidenceIDsJSON),
	}
}

func reportsFindRecord(repo *repositories.Reports, id string) (*repositories.ResearchReportRecord, error) {
	if strings.TrimSpace(id) == "" {
		return nil, reportsInvalid("reportId", "reportId is required")
	}
	record, err := repo.Get(context.Background(), id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.New(apperr.CodeInvalidInput, fmt.Sprintf("report not found: %s", id), apperr.WithContext(map[string]any{
				"reason":   "not_found",
				"reportId": id,
			}))
		}
		return nil, reportsInternal(err, "failed to load report")
	}
	return record, nil
}

// ListReports mirrors the frontend reports.list operation.
func (s *ReportsService) ListReports(input ReportsListInput) ([]ResearchReport, error) {
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	if limit < 0 {
		return nil, reportsInvalid("limit", "limit must be a positive integer")
	}
	if input.Offset < 0 {
		return nil, reportsInvalid("offset", "offset must be a non-negative integer")
	}
	format, err := reportsNormalizeListFormat(input.Format)
	if err != nil {
		return nil, err
	}
	repo, err := reportsRequireStore(s)
	if err != nil {
		return nil, err
	}

	ctx := context.Background()
	if strings.TrimSpace(input.OpportunityID) != "" {
		records, err := repo.List(ctx, repositories.ReportListFilter{
			TaskID:    strings.TrimSpace(input.TaskID),
			ProductID: strings.TrimSpace(input.ProductID),
			Format:    format,
		})
		if err != nil {
			return nil, reportsInternal(err, "failed to list reports")
		}
		matched := make([]repositories.ResearchReportRecord, 0, len(records))
		for _, record := range records {
			for _, id := range reportsParseIDs(record.OpportunityIDsJSON) {
				if id == input.OpportunityID {
					matched = append(matched, record)
					break
				}
			}
		}
		if input.Offset >= len(matched) {
			return []ResearchReport{}, nil
		}
		end := input.Offset + limit
		if end > len(matched) {
			end = len(matched)
		}
		out := make([]ResearchReport, 0, end-input.Offset)
		for i := input.Offset; i < end; i++ {
			out = append(out, reportsRecordToDTO(&matched[i]))
		}
		return out, nil
	}

	pageLimit := limit
	pageOffset := input.Offset
	records, err := repo.List(ctx, repositories.ReportListFilter{
		TaskID:    strings.TrimSpace(input.TaskID),
		ProductID: strings.TrimSpace(input.ProductID),
		Format:    format,
		Limit:     &pageLimit,
		Offset:    &pageOffset,
	})
	if err != nil {
		return nil, reportsInternal(err, "failed to list reports")
	}
	out := make([]ResearchReport, 0, len(records))
	for i := range records {
		out = append(out, reportsRecordToDTO(&records[i]))
	}
	return out, nil
}

// List is an alias for ListReports.
func (s *ReportsService) List(input ReportsListInput) ([]ResearchReport, error) {
	return s.ListReports(input)
}

func reportsFirstString(values []string) string {
	if len(values) > 0 {
		return values[0]
	}
	return ""
}

func reportsDerefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func reportsEvidenceTitle(evidence repositories.EvidenceRecord) string {
	if title := strings.TrimSpace(reportsDerefString(evidence.FieldPath)); title != "" {
		return title
	}
	if title := strings.TrimSpace(reportsDerefString(evidence.SourceID)); title != "" {
		return title
	}
	return evidence.ID
}

func reportsEvidenceSummary(evidence repositories.EvidenceRecord) string {
	if summary := strings.TrimSpace(reportsDerefString(evidence.Methodology)); summary != "" {
		return summary
	}
	if summary := strings.TrimSpace(reportsDerefString(evidence.NormalizedValue)); summary != "" {
		return summary
	}
	return strings.TrimSpace(reportsDerefString(evidence.RawValue))
}

func (s *ReportsService) reportsPersistedDocument(record *repositories.ResearchReportRecord) (reports.ReportDocument, error) {
	repo, err := reportsRequireStore(s)
	if err != nil {
		return reports.ReportDocument{}, err
	}
	if record.DocumentJSON != nil && strings.TrimSpace(*record.DocumentJSON) != "" {
		var doc reports.ReportDocument
		if err := json.Unmarshal([]byte(*record.DocumentJSON), &doc); err == nil && strings.TrimSpace(doc.Title) != "" {
			return doc, nil
		}
	}

	ctx := context.Background()
	oppIDs := reportsParseIDs(record.OpportunityIDsJSON)
	evIDs := reportsParseIDs(record.EvidenceIDsJSON)
	opportunities, err := repo.FindOpportunities(ctx, oppIDs)
	if err != nil {
		return reports.ReportDocument{}, reportsInternal(err, "failed to load report opportunities")
	}
	evidenceRows, err := repo.FindEvidence(ctx, evIDs)
	if err != nil {
		return reports.ReportDocument{}, reportsInternal(err, "failed to load report evidence")
	}

	names := make([]string, 0, len(opportunities))
	for _, opportunity := range opportunities {
		if name := strings.TrimSpace(opportunity.Name); name != "" {
			names = append(names, name)
		}
	}
	title := fmt.Sprintf("商品机会研究报告 %s", record.ID)
	if len(names) > 0 {
		title = "商品机会研究报告：" + strings.Join(names, "、")
	}
	opportunityLines := make([]string, 0, len(opportunities))
	for _, opportunity := range opportunities {
		score := ""
		if opportunity.Score != nil {
			score = fmt.Sprintf("，评分 %s", strconv.FormatFloat(*opportunity.Score, 'f', -1, 64))
		}
		description := ""
		if desc := strings.TrimSpace(reportsDerefString(opportunity.Description)); desc != "" {
			description = "：" + desc
		}
		opportunityLines = append(opportunityLines, strings.TrimSpace(opportunity.Name)+score+description)
	}
	risks := make([]string, 0, 3)
	if missing := len(evIDs) - len(evidenceRows); missing > 0 {
		risks = append(risks, fmt.Sprintf("数据缺口：%d 条报告证据在数据库中不存在。", missing))
	}
	if missing := len(oppIDs) - len(opportunities); missing > 0 {
		risks = append(risks, fmt.Sprintf("数据缺口：%d 个报告机会在数据库中不存在。", missing))
	}
	risks = append(risks, "数据缺口：目标消费者、市场表现、竞争格局、利润测算、采购与进入计划未随报告记录持久化。")

	sources := make([]reports.ReportSource, 0, len(evidenceRows))
	evidence := make([]reports.ReportEvidence, 0, len(evidenceRows))
	for _, row := range evidenceRows {
		titleText := reportsEvidenceTitle(row)
		source := reports.ReportSource{Title: titleText}
		if url := strings.TrimSpace(reportsDerefString(row.SourceURL)); url != "" {
			source.URL = url
		}
		if observed := strings.TrimSpace(reportsDerefString(row.ObservedAt)); observed != "" {
			source.Note = observed
		}
		sources = append(sources, source)
		entry := reports.ReportEvidence{
			ID:         row.ID,
			Title:      titleText,
			SourceType: row.SourceType,
			SourceURL:  reportsDerefString(row.SourceURL),
			ObservedAt: reportsDerefString(row.ObservedAt),
			Confidence: row.Confidence,
			Summary:    reportsEvidenceSummary(row),
		}
		evidence = append(evidence, entry)
	}

	opportunityModels := make([]reports.ReportOpportunity, 0, len(opportunities))
	for _, opportunity := range opportunities {
		var markets []string
		_ = json.Unmarshal([]byte(opportunity.TargetMarketsJSON), &markets)
		opportunityModels = append(opportunityModels, reports.ReportOpportunity{
			ID:          opportunity.ID,
			Name:        opportunity.Name,
			Market:      reportsFirstString(markets),
			Score:       opportunity.Score,
			Confidence:  opportunity.Confidence,
			Description: reportsDerefString(opportunity.Description),
		})
	}

	doc := reports.ReportDocument{
		Title:            title,
		GeneratedAt:      record.GeneratedAt,
		ExecutiveSummary: fmt.Sprintf("本报告从本地数据库重建：%d 个机会，%d 条证据。", len(opportunities), len(evidenceRows)),
		Sources:          sources,
		Risks:            risks,
		Evidence:         evidence,
		Opportunities:    opportunityModels,
	}
	if len(opportunityLines) > 0 {
		doc.Opportunity = strings.Join(opportunityLines, "\n")
	}
	return doc, nil
}

func reportsResolveEvidenceIDs(baseIDs []string, doc reports.ReportDocument) []string {
	appendixIDs := make([]string, 0, len(doc.Evidence))
	for _, entry := range doc.Evidence {
		appendixIDs = append(appendixIDs, entry.ID)
	}
	requested := reportsUniqueNonBlank(append(append([]string{}, baseIDs...), appendixIDs...))
	if doc.Evidence == nil {
		return requested
	}
	allowed := make(map[string]struct{}, len(appendixIDs))
	for _, id := range appendixIDs {
		allowed[id] = struct{}{}
	}
	out := make([]string, 0, len(requested))
	for _, id := range requested {
		if _, ok := allowed[id]; ok {
			out = append(out, id)
		}
	}
	return out
}

func reportsPathInside(root, candidate string) bool {
	rel, err := filepath.Rel(root, candidate)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func reportsRealPathAllowMissing(target string) string {
	cleaned := filepath.Clean(target)
	missing := make([]string, 0)
	current := cleaned
	for {
		if real, err := filepath.EvalSymlinks(current); err == nil {
			parts := make([]string, 0, len(missing)+1)
			parts = append(parts, real)
			for i := len(missing) - 1; i >= 0; i-- {
				parts = append(parts, missing[i])
			}
			return filepath.Clean(filepath.Join(parts...))
		}
		parent := filepath.Dir(current)
		if parent == current {
			return cleaned
		}
		missing = append(missing, filepath.Base(current))
		current = parent
	}
}

type reportsFileError struct {
	reason  string
	message string
}

func (e *reportsFileError) Error() string { return e.message }

func reportsResolveSafeReportFile(root, filePath string) (string, error) {
	if strings.TrimSpace(filePath) == "" {
		return "", &reportsFileError{reason: "not_found", message: "report file is unavailable"}
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", &reportsFileError{reason: "unsafe_path", message: "reports directory is unavailable"}
	}
	candidateAbs, err := filepath.Abs(filePath)
	if err != nil {
		return "", &reportsFileError{reason: "unsafe_path", message: "report file is outside the reports directory"}
	}
	if !reportsPathInside(rootAbs, candidateAbs) {
		return "", &reportsFileError{reason: "unsafe_path", message: "report file is outside the reports directory"}
	}
	realRoot := reportsRealPathAllowMissing(rootAbs)
	info, statErr := os.Lstat(candidateAbs)
	if statErr != nil {
		if !os.IsNotExist(statErr) {
			return "", &reportsFileError{reason: "not_found", message: "report file is unavailable"}
		}
		realCandidate := reportsRealPathAllowMissing(candidateAbs)
		if !reportsPathInside(realRoot, realCandidate) {
			return "", &reportsFileError{reason: "unsafe_path", message: "report file resolves outside the reports directory"}
		}
		return candidateAbs, nil
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", &reportsFileError{reason: "unsafe_path", message: "report file is a symlink"}
	}
	realCandidate, err := filepath.EvalSymlinks(candidateAbs)
	if err != nil {
		return "", &reportsFileError{reason: "not_found", message: "report file is unavailable"}
	}
	if !reportsPathInside(realRoot, realCandidate) {
		return "", &reportsFileError{reason: "unsafe_path", message: "report file resolves outside the reports directory"}
	}
	return candidateAbs, nil
}

func reportsAsFileAppError(err error) error {
	var fileErr *reportsFileError
	if errors.As(err, &fileErr) {
		return apperr.New(apperr.CodeInvalidInput, fileErr.message, apperr.WithContext(map[string]any{"reason": fileErr.reason}))
	}
	return reportsInternal(err, "")
}

func (s *ReportsService) reportsWriteFile(format reportsFormat, payload []byte, reportID string, generatedAt time.Time) (string, error) {
	root := strings.TrimSpace(s.reportsDir)
	if root == "" {
		return "", reportsInternal(fmt.Errorf("reports directory is empty"), "reports directory is not configured")
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", reportsInternal(err, "failed to resolve reports directory")
	}
	if err := os.MkdirAll(rootAbs, 0o700); err != nil {
		return "", apperr.New(apperr.CodeInternal, "failed to prepare the reports directory", apperr.WithContext(map[string]any{"reason": "write_failed"}))
	}
	realRoot, err := filepath.EvalSymlinks(rootAbs)
	if err != nil {
		return "", apperr.New(apperr.CodeInternal, "failed to prepare the reports directory", apperr.WithContext(map[string]any{"reason": "write_failed"}))
	}
	timestamp := generatedAt.UTC().Format("2006-01-02T15-04-05-000Z")
	fileName := timestamp + "-" + reportsSafeID(reportID) + "." + format.ext
	filePath := filepath.Join(rootAbs, fileName)
	if filepath.Base(filePath) != fileName || !reportsPathInside(rootAbs, filePath) {
		return "", apperr.New(apperr.CodeInternal, fmt.Sprintf("refusing to write outside reports: %s", fileName), apperr.WithContext(map[string]any{"reason": "unsafe_path"}))
	}
	realDir, err := filepath.EvalSymlinks(filepath.Dir(filePath))
	if err != nil || !reportsPathInside(realRoot, realDir) {
		return "", apperr.New(apperr.CodeInternal, fmt.Sprintf("refusing to write outside reports: %s", fileName), apperr.WithContext(map[string]any{"reason": "unsafe_path"}))
	}
	if info, err := os.Lstat(filePath); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", apperr.New(apperr.CodeInternal, fmt.Sprintf("refusing to write through symlink: %s", fileName), apperr.WithContext(map[string]any{"reason": "unsafe_path"}))
	}
	if err := files.WriteAtomic(filePath, payload, 0o600); err != nil {
		return "", apperr.New(apperr.CodeInternal, fmt.Sprintf("failed to write report %s", fileName), apperr.WithContext(map[string]any{"reason": "write_failed", "cause": err.Error()}))
	}
	return filePath, nil
}

func (s *ReportsService) reportsExportDocument(
	format reportsFormat,
	doc reports.ReportDocument,
	taskID string,
	opportunityIDs, productIDs, evidenceIDs []string,
	persist bool,
) (ResearchReport, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return ResearchReport{}, reportsInvalid("taskId", "report taskId must be a non-empty string")
	}
	if strings.TrimSpace(doc.Title) == "" {
		return ResearchReport{}, reportsInvalid("title", "report title must be a non-empty string")
	}
	payload, err := reports.Generate(format.canonical, doc)
	if err != nil {
		return ResearchReport{}, reportsInvalid("format", err.Error())
	}
	reportID := reportsSafeID(s.createID())
	now := s.now()
	generatedAt := reportsNowISO(now)
	filePath, err := s.reportsWriteFile(format, payload, reportID, now)
	if err != nil {
		return ResearchReport{}, err
	}
	report := ResearchReport{
		ID:             reportID,
		TaskID:         taskID,
		OpportunityIDs: reportsUniqueNonBlank(opportunityIDs),
		ProductIDs:     reportsUniqueNonBlank(productIDs),
		Format:         format.canonical,
		FilePath:       filePath,
		GeneratedAt:    generatedAt,
		EvidenceIDs:    reportsUniqueNonBlank(evidenceIDs),
	}
	if persist {
		repo, err := reportsRequireStore(s)
		if err != nil {
			_ = os.Remove(filePath)
			return ResearchReport{}, err
		}
		docBytes, err := json.Marshal(doc)
		if err != nil {
			_ = os.Remove(filePath)
			return ResearchReport{}, reportsInternal(err, "failed to encode report document")
		}
		docJSON := string(docBytes)
		record := repositories.ResearchReportRecord{
			ID:                 report.ID,
			TaskID:             report.TaskID,
			OpportunityIDsJSON: reportsJSONString(report.OpportunityIDs),
			ProductIDsJSON:     reportsJSONString(report.ProductIDs),
			Format:             report.Format,
			FilePath:           report.FilePath,
			GeneratedAt:        report.GeneratedAt,
			EvidenceIDsJSON:    reportsJSONString(report.EvidenceIDs),
			DocumentJSON:       &docJSON,
			CreatedAt:          report.GeneratedAt,
		}
		if err := repo.Save(context.Background(), record); err != nil {
			_ = os.Remove(filePath)
			return ResearchReport{}, reportsInternal(err, "failed to persist report")
		}
	}
	return report, nil
}

// ExportReport mirrors the frontend reports.export operation. It writes a new
// file in the requested format and returns the new report record.
func (s *ReportsService) ExportReport(input ReportsExportInput) (ResearchReport, error) {
	if strings.TrimSpace(input.ReportID) == "" {
		return ResearchReport{}, reportsInvalid("reportId", "reportId is required")
	}
	format, err := reportsNormalizeFormat(input.Format)
	if err != nil {
		return ResearchReport{}, err
	}
	repo, err := reportsRequireStore(s)
	if err != nil {
		return ResearchReport{}, err
	}
	record, err := reportsFindRecord(repo, input.ReportID)
	if err != nil {
		return ResearchReport{}, err
	}
	doc, err := s.reportsPersistedDocument(record)
	if err != nil {
		return ResearchReport{}, err
	}
	productIDs := reportsParseIDs(record.ProductIDsJSON)
	if input.ProductIDs != nil {
		productIDs = input.ProductIDs
	}
	opportunityIDs := reportsParseIDs(record.OpportunityIDsJSON)
	evidenceIDs := reportsResolveEvidenceIDs(reportsParseIDs(record.EvidenceIDsJSON), doc)
	return s.reportsExportDocument(format, doc, record.TaskID, opportunityIDs, productIDs, evidenceIDs, false)
}

// Export is an alias for ExportReport.
func (s *ReportsService) Export(input ReportsExportInput) (ResearchReport, error) {
	return s.ExportReport(input)
}

func reportsBuiltInMarket(marketID string) (string, string) {
	switch strings.ToUpper(strings.TrimSpace(marketID)) {
	case "US":
		return "United States", "USD"
	case "GB", "UK":
		return "United Kingdom", "GBP"
	case "DE":
		return "Germany", "EUR"
	case "FR":
		return "France", "EUR"
	case "CA":
		return "Canada", "CAD"
	case "AU":
		return "Australia", "AUD"
	case "SG":
		return "Singapore", "SGD"
	default:
		return strings.TrimSpace(marketID), ""
	}
}

func (s *ReportsService) reportsMarketInfo(ctx context.Context, marketID string) (string, string) {
	name, currency := reportsBuiltInMarket(marketID)
	if s.reports == nil {
		return name, currency
	}
	market, err := s.reports.FindMarket(ctx, marketID)
	if err == nil && market != nil {
		return market.Name, market.Currency
	}
	return name, currency
}

func reportsFloatPtr(value float64) *float64 { return &value }

// reportsProductDocument assembles the report document from data already
// persisted in SQLite: the product, linked opportunities, opportunity evidence,
// supplier quotes and saved profit scenarios. Analysis sections that require
// the not-yet-ported intelligence services stay empty so the report engine
// renders the explicit missing marker instead of fabricated prose.
func (s *ReportsService) reportsProductDocument(
	ctx context.Context,
	product *repositories.Product,
	marketID string,
) (reports.ReportDocument, []string, []string, error) {
	repo, err := reportsRequireStore(s)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, err
	}
	if s.profits == nil {
		return reports.ReportDocument{}, nil, nil, apperr.New(apperr.CodeInternal, "profit scenarios database is not configured")
	}
	now := s.now()
	marketName, marketCurrency := s.reportsMarketInfo(ctx, marketID)

	opportunityIDs, err := repo.ListProductOpportunityIDs(ctx, product.ID)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load product opportunities")
	}
	opportunities, err := repo.FindOpportunities(ctx, opportunityIDs)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load product opportunities")
	}
	opportunityEvidenceIDs, err := repo.ListOpportunityEvidenceIDs(ctx, opportunityIDs)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load opportunity evidence")
	}
	quotes, err := repo.ListProductQuotes(ctx, product.ID)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load product quotes")
	}
	productID := product.ID
	profitRows, err := s.profits.List(ctx, 100, 0, &productID)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load product profit scenarios")
	}

	requestedEvidenceIDs := make([]string, 0, len(opportunityEvidenceIDs)+len(quotes))
	requestedEvidenceIDs = append(requestedEvidenceIDs, opportunityEvidenceIDs...)
	for _, quote := range quotes {
		if quote.EvidenceID != nil {
			requestedEvidenceIDs = append(requestedEvidenceIDs, *quote.EvidenceID)
		}
	}
	requestedEvidenceIDs = reportsUniqueNonBlank(requestedEvidenceIDs)
	evidenceRows, err := repo.FindEvidence(ctx, requestedEvidenceIDs)
	if err != nil {
		return reports.ReportDocument{}, nil, nil, reportsInternal(err, "failed to load product evidence")
	}

	profitLines := make([]string, 0, len(profitRows))
	profitModels := make([]reports.ReportProfitScenario, 0, len(profitRows))
	for _, row := range profitRows {
		var scenarioInput profit.ProfitCalculationInput
		if err := json.Unmarshal([]byte(row.InputJSON), &scenarioInput); err != nil {
			return reports.ReportDocument{}, nil, nil, reportsInternal(err, fmt.Sprintf("decode scenario %q input", row.ID))
		}
		var scenarioResult ProfitCalculationResult
		if err := json.Unmarshal([]byte(row.ResultJSON), &scenarioResult); err != nil {
			return reports.ReportDocument{}, nil, nil, reportsInternal(err, fmt.Sprintf("decode scenario %q result", row.ID))
		}
		profitLines = append(profitLines, fmt.Sprintf(
			"- %s: netProfit %s, netMargin %s, breakEvenPrice %s",
			row.Name, scenarioResult.NetProfit.String(), scenarioResult.NetMargin.String(), scenarioResult.BreakEvenPrice.String(),
		))
		profitModels = append(profitModels, reports.ReportProfitScenario{
			ID:           row.ID,
			Name:         row.Name,
			Currency:     scenarioInput.Costs.Currency,
			SellingPrice: reportsFloatPtr(scenarioInput.SellingPrice.InexactFloat64()),
			Quantity:     reportsFloatPtr(float64(scenarioInput.Quantity)),
			NetProfit:    reportsFloatPtr(scenarioResult.NetProfit.InexactFloat64()),
			NetMargin:    reportsFloatPtr(scenarioResult.NetMargin.InexactFloat64()),
		})
	}
	if len(profitLines) == 0 && marketCurrency == "" {
		if len(quotes) > 0 {
			marketCurrency = quotes[0].Currency
		}
	}

	quoteLines := make([]string, 0, len(quotes))
	for _, quote := range quotes {
		name := strings.TrimSpace(quote.SupplierName)
		if name == "" {
			name = quote.SupplierID
		}
		quoteLines = append(quoteLines, fmt.Sprintf(
			"- %s: %s %s, MOQ %d",
			name, strconv.FormatFloat(quote.UnitPrice, 'f', -1, 64), quote.Currency, quote.MinimumOrderQuantity,
		))
	}

	opportunityModels := make([]reports.ReportOpportunity, 0, len(opportunities))
	for _, opportunity := range opportunities {
		var markets []string
		_ = json.Unmarshal([]byte(opportunity.TargetMarketsJSON), &markets)
		opportunityModels = append(opportunityModels, reports.ReportOpportunity{
			ID:          opportunity.ID,
			Name:        opportunity.Name,
			Market:      reportsFirstString(markets),
			Score:       opportunity.Score,
			Confidence:  opportunity.Confidence,
			Description: reportsDerefString(opportunity.Description),
		})
	}
	opportunityPayload := map[string]any{
		"product": map[string]any{
			"name":        product.CanonicalName,
			"description": reportsDerefString(product.Description),
		},
		"opportunities": opportunityModels,
	}
	opportunityJSON, _ := json.MarshalIndent(opportunityPayload, "", "  ")

	risks := make([]string, 0, 4)
	if len(profitRows) == 0 {
		risks = append(risks, "数据缺口：利润测算缺失，尚无已保存的利润情景。")
	}
	if len(quotes) == 0 {
		risks = append(risks, "数据缺口：尚无带证据的供应商报价或采购建议。")
	}
	risks = append(risks, "数据缺口：目标消费者、市场表现、竞争格局与进入策略分析尚未接入 Go 报告服务。")

	sources := make([]reports.ReportSource, 0, len(evidenceRows))
	evidenceModels := make([]reports.ReportEvidence, 0, len(evidenceRows))
	for _, row := range evidenceRows {
		title := reportsEvidenceTitle(row)
		source := reports.ReportSource{Title: title}
		if url := strings.TrimSpace(reportsDerefString(row.SourceURL)); url != "" {
			source.URL = url
		}
		if observed := strings.TrimSpace(reportsDerefString(row.ObservedAt)); observed != "" {
			source.Note = observed
		}
		sources = append(sources, source)
		evidenceModels = append(evidenceModels, reports.ReportEvidence{
			ID:         row.ID,
			Title:      title,
			SourceType: row.SourceType,
			SourceURL:  reportsDerefString(row.SourceURL),
			ObservedAt: reportsDerefString(row.ObservedAt),
			Confidence: row.Confidence,
			Summary:    reportsEvidenceSummary(row),
		})
	}

	title := fmt.Sprintf("%s 六问研究报告", product.CanonicalName)
	doc := reports.ReportDocument{
		Title:       title,
		GeneratedAt: reportsNowISO(now),
		ExecutiveSummary: strings.Join([]string{
			fmt.Sprintf("产品：%s", product.CanonicalName),
			fmt.Sprintf("市场：%s (%s)；币种：%s", marketName, marketID, marketCurrency),
			fmt.Sprintf("证据：%d 条", len(evidenceRows)),
		}, "\n"),
		Opportunity:     string(opportunityJSON),
		SectionEvidence: map[string][]string{},
		Sources:         sources,
		Risks:           risks,
		Evidence:        evidenceModels,
		Opportunities:   opportunityModels,
		ProfitScenarios: profitModels,
	}
	if len(opportunityEvidenceIDs) > 0 {
		doc.SectionEvidence[reports.SectionOpportunity] = reportsUniqueNonBlank(opportunityEvidenceIDs)
	}
	quoteEvidenceIDs := make([]string, 0, len(quotes))
	for _, quote := range quotes {
		if quote.EvidenceID != nil && strings.TrimSpace(*quote.EvidenceID) != "" {
			quoteEvidenceIDs = append(quoteEvidenceIDs, *quote.EvidenceID)
		}
	}
	if len(quoteEvidenceIDs) > 0 {
		doc.SectionEvidence[reports.SectionSourcing] = reportsUniqueNonBlank(quoteEvidenceIDs)
	}
	if len(profitLines) > 0 {
		doc.Profit = strings.Join(profitLines, "\n")
	}
	if len(quoteLines) > 0 {
		doc.Sourcing = strings.Join(quoteLines, "\n")
	}
	if len(doc.SectionEvidence) == 0 {
		doc.SectionEvidence = nil
	}
	return doc, reportsUniqueNonBlank(opportunityIDs), requestedEvidenceIDs, nil
}

// GenerateForProduct mirrors the frontend reports.generateForProduct operation.
func (s *ReportsService) GenerateForProduct(input ReportsGenerateForProductInput) (ResearchReport, error) {
	if strings.TrimSpace(input.ProductID) == "" {
		return ResearchReport{}, reportsInvalid("productId", "productId is required")
	}
	if strings.TrimSpace(input.MarketID) == "" {
		return ResearchReport{}, reportsInvalid("marketId", "marketId is required")
	}
	format, err := reportsNormalizeFormat(input.Format)
	if err != nil {
		return ResearchReport{}, err
	}
	if _, err := reportsRequireStore(s); err != nil {
		return ResearchReport{}, err
	}
	if s.products == nil || s.profits == nil {
		return ResearchReport{}, apperr.New(apperr.CodeInternal, "reports dependencies are not configured")
	}
	ctx := context.Background()
	product, err := s.products.Get(ctx, input.ProductID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ResearchReport{}, apperr.New(apperr.CodeInvalidInput,
				fmt.Sprintf("PRODUCT_NOT_FOUND: product %s does not exist", input.ProductID),
				apperr.WithContext(map[string]any{"reason": "not_found", "productId": input.ProductID}),
			)
		}
		return ResearchReport{}, reportsInternal(err, "failed to load product")
	}
	doc, opportunityIDs, evidenceIDs, err := s.reportsProductDocument(ctx, product, input.MarketID)
	if err != nil {
		return ResearchReport{}, err
	}
	taskID := "product:" + input.ProductID
	return s.reportsExportDocument(
		format,
		doc,
		taskID,
		opportunityIDs,
		[]string{input.ProductID},
		evidenceIDs,
		true,
	)
}

// GenerateProductReport is an alias for GenerateForProduct.
func (s *ReportsService) GenerateProductReport(input ReportsGenerateForProductInput) (ResearchReport, error) {
	return s.GenerateForProduct(input)
}

func defaultReportsOpenPath(filePath string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", filePath).Run()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", filePath).Run()
	default:
		return exec.Command("xdg-open", filePath).Run()
	}
}

// OpenReport mirrors the frontend reports.open operation. The path is checked
// to stay inside the reports directory before being handed to the opener.
func (s *ReportsService) OpenReport(input ReportsReportIDInput) (ReportsOpenOutput, error) {
	repo, err := reportsRequireStore(s)
	if err != nil {
		return ReportsOpenOutput{}, err
	}
	record, err := reportsFindRecord(repo, input.ReportID)
	if err != nil {
		return ReportsOpenOutput{}, err
	}
	safePath, err := reportsResolveSafeReportFile(s.reportsDir, record.FilePath)
	if err != nil {
		return ReportsOpenOutput{}, reportsAsFileAppError(err)
	}
	opener := s.openPath
	if opener == nil {
		opener = defaultReportsOpenPath
	}
	if err := opener(safePath); err != nil {
		return ReportsOpenOutput{Opened: false}, nil
	}
	return ReportsOpenOutput{Opened: true}, nil
}

// Open is an alias for OpenReport.
func (s *ReportsService) Open(input ReportsReportIDInput) (ReportsOpenOutput, error) {
	return s.OpenReport(input)
}

// DeleteReport mirrors the frontend reports.delete operation.
func (s *ReportsService) DeleteReport(input ReportsReportIDInput) (ReportsDeleteOutput, error) {
	if strings.TrimSpace(input.ReportID) == "" {
		return ReportsDeleteOutput{}, reportsInvalid("reportId", "reportId is required")
	}
	repo, err := reportsRequireStore(s)
	if err != nil {
		return ReportsDeleteOutput{}, err
	}
	ctx := context.Background()
	record, err := repo.Get(ctx, input.ReportID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ReportsDeleteOutput{Deleted: false}, nil
		}
		return ReportsDeleteOutput{}, reportsInternal(err, "failed to load report")
	}
	if safePath, fileErr := reportsResolveSafeReportFile(s.reportsDir, record.FilePath); fileErr == nil {
		if removeErr := os.Remove(safePath); removeErr != nil && !os.IsNotExist(removeErr) {
			return ReportsDeleteOutput{}, apperr.New(apperr.CodeInternal, "Report file could not be removed", apperr.WithContext(map[string]any{
				"reason":   "unlink_failed",
				"reportId": input.ReportID,
			}))
		}
	}
	deleted, err := repo.Delete(ctx, input.ReportID)
	if err != nil {
		return ReportsDeleteOutput{}, reportsInternal(err, "failed to delete report")
	}
	return ReportsDeleteOutput{Deleted: deleted}, nil
}

// Delete is an alias for DeleteReport.
func (s *ReportsService) Delete(input ReportsReportIDInput) (ReportsDeleteOutput, error) {
	return s.DeleteReport(input)
}
