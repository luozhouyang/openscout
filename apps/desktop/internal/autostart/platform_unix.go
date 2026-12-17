//go:build darwin || linux

package autostart

func (b *systemBackend) Enabled() (bool, error) {
	if !b.supported() {
		return false, ErrUnsupported
	}
	return b.app.IsEnabled(), nil
}

func (b *systemBackend) Set(enabled bool) error {
	if !b.supported() {
		return ErrUnsupported
	}
	if enabled {
		return b.app.Enable()
	}
	if !b.app.IsEnabled() {
		return nil
	}
	return b.app.Disable()
}
