package repositories

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestTrackingRepositorySettingsAndObservations(t *testing.T) {
	db := openTestDB(t)
	repo := NewTracking(db)
	ctx := context.Background()

	if _, err := repo.GetSettings(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("GetSettings missing error = %v, want sql.ErrNoRows", err)
	}

	gdsoEnsureProduct(t, db, "p1", "provisional", "watch")
	gdsoEnsureListing(t, db, "l1", "p1", "etsy", "ext-l1", "L1", "2026-01-01T00:00:00.000Z")
	gdsoEnsureListing(t, db, "other", "", "etsy", "ext-other", "Other", "2026-01-01T00:00:00.000Z")
	gdsoExec(t, db, `INSERT INTO tasks (id, type, name, status, created_at, updated_at) VALUES ('task-1', 'tracking.refresh', 'Refresh', 'queued', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`)
	primary := "l1"
	started := "2026-01-01T00:00:00.000Z"
	cadence := "daily"
	created, err := repo.UpsertSettings(ctx, TrackingSettingsUpsert{
		ProductID:        "p1",
		Cadence:          &cadence,
		PrimaryListingID: StringPatch{Set: true, Value: &primary},
		StartedAt:        StringPatch{Set: true, Value: &started},
	}, "2026-01-01T00:00:00.000Z")
	if err != nil {
		t.Fatalf("create settings: %v", err)
	}
	if created.ProductID != "p1" || created.Cadence != "daily" {
		t.Fatalf("created settings = %+v", created)
	}
	if created.PrimaryListingID == nil || *created.PrimaryListingID != "l1" {
		t.Fatalf("primary listing = %v", created.PrimaryListingID)
	}
	if created.StartedAt == nil || *created.StartedAt != started {
		t.Fatalf("started at = %v", created.StartedAt)
	}
	if created.CreatedAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("createdAt = %q", created.CreatedAt)
	}

	status := "running"
	taskID := "task-1"
	lastRefresh := "2026-01-02T00:00:00.000Z"
	updated, err := repo.UpsertSettings(ctx, TrackingSettingsUpsert{
		ProductID:         "p1",
		LastRefreshStatus: StringPatch{Set: true, Value: &status},
		LastRefreshTaskID: StringPatch{Set: true, Value: &taskID},
		LastRefreshAt:     StringPatch{Set: true, Value: &lastRefresh},
	}, "2026-01-02T00:00:00.000Z")
	if err != nil {
		t.Fatalf("partial update: %v", err)
	}
	if updated.Cadence != "daily" {
		t.Fatalf("cadence overwritten: %+v", updated)
	}
	if updated.PrimaryListingID == nil || *updated.PrimaryListingID != "l1" {
		t.Fatalf("primary listing lost: %+v", updated)
	}
	if updated.StartedAt == nil || *updated.StartedAt != started {
		t.Fatalf("startedAt lost: %+v", updated)
	}
	if updated.LastRefreshStatus == nil || *updated.LastRefreshStatus != "running" {
		t.Fatalf("last status = %v", updated.LastRefreshStatus)
	}
	if updated.LastRefreshTaskID == nil || *updated.LastRefreshTaskID != "task-1" {
		t.Fatalf("task id = %v", updated.LastRefreshTaskID)
	}
	if updated.CreatedAt != "2026-01-01T00:00:00.000Z" || updated.UpdatedAt != "2026-01-02T00:00:00.000Z" {
		t.Fatalf("timestamps = %q / %q", updated.CreatedAt, updated.UpdatedAt)
	}

	next := "2026-01-03T00:00:00.000Z"
	if _, err := repo.UpsertSettings(ctx, TrackingSettingsUpsert{
		ProductID:     "p1",
		NextRefreshAt: StringPatch{Set: true, Value: &next},
	}, "2026-01-02T01:00:00.000Z"); err != nil {
		t.Fatalf("set next refresh: %v", err)
	}
	cleared, err := repo.UpsertSettings(ctx, TrackingSettingsUpsert{
		ProductID:     "p1",
		NextRefreshAt: StringPatch{Set: true, Value: nil},
	}, "2026-01-02T02:00:00.000Z")
	if err != nil {
		t.Fatalf("clear next refresh: %v", err)
	}
	if cleared.NextRefreshAt != nil {
		t.Fatalf("next refresh not cleared: %v", *cleared.NextRefreshAt)
	}

	running, err := repo.ListRunningSettings(ctx)
	if err != nil {
		t.Fatalf("list running: %v", err)
	}
	if len(running) != 1 || running[0].ProductID != "p1" {
		t.Fatalf("running settings = %+v", running)
	}

	for _, stmt := range []string{
		`INSERT INTO product_listing_observations (id, listing_id, observed_at, price, currency, review_count, rating, stock_status, source_id, observation_key, created_at)
		 VALUES ('o2', 'l1', '2026-01-02T00:00:00.000Z', 8.5, 'USD', 15, 4.5, 'low_stock', 'src', 'key-o2', '2026-01-02T00:00:00.000Z')`,
		`INSERT INTO product_listing_observations (id, listing_id, observed_at, source_id, observation_key, created_at)
		 VALUES ('o1', 'l1', '2026-01-01T00:00:00.000Z', 'src', 'key-o1', '2026-01-01T00:00:00.000Z')`,
		`INSERT INTO product_listing_observations (id, listing_id, observed_at, price, currency, review_count, rating, stock_status, source_id, observation_key, created_at)
		 VALUES ('o3', 'other', '2026-01-03T00:00:00.000Z', 1, 'USD', 1, 1, 'in_stock', 'src', 'key-o3', '2026-01-03T00:00:00.000Z')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("seed observation: %v", err)
		}
	}
	observations, err := repo.ListListingObservations(ctx, "l1")
	if err != nil {
		t.Fatalf("list observations: %v", err)
	}
	if len(observations) != 2 {
		t.Fatalf("observations len = %d, want 2", len(observations))
	}
	if observations[0].ID != "o1" || observations[1].ID != "o2" {
		t.Fatalf("observation order = %s, %s", observations[0].ID, observations[1].ID)
	}
	if observations[0].Price != nil || observations[0].Currency != nil || observations[0].Rating != nil || observations[0].ReviewCount != nil {
		t.Fatalf("nullable observation fields = %+v", observations[0])
	}
	latest := observations[1]
	if latest.Price == nil || *latest.Price != 8.5 || latest.Currency == nil || *latest.Currency != "USD" {
		t.Fatalf("latest price/currency = %+v", latest)
	}
	if latest.Rating == nil || *latest.Rating != 4.5 || latest.ReviewCount == nil || *latest.ReviewCount != 15 {
		t.Fatalf("latest rating/reviews = %+v", latest)
	}
	if latest.StockStatus == nil || *latest.StockStatus != "low_stock" {
		t.Fatalf("latest stock = %+v", latest)
	}
}
