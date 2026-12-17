package services

import (
	"context"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
)

// UpdateInstallResult mirrors UpdateInstallOutputSchema.
type UpdateInstallResult struct {
	OK bool `json:"ok"`
}

// UpdateInstaller is implemented by updaters that can apply a downloaded
// release. Disabled or check-only updaters leave InstallUpdate as a no-op.
type UpdateInstaller interface {
	Install(ctx context.Context) error
}

// InstallUpdate applies the available update when the updater supports it.
// Disabled updaters report {ok:false} without failing, matching the legacy
// daemon behavior.
func (s *SystemService) InstallUpdate() (UpdateInstallResult, error) {
	if s == nil || s.updater == nil {
		return UpdateInstallResult{OK: false}, nil
	}
	status := s.updater.Status()
	if status.State == system.StateDisabled || !status.Installable {
		return UpdateInstallResult{OK: false}, nil
	}
	installer, ok := s.updater.(UpdateInstaller)
	if !ok {
		return UpdateInstallResult{OK: false}, nil
	}
	if err := installer.Install(context.Background()); err != nil {
		return UpdateInstallResult{OK: false}, apperr.New(apperr.CodeInternal, err.Error())
	}
	return UpdateInstallResult{OK: true}, nil
}
