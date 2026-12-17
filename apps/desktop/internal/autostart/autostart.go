package autostart

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	external "github.com/emersion/go-autostart"
)

// ErrUnsupported is returned when the current platform cannot manage login
// items.
var ErrUnsupported = errors.New("autostart: unsupported platform")

// Backend is the platform-specific login item implementation.
type Backend interface {
	Enabled() (bool, error)
	Set(enabled bool) error
}

// Manager coordinates autostart state through a Backend.
type Manager struct {
	backend Backend
}

// NewManager wraps a backend in a Manager.
func NewManager(backend Backend) *Manager {
	return &Manager{backend: backend}
}

// Enabled reports whether the app is configured to launch at login.
func (m *Manager) Enabled() (bool, error) {
	if m == nil || m.backend == nil {
		return false, ErrUnsupported
	}
	return m.backend.Enabled()
}

// Set enables or disables launch at login.
func (m *Manager) Set(enabled bool) error {
	if m == nil || m.backend == nil {
		return ErrUnsupported
	}
	if err := m.backend.Set(enabled); err != nil {
		if errors.Is(err, ErrUnsupported) {
			return err
		}
		return fmt.Errorf("autostart: set enabled=%v: %w", enabled, err)
	}
	return nil
}

// NewDefault builds a Manager backed by github.com/emersion/go-autostart.
func NewDefault() *Manager {
	exec := ""
	if exe, err := os.Executable(); err == nil {
		exec = exe
	} else if len(os.Args) > 0 {
		exec = os.Args[0]
	}
	app := &external.App{
		Name:        "OpenScout",
		DisplayName: "OpenScout",
		Exec:        []string{exec},
	}
	return NewManager(&systemBackend{app: app, goos: runtime.GOOS})
}

type systemBackend struct {
	app  *external.App
	goos string
}

func (b *systemBackend) supported() bool {
	switch b.goos {
	case "darwin", "windows", "linux":
		return true
	default:
		return false
	}
}

func (b *systemBackend) Enabled() (bool, error) {
	if !b.supported() {
		return false, ErrUnsupported
	}
	return b.app.IsEnabled(), nil
}

func (b *systemBackend) Set(enabled bool) error {
	if !b.supported() {
		return ErrUnsupported
	}
	if enabled {
		return b.app.Enable()
	}
	if !b.app.IsEnabled() {
		return nil
	}
	return b.app.Disable()
}

// LegacyCleanupResult reports what legacy autostart entries were removed.
type LegacyCleanupResult struct {
	Removed []string
	Errors  []error
}

// CleanupLegacy removes old daemon-era autostart entries when their content
// identifies them as belonging to the previous Node daemon. Failures are
// logged and returned without aborting startup.
func CleanupLegacy(home, xdgConfigHome string, logger *slog.Logger) LegacyCleanupResult {
	var result LegacyCleanupResult
	if logger == nil {
		logger = slog.Default()
	}
	if home == "" {
		return result
	}

	launchAgent := filepath.Join(home, "Library", "LaunchAgents", "com.openscout.daemon.plist")
	result.cleanupFile(launchAgent, logger, func(data string) bool {
		return strings.Contains(data, "com.openscout.daemon") ||
			(strings.Contains(data, "openscout.mjs") && strings.Contains(data, "OpenScout"))
	})

	configDir := xdgConfigHome
	if configDir == "" {
		configDir = filepath.Join(home, ".config")
	}
	unit := filepath.Join(configDir, "systemd", "user", "openscout.service")
	result.cleanupFile(unit, logger, func(data string) bool {
		return strings.Contains(data, "OpenScout local daemon") ||
			strings.Contains(data, "openscout.mjs")
	})

	return result
}

func (r *LegacyCleanupResult) cleanupFile(path string, logger *slog.Logger, belongsToLegacy func(string) bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		r.Errors = append(r.Errors, err)
		logger.Warn("autostart: failed to read legacy entry", "path", path, "error", err)
		return
	}
	if !belongsToLegacy(string(data)) {
		return
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		r.Errors = append(r.Errors, err)
		logger.Warn("autostart: failed to remove legacy entry", "path", path, "error", err)
		return
	}
	r.Removed = append(r.Removed, path)
}
