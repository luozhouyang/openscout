package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

type sampleSettings struct {
	Version int    `json:"version" validate:"eq=1"`
	Name    string `json:"name" validate:"required"`
	Count   int    `json:"count" validate:"gte=0"`
}

func wantCode(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %s, got nil", code)
	}
	var ae *apperr.Error
	if !errors.As(err, &ae) {
		t.Fatalf("expected apperr, got %T: %v", err, err)
	}
	if ae.Code != code {
		t.Fatalf("code = %s, want %s (%v)", ae.Code, code, err)
	}
	return ae
}

func TestLoadMissingReturnsZeroValue(t *testing.T) {
	store := NewJSONStore[sampleSettings](filepath.Join(t.TempDir(), "missing.json"))
	got, err := store.Load(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got != (sampleSettings{}) {
		t.Fatalf("got %+v", got)
	}
}

func TestSaveLoadAndPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "settings.json")
	store := NewJSONStore[sampleSettings](path)
	ctx := context.Background()
	want := sampleSettings{Version: 1, Name: "alpha", Count: 3}
	if err := store.Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o", info.Mode().Perm())
	}
	raw, _ := os.ReadFile(path)
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if decoded["name"] != "alpha" {
		t.Fatalf("unexpected content: %s", raw)
	}
	got, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestValidationFailureLeavesFileUnchanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	store := NewJSONStore[sampleSettings](path)
	ctx := context.Background()
	valid := sampleSettings{Version: 1, Name: "ok", Count: 1}
	if err := store.Save(ctx, valid); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(path)

	wantCode(t, store.Save(ctx, sampleSettings{Version: 2, Name: "bad", Count: 1}), apperr.CodeInvalidInput)
	wantCode(t, store.Save(ctx, sampleSettings{Version: 1, Name: "", Count: 1}), apperr.CodeInvalidInput)
	after, _ := os.ReadFile(path)
	if string(before) != string(after) {
		t.Fatal("file changed after validation failure")
	}

	customErr := errors.New("boom")
	err := store.Update(ctx, func(s *sampleSettings) error {
		s.Version = 9
		return customErr
	})
	if !errors.Is(err, customErr) {
		t.Fatalf("expected custom error, got %v", err)
	}
	after, _ = os.ReadFile(path)
	if string(before) != string(after) {
		t.Fatal("file changed after mutate failure")
	}

	wantCode(t, store.Update(ctx, func(s *sampleSettings) error {
		s.Version = 9
		return nil
	}), apperr.CodeInvalidInput)
	after, _ = os.ReadFile(path)
	if string(before) != string(after) {
		t.Fatal("file changed after update validation failure")
	}
}

func TestUpdateAppliesMutation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	store := NewJSONStore[sampleSettings](path)
	ctx := context.Background()
	if err := store.Update(ctx, func(s *sampleSettings) error {
		s.Version = 1
		s.Name = "first"
		s.Count = 2
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Update(ctx, func(s *sampleSettings) error {
		s.Count = 5
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	got, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := sampleSettings{Version: 1, Name: "first", Count: 5}
	if got != want {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestUpdateValidationFailureOnMissingFileDoesNotCreateFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	store := NewJSONStore[sampleSettings](path)
	err := store.Update(context.Background(), func(s *sampleSettings) error {
		s.Version = 1
		return nil // Name is empty -> validation fails
	})
	wantCode(t, err, apperr.CodeInvalidInput)
	if _, statErr := os.Stat(path); !os.IsNotExist(statErr) {
		t.Fatalf("file should not exist: %v", statErr)
	}
}

func TestCorruptFileReturnsErrorAndIsNotOverwritten(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	corrupt := []byte(`{"version":1,"name":`)
	if err := os.WriteFile(path, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	store := NewJSONStore[sampleSettings](path)
	ctx := context.Background()

	_, err := store.Load(ctx)
	wantCode(t, err, apperr.CodeInternal)
	err = store.Update(ctx, func(s *sampleSettings) error { return nil })
	wantCode(t, err, apperr.CodeInternal)
	raw, _ := os.ReadFile(path)
	if string(raw) != string(corrupt) {
		t.Fatal("corrupt file was overwritten")
	}
}

func TestUnknownFieldsAreIgnored(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	raw := `{"version":1,"name":"alpha","count":2,"futureField":{"x":1}}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	store := NewJSONStore[sampleSettings](path)
	got, err := store.Load(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := sampleSettings{Version: 1, Name: "alpha", Count: 2}
	if got != want {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestConcurrentSaveProducesValidJSON(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	store := NewJSONStore[sampleSettings](path)
	ctx := context.Background()
	const n = 20
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if err := store.Save(ctx, sampleSettings{Version: 1, Name: fmt.Sprintf("n%d", i), Count: i}); err != nil {
				t.Errorf("save %d: %v", i, err)
			}
		}(i)
	}
	wg.Wait()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var decoded sampleSettings
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("corrupt json after concurrent saves: %v (%s)", err, raw)
	}
	if decoded.Version != 1 || !strings.HasPrefix(decoded.Name, "n") {
		t.Fatalf("unexpected decoded value: %+v", decoded)
	}
}

func TestWindowSettingsStore(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window-settings.json")
	store := NewWindowSettingsStore(path)
	ctx := context.Background()

	initial, err := store.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if initial != (WindowSettings{}) {
		t.Fatalf("missing file should be zero value: %+v", initial)
	}

	settings := DefaultWindowSettings()
	settings.TrayHintShown = true
	if err := store.Save(ctx, settings); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	for _, field := range []string{`"version": 1`, `"closeToTray": true`, `"trayHintShown": true`} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("missing %s in %s", field, raw)
		}
	}
	if err := store.Save(ctx, WindowSettings{Version: 2}); err == nil {
		t.Fatal("expected validation failure for version 2")
	}
}
