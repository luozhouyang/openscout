package app

// MenuItemKind describes how a tray menu item is rendered.
type MenuItemKind string

const (
	MenuItemText      MenuItemKind = "text"
	MenuItemCheckbox  MenuItemKind = "checkbox"
	MenuItemSeparator MenuItemKind = "separator"
)

// Stable identifiers for tray menu actions.
const (
	MenuShow        = "show"
	MenuAutostart   = "autostart"
	MenuCheckUpdate = "check-update"
	MenuQuit        = "quit"
)

// TrayState is the pure model used to render tray menu state.
type TrayState struct {
	Visible       bool
	Autostart     bool
	AutostartOK   bool
	UpdateEnabled bool
}

// MenuItem is a platform-independent tray menu item model.
type MenuItem struct {
	ID       string
	Label    string
	Kind     MenuItemKind
	Checked  bool
	Disabled bool
}

// TrayMenuItems builds the tray menu model from the current state.
func TrayMenuItems(state TrayState) []MenuItem {
	return []MenuItem{
		{ID: MenuShow, Label: "Show OpenScout", Kind: MenuItemText},
		{
			ID:       MenuAutostart,
			Label:    "Launch at Login",
			Kind:     MenuItemCheckbox,
			Checked:  state.Autostart,
			Disabled: !state.AutostartOK,
		},
		{
			ID:       MenuCheckUpdate,
			Label:    "Check for Updates",
			Kind:     MenuItemText,
			Disabled: !state.UpdateEnabled,
		},
		{Kind: MenuItemSeparator},
		{ID: MenuQuit, Label: "Quit OpenScout", Kind: MenuItemText},
	}
}

// CloseBehavior captures the close-to-tray policy.
type CloseBehavior struct {
	CloseToTray bool
}

// ShouldHideOnClose reports whether closing the window should hide it instead
// of terminating the app. Quitting always closes for real.
func (b CloseBehavior) ShouldHideOnClose(isQuitting bool) bool {
	return b.CloseToTray && !isQuitting
}
