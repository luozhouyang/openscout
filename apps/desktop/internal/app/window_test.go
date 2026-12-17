package app

import "testing"

func TestTrayMenuItems(t *testing.T) {
	items := TrayMenuItems(TrayState{
		Visible:       true,
		Autostart:     true,
		AutostartOK:   true,
		UpdateEnabled: true,
	})
	if len(items) < 5 {
		t.Fatalf("unexpected items: %#v", items)
	}
	var autostart, update, quit *MenuItem
	for i := range items {
		item := &items[i]
		switch item.ID {
		case MenuAutostart:
			autostart = item
		case MenuCheckUpdate:
			update = item
		case MenuQuit:
			quit = item
		}
	}
	if autostart == nil || autostart.Kind != MenuItemCheckbox || !autostart.Checked || autostart.Disabled {
		t.Fatalf("unexpected autostart item: %#v", autostart)
	}
	if update == nil || update.Disabled {
		t.Fatalf("unexpected update item: %#v", update)
	}
	if quit == nil || quit.Disabled {
		t.Fatalf("unexpected quit item: %#v", quit)
	}
	if items[0].ID != MenuShow {
		t.Fatalf("expected show item first: %#v", items[0])
	}
}

func TestTrayMenuDisablesUnavailableActions(t *testing.T) {
	items := TrayMenuItems(TrayState{
		Visible:       false,
		Autostart:     false,
		AutostartOK:   false,
		UpdateEnabled: false,
	})
	for _, item := range items {
		switch item.ID {
		case MenuAutostart:
			if !item.Disabled {
				t.Fatalf("autostart should be disabled when unsupported")
			}
		case MenuCheckUpdate:
			if !item.Disabled {
				t.Fatalf("update should be disabled when unsupported")
			}
		}
	}
}

func TestCloseBehavior(t *testing.T) {
	behavior := CloseBehavior{CloseToTray: true}
	if !behavior.ShouldHideOnClose(false) {
		t.Fatal("closing normally should hide to tray")
	}
	if behavior.ShouldHideOnClose(true) {
		t.Fatal("quitting must not hide to tray")
	}
	if (CloseBehavior{CloseToTray: false}).ShouldHideOnClose(false) {
		t.Fatal("close-to-tray disabled should not hide")
	}
}
