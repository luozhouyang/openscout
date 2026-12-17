//go:build windows

package autostart

import (
	"errors"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	runRegistryKey = `Software\Microsoft\Windows\CurrentVersion\Run`
)

func (b *systemBackend) Enabled() (bool, error) {
	if !b.supported() {
		return false, ErrUnsupported
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, runRegistryKey, registry.QUERY_VALUE)
	if err != nil {
		return false, err
	}
	defer key.Close()
	_, _, err = key.GetStringValue(b.valueName())
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (b *systemBackend) Set(enabled bool) error {
	if !b.supported() {
		return ErrUnsupported
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, runRegistryKey, registry.SET_VALUE|registry.QUERY_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	if !enabled {
		if err := key.DeleteValue(b.valueName()); errors.Is(err, registry.ErrNotExist) {
			return nil
		} else if err != nil {
			return err
		}
		return nil
	}
	return key.SetStringValue(b.valueName(), b.commandLine())
}

func (b *systemBackend) valueName() string {
	if b.app != nil && b.app.Name != "" {
		return b.app.Name
	}
	return "OpenScout"
}

func (b *systemBackend) commandLine() string {
	if b.app == nil || len(b.app.Exec) == 0 {
		return ""
	}
	parts := make([]string, 0, len(b.app.Exec))
	for _, arg := range b.app.Exec {
		parts = append(parts, `"`+strings.ReplaceAll(arg, `"`, `\"`)+`"`)
	}
	return strings.Join(parts, " ")
}
