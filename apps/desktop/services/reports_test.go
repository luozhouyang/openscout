package services

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

type reportsTestEnv struct {
	db        *sql.DB
	dir       string
	svc       *ReportsService
	now       time.Time
	nextID    int
	opened    []string
	openError error
}

func reportsTestOpenDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "openscout.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func newReportsTestEnv(t *testing.T) *reportsTestEnv {
	t.Helper()
	env := &reportsTestEnv{
		db:  reportsTestOpenDB(t),
		dir: filepath.Join(t.TempDir(), "reports"),
		now: time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC),
	}
	env.svc = NewReportsServiceWithOptions(ReportsServiceOptions{
		DB:         env.db,
		ReportsDir: env.dir,
		Now:        func() time.Time { return env.now },
		CreateID: func() string {
			env.nextID++
			return "r-" + reportsTestItoa(env.nextID)
		},
		OpenPath: func(filePath string) error {
			env.opened = append(env.opened, filePath)
			return env.openError
		},
	})
	return env
}

func reportsTestItoa(n int) string {
	if n == 0 {
		return "0"
	}
	digits := ""
	for n > 0 {
		digits = string(rune('0'+n%10)) + digits
		n /= 10
	}
	return digits
}

func reportsTestRequireAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("code = %s, want %s (%v)", appErr.Code, code, err)
	}
	return appErr
}

func reportsTestExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func reportsTestSeedProduct(t *testing.T, db *sql.DB) {
	t.Helper()
	desc := "Washable tote"
	if err := repositories.NewProducts(db).Create(context.Background(), repositories.Product{
		ID:             "p1",
		CanonicalName:  "Linen tote",
		Description:    &desc,
		ProductType:    "unknown",
		AttributesJSON: "{}",
		Status:         "confirmed",
		Decision:       "watch",
		CreatedAt:      "2026-12-01T00:00:00.000Z",
		UpdatedAt:      "2026-12-01T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	reportsTestExec(t, db,
		"INSERT INTO markets (id, country_code, name, currency, created_at) VALUES (?, ?, ?, ?, ?)",
		"US", "US", "United States", "USD", "2026-01-01T00:00:00.000Z",
	)
	reportsTestExec(t, db,
		"INSERT INTO opportunities (id, name, description, target_markets_json, platforms_json, status, score, confidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		"opp-1", "Travel organizer", "Compression cube", "[\"US\"]", "[\"etsy\"]", "open", 82.5, 0.75, "2026-12-01T00:00:00.000Z",
	)
	reportsTestExec(t, db,
		"INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at) VALUES (?, ?, ?, ?)",
		"p1", "opp-1", "manual", "2026-12-01T00:00:00.000Z",
	)
	reportsTestExec(t, db,
		"INSERT INTO evidence (id, source_type, source_id, source_url, observed_at, collected_at, field_path, raw_value, normalized_value, methodology, confidence, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		"ev-1", "marketplace", "src-1", "https://example.com/obs", "2026-12-01T00:00:00.000Z",
		"2026-12-01T00:00:00.000Z", "price.median", "18", "19.5", "median listing price", 0.8, "{}",
	)
	reportsTestExec(t, db,
		"INSERT INTO opportunity_evidence (opportunity_id, evidence_id, dimension, weight) VALUES (?, ?, ?, ?)",
		"opp-1", "ev-1", "market", 1.0,
	)
	reportsTestExec(t, db,
		"INSERT INTO suppliers (id, name, verification_status, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)",
		"sup-1", "Acme Supply", "unverified", "{}", "2026-12-01T00:00:00.000Z",
	)
	reportsTestExec(t, db,
		"INSERT INTO supplier_quotes (id, supplier_id, product_id, unit_price, currency, minimum_order_quantity, evidence_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		"q-1", "sup-1", "p1", 4.2, "USD", 100, "ev-1", "2026-12-01T00:00:00.000Z",
	)
}

func reportsTestSaveBaseScenario(t *testing.T, db *sql.DB) {
	t.Helper()
	profitSvc := NewProfitServiceWithOptions(ProfitServiceOptions{
		DB:       db,
		CreateID: func() string { return "sc-base" },
		Now:      func() time.Time { return time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC) },
	})
	if _, err := profitSvc.SaveScenario(ProfitSaveScenarioInput{
		ProductID: "p1",
		Name:      "Base case",
		Input:     profitTestInput(),
	}); err != nil {
		t.Fatal(err)
	}
}

func TestReportsServiceGenerateForProductAllFormats(t *testing.T) {
	env := newReportsTestEnv(t)
	reportsTestSeedProduct(t, env.db)
	reportsTestSaveBaseScenario(t, env.db)

	formats := []struct {
		input     string
		canonical string
		ext       string
		contains  string
	}{
		{input: "markdown", canonical: "markdown", ext: ".md", contains: "Linen tote"},
		{input: "md", canonical: "markdown", ext: ".md", contains: "Linen tote"},
		{input: "html", canonical: "html", ext: ".html", contains: "<html"},
		{input: "csv", canonical: "csv", ext: ".csv", contains: "executiveSummary"},
		{input: "xlsx", canonical: "xlsx", ext: ".xlsx", contains: ""},
	}

	repo := repositories.NewReports(env.db)
	for _, tc := range formats {
		t.Run(tc.input, func(t *testing.T) {
			report, err := env.svc.GenerateForProduct(ReportsGenerateForProductInput{
				ProductID: "p1",
				MarketID:  "US",
				Format:    tc.input,
			})
			if err != nil {
				t.Fatal(err)
			}
			if report.TaskID != "product:p1" {
				t.Fatalf("taskId = %q", report.TaskID)
			}
			if report.Format != tc.canonical {
				t.Fatalf("format = %q, want %q", report.Format, tc.canonical)
			}
			if len(report.ProductIDs) != 1 || report.ProductIDs[0] != "p1" {
				t.Fatalf("productIds = %#v", report.ProductIDs)
			}
			if len(report.OpportunityIDs) != 1 || report.OpportunityIDs[0] != "opp-1" {
				t.Fatalf("opportunityIds = %#v", report.OpportunityIDs)
			}
			if len(report.EvidenceIDs) != 1 || report.EvidenceIDs[0] != "ev-1" {
				t.Fatalf("evidenceIds = %#v", report.EvidenceIDs)
			}
			if !strings.HasSuffix(report.FilePath, tc.ext) {
				t.Fatalf("filePath = %q, want suffix %s", report.FilePath, tc.ext)
			}
			info, err := os.Stat(report.FilePath)
			if err != nil {
				t.Fatalf("stat report file: %v", err)
			}
			if info.Size() == 0 {
				t.Fatal("report file is empty")
			}
			if info.Mode().Perm() != 0o600 {
				t.Fatalf("report file perm = %o, want 600", info.Mode().Perm())
			}
			data, err := os.ReadFile(report.FilePath)
			if err != nil {
				t.Fatal(err)
			}
			if tc.contains != "" && !strings.Contains(string(data), tc.contains) {
				t.Fatalf("%s report missing %q: %s", tc.canonical, tc.contains, string(data))
			}
			if tc.canonical == "xlsx" {
				reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
				if err != nil {
					t.Fatalf("xlsx is not a zip container: %v", err)
				}
				found := false
				for _, file := range reader.File {
					if file.Name == "xl/workbook.xml" {
						found = true
					}
				}
				if !found {
					t.Fatal("xlsx missing xl/workbook.xml")
				}
			}
			if tc.canonical == "markdown" && !strings.Contains(string(data), "无可用数据") {
				t.Fatalf("markdown report should keep missing sections explicit: %s", string(data))
			}

			row, err := repo.Get(context.Background(), report.ID)
			if err != nil {
				t.Fatalf("report row: %v", err)
			}
			if row.TaskID != "product:p1" || row.Format != tc.canonical || row.FilePath != report.FilePath {
				t.Fatalf("row = %+v", row)
			}
			if row.DocumentJSON == nil || !strings.Contains(*row.DocumentJSON, "Linen tote") {
				t.Fatalf("document_json = %v", row.DocumentJSON)
			}
			if row.OpportunityIDsJSON != "[\"opp-1\"]" || row.ProductIDsJSON != "[\"p1\"]" {
				t.Fatalf("id columns: opp=%s product=%s", row.OpportunityIDsJSON, row.ProductIDsJSON)
			}
		})
	}

	listed, err := env.svc.ListReports(ReportsListInput{ProductID: "p1", OpportunityID: "opp-1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != len(formats) {
		t.Fatalf("listed = %d, want %d", len(listed), len(formats))
	}
}

func TestReportsServiceGenerateForProductValidation(t *testing.T) {
	env := newReportsTestEnv(t)
	_, err := env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "", MarketID: "US", Format: "markdown"})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	_, err = env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "", Format: "markdown"})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)

	_, err = env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "missing", MarketID: "US", Format: "markdown"})
	appErr := reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "not_found" || !strings.Contains(appErr.Message, "PRODUCT_NOT_FOUND") {
		t.Fatalf("error = %#v", appErr)
	}

	reportsTestSeedProduct(t, env.db)
	_, err = env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "pdf"})
	appErr = reportsTestRequireAppErr(t, err, "NOT_IMPLEMENTED")
	if appErr.Context["reason"] != "pdf_unavailable" {
		t.Fatalf("context = %#v", appErr.Context)
	}
	_, err = env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "bogus"})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestReportsServiceExportReportFormats(t *testing.T) {
	env := newReportsTestEnv(t)
	reportsTestSeedProduct(t, env.db)
	reportsTestSaveBaseScenario(t, env.db)

	base, err := env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "markdown"})
	if err != nil {
		t.Fatal(err)
	}
	repo := repositories.NewReports(env.db)

	formats := []struct {
		input     string
		canonical string
		ext       string
	}{
		{input: "md", canonical: "markdown", ext: ".md"},
		{input: "html", canonical: "html", ext: ".html"},
		{input: "csv", canonical: "csv", ext: ".csv"},
		{input: "xlsx", canonical: "xlsx", ext: ".xlsx"},
	}
	for _, tc := range formats {
		exported, err := env.svc.ExportReport(ReportsExportInput{
			ReportID: base.ID,
			Format:   tc.input,
		})
		if err != nil {
			t.Fatalf("export %s: %v", tc.input, err)
		}
		if exported.ID == base.ID {
			t.Fatalf("export %s reused report id", tc.input)
		}
		if exported.Format != tc.canonical || !strings.HasSuffix(exported.FilePath, tc.ext) {
			t.Fatalf("export %s = %+v", tc.input, exported)
		}
		if exported.TaskID != base.TaskID || exported.ProductIDs[0] != "p1" || exported.EvidenceIDs[0] != "ev-1" {
			t.Fatalf("export %s dto = %+v", tc.input, exported)
		}
		if _, err := os.Stat(exported.FilePath); err != nil {
			t.Fatalf("export %s file: %v", tc.input, err)
		}
		if _, err := repo.Get(context.Background(), exported.ID); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("export %s should not persist a new row, got err=%v", tc.input, err)
		}
	}

	overridden, err := env.svc.ExportReport(ReportsExportInput{
		ReportID:   base.ID,
		Format:     "markdown",
		ProductIDs: []string{"p2", "p3"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(overridden.ProductIDs) != 2 || overridden.ProductIDs[0] != "p2" {
		t.Fatalf("productIds override = %#v", overridden.ProductIDs)
	}

	_, err = env.svc.ExportReport(ReportsExportInput{ReportID: "missing", Format: "markdown"})
	appErr := reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "not_found" {
		t.Fatalf("context = %#v", appErr.Context)
	}
	_, err = env.svc.ExportReport(ReportsExportInput{ReportID: base.ID, Format: "pdf"})
	reportsTestRequireAppErr(t, err, "NOT_IMPLEMENTED")
	_, err = env.svc.ExportReport(ReportsExportInput{ReportID: base.ID, Format: "txt"})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestReportsServiceExportRebuildsLegacyDocument(t *testing.T) {
	env := newReportsTestEnv(t)
	reportsTestSeedProduct(t, env.db)
	repo := repositories.NewReports(env.db)
	if err := repo.Save(context.Background(), repositories.ResearchReportRecord{
		ID:                 "legacy-1",
		TaskID:             "task-1",
		OpportunityIDsJSON: "[\"opp-1\",\"opp-missing\"]",
		ProductIDsJSON:     "[\"p1\"]",
		Format:             "markdown",
		FilePath:           filepath.Join(env.dir, "legacy.md"),
		GeneratedAt:        "2026-12-15T00:00:00.000Z",
		EvidenceIDsJSON:    "[\"ev-1\",\"ev-missing\"]",
		CreatedAt:          "2026-12-15T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	exported, err := env.svc.ExportReport(ReportsExportInput{ReportID: "legacy-1", Format: "markdown"})
	if err != nil {
		t.Fatal(err)
	}
	if len(exported.EvidenceIDs) != 1 || exported.EvidenceIDs[0] != "ev-1" {
		t.Fatalf("evidenceIds = %#v", exported.EvidenceIDs)
	}
	if len(exported.OpportunityIDs) != 2 {
		t.Fatalf("opportunityIds = %#v", exported.OpportunityIDs)
	}
	data, err := os.ReadFile(exported.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, want := range []string{"Travel organizer", "price.median", "数据缺口", "无可用数据"} {
		if !strings.Contains(text, want) {
			t.Fatalf("rebuilt report missing %q:\n%s", want, text)
		}
	}
}

func TestReportsServiceListReports(t *testing.T) {
	env := newReportsTestEnv(t)
	repo := repositories.NewReports(env.db)
	rows := []repositories.ResearchReportRecord{
		{
			ID: "a", TaskID: "t1", OpportunityIDsJSON: "[\"o1\"]", ProductIDsJSON: "[\"p1\"]",
			Format: "markdown", FilePath: "/x/a.md", GeneratedAt: "2026-12-15T02:00:00.000Z",
			EvidenceIDsJSON: "[]", CreatedAt: "2026-12-15T02:00:00.000Z",
		},
		{
			ID: "b", TaskID: "t2", OpportunityIDsJSON: "[\"o2\"]", ProductIDsJSON: "[\"p1\"]",
			Format: "csv", FilePath: "/x/b.csv", GeneratedAt: "2026-12-15T01:00:00.000Z",
			EvidenceIDsJSON: "[]", CreatedAt: "2026-12-15T01:00:00.000Z",
		},
		{
			ID: "c", TaskID: "t1", OpportunityIDsJSON: "[\"o1\"]", ProductIDsJSON: "[\"p2\"]",
			Format: "markdown", FilePath: "/x/c.md", GeneratedAt: "2026-12-15T03:00:00.000Z",
			EvidenceIDsJSON: "[]", CreatedAt: "2026-12-15T03:00:00.000Z",
		},
	}
	for _, row := range rows {
		if err := repo.Save(context.Background(), row); err != nil {
			t.Fatal(err)
		}
	}

	all, err := env.svc.ListReports(ReportsListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 || all[0].ID != "c" || all[1].ID != "a" || all[2].ID != "b" {
		t.Fatalf("all = %#v", all)
	}
	if all[0].ProductIDs == nil || all[0].OpportunityIDs == nil || all[0].EvidenceIDs == nil {
		t.Fatalf("arrays must not be nil: %#v", all[0])
	}

	byProduct, err := env.svc.ListReports(ReportsListInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byProduct) != 2 || byProduct[0].ID != "a" || byProduct[1].ID != "b" {
		t.Fatalf("byProduct = %#v", byProduct)
	}

	byTask, err := env.svc.ListReports(ReportsListInput{TaskID: "t1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byTask) != 2 || byTask[0].ID != "c" || byTask[1].ID != "a" {
		t.Fatalf("byTask = %#v", byTask)
	}

	byFormat, err := env.svc.ListReports(ReportsListInput{Format: "markdown"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byFormat) != 2 || byFormat[0].ID != "c" || byFormat[1].ID != "a" {
		t.Fatalf("byFormat = %#v", byFormat)
	}

	byOpportunity, err := env.svc.ListReports(ReportsListInput{OpportunityID: "o1", Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(byOpportunity) != 1 || byOpportunity[0].ID != "a" {
		t.Fatalf("byOpportunity = %#v", byOpportunity)
	}
	outOfRange, err := env.svc.ListReports(ReportsListInput{OpportunityID: "o1", Offset: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(outOfRange) != 0 {
		t.Fatalf("outOfRange = %#v", outOfRange)
	}

	_, err = env.svc.ListReports(ReportsListInput{Limit: -1})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	_, err = env.svc.ListReports(ReportsListInput{Offset: -1})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	_, err = env.svc.ListReports(ReportsListInput{Format: "bogus"})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestReportsServiceOpenAndDelete(t *testing.T) {
	env := newReportsTestEnv(t)
	reportsTestSeedProduct(t, env.db)
	report, err := env.svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "markdown"})
	if err != nil {
		t.Fatal(err)
	}

	opened, err := env.svc.OpenReport(ReportsReportIDInput{ReportID: report.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !opened.Opened {
		t.Fatal("expected opened=true")
	}
	if len(env.opened) != 1 || env.opened[0] != report.FilePath {
		t.Fatalf("opened paths = %#v", env.opened)
	}

	env.openError = errors.New("launch failed")
	opened, err = env.svc.OpenReport(ReportsReportIDInput{ReportID: report.ID})
	if err != nil {
		t.Fatal(err)
	}
	if opened.Opened {
		t.Fatal("expected opened=false when opener fails")
	}
	env.openError = nil

	deleted, err := env.svc.DeleteReport(ReportsReportIDInput{ReportID: report.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected deleted=true")
	}
	if _, err := os.Stat(report.FilePath); !os.IsNotExist(err) {
		t.Fatalf("report file still exists: %v", err)
	}
	deleted, err = env.svc.DeleteReport(ReportsReportIDInput{ReportID: report.ID})
	if err != nil {
		t.Fatal(err)
	}
	if deleted.Deleted {
		t.Fatal("expected deleted=false after deletion")
	}
	_, err = env.svc.OpenReport(ReportsReportIDInput{ReportID: "missing"})
	appErr := reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "not_found" {
		t.Fatalf("context = %#v", appErr.Context)
	}
	_, err = env.svc.DeleteReport(ReportsReportIDInput{ReportID: ""})
	reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
}

func TestReportsServiceRejectsUnsafeReportPaths(t *testing.T) {
	env := newReportsTestEnv(t)
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "outside.md")
	if err := os.WriteFile(outsideFile, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(env.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	repo := repositories.NewReports(env.db)

	if err := repo.Save(context.Background(), repositories.ResearchReportRecord{
		ID: "outside", TaskID: "t1", OpportunityIDsJSON: "[]", ProductIDsJSON: "[]",
		Format: "markdown", FilePath: outsideFile, GeneratedAt: "2026-12-15T00:00:00.000Z",
		EvidenceIDsJSON: "[]", CreatedAt: "2026-12-15T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	_, err := env.svc.OpenReport(ReportsReportIDInput{ReportID: "outside"})
	appErr := reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "unsafe_path" {
		t.Fatalf("context = %#v", appErr.Context)
	}
	if len(env.opened) != 0 {
		t.Fatalf("opener should not be called, got %#v", env.opened)
	}
	deleted, err := env.svc.DeleteReport(ReportsReportIDInput{ReportID: "outside"})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected row deletion to proceed after unsafe file skip")
	}
	if _, err := os.Stat(outsideFile); err != nil {
		t.Fatalf("outside file must not be removed: %v", err)
	}

	linkPath := filepath.Join(env.dir, "link.md")
	if err := os.Symlink(outsideFile, linkPath); err != nil {
		t.Fatal(err)
	}
	if err := repo.Save(context.Background(), repositories.ResearchReportRecord{
		ID: "symlink", TaskID: "t1", OpportunityIDsJSON: "[]", ProductIDsJSON: "[]",
		Format: "markdown", FilePath: linkPath, GeneratedAt: "2026-12-15T00:00:00.000Z",
		EvidenceIDsJSON: "[]", CreatedAt: "2026-12-15T00:00:00.000Z",
	}); err != nil {
		t.Fatal(err)
	}
	_, err = env.svc.OpenReport(ReportsReportIDInput{ReportID: "symlink"})
	appErr = reportsTestRequireAppErr(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "unsafe_path" {
		t.Fatalf("symlink context = %#v", appErr.Context)
	}
	deleted, err = env.svc.DeleteReport(ReportsReportIDInput{ReportID: "symlink"})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected symlink row deletion to proceed")
	}
	if _, err := os.Lstat(linkPath); err != nil {
		t.Fatalf("symlink must not be removed: %v", err)
	}
}

func TestReportsServiceDefaultReportsDirAndNilDB(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "reports")
	db := reportsTestOpenDB(t)
	svc := NewReportsService(db, dir)
	reportsTestSeedProduct(t, db)
	report, err := svc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "markdown"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(report.FilePath, dir) {
		t.Fatalf("filePath = %q, want inside %q", report.FilePath, dir)
	}
	var raw map[string]any
	data, err := os.ReadFile(report.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &raw); err == nil {
		t.Fatal("markdown report should not be JSON")
	}

	nilSvc := NewReportsServiceWithOptions(ReportsServiceOptions{ReportsDir: dir})
	_, err = nilSvc.ListReports(ReportsListInput{})
	reportsTestRequireAppErr(t, err, apperr.CodeInternal)
	_, err = nilSvc.GenerateForProduct(ReportsGenerateForProductInput{ProductID: "p1", MarketID: "US", Format: "markdown"})
	reportsTestRequireAppErr(t, err, apperr.CodeInternal)
}
