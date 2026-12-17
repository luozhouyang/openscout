package services

import (
	"context"
	"errors"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/autostart"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
)

type fakeAutoBackend struct {
	enabled bool
	fail    error
}

func (f *fakeAutoBackend) Enabled() (bool, error) { return f.enabled, f.fail }
func (f *fakeAutoBackend) Set(v bool) error {
	if f.fail != nil {
		return f.fail
	}
	f.enabled = v
	return nil
}

type fakeUpdater struct {
	status    system.UpdateStatus
	checkFn   func(context.Context) (system.UpdateStatus, error)
	openErr   error
	openCalls int
}

func (f *fakeUpdater) Status() system.UpdateStatus { return f.status }
func (f *fakeUpdater) Check(ctx context.Context) (system.UpdateStatus, error) {
	if f.checkFn != nil {
		return f.checkFn(ctx)
	}
	return f.status, nil
}
func (f *fakeUpdater) OpenReleasePage() error {
	f.openCalls++
	return f.openErr
}

func newTestService() (*SystemService, *fakeAutoBackend, *fakeUpdater) {
	backend := &fakeAutoBackend{}
	updater := &fakeUpdater{status: system.UpdateStatus{
		State:          system.StateIdle,
		Version:        "0.2.0",
		CurrentVersion: "0.2.0",
		Channel:        "stable",
	}}
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version:    "0.2.0",
		Platform:   "darwin",
		IsPackaged: true,
		Paths:      paths.Paths{UserData: "/tmp/openscout"},
		Autostart:  autostart.NewManager(backend),
		Updater:    updater,
	})
	return svc, backend, updater
}

func TestGetAppInfo(t *testing.T) {
	svc, _, _ := newTestService()
	info := svc.GetAppInfo()
	if info.Name != "OpenScout" || info.Version != "0.2.0" || info.Platform != "darwin" {
		t.Fatalf("unexpected info: %#v", info)
	}
	if !info.IsPackaged || info.UserDataPath != "/tmp/openscout" {
		t.Fatalf("unexpected info: %#v", info)
	}
}

func TestGetAppInfoWindowsPlatform(t *testing.T) {
	svc := NewSystemServiceWithOptions(SystemServiceOptions{Version: "0.2.0", Platform: "windows"})
	if info := svc.GetAppInfo(); info.Platform != "win32" {
		t.Fatalf("expected win32, got %s", info.Platform)
	}
}

func TestDefaultSystemService(t *testing.T) {
	svc := NewSystemService("0.2.0")
	info := svc.GetAppInfo()
	if info.Name != "OpenScout" || info.Version != "0.2.0" {
		t.Fatalf("unexpected info: %#v", info)
	}
}

func TestGetAndSetAutostart(t *testing.T) {
	svc, backend, _ := newTestService()
	status, err := svc.GetAutostart()
	if err != nil {
		t.Fatal(err)
	}
	if !status.Supported || status.Enabled {
		t.Fatalf("unexpected status: %#v", status)
	}
	status, err = svc.SetAutostart(AutoStartInput{Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if !status.Supported || !status.Enabled || !backend.enabled {
		t.Fatalf("unexpected status: %#v backend=%v", status, backend.enabled)
	}
	status, err = svc.SetAutostart(AutoStartInput{Enabled: false})
	if err != nil {
		t.Fatal(err)
	}
	if !status.Supported || status.Enabled || backend.enabled {
		t.Fatalf("unexpected status: %#v backend=%v", status, backend.enabled)
	}
}

func TestAutostartUnsupported(t *testing.T) {
	backend := &fakeAutoBackend{fail: autostart.ErrUnsupported}
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version:   "0.2.0",
		Autostart: autostart.NewManager(backend),
	})
	status, err := svc.GetAutostart()
	if err != nil || status.Supported {
		t.Fatalf("unexpected get result: %#v %v", status, err)
	}
	status, err = svc.SetAutostart(AutoStartInput{Enabled: true})
	if err != nil || status.Supported {
		t.Fatalf("unexpected set result: %#v %v", status, err)
	}
}

func TestAutostartErrorUsesAppErr(t *testing.T) {
	backend := &fakeAutoBackend{fail: errors.New("permission denied")}
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version:   "0.2.0",
		Autostart: autostart.NewManager(backend),
	})
	_, err := svc.SetAutostart(AutoStartInput{Enabled: true})
	if err == nil {
		t.Fatal("expected error")
	}
	if got := err.Error(); len(got) < len("__PI_IPC_ERROR__:") || got[:len("__PI_IPC_ERROR__:")] != "__PI_IPC_ERROR__:" {
		t.Fatalf("expected IPC error prefix, got %q", got)
	}
}

func TestUpdateStatusAndCheck(t *testing.T) {
	svc, _, updater := newTestService()
	if got := svc.GetUpdateStatus(); got.State != system.StateIdle {
		t.Fatalf("unexpected status: %#v", got)
	}
	updater.checkFn = func(context.Context) (system.UpdateStatus, error) {
		return system.UpdateStatus{State: system.StateUpToDate, Version: "0.2.0"}, nil
	}
	got, err := svc.CheckUpdate(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.State != system.StateUpToDate {
		t.Fatalf("unexpected check status: %#v", got)
	}
}

func TestOpenReleasePage(t *testing.T) {
	svc, _, updater := newTestService()
	result, err := svc.OpenReleasePage()
	if err != nil {
		t.Fatal(err)
	}
	if !result.OK || updater.openCalls != 1 {
		t.Fatalf("unexpected result: %#v calls=%d", result, updater.openCalls)
	}

	updater.status = system.UpdateStatus{State: system.StateDisabled, DisabledReason: system.DisabledReasonEnv}
	result, err = svc.OpenReleasePage()
	if err != nil {
		t.Fatal(err)
	}
	if result.OK || updater.openCalls != 1 {
		t.Fatalf("disabled updater should not open page: %#v calls=%d", result, updater.openCalls)
	}

	updater.status = system.UpdateStatus{State: system.StateAvailable}
	updater.openErr = errors.New("no browser")
	result, err = svc.OpenReleasePage()
	if !errors.Is(err, updater.openErr) || result.OK {
		t.Fatalf("unexpected error result: %#v %v", result, err)
	}
}

func TestUpdateNilUpdaterFallsBackToDisabled(t *testing.T) {
	svc := NewSystemServiceWithOptions(SystemServiceOptions{Version: "0.2.0"})
	if got := svc.GetUpdateStatus(); got.State != system.StateDisabled || got.Installable {
		t.Fatalf("unexpected fallback status: %#v", got)
	}
	result, err := svc.OpenReleasePage()
	if err != nil || result.OK {
		t.Fatalf("unexpected open result: %#v %v", result, err)
	}
	if _, err := svc.CheckUpdate(context.Background()); err != nil {
		t.Fatal(err)
	}
}
