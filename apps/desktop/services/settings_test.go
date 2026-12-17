package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openSettingsTestDB(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	db, err := database.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return dir
}

func requireSettingsAppErr(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errorsAsSettings(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
}

func errorsAsSettings(err error, target **apperr.Error) bool {
	if appErr, ok := err.(*apperr.Error); ok {
		*target = appErr
		return true
	}
	return false
}

func TestSettingsServiceAppSettings(t *testing.T) {
	dir := openSettingsTestDB(t)
	svc := NewSettingsService(nil, dir)

	initial, err := svc.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if initial.Theme != "system" || initial.Locale != "en-US" ||
		initial.DefaultCurrency != "USD" || initial.DataRetentionDays != 90 {
		t.Fatalf("defaults = %+v", initial)
	}

	updated, err := svc.UpdateSettings(SettingsUpdateInput{Theme: "dark"})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Theme != "dark" || updated.Locale != "en-US" ||
		updated.DefaultCurrency != "USD" || updated.DataRetentionDays != 90 {
		t.Fatalf("partial update = %+v", updated)
	}

	var jsonInput SettingsUpdateInput
	if err := json.Unmarshal([]byte(`{"defaultCurrency":"eur","dataRetentionDays":7,"locale":"fr-FR"}`), &jsonInput); err != nil {
		t.Fatal(err)
	}
	updated, err = svc.UpdateSettings(jsonInput)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Theme != "dark" || updated.Locale != "fr-FR" ||
		updated.DefaultCurrency != "EUR" || updated.DataRetentionDays != 7 {
		t.Fatalf("json update = %+v", updated)
	}

	// Persistence across service instances and JSON field names on disk.
	reloaded := NewSettingsService(nil, dir)
	got, err := reloaded.Get()
	if err != nil {
		t.Fatal(err)
	}
	if got != updated {
		t.Fatalf("reloaded = %+v, want %+v", got, updated)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fileData map[string]any
	if err := json.Unmarshal(raw, &fileData); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"theme", "locale", "defaultCurrency", "dataRetentionDays"} {
		if _, ok := fileData[key]; !ok {
			t.Fatalf("settings.json missing key %q: %s", key, raw)
		}
	}
	if fileData["defaultCurrency"] != "EUR" || fileData["dataRetentionDays"].(float64) != 7 {
		t.Fatalf("settings.json = %s", raw)
	}

	// Validation failures leave persisted settings untouched.
	_, err = reloaded.UpdateSettings(SettingsUpdateInput{Theme: "neon"})
	requireSettingsAppErr(t, err, apperr.CodeInvalidInput)
	_, err = reloaded.UpdateSettings(SettingsUpdateInput{Locale: "   "})
	requireSettingsAppErr(t, err, apperr.CodeInvalidInput)
	_, err = reloaded.UpdateSettings(SettingsUpdateInput{DefaultCurrency: "US"})
	requireSettingsAppErr(t, err, apperr.CodeInvalidInput)
	var negative SettingsUpdateInput
	if err := json.Unmarshal([]byte(`{"dataRetentionDays":-1}`), &negative); err != nil {
		t.Fatal(err)
	}
	_, err = reloaded.UpdateSettings(negative)
	requireSettingsAppErr(t, err, apperr.CodeInvalidInput)
	unchanged, err := reloaded.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if unchanged != updated {
		t.Fatalf("failed update changed settings: %+v", unchanged)
	}

	// DTO JSON field names.
	dtoJSON, err := json.Marshal(updated)
	if err != nil {
		t.Fatal(err)
	}
	var dto map[string]any
	if err := json.Unmarshal(dtoJSON, &dto); err != nil {
		t.Fatal(err)
	}
	if dto["defaultCurrency"] != "EUR" || dto["dataRetentionDays"].(float64) != 7 {
		t.Fatalf("DTO JSON = %s", dtoJSON)
	}
	if _, ok := dto["default_currency"]; ok {
		t.Fatalf("unexpected snake_case field: %s", dtoJSON)
	}
}

func TestSettingsServiceWindowAndToolset(t *testing.T) {
	dir := openSettingsTestDB(t)
	svc := NewSettingsService(nil, dir)

	window, err := svc.GetWindow()
	if err != nil {
		t.Fatal(err)
	}
	if !window.CloseToTray {
		t.Fatal("default closeToTray should be true")
	}
	updated, err := svc.UpdateWindow(WindowSettingsUpdateInput{CloseToTray: false})
	if err != nil {
		t.Fatal(err)
	}
	if updated.CloseToTray {
		t.Fatal("closeToTray should be false")
	}
	// Empty partial JSON preserves the stored value.
	var emptyPatch WindowSettingsUpdateInput
	if err := json.Unmarshal([]byte(`{}`), &emptyPatch); err != nil {
		t.Fatal(err)
	}
	preserved, err := svc.UpdateWindow(emptyPatch)
	if err != nil {
		t.Fatal(err)
	}
	if preserved.CloseToTray {
		t.Fatalf("empty patch changed closeToTray: %+v", preserved)
	}
	reloaded := NewSettingsService(nil, dir)
	window, err = reloaded.GetWindow()
	if err != nil {
		t.Fatal(err)
	}
	if window.CloseToTray {
		t.Fatalf("window settings not persisted: %+v", window)
	}
	windowJSON, err := json.Marshal(window)
	if err != nil {
		t.Fatal(err)
	}
	var windowMap map[string]any
	if err := json.Unmarshal(windowJSON, &windowMap); err != nil {
		t.Fatal(err)
	}
	if _, ok := windowMap["closeToTray"]; !ok {
		t.Fatalf("window JSON = %s", windowJSON)
	}
	if _, ok := windowMap["close_to_tray"]; ok {
		t.Fatalf("unexpected snake_case window field: %s", windowJSON)
	}

	toolset, err := reloaded.GetToolset()
	if err != nil {
		t.Fatal(err)
	}
	if toolset.Toolset != "core" {
		t.Fatalf("default toolset = %q", toolset.Toolset)
	}
	toolset, err = reloaded.UpdateToolset(ToolsetSetting{Toolset: "full"})
	if err != nil {
		t.Fatal(err)
	}
	if toolset.Toolset != "full" {
		t.Fatalf("updated toolset = %q", toolset.Toolset)
	}
	_, err = reloaded.UpdateToolset(ToolsetSetting{Toolset: "everything"})
	requireSettingsAppErr(t, err, apperr.CodeInvalidInput)
	again, err := NewSettingsService(nil, dir).GetToolset()
	if err != nil {
		t.Fatal(err)
	}
	if again.Toolset != "full" {
		t.Fatalf("toolset not persisted: %+v", again)
	}
}

func TestSettingsServiceCorruptFileReturnsInternal(t *testing.T) {
	dir := openSettingsTestDB(t)
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	svc := NewSettingsService(nil, dir)
	_, err := svc.GetSettings()
	requireSettingsAppErr(t, err, apperr.CodeInternal)
}

func TestSettingsServiceUsesDatabaseDirectoryFallback(t *testing.T) {
	dir := openSettingsTestDB(t)
	db, err := database.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewSettingsService(db)
	if _, err := svc.UpdateSettings(SettingsUpdateInput{Theme: "light"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "settings.json")); err != nil {
		t.Fatalf("settings file not created next to db: %v", err)
	}
}
