package ads

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		db.Close()
		t.Fatalf("migrate: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func assertAppErrorCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected app error %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("error code = %q, want %q (%v)", appErr.Code, code, err)
	}
}

func TestUpsertMetricsIdempotentAndTransactional(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()

	metrics := []AdMetricDaily{
		{
			ID: "m1", ConnectionID: "c1", CampaignID: "camp-1", CampaignName: "Summer",
			Date: "2026-01-01", Impressions: 1000, Clicks: 25, SpendMinor: 500, RevenueMinor: 1500, Currency: "USD",
		},
		{
			ID: "m2", ConnectionID: "c1", CampaignID: "camp-2", CampaignName: "Winter",
			Date: "2026-01-01", Impressions: 500, Clicks: 10, SpendMinor: 200, RevenueMinor: 800, Currency: "USD",
		},
	}
	if err := repo.UpsertMetrics(ctx, metrics); err != nil {
		t.Fatalf("upsert metrics: %v", err)
	}
	updated := []AdMetricDaily{
		{
			ID: "m1-other", ConnectionID: "c1", CampaignID: "camp-1", CampaignName: "Summer Updated",
			Date: "2026-01-01", Impressions: 2000, Clicks: 50, SpendMinor: 900, RevenueMinor: 3000, Currency: "USD",
		},
	}
	if err := repo.UpsertMetrics(ctx, updated); err != nil {
		t.Fatalf("re-upsert metrics: %v", err)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM ops_ad_metrics_daily").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("metric count = %d, want 2 (upsert by connection/campaign/date)", count)
	}
	var id, name string
	var impressions int64
	if err := db.QueryRow("SELECT id, campaign_name, impressions FROM ops_ad_metrics_daily WHERE connection_id='c1' AND campaign_id='camp-1' AND date='2026-01-01'").Scan(&id, &name, &impressions); err != nil {
		t.Fatal(err)
	}
	if id != "m1" || name != "Summer Updated" || impressions != 2000 {
		t.Fatalf("upsert update mismatch: id=%s name=%s impressions=%d", id, name, impressions)
	}

	// One invalid row rolls back the whole batch.
	before, err := repo.ListMetrics(ctx, "c2", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 0 {
		t.Fatalf("expected no c2 metrics, got %d", len(before))
	}
	err = repo.UpsertMetrics(ctx, []AdMetricDaily{
		{ID: "m3", ConnectionID: "c2", CampaignID: "camp-3", Date: "2026-01-02", Impressions: 10, Clicks: 1, SpendMinor: 5, RevenueMinor: 10, Currency: "USD"},
		{ID: "", ConnectionID: "c2", CampaignID: "camp-4", Date: "2026-01-02"},
	})
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	after, err := repo.ListMetrics(ctx, "c2", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 0 {
		t.Fatalf("failed batch should roll back, got %d rows", len(after))
	}

	assertAppErrorCode(t, repo.UpsertMetrics(ctx, []AdMetricDaily{{ID: "bad", ConnectionID: "c1", CampaignID: "x", Date: "2026-01-01", SpendMinor: -1}}), apperr.CodeInvalidInput)
	assertAppErrorCode(t, repo.UpsertMetrics(ctx, []AdMetricDaily{{ID: "bad2", ConnectionID: "c1", CampaignID: "x", Date: "2026-01-01", Clicks: -1}}), apperr.CodeInvalidInput)
}

func TestListAndDeleteMetrics(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := t.Context()

	err := repo.UpsertMetrics(ctx, []AdMetricDaily{
		{ID: "m1", ConnectionID: "c1", CampaignID: "camp-1", CampaignName: "One", Date: "2026-01-01", Impressions: 100, Clicks: 5, SpendMinor: 100, RevenueMinor: 300, Currency: "USD"},
		{ID: "m2", ConnectionID: "c1", CampaignID: "camp-1", CampaignName: "One", Date: "2026-01-03", Impressions: 300, Clicks: 15, SpendMinor: 300, RevenueMinor: 900, Currency: "USD"},
		{ID: "m3", ConnectionID: "c1", CampaignID: "camp-2", CampaignName: "Two", Date: "2026-01-02", Impressions: 200, Clicks: 10, SpendMinor: 200, RevenueMinor: 600, Currency: "USD"},
		{ID: "m4", ConnectionID: "c2", CampaignID: "camp-9", CampaignName: "Other", Date: "2026-01-04", Impressions: 400, Clicks: 20, SpendMinor: 400, RevenueMinor: 1200, Currency: "USD"},
	})
	if err != nil {
		t.Fatal(err)
	}

	rows, err := repo.ListMetrics(ctx, "c1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("c1 metrics = %d, want 3", len(rows))
	}
	if rows[0].ID != "m2" || rows[1].ID != "m3" || rows[2].ID != "m1" {
		t.Fatalf("metrics not ordered by date desc: %v %v %v", rows[0].ID, rows[1].ID, rows[2].ID)
	}
	limited, err := repo.ListMetrics(ctx, "c1", 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(limited) != 2 {
		t.Fatalf("limited metrics = %d, want 2", len(limited))
	}
	if rows[0].Currency != "USD" || rows[0].SpendMinor != 300 {
		t.Fatalf("metric fields mismatch: %+v", rows[0])
	}

	_, err = repo.ListMetrics(ctx, "", 10)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = repo.ListMetrics(ctx, "c1", -1)
	assertAppErrorCode(t, err, apperr.CodeInvalidInput)

	if err := repo.DeleteMetrics(ctx, "c1"); err != nil {
		t.Fatalf("delete metrics: %v", err)
	}
	remaining, err := repo.ListMetrics(ctx, "c1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 0 {
		t.Fatalf("c1 metrics after delete = %d, want 0", len(remaining))
	}
	other, err := repo.ListMetrics(ctx, "c2", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(other) != 1 || other[0].ID != "m4" {
		t.Fatalf("other connection metrics affected: %+v", other)
	}
	if err := repo.DeleteMetrics(ctx, "c1"); err != nil {
		t.Fatalf("second delete should be idempotent: %v", err)
	}
	assertAppErrorCode(t, repo.DeleteMetrics(ctx, ""), apperr.CodeInvalidInput)
}
