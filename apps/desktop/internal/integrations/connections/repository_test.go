package connections

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openRepo(t *testing.T) *Repository {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "connections.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	return NewRepository(db)
}

func TestRepositoryCRUDAndTestMetadata(t *testing.T) {
	repo := openRepo(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	rec := Record{
		ID: "int_1", ProviderID: "anyapi", Label: "AnyAPI", Enabled: true, CacheEnabled: true,
		ConfigJSON: "{}", CreatedAt: now, UpdatedAt: now,
	}
	if err := repo.Create(ctx, rec); err != nil {
		t.Fatal(err)
	}
	got, err := repo.Get(ctx, "int_1")
	if err != nil || got.Label != "AnyAPI" || !got.Enabled || !got.CacheEnabled || got.ConfigJSON != "{}" {
		t.Fatalf("got = %+v err=%v", got, err)
	}
	rec.Label = "Renamed"
	rec.UpdatedAt = now.Add(time.Minute)
	if err := repo.Update(ctx, rec); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTest(ctx, "int_1", now.Add(2*time.Minute), true, 42, ""); err != nil {
		t.Fatal(err)
	}
	got, _ = repo.Get(ctx, "int_1")
	if got.Label != "Renamed" || got.LastTestedAt == nil || !*got.LastTestOK || *got.LastLatencyMs != 42 {
		t.Fatalf("test metadata = %+v", got)
	}
	if err := repo.SetCacheEnabled(ctx, "int_1", false, now.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := repo.SetEnabled(ctx, "int_1", false, now.Add(4*time.Minute)); err != nil {
		t.Fatal(err)
	}
	got, _ = repo.Get(ctx, "int_1")
	if got.CacheEnabled || got.Enabled {
		t.Fatalf("toggles not persisted: %+v", got)
	}
	ok, err := repo.Delete(ctx, "int_1")
	if err != nil || !ok {
		t.Fatalf("delete = %v err=%v", ok, err)
	}
	if _, err := repo.Get(ctx, "int_1"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing get err = %v", err)
	}
	if ok, err := repo.Delete(ctx, "int_1"); err != nil || ok {
		t.Fatalf("second delete = %v err=%v", ok, err)
	}
}
