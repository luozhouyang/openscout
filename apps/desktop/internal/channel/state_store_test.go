package channel

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDefaultStatePath(t *testing.T) {
	got := DefaultStatePath("/tmp/userdata")
	want := filepath.Join("/tmp/userdata", "channel", "state.json")
	if got != want {
		t.Fatalf("path=%q, want %q", got, want)
	}
}

func TestStateStoreReadMissingReturnsDefault(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "channel", "state.json"))
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Version != 1 || state.LegacyCleanupVersion != 0 || state.ExtensionID != "" || state.Token != "" {
		t.Fatalf("unexpected default state: %+v", state)
	}
}

func TestStateStoreWritePermissionsAndRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "channel", "state.json")
	store := NewStateStore(path)
	want := ChannelState{
		Version:              1,
		LegacyCleanupVersion: 3,
		ExtensionID:          testExtensionID,
		ExtensionVersion:     "0.1.0",
		Token:                testToken,
		PairedAt:             "2026-01-01T00:00:00.000Z",
		LastSeenAt:           "2026-01-02T00:00:00.000Z",
	}
	if err := store.Write(want); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("state file mode=%o, want 600", perm)
	}
	dirInfo, err := os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if perm := dirInfo.Mode().Perm(); perm != 0o700 {
		t.Fatalf("state dir mode=%o, want 700", perm)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(raw), "{\n  \"version\": 1,") || !strings.HasSuffix(string(raw), "\n") {
		t.Fatalf("unexpected JSON formatting: %q", raw)
	}
	for _, key := range []string{
		`"legacyCleanupVersion": 3`,
		`"extensionId": "` + testExtensionID + `"`,
		`"token": "` + testToken + `"`,
	} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("state JSON missing %s: %s", key, raw)
		}
	}
	matches, err := filepath.Glob(filepath.Join(filepath.Dir(path), ".state.json.tmp-*"))
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 0 {
		t.Fatalf("temporary files left behind: %v", matches)
	}

	got, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("round trip mismatch:\n got %+v\nwant %+v", got, want)
	}
}

func TestStateStoreReadsLegacyFixture(t *testing.T) {
	store := NewStateStore(filepath.Join("testdata", "state-legacy.json"))
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Version != 1 || state.LegacyCleanupVersion != 2 {
		t.Fatalf("unexpected legacy state: %+v", state)
	}
	if state.ExtensionID != "abcdefghijklmnopabcdefghijklmnop" {
		t.Fatalf("extensionId=%q", state.ExtensionID)
	}
	if state.ExtensionVersion != "0.1.0" {
		t.Fatalf("extensionVersion=%q", state.ExtensionVersion)
	}
	if !ValidToken(state.Token) {
		t.Fatalf("invalid legacy token %q", state.Token)
	}
	if state.PairedAt != "2026-01-01T00:00:00.000Z" || state.LastSeenAt != "2026-01-02T00:00:00.000Z" {
		t.Fatalf("timestamps not preserved: %+v", state)
	}
}

func TestStateStoreQuarantinesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := NewStateStore(path)
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Version != 1 || state.ExtensionID != "" {
		t.Fatalf("expected default state, got %+v", state)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected corrupt file to be moved, stat err=%v", err)
	}
	matches, err := filepath.Glob(path + ".corrupt-*")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 {
		t.Fatalf("expected one quarantined file, got %v", matches)
	}
}

func TestStateStoreQuarantinesInvalidSchema(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	if err := os.WriteFile(path, []byte(`{"version":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store := NewStateStore(path)
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state != DefaultChannelState() {
		t.Fatalf("expected default state, got %+v", state)
	}
	matches, err := filepath.Glob(path + ".corrupt-*")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 {
		t.Fatalf("expected quarantined file, got %v", matches)
	}
}

func TestStateStoreRejectsUnsupportedVersionOnWrite(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(ChannelState{Version: 2, LegacyCleanupVersion: 0}); err == nil {
		t.Fatal("expected unsupported version error")
	}
}
