package system

import (
	"context"
	"errors"
	"testing"

	wailsupdater "github.com/wailsapp/wails/v3/pkg/updater"
)

func TestDisabledUpdater(t *testing.T) {
	u := NewDisabledUpdater("0.2.0", DisabledReasonDevelopment)
	status := u.Status()
	if status.State != StateDisabled || status.Version != "0.2.0" || status.CurrentVersion != "0.2.0" {
		t.Fatalf("unexpected status: %#v", status)
	}
	if status.Installable {
		t.Fatal("disabled updater must not be installable")
	}
	if status.DisabledReason != DisabledReasonDevelopment {
		t.Fatalf("unexpected reason: %s", status.DisabledReason)
	}
	if status.Channel != "stable" {
		t.Fatalf("unexpected channel: %s", status.Channel)
	}
	checked, err := u.Check(context.Background())
	if err != nil || checked.State != StateDisabled {
		t.Fatalf("unexpected check result: %#v %v", checked, err)
	}
	if err := u.OpenReleasePage(); err != nil {
		t.Fatalf("unexpected open error: %v", err)
	}
}

type fakeWailsBackend struct {
	state   wailsupdater.State
	release *wailsupdater.Release
	err     error
}

func (f *fakeWailsBackend) State() wailsupdater.State { return f.state }
func (f *fakeWailsBackend) Check(context.Context) (*wailsupdater.Release, error) {
	if f.err != nil {
		f.state = wailsupdater.StateError
		return nil, f.err
	}
	if f.release != nil {
		f.state = wailsupdater.StateAvailable
		return f.release, nil
	}
	f.state = wailsupdater.StateUpToDate
	return nil, nil
}

func TestWailsUpdaterCheckAvailable(t *testing.T) {
	backend := &fakeWailsBackend{state: wailsupdater.StateIdle}
	var opened string
	u := NewWailsUpdater(backend, WailsUpdaterOptions{
		Version:           "0.2.0",
		ReleaseRepository: "owner/repo",
		OpenURL: func(url string) error {
			opened = url
			return nil
		},
	})
	if status := u.Status(); status.State != StateIdle {
		t.Fatalf("expected idle, got %#v", status)
	}
	backend.release = &wailsupdater.Release{
		Version: "0.3.0",
		Notes:   "bug fixes",
		Metadata: map[string]any{
			"github.release.htmlURL": "https://github.com/owner/repo/releases/tag/v0.3.0",
		},
	}
	status, err := u.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.State != StateAvailable {
		t.Fatalf("expected available, got %#v", status)
	}
	if status.Version != "0.2.0" || status.AvailableVersion != "0.3.0" {
		t.Fatalf("unexpected versions: %#v", status)
	}
	if !status.Installable {
		t.Fatal("expected installable")
	}
	if status.ReleaseNotes != "bug fixes" {
		t.Fatalf("unexpected notes: %q", status.ReleaseNotes)
	}
	if status.ReleaseURL != "https://github.com/owner/repo/releases/tag/v0.3.0" {
		t.Fatalf("unexpected release url: %q", status.ReleaseURL)
	}
	if status.CheckedAt == "" {
		t.Fatal("expected checkedAt")
	}
	if got := u.Status(); got.State != StateAvailable || got.AvailableVersion != "0.3.0" {
		t.Fatalf("unexpected status after check: %#v", got)
	}
	if err := u.OpenReleasePage(); err != nil {
		t.Fatal(err)
	}
	if opened != "https://github.com/owner/repo/releases/tag/v0.3.0" {
		t.Fatalf("unexpected opened url: %q", opened)
	}
}

func TestWailsUpdaterCheckUpToDate(t *testing.T) {
	backend := &fakeWailsBackend{state: wailsupdater.StateIdle}
	u := NewWailsUpdater(backend, WailsUpdaterOptions{Version: "0.2.0"})
	status, err := u.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.State != StateUpToDate || status.Installable {
		t.Fatalf("unexpected status: %#v", status)
	}
	if u.Status().State != StateUpToDate {
		t.Fatalf("unexpected backend status: %#v", u.Status())
	}
}

func TestWailsUpdaterCheckError(t *testing.T) {
	backendErr := errors.New("network down")
	backend := &fakeWailsBackend{state: wailsupdater.StateIdle, err: backendErr}
	u := NewWailsUpdater(backend, WailsUpdaterOptions{Version: "0.2.0"})
	status, err := u.Check(context.Background())
	if !errors.Is(err, backendErr) {
		t.Fatalf("expected backend error, got %v", err)
	}
	if status.State != StateError {
		t.Fatalf("unexpected status: %#v", status)
	}
	if u.Status().State != StateError {
		t.Fatalf("expected error state: %#v", u.Status())
	}
}

func TestWailsUpdaterReleaseURLFallback(t *testing.T) {
	backend := &fakeWailsBackend{state: wailsupdater.StateIdle}
	u := NewWailsUpdater(backend, WailsUpdaterOptions{Version: "0.2.0", ReleaseRepository: "owner/repo"})
	backend.release = &wailsupdater.Release{Version: "0.3.0"}
	status, err := u.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.ReleaseURL != "https://github.com/owner/repo/releases/tag/v0.3.0" {
		t.Fatalf("unexpected release url: %q", status.ReleaseURL)
	}
	backend.release = &wailsupdater.Release{
		Version: "0.3.0",
		Metadata: map[string]any{
			"github.release.tag": "v0.3.0",
		},
	}
	status, err = u.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.ReleaseURL != "https://github.com/owner/repo/releases/tag/v0.3.0" {
		t.Fatalf("unexpected release url with tag: %q", status.ReleaseURL)
	}
}

func TestWailsUpdaterOpenReleasePageErrors(t *testing.T) {
	backend := &fakeWailsBackend{state: wailsupdater.StateIdle}
	u := NewWailsUpdater(backend, WailsUpdaterOptions{Version: "0.2.0"})
	if err := u.OpenReleasePage(); !errors.Is(err, ErrReleasePageUnavailable) {
		t.Fatalf("expected ErrReleasePageUnavailable, got %v", err)
	}
	u = NewWailsUpdater(backend, WailsUpdaterOptions{Version: "0.2.0", ReleaseRepository: "owner/repo"})
	if err := u.OpenReleasePage(); !errors.Is(err, ErrNoBrowserOpener) {
		t.Fatalf("expected ErrNoBrowserOpener, got %v", err)
	}
	var opened string
	u = NewWailsUpdater(backend, WailsUpdaterOptions{
		Version:           "0.2.0",
		ReleaseRepository: "owner/repo",
		OpenURL: func(url string) error {
			opened = url
			return nil
		},
	})
	if err := u.OpenReleasePage(); err != nil {
		t.Fatal(err)
	}
	if opened != "https://github.com/owner/repo/releases" {
		t.Fatalf("unexpected fallback url: %q", opened)
	}
}

func TestWailsUpdaterStateMapping(t *testing.T) {
	cases := map[wailsupdater.State]string{
		wailsupdater.StateUnconfigured: StateDisabled,
		wailsupdater.StateIdle:         StateIdle,
		wailsupdater.StateChecking:     StateChecking,
		wailsupdater.StateUpToDate:     StateUpToDate,
		wailsupdater.StateAvailable:    StateAvailable,
		wailsupdater.StateDownloading:  StateDownloading,
		wailsupdater.StateVerifying:    StateDownloaded,
		wailsupdater.StateInstalling:   StateDownloaded,
		wailsupdater.StateReady:        StateDownloaded,
		wailsupdater.StateError:        StateError,
	}
	for in, want := range cases {
		if got := mapWailsState(in); got != want {
			t.Fatalf("mapWailsState(%q) = %q want %q", in, got, want)
		}
	}
	u := NewWailsUpdater(&fakeWailsBackend{state: wailsupdater.StateUnconfigured}, WailsUpdaterOptions{Version: "0.2.0"})
	status := u.Status()
	if status.State != StateDisabled || status.Installable || status.DisabledReason == "" {
		t.Fatalf("unexpected unconfigured status: %#v", status)
	}
}

func TestWailsUpdaterNilBackend(t *testing.T) {
	u := NewWailsUpdater(nil, WailsUpdaterOptions{})
	if status := u.Status(); status.State != StateDisabled {
		t.Fatalf("expected disabled, got %#v", status)
	}
	if _, err := u.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
}
