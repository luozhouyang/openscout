package services

import (
	"context"
	"errors"
	"os"
	"runtime"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/autostart"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
)

// AppName is the user-facing application name.
const AppName = "OpenScout"

// AppInfo is returned by GetAppInfo.
type AppInfo struct {
	Name         string `json:"name"`
	Version      string `json:"version"`
	IsPackaged   bool   `json:"isPackaged"`
	Platform     string `json:"platform"`
	UserDataPath string `json:"userDataPath"`
}

// AutoStartStatus mirrors AutoStartStatusSchema.
type AutoStartStatus struct {
	Enabled   bool   `json:"enabled"`
	Supported bool   `json:"supported"`
	Path      string `json:"path,omitempty"`
}

// AutoStartInput mirrors AutoStartSetInputSchema.
type AutoStartInput struct {
	Enabled bool `json:"enabled"`
}

// OpenReleasePageResult mirrors UpdateOpenReleasePageOutputSchema.
type OpenReleasePageResult struct {
	OK bool `json:"ok"`
}

// SystemServiceOptions configures SystemService; mainly useful for tests.
type SystemServiceOptions struct {
	Version    string
	Platform   string
	IsPackaged bool
	Paths      paths.Paths
	Autostart  *autostart.Manager
	Updater    system.Updater
}

// SystemService exposes app/system bindings to the frontend.
type SystemService struct {
	version    string
	platform   string
	isPackaged bool
	paths      paths.Paths
	autostart  *autostart.Manager
	updater    system.Updater
}

// NewSystemService creates a SystemService with default platform adapters.
func NewSystemService(version string) *SystemService {
	return NewSystemServiceWithOptions(SystemServiceOptions{
		Version:   version,
		Platform:  runtime.GOOS,
		Paths:     defaultPaths(),
		Autostart: autostart.NewDefault(),
		Updater:   system.NewDisabledUpdater(version, system.DisabledReasonUnsupportedPlat),
	})
}

// NewSystemServiceWithOptions creates a SystemService with injected
// dependencies.
func NewSystemServiceWithOptions(opts SystemServiceOptions) *SystemService {
	if opts.Platform == "" {
		opts.Platform = runtime.GOOS
	}
	if opts.Updater == nil {
		opts.Updater = system.NewDisabledUpdater(opts.Version, system.DisabledReasonUnsupportedPlat)
	}
	return &SystemService{
		version:    opts.Version,
		platform:   opts.Platform,
		isPackaged: opts.IsPackaged,
		paths:      opts.Paths,
		autostart:  opts.Autostart,
		updater:    opts.Updater,
	}
}

// ConfigureUpdater replaces the updater; call before the Wails app starts.
// It is a package function (not a bound method) because Wails bindings cannot
// serialize non-empty interface parameters.
func ConfigureUpdater(s *SystemService, u system.Updater) {
	if s == nil {
		return
	}
	if u == nil {
		u = system.NewDisabledUpdater(s.version, system.DisabledReasonUnsupportedPlat)
	}
	s.updater = u
}

// GetAppInfo returns application metadata for the About screen.
func (s *SystemService) GetAppInfo() AppInfo {
	return AppInfo{
		Name:         AppName,
		Version:      s.version,
		IsPackaged:   s.isPackaged,
		Platform:     normalizePlatform(s.platform),
		UserDataPath: s.paths.UserData,
	}
}

// GetAutostart reports the current login item status.
func (s *SystemService) GetAutostart() (AutoStartStatus, error) {
	if s.autostart == nil {
		return AutoStartStatus{Supported: false}, nil
	}
	enabled, err := s.autostart.Enabled()
	if err != nil {
		if errors.Is(err, autostart.ErrUnsupported) {
			return AutoStartStatus{Supported: false}, nil
		}
		return AutoStartStatus{Supported: true}, apperr.New(apperr.CodeInternal, err.Error())
	}
	return AutoStartStatus{Enabled: enabled, Supported: true}, nil
}

// SetAutostart enables or disables launch at login.
func (s *SystemService) SetAutostart(input AutoStartInput) (AutoStartStatus, error) {
	if s.autostart == nil {
		return AutoStartStatus{Supported: false}, nil
	}
	if err := s.autostart.Set(input.Enabled); err != nil {
		if errors.Is(err, autostart.ErrUnsupported) {
			return AutoStartStatus{Supported: false}, nil
		}
		return AutoStartStatus{Supported: true, Enabled: !input.Enabled}, apperr.New(apperr.CodeInternal, err.Error())
	}
	return AutoStartStatus{Enabled: input.Enabled, Supported: true}, nil
}

// GetUpdateStatus returns the current update state.
func (s *SystemService) GetUpdateStatus() system.UpdateStatus {
	if s.updater == nil {
		return system.NewDisabledUpdater(s.version, system.DisabledReasonUnsupportedPlat).Status()
	}
	return s.updater.Status()
}

// CheckUpdate checks the configured release source.
func (s *SystemService) CheckUpdate(ctx context.Context) (system.UpdateStatus, error) {
	if s.updater == nil {
		return system.NewDisabledUpdater(s.version, system.DisabledReasonUnsupportedPlat).Check(ctx)
	}
	return s.updater.Check(ctx)
}

// OpenReleasePage opens the release page in the system browser.
func (s *SystemService) OpenReleasePage() (OpenReleasePageResult, error) {
	if s.updater == nil {
		return OpenReleasePageResult{OK: false}, nil
	}
	if status := s.updater.Status(); status.State == system.StateDisabled {
		return OpenReleasePageResult{OK: false}, nil
	}
	if err := s.updater.OpenReleasePage(); err != nil {
		return OpenReleasePageResult{OK: false}, err
	}
	return OpenReleasePageResult{OK: true}, nil
}

func defaultPaths() paths.Paths {
	home, _ := os.UserHomeDir()
	env := map[string]string{
		"XDG_DATA_HOME": os.Getenv("XDG_DATA_HOME"),
		"APPDATA":       os.Getenv("APPDATA"),
	}
	return paths.Resolve(runtime.GOOS, env, home)
}

func normalizePlatform(goos string) string {
	switch goos {
	case "windows":
		return "win32"
	case "darwin", "linux":
		return goos
	default:
		if goos == "win32" {
			return goos
		}
		return runtime.GOOS
	}
}
