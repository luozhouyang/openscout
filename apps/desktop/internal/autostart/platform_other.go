//go:build !darwin && !linux && !windows

package autostart

func (b *systemBackend) Enabled() (bool, error) {
	return false, ErrUnsupported
}

func (b *systemBackend) Set(bool) error {
	return ErrUnsupported
}
