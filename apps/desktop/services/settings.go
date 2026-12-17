package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
)

// AppSettings mirrors AppSettingsSchema.
type AppSettings struct {
	Theme             string `json:"theme"`
	Locale            string `json:"locale"`
	DefaultCurrency   string `json:"defaultCurrency"`
	DataRetentionDays int    `json:"dataRetentionDays"`
}

// SettingsUpdateInput mirrors AppSettingsUpdateSchema (partial update).
type SettingsUpdateInput struct {
	Theme             string `json:"theme,omitempty"`
	Locale            string `json:"locale,omitempty"`
	DefaultCurrency   string `json:"defaultCurrency,omitempty"`
	DataRetentionDays int    `json:"dataRetentionDays,omitempty"`

	themeSet     bool
	localeSet    bool
	currencySet  bool
	retentionSet bool
}

// UnmarshalJSON records which fields were present in the payload.
func (in *SettingsUpdateInput) UnmarshalJSON(data []byte) error {
	type alias SettingsUpdateInput
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*in = SettingsUpdateInput(decoded)
	_, in.themeSet = fields["theme"]
	_, in.localeSet = fields["locale"]
	_, in.currencySet = fields["defaultCurrency"]
	_, in.retentionSet = fields["dataRetentionDays"]
	return nil
}

func (in SettingsUpdateInput) hasTheme() bool {
	return in.themeSet || in.Theme != ""
}
func (in SettingsUpdateInput) hasLocale() bool {
	return in.localeSet || in.Locale != ""
}
func (in SettingsUpdateInput) hasDefaultCurrency() bool {
	return in.currencySet || in.DefaultCurrency != ""
}
func (in SettingsUpdateInput) hasDataRetentionDays() bool {
	return in.retentionSet || in.DataRetentionDays != 0
}

// WindowSettings mirrors WindowSettingsSchema.
type WindowSettings struct {
	CloseToTray bool `json:"closeToTray"`
}

// WindowSettingsUpdateInput mirrors WindowSettingsUpdateSchema.
type WindowSettingsUpdateInput struct {
	CloseToTray bool `json:"closeToTray"`

	closeToTraySet bool
	decoded        bool
}

// UnmarshalJSON records whether closeToTray was present.
func (in *WindowSettingsUpdateInput) UnmarshalJSON(data []byte) error {
	type alias WindowSettingsUpdateInput
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*in = WindowSettingsUpdateInput(decoded)
	in.decoded = true
	_, in.closeToTraySet = fields["closeToTray"]
	return nil
}

// ToolsetSetting mirrors ToolsetSettingSchema ({toolset: "core"|"full"}).
type ToolsetSetting struct {
	Toolset string `json:"toolset"`
}

// SettingsServiceOptions configures SettingsService.
type SettingsServiceOptions struct {
	DB          *sql.DB
	UserDataDir string
	Paths       paths.Paths
}

// SettingsService exposes settings bindings backed by JSON files.
type SettingsService struct {
	settings *repositories.Settings
}

// NewSettingsService creates a SettingsService. When userDataDir is omitted the
// directory containing the database file is used.
func NewSettingsService(db *sql.DB, userDataDirs ...string) *SettingsService {
	dir := ""
	if len(userDataDirs) > 0 {
		dir = userDataDirs[0]
	}
	return &SettingsService{settings: repositories.NewSettings(db, dir)}
}

// NewSettingsServiceWithOptions creates a SettingsService with injected paths.
func NewSettingsServiceWithOptions(opts SettingsServiceOptions) *SettingsService {
	dir := opts.UserDataDir
	if dir == "" {
		dir = opts.Paths.UserData
	}
	return &SettingsService{settings: repositories.NewSettings(opts.DB, dir)}
}

func mapSettingsRepoErr(err error) error {
	if err == nil {
		return nil
	}
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return err
	}
	return internalError(err)
}

func mapAppSettings(value repositories.AppSettings) AppSettings {
	return AppSettings{
		Theme:             value.Theme,
		Locale:            value.Locale,
		DefaultCurrency:   value.DefaultCurrency,
		DataRetentionDays: value.DataRetentionDays,
	}
}

func validateAppSettings(value repositories.AppSettings) (repositories.AppSettings, error) {
	value.Theme = strings.TrimSpace(value.Theme)
	switch value.Theme {
	case "light", "dark", "system":
	default:
		return repositories.AppSettings{}, invalidInput("theme must be one of light, dark, system")
	}
	value.Locale = strings.TrimSpace(value.Locale)
	if value.Locale == "" {
		return repositories.AppSettings{}, invalidInput("locale must not be empty")
	}
	value.DefaultCurrency = strings.ToUpper(strings.TrimSpace(value.DefaultCurrency))
	if len(value.DefaultCurrency) != 3 {
		return repositories.AppSettings{}, invalidInput("defaultCurrency must be a 3-letter currency code")
	}
	if value.DataRetentionDays < 0 {
		return repositories.AppSettings{}, invalidInput("dataRetentionDays must be non-negative")
	}
	return value, nil
}

// GetSettings returns the persisted app settings (or defaults when unset).
func (s *SettingsService) GetSettings() (AppSettings, error) {
	if s == nil || s.settings == nil {
		return AppSettings{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	value, err := s.settings.GetAppSettings(context.Background())
	if err != nil {
		return AppSettings{}, mapSettingsRepoErr(err)
	}
	return mapAppSettings(value), nil
}

// Get is an alias for GetSettings.
func (s *SettingsService) Get() (AppSettings, error) { return s.GetSettings() }

// UpdateSettings applies a partial update to app settings and persists it.
func (s *SettingsService) UpdateSettings(input SettingsUpdateInput) (AppSettings, error) {
	if s == nil || s.settings == nil {
		return AppSettings{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	ctx := context.Background()
	current, err := s.settings.GetAppSettings(ctx)
	if err != nil {
		return AppSettings{}, mapSettingsRepoErr(err)
	}
	if input.hasTheme() {
		current.Theme = input.Theme
	}
	if input.hasLocale() {
		current.Locale = input.Locale
	}
	if input.hasDefaultCurrency() {
		current.DefaultCurrency = input.DefaultCurrency
	}
	if input.hasDataRetentionDays() {
		current.DataRetentionDays = input.DataRetentionDays
	}
	validated, err := validateAppSettings(current)
	if err != nil {
		return AppSettings{}, err
	}
	if err := s.settings.SaveAppSettings(ctx, validated); err != nil {
		return AppSettings{}, mapSettingsRepoErr(err)
	}
	return mapAppSettings(validated), nil
}

// Update is an alias for UpdateSettings.
func (s *SettingsService) Update(input SettingsUpdateInput) (AppSettings, error) {
	return s.UpdateSettings(input)
}

// GetToolset returns the persisted toolset preference (default core).
func (s *SettingsService) GetToolset() (ToolsetSetting, error) {
	if s == nil || s.settings == nil {
		return ToolsetSetting{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	value, err := s.settings.GetToolsetSettings(context.Background())
	if err != nil {
		return ToolsetSetting{}, mapSettingsRepoErr(err)
	}
	return ToolsetSetting{Toolset: value.Toolset}, nil
}

// UpdateToolset validates and persists the toolset preference.
func (s *SettingsService) UpdateToolset(input ToolsetSetting) (ToolsetSetting, error) {
	if s == nil || s.settings == nil {
		return ToolsetSetting{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	toolset := strings.TrimSpace(input.Toolset)
	if toolset != "core" && toolset != "full" {
		return ToolsetSetting{}, invalidInput("toolset must be one of core, full")
	}
	value := repositories.ToolsetSetting{Toolset: toolset}
	if err := s.settings.SaveToolsetSettings(context.Background(), value); err != nil {
		return ToolsetSetting{}, mapSettingsRepoErr(err)
	}
	return ToolsetSetting{Toolset: value.Toolset}, nil
}

// GetWindow returns the persisted window settings (default closeToTray true).
func (s *SettingsService) GetWindow() (WindowSettings, error) {
	if s == nil || s.settings == nil {
		return WindowSettings{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	value, err := s.settings.GetWindowSettings(context.Background())
	if err != nil {
		return WindowSettings{}, mapSettingsRepoErr(err)
	}
	return WindowSettings{CloseToTray: value.CloseToTray}, nil
}

// UpdateWindow applies a partial update to window settings.
func (s *SettingsService) UpdateWindow(input WindowSettingsUpdateInput) (WindowSettings, error) {
	if s == nil || s.settings == nil {
		return WindowSettings{}, apperr.New(apperr.CodeInternal, "settings service is not configured")
	}
	ctx := context.Background()
	current, err := s.settings.GetWindowSettings(ctx)
	if err != nil {
		return WindowSettings{}, mapSettingsRepoErr(err)
	}
	apply := !input.decoded || input.closeToTraySet
	if apply {
		current.CloseToTray = input.CloseToTray
	}
	if err := s.settings.SaveWindowSettings(ctx, current); err != nil {
		return WindowSettings{}, mapSettingsRepoErr(err)
	}
	return WindowSettings{CloseToTray: current.CloseToTray}, nil
}
