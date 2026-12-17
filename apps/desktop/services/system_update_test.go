package services

import (
	"context"
	"errors"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
)

type stubInstallUpdater struct {
	status  system.UpdateStatus
	install func(context.Context) error
}

func (u *stubInstallUpdater) Status() system.UpdateStatus { return u.status }
func (u *stubInstallUpdater) Check(context.Context) (system.UpdateStatus, error) {
	return u.status, nil
}
func (u *stubInstallUpdater) OpenReleasePage() error { return nil }
func (u *stubInstallUpdater) Install(ctx context.Context) error {
	if u.install != nil {
		return u.install(ctx)
	}
	return nil
}

func TestSystemServiceInstallUpdateDisabled(t *testing.T) {
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version: "0.2.0",
		Updater: system.NewDisabledUpdater("0.2.0", system.DisabledReasonDevelopment),
	})
	result, err := svc.InstallUpdate()
	if err != nil {
		t.Fatal(err)
	}
	if result.OK {
		t.Fatalf("expected disabled install to return ok=false, got %+v", result)
	}
}

func TestSystemServiceInstallUpdateAvailable(t *testing.T) {
	called := false
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version: "0.2.0",
		Updater: &stubInstallUpdater{
			status: system.UpdateStatus{
				State:       system.StateAvailable,
				Installable: true,
				Channel:     "stable",
			},
			install: func(context.Context) error {
				called = true
				return nil
			},
		},
	})
	result, err := svc.InstallUpdate()
	if err != nil {
		t.Fatal(err)
	}
	if !result.OK || !called {
		t.Fatalf("expected install to run, result=%+v called=%v", result, called)
	}
}

func TestSystemServiceInstallUpdateError(t *testing.T) {
	svc := NewSystemServiceWithOptions(SystemServiceOptions{
		Version: "0.2.0",
		Updater: &stubInstallUpdater{
			status: system.UpdateStatus{
				State:       system.StateAvailable,
				Installable: true,
				Channel:     "stable",
			},
			install: func(context.Context) error { return errors.New("disk full") },
		},
	})
	_, err := svc.InstallUpdate()
	if err == nil {
		t.Fatal("expected install error")
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeInternal {
		t.Fatalf("unexpected error: %v", err)
	}
}
