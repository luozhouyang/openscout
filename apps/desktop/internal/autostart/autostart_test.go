package autostart

import (
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
)

type fakeBackend struct {
	enabled bool
	fail    error
	sets    []bool
}

func (f *fakeBackend) Enabled() (bool, error) { return f.enabled, f.fail }
func (f *fakeBackend) Set(v bool) error {
	f.sets = append(f.sets, v)
	if f.fail != nil {
		return f.fail
	}
	f.enabled = v
	return nil
}

func TestManagerSet(t *testing.T) {
	b := &fakeBackend{}
	m := NewManager(b)
	if err := m.Set(true); err != nil {
		t.Fatal(err)
	}
	if ok, _ := m.Enabled(); !ok {
		t.Fatal("expected enabled")
	}
	if err := m.Set(false); err != nil {
		t.Fatal(err)
	}
	if ok, _ := m.Enabled(); ok {
		t.Fatal("expected disabled")
	}
}

func TestManagerPropagatesUnsupported(t *testing.T) {
	m := NewManager(&fakeBackend{fail: ErrUnsupported})
	if err := m.Set(true); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported, got %v", err)
	}
}

func TestManagerNilBackend(t *testing.T) {
	m := NewManager(nil)
	if _, err := m.Enabled(); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported, got %v", err)
	}
	if err := m.Set(true); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported, got %v", err)
	}
}

func TestSystemBackendUnsupportedPlatform(t *testing.T) {
	b := &systemBackend{goos: "plan9"}
	if _, err := b.Enabled(); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported, got %v", err)
	}
	if err := b.Set(true); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported, got %v", err)
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func stubLegacyLaunchAgentStop(t *testing.T, err error) *[]string {
	t.Helper()
	previous := stopLegacyLaunchAgent
	calls := []string{}
	stopLegacyLaunchAgent = func(label string) error {
		calls = append(calls, label)
		return err
	}
	t.Cleanup(func() { stopLegacyLaunchAgent = previous })
	return &calls
}

func TestCleanupLegacyRemovesOnlyOldEntries(t *testing.T) {
	home := t.TempDir()
	xdg := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	stubLegacyLaunchAgentStop(t, nil)

	plist := filepath.Join(home, "Library", "LaunchAgents", "com.openscout.daemon.plist")
	writeFile(t, plist, `<plist><dict><key>Label</key><string>com.openscout.daemon</string></dict></plist>`)

	unit := filepath.Join(xdg, "systemd", "user", "openscout.service")
	writeFile(t, unit, "[Unit]\nDescription=OpenScout local daemon\n")

	keep := filepath.Join(home, "Library", "LaunchAgents", "unrelated.plist")
	writeFile(t, keep, "<plist>unrelated</plist>")

	result := CleanupLegacy(home, xdg, logger)
	if len(result.Errors) != 0 {
		t.Fatalf("unexpected errors: %v", result.Errors)
	}
	if len(result.Removed) != 2 {
		t.Fatalf("expected 2 removed files, got %v", result.Removed)
	}
	if _, err := os.Stat(plist); !os.IsNotExist(err) {
		t.Fatalf("expected plist removed: %v", err)
	}
	if _, err := os.Stat(unit); !os.IsNotExist(err) {
		t.Fatalf("expected unit removed: %v", err)
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("unrelated file should remain: %v", err)
	}
}

func TestCleanupLegacyKeepsNonLegacyFiles(t *testing.T) {
	home := t.TempDir()
	xdg := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	stubLegacyLaunchAgentStop(t, nil)
	plist := filepath.Join(home, "Library", "LaunchAgents", "com.openscout.daemon.plist")
	writeFile(t, plist, "<plist>custom</plist>")
	unit := filepath.Join(xdg, "systemd", "user", "openscout.service")
	writeFile(t, unit, "[Unit]\nDescription=Custom\n")

	result := CleanupLegacy(home, xdg, logger)
	if len(result.Removed) != 0 || len(result.Errors) != 0 {
		t.Fatalf("unexpected cleanup result: %#v", result)
	}
	if _, err := os.Stat(plist); err != nil {
		t.Fatalf("plist should remain: %v", err)
	}
	if _, err := os.Stat(unit); err != nil {
		t.Fatalf("unit should remain: %v", err)
	}
}

func TestCleanupLegacyStopsLegacyLaunchAgentJob(t *testing.T) {
	calls := stubLegacyLaunchAgentStop(t, nil)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	result := CleanupLegacy(t.TempDir(), t.TempDir(), logger)
	if len(result.Errors) != 0 {
		t.Fatalf("unexpected errors: %v", result.Errors)
	}
	if len(*calls) != 1 || (*calls)[0] != legacyLaunchAgentLabel {
		t.Fatalf("expected legacy launch agent %q to be stopped once, got %v", legacyLaunchAgentLabel, *calls)
	}
}

func TestCleanupLegacyRecordsLaunchAgentStopFailure(t *testing.T) {
	stubLegacyLaunchAgentStop(t, errors.New("bootout failed"))
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	result := CleanupLegacy(t.TempDir(), t.TempDir(), logger)
	if len(result.Errors) != 1 {
		t.Fatalf("expected 1 cleanup error, got %v", result.Errors)
	}
}
