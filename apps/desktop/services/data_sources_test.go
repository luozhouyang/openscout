package services

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func TestDataSourcesServiceCRUD(t *testing.T) {
	dir := t.TempDir()
	db, err := database.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewDataSourcesService(db)

	empty, err := svc.ListDataSources()
	if err != nil {
		t.Fatal(err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty list = %#v", empty)
	}

	var createInput DataSourceSaveInput
	if err := json.Unmarshal([]byte(`{"name":"  Etsy Feed  ","sourceType":" marketplace ","enabled":true,"config":{"apiKey":"k","limit":10}}`), &createInput); err != nil {
		t.Fatal(err)
	}
	created, err := svc.SaveDataSource(createInput)
	if err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.Name != "Etsy Feed" || created.SourceType != "marketplace" ||
		!created.Enabled || created.Config["apiKey"] != "k" {
		t.Fatalf("created = %+v", created)
	}

	// Default enabled=true and config={} for a new source with omitted fields.
	var secondInput DataSourceSaveInput
	if err := json.Unmarshal([]byte(`{"name":"Alpha Feed","sourceType":"trend"}`), &secondInput); err != nil {
		t.Fatal(err)
	}
	second, err := svc.SaveDataSource(secondInput)
	if err != nil {
		t.Fatal(err)
	}
	if second.ID == "" || !second.Enabled || len(second.Config) != 0 {
		t.Fatalf("second = %+v", second)
	}

	listed, err := svc.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 || listed[0].Name != "Alpha Feed" || listed[1].Name != "Etsy Feed" {
		t.Fatalf("ordered list = %+v", listed)
	}

	// Update preserves omitted enabled/config.
	var updateInput DataSourceSaveInput
	if err := json.Unmarshal([]byte(`{"id":"`+created.ID+`","name":"Etsy Feed v2","sourceType":"consumer_research"}`), &updateInput); err != nil {
		t.Fatal(err)
	}
	updated, err := svc.SaveDataSource(updateInput)
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != created.ID || updated.Name != "Etsy Feed v2" ||
		updated.SourceType != "consumer_research" || !updated.Enabled ||
		updated.Config["apiKey"] != "k" {
		t.Fatalf("updated = %+v", updated)
	}

	// Explicit false and new config are applied.
	var disableInput DataSourceSaveInput
	if err := json.Unmarshal([]byte(`{"id":"`+created.ID+`","name":"Etsy Feed v2","sourceType":"consumer_research","enabled":false,"config":{"region":"US"}}`), &disableInput); err != nil {
		t.Fatal(err)
	}
	disabled, err := svc.SaveDataSource(disableInput)
	if err != nil {
		t.Fatal(err)
	}
	if disabled.Enabled || disabled.Config["region"] != "US" || disabled.Config["apiKey"] != nil {
		t.Fatalf("disabled = %+v", disabled)
	}

	// JSON field names match DataSourceSchema.
	raw, err := json.Marshal(disabled)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"id", "name", "sourceType", "enabled", "config"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("data source JSON missing %q: %s", key, raw)
		}
	}
	if _, ok := decoded["source_type"]; ok {
		t.Fatalf("unexpected snake_case field: %s", raw)
	}

	// Save with an explicit unknown id upserts that id.
	var explicitInput DataSourceSaveInput
	if err := json.Unmarshal([]byte(`{"id":"ds-custom","name":"Custom","sourceType":"sourcing"}`), &explicitInput); err != nil {
		t.Fatal(err)
	}
	explicit, err := svc.SaveDataSource(explicitInput)
	if err != nil {
		t.Fatal(err)
	}
	if explicit.ID != "ds-custom" || !explicit.Enabled {
		t.Fatalf("explicit upsert = %+v", explicit)
	}

	// Direct DTO literal defaults.
	direct, err := svc.SaveDataSource(DataSourceSaveInput{Name: "Direct", SourceType: "trend"})
	if err != nil {
		t.Fatal(err)
	}
	if !direct.Enabled || direct.Config == nil || len(direct.Config) != 0 {
		t.Fatalf("direct = %+v", direct)
	}

	// Get + missing.
	got, err := svc.GetDataSource(DataSourceIDInput{ID: created.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != created.ID || got.Name != "Etsy Feed v2" {
		t.Fatalf("get = %+v", got)
	}
	_, err = svc.GetDataSource(DataSourceIDInput{ID: "missing"})
	requireDataSourceAppErr(t, err, apperr.CodeNotFound)

	// Validation.
	_, err = svc.SaveDataSource(DataSourceSaveInput{Name: "   ", SourceType: "marketplace"})
	requireDataSourceAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveDataSource(DataSourceSaveInput{Name: "Name", SourceType: "  "})
	requireDataSourceAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.DeleteDataSource(DataSourceIDInput{ID: "  "})
	requireDataSourceAppErr(t, err, apperr.CodeInvalidInput)

	// Delete idempotency.
	deleted, err := svc.DeleteDataSource(DataSourceIDInput{ID: created.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted {
		t.Fatal("expected deleted=true")
	}
	deletedAgain, err := svc.Delete(DataSourceIDInput{ID: created.ID})
	if err != nil {
		t.Fatal(err)
	}
	if deletedAgain.Deleted {
		t.Fatal("second delete should report deleted=false")
	}
	after, err := svc.ListDataSources()
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 3 {
		t.Fatalf("list after delete len = %d, want 3", len(after))
	}
}

func requireDataSourceAppErr(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	appErr, ok := err.(*apperr.Error)
	if !ok {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
}
