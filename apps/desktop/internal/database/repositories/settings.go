package repositories

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"

	settingsstore "github.com/luozhouyang/openscout/apps/desktop/internal/settings"
)

// AppSettings mirrors AppSettingsSchema. It is persisted in settings.json under
// the user data directory (no database table exists for these preferences).
type AppSettings struct {
	Theme             string `json:"theme" validate:"oneof=light dark system"`
	Locale            string `json:"locale" validate:"required"`
	DefaultCurrency   string `json:"defaultCurrency" validate:"required,len=3,uppercase"`
	DataRetentionDays int    `json:"dataRetentionDays" validate:"gte=0"`
}

// DefaultAppSettings returns the defaults used when no settings file exists.
func DefaultAppSettings() AppSettings {
	return AppSettings{
		Theme:             "system",
		Locale:            "en-US",
		DefaultCurrency:   "USD",
		DataRetentionDays: 90,
	}
}

// WindowSettings mirrors the persisted window-settings.json document.
type WindowSettings struct {
	CloseToTray   bool `json:"closeToTray"`
	TrayHintShown bool `json:"trayHintShown"`
}

// DefaultWindowSettings returns the legacy defaults (close-to-tray enabled).
func DefaultWindowSettings() WindowSettings {
	return WindowSettings{CloseToTray: true}
}

// ToolsetSetting mirrors the toolset preference document.
type ToolsetSetting struct {
	Toolset string `json:"toolset" validate:"oneof=core full"`
}

// DefaultToolsetSetting returns the default toolset preference.
func DefaultToolsetSetting() ToolsetSetting {
	return ToolsetSetting{Toolset: "core"}
}

// SettingsOptions configures the file-backed settings repository.
type SettingsOptions struct {
	DB          *sql.DB
	UserDataDir string
}

// Settings provides JSON-file persistence for app, window and toolset settings.
type Settings struct {
	dir          string
	appStore     *settingsstore.JSONStore[AppSettings]
	windowStore  *settingsstore.JSONStore[settingsstore.WindowSettings]
	toolsetStore *settingsstore.JSONStore[ToolsetSetting]
}

// NewSettings creates a settings repository. When userDataDir is omitted the
// directory containing the database file is used.
func NewSettings(db *sql.DB, userDataDir ...string) *Settings {
	dir := ""
	if len(userDataDir) > 0 {
		dir = strings.TrimSpace(userDataDir[0])
	}
	if dir == "" {
		dir = settingsDirFromDB(db)
	}
	return NewSettingsWithDir(dir)
}

// NewSettingsWithOptions creates a settings repository from options.
func NewSettingsWithOptions(opts SettingsOptions) *Settings {
	return NewSettings(opts.DB, opts.UserDataDir)
}

// NewSettingsWithDir creates a settings repository backed by dir.
func NewSettingsWithDir(dir string) *Settings {
	if strings.TrimSpace(dir) == "" {
		dir = os.TempDir()
	}
	return &Settings{
		dir:          dir,
		appStore:     settingsstore.NewJSONStore[AppSettings](filepath.Join(dir, "settings.json")),
		windowStore:  settingsstore.NewJSONStore[settingsstore.WindowSettings](filepath.Join(dir, "window-settings.json")),
		toolsetStore: settingsstore.NewJSONStore[ToolsetSetting](filepath.Join(dir, "toolset.json")),
	}
}

func settingsDirFromDB(db *sql.DB) string {
	if db == nil {
		return ""
	}
	rows, err := db.Query("PRAGMA database_list")
	if err != nil {
		return ""
	}
	defer rows.Close()
	for rows.Next() {
		var (
			seq  int
			name string
			file sql.NullString
		)
		if err := rows.Scan(&seq, &name, &file); err != nil {
			continue
		}
		if name == "main" && file.Valid && file.String != "" {
			return filepath.Dir(file.String)
		}
	}
	return ""
}

// Dir returns the directory backing the settings files.
func (r *Settings) Dir() string {
	if r == nil {
		return ""
	}
	return r.dir
}

// GetAppSettings loads app settings, filling defaults for missing fields.
func (r *Settings) GetAppSettings(ctx context.Context) (AppSettings, error) {
	if r == nil || r.appStore == nil {
		return DefaultAppSettings(), nil
	}
	if _, statErr := os.Stat(r.appStore.Path()); errors.Is(statErr, os.ErrNotExist) {
		return DefaultAppSettings(), nil
	}
	value, err := r.appStore.Load(ctx)
	if err != nil {
		return AppSettings{}, err
	}
	defaults := DefaultAppSettings()
	if strings.TrimSpace(value.Theme) == "" {
		value.Theme = defaults.Theme
	}
	if strings.TrimSpace(value.Locale) == "" {
		value.Locale = defaults.Locale
	}
	if strings.TrimSpace(value.DefaultCurrency) == "" {
		value.DefaultCurrency = defaults.DefaultCurrency
	}
	value.DefaultCurrency = strings.ToUpper(strings.TrimSpace(value.DefaultCurrency))
	if value.DataRetentionDays < 0 {
		value.DataRetentionDays = 0
	}
	return value, nil
}

// GetSettings is an alias for GetAppSettings.
func (r *Settings) GetSettings(ctx context.Context) (AppSettings, error) {
	return r.GetAppSettings(ctx)
}

// SaveAppSettings validates and persists app settings atomically.
func (r *Settings) SaveAppSettings(ctx context.Context, value AppSettings) error {
	if r == nil || r.appStore == nil {
		return nil
	}
	value.DefaultCurrency = strings.ToUpper(strings.TrimSpace(value.DefaultCurrency))
	value.Theme = strings.TrimSpace(value.Theme)
	value.Locale = strings.TrimSpace(value.Locale)
	return r.appStore.Save(ctx, value)
}

// UpdateSettings is an alias for SaveAppSettings.
func (r *Settings) UpdateSettings(ctx context.Context, value AppSettings) error {
	return r.SaveAppSettings(ctx, value)
}

// GetWindowSettings loads window settings, defaulting when the file is absent
// or invalid.
func (r *Settings) GetWindowSettings(ctx context.Context) (WindowSettings, error) {
	if r == nil || r.windowStore == nil {
		return DefaultWindowSettings(), nil
	}
	value, err := r.windowStore.Load(ctx)
	if err != nil {
		return WindowSettings{}, err
	}
	if value.Version != 1 {
		return DefaultWindowSettings(), nil
	}
	return WindowSettings{CloseToTray: value.CloseToTray, TrayHintShown: value.TrayHintShown}, nil
}

// GetWindow is an alias for GetWindowSettings.
func (r *Settings) GetWindow(ctx context.Context) (WindowSettings, error) {
	return r.GetWindowSettings(ctx)
}

// SaveWindowSettings persists window settings atomically.
func (r *Settings) SaveWindowSettings(ctx context.Context, value WindowSettings) error {
	if r == nil || r.windowStore == nil {
		return nil
	}
	return r.windowStore.Save(ctx, settingsstore.WindowSettings{
		Version:       1,
		CloseToTray:   value.CloseToTray,
		TrayHintShown: value.TrayHintShown,
	})
}

// UpdateWindow is an alias for SaveWindowSettings.
func (r *Settings) UpdateWindow(ctx context.Context, value WindowSettings) error {
	return r.SaveWindowSettings(ctx, value)
}

// GetToolsetSettings loads the toolset preference, defaulting to core.
func (r *Settings) GetToolsetSettings(ctx context.Context) (ToolsetSetting, error) {
	if r == nil || r.toolsetStore == nil {
		return DefaultToolsetSetting(), nil
	}
	value, err := r.toolsetStore.Load(ctx)
	if err != nil {
		return ToolsetSetting{}, err
	}
	if value.Toolset == "" {
		return DefaultToolsetSetting(), nil
	}
	return value, nil
}

// GetToolset is an alias for GetToolsetSettings.
func (r *Settings) GetToolset(ctx context.Context) (ToolsetSetting, error) {
	return r.GetToolsetSettings(ctx)
}

// SaveToolsetSettings validates and persists the toolset preference.
func (r *Settings) SaveToolsetSettings(ctx context.Context, value ToolsetSetting) error {
	if r == nil || r.toolsetStore == nil {
		return nil
	}
	value.Toolset = strings.TrimSpace(value.Toolset)
	return r.toolsetStore.Save(ctx, value)
}

// UpdateToolset is an alias for SaveToolsetSettings.
func (r *Settings) UpdateToolset(ctx context.Context, value ToolsetSetting) error {
	return r.SaveToolsetSettings(ctx, value)
}
