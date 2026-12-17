package settings

// WindowSettings mirrors the legacy <userData>/window-settings.json document.
type WindowSettings struct {
	Version       int  `json:"version" validate:"eq=1"`
	CloseToTray   bool `json:"closeToTray"`
	TrayHintShown bool `json:"trayHintShown"`
}

// DefaultWindowSettings returns the legacy defaults (close-to-tray enabled).
func DefaultWindowSettings() WindowSettings {
	return WindowSettings{Version: 1, CloseToTray: true}
}

// NewWindowSettingsStore creates the store for window-settings.json.
func NewWindowSettingsStore(path string) *JSONStore[WindowSettings] {
	return NewJSONStore[WindowSettings](path)
}
