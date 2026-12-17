package system

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	wailsupdater "github.com/wailsapp/wails/v3/pkg/updater"
)

// Supported update states mirror packages/contracts/src/ipc/update.ts.
const (
	StateDisabled    = "disabled"
	StateIdle        = "idle"
	StateChecking    = "checking"
	StateUpToDate    = "up-to-date"
	StateAvailable   = "available"
	StateDownloading = "downloading"
	StateDownloaded  = "downloaded"
	StateError       = "error"
)

// Reasons an update state can be disabled.
const (
	DisabledReasonDevelopment       = "development"
	DisabledReasonUnsupportedPlat   = "unsupported-platform"
	DisabledReasonEnv               = "env"
	DefaultReleaseRepositoryEnvName = "OPENSOUT_UPDATE_REPOSITORY"
)

var (
	// ErrReleasePageUnavailable is returned when no release URL is known.
	ErrReleasePageUnavailable = errors.New("system: release page unavailable")
	// ErrNoBrowserOpener is returned when no URL opener was configured.
	ErrNoBrowserOpener = errors.New("system: no browser opener configured")
)

// UpdateStatus is the stable frontend-facing update state.
type UpdateStatus struct {
	State            string `json:"state"`
	Version          string `json:"version"`
	Installable      bool   `json:"installable"`
	DisabledReason   string `json:"disabledReason,omitempty"`
	CurrentVersion   string `json:"currentVersion,omitempty"`
	AvailableVersion string `json:"availableVersion,omitempty"`
	ReleaseURL       string `json:"releaseUrl,omitempty"`
	ReleaseNotes     string `json:"releaseNotes,omitempty"`
	CheckedAt        string `json:"checkedAt,omitempty"`
	Channel          string `json:"channel,omitempty"`
}

// Updater is the update facade exposed by SystemService.
type Updater interface {
	Status() UpdateStatus
	Check(ctx context.Context) (UpdateStatus, error)
	OpenReleasePage() error
}

// DisabledUpdater reports that updates are unavailable.
type DisabledUpdater struct {
	version string
	reason  string
}

// NewDisabledUpdater creates a disabled updater with a stable status.
func NewDisabledUpdater(version, reason string) *DisabledUpdater {
	if version == "" {
		version = "0.0.0"
	}
	if reason == "" {
		reason = DisabledReasonEnv
	}
	return &DisabledUpdater{version: version, reason: reason}
}

// Status returns the disabled status.
func (d *DisabledUpdater) Status() UpdateStatus {
	return UpdateStatus{
		State:          StateDisabled,
		Version:        d.version,
		CurrentVersion: d.version,
		Installable:    false,
		DisabledReason: d.reason,
		Channel:        "stable",
	}
}

// Check returns the disabled status without error, matching legacy behavior.
func (d *DisabledUpdater) Check(context.Context) (UpdateStatus, error) {
	return d.Status(), nil
}

// OpenReleasePage is a no-op when updates are disabled.
func (d *DisabledUpdater) OpenReleasePage() error {
	return nil
}

// WailsUpdaterBackend is the subset of *wailsupdater.Updater the adapter uses.
type WailsUpdaterBackend interface {
	State() wailsupdater.State
	Check(ctx context.Context) (*wailsupdater.Release, error)
}

// WailsUpdaterOptions configures the Wails updater adapter.
type WailsUpdaterOptions struct {
	Version           string
	ReleaseRepository string
	OpenURL           func(string) error
}

// WailsUpdater adapts the Wails v3 updater to the domain Updater interface.
type WailsUpdater struct {
	backend WailsUpdaterBackend
	opts    WailsUpdaterOptions

	mu   sync.RWMutex
	last UpdateStatus
}

// NewWailsUpdater creates an adapter over an initialized Wails updater.
func NewWailsUpdater(backend WailsUpdaterBackend, opts WailsUpdaterOptions) *WailsUpdater {
	if opts.Version == "" {
		opts.Version = "0.0.0"
	}
	return &WailsUpdater{backend: backend, opts: opts}
}

// Status returns the mapped Wails updater state merged with the last check
// result.
func (u *WailsUpdater) Status() UpdateStatus {
	if u == nil || u.backend == nil {
		return NewDisabledUpdater("0.0.0", DisabledReasonEnv).Status()
	}
	state := mapWailsState(u.backend.State())
	u.mu.RLock()
	last := u.last
	u.mu.RUnlock()

	status := UpdateStatus{
		State:            state,
		Version:          u.opts.Version,
		CurrentVersion:   u.opts.Version,
		Channel:          "stable",
		AvailableVersion: last.AvailableVersion,
		ReleaseURL:       last.ReleaseURL,
		ReleaseNotes:     last.ReleaseNotes,
		CheckedAt:        last.CheckedAt,
		Installable:      last.Installable,
	}
	if state == StateDisabled {
		status.Installable = false
		if status.DisabledReason == "" {
			status.DisabledReason = DisabledReasonEnv
		}
	}
	return status
}

// Check runs a provider check and maps the result to UpdateStatus.
func (u *WailsUpdater) Check(ctx context.Context) (UpdateStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if u == nil || u.backend == nil {
		return NewDisabledUpdater("0.0.0", DisabledReasonEnv).Check(ctx)
	}
	rel, err := u.backend.Check(ctx)
	checkedAt := time.Now().UTC().Format(time.RFC3339)
	if err != nil {
		status := UpdateStatus{
			State:          StateError,
			Version:        u.opts.Version,
			CurrentVersion: u.opts.Version,
			Installable:    false,
			CheckedAt:      checkedAt,
			Channel:        "stable",
		}
		u.storeLast(status)
		return status, err
	}
	if rel == nil {
		status := UpdateStatus{
			State:          StateUpToDate,
			Version:        u.opts.Version,
			CurrentVersion: u.opts.Version,
			Installable:    false,
			CheckedAt:      checkedAt,
			Channel:        "stable",
		}
		u.storeLast(status)
		return status, nil
	}
	status := UpdateStatus{
		State:            StateAvailable,
		Version:          u.opts.Version,
		CurrentVersion:   u.opts.Version,
		AvailableVersion: rel.Version,
		ReleaseURL:       releaseURL(rel, u.opts.ReleaseRepository),
		ReleaseNotes:     rel.Notes,
		Installable:      true,
		CheckedAt:        checkedAt,
		Channel:          "stable",
	}
	u.storeLast(status)
	return status, nil
}

// OpenReleasePage opens the most recent release page in the system browser.
func (u *WailsUpdater) OpenReleasePage() error {
	if u == nil {
		return ErrReleasePageUnavailable
	}
	url := u.Status().ReleaseURL
	if url == "" {
		repo := strings.TrimSpace(u.opts.ReleaseRepository)
		if repo == "" {
			return ErrReleasePageUnavailable
		}
		url = "https://github.com/" + repo + "/releases"
	}
	if u.opts.OpenURL == nil {
		return ErrNoBrowserOpener
	}
	if err := u.opts.OpenURL(url); err != nil {
		return fmt.Errorf("system: open release page: %w", err)
	}
	return nil
}

func (u *WailsUpdater) storeLast(status UpdateStatus) {
	u.mu.Lock()
	u.last = status
	u.mu.Unlock()
}

func mapWailsState(state wailsupdater.State) string {
	switch state {
	case wailsupdater.StateUnconfigured:
		return StateDisabled
	case wailsupdater.StateIdle:
		return StateIdle
	case wailsupdater.StateChecking:
		return StateChecking
	case wailsupdater.StateUpToDate:
		return StateUpToDate
	case wailsupdater.StateAvailable:
		return StateAvailable
	case wailsupdater.StateDownloading:
		return StateDownloading
	case wailsupdater.StateVerifying, wailsupdater.StateInstalling, wailsupdater.StateReady:
		return StateDownloaded
	case wailsupdater.StateError:
		return StateError
	default:
		return StateIdle
	}
}

func releaseURL(rel *wailsupdater.Release, repository string) string {
	if rel == nil {
		return ""
	}
	if rel.Metadata != nil {
		if url, ok := rel.Metadata["github.release.htmlURL"].(string); ok && url != "" {
			return url
		}
		if tag, ok := rel.Metadata["github.release.tag"].(string); ok && tag != "" && repository != "" {
			return "https://github.com/" + repository + "/releases/tag/" + tag
		}
	}
	if repository != "" && rel.Version != "" {
		tag := rel.Version
		if !strings.HasPrefix(tag, "v") {
			tag = "v" + tag
		}
		return "https://github.com/" + repository + "/releases/tag/" + tag
	}
	return ""
}
