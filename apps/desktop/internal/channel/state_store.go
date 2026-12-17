package channel

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// ChannelState mirrors apps/daemon/src/channel/state-store.ts so existing
// daemon channel state files remain readable without migration.
type ChannelState struct {
	Version              int    `json:"version"`
	LegacyCleanupVersion int    `json:"legacyCleanupVersion"`
	ExtensionID          string `json:"extensionId,omitempty"`
	ExtensionVersion     string `json:"extensionVersion,omitempty"`
	Token                string `json:"token,omitempty"`
	PairedAt             string `json:"pairedAt,omitempty"`
	LastSeenAt           string `json:"lastSeenAt,omitempty"`
}

func DefaultChannelState() ChannelState {
	return ChannelState{Version: 1, LegacyCleanupVersion: 0}
}

// DefaultStatePath returns the legacy daemon-compatible channel state path.
func DefaultStatePath(userDataDir string) string {
	return filepath.Join(userDataDir, "channel", "state.json")
}

type StateStore struct {
	path string
	mu   sync.Mutex
}

func NewStateStore(path string) *StateStore {
	return &StateStore{path: path}
}

func (s *StateStore) Path() string {
	if s == nil {
		return ""
	}
	return s.path
}

func (s *StateStore) Read() (ChannelState, error) {
	if s == nil || s.path == "" {
		return DefaultChannelState(), nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultChannelState(), nil
		}
		return ChannelState{}, fmt.Errorf("channel: unable to read state at %s: %w", s.path, err)
	}

	state, valid, err := parseChannelState(raw)
	if err != nil {
		// JSON syntax or schema issues are quarantined just like the TS store.
		if qerr := s.quarantineLocked(); qerr != nil {
			return ChannelState{}, qerr
		}
		return DefaultChannelState(), nil
	}
	if !valid {
		if qerr := s.quarantineLocked(); qerr != nil {
			return ChannelState{}, qerr
		}
		return DefaultChannelState(), nil
	}
	return state, nil
}

func parseChannelState(raw []byte) (ChannelState, bool, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return ChannelState{}, false, err
	}
	versionRaw, ok := fields["version"]
	if !ok || !json.Valid(versionRaw) {
		return ChannelState{}, false, nil
	}
	var version int
	if err := json.Unmarshal(versionRaw, &version); err != nil || version != 1 {
		return ChannelState{}, false, nil
	}
	legacyRaw, ok := fields["legacyCleanupVersion"]
	if !ok {
		return ChannelState{}, false, nil
	}
	var legacy int
	if err := json.Unmarshal(legacyRaw, &legacy); err != nil {
		return ChannelState{}, false, nil
	}
	for _, key := range []string{"extensionId", "extensionVersion", "token", "pairedAt", "lastSeenAt"} {
		if value, exists := fields[key]; exists {
			var str string
			if err := json.Unmarshal(value, &str); err != nil || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
				return ChannelState{}, false, nil
			}
		}
	}
	var state ChannelState
	if err := json.Unmarshal(raw, &state); err != nil {
		return ChannelState{}, false, err
	}
	state.Version = 1
	return state, true, nil
}

func (s *StateStore) Write(state ChannelState) error {
	if s == nil || s.path == "" {
		return errors.New("channel: state store path is not configured")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if state.Version == 0 {
		state.Version = 1
	}
	if state.Version != 1 {
		return fmt.Errorf("channel: unsupported state version %d", state.Version)
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("channel: create state directory: %w", err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return fmt.Errorf("channel: chmod state directory: %w", err)
	}

	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return fmt.Errorf("channel: encode state: %w", err)
	}
	data = append(data, '\n')

	tmp, err := os.CreateTemp(dir, ".state.json.tmp-*")
	if err != nil {
		return fmt.Errorf("channel: create temp state file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("channel: chmod temp state file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("channel: write temp state file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("channel: sync temp state file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("channel: close temp state file: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		return fmt.Errorf("channel: chmod temp state file: %w", err)
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		return fmt.Errorf("channel: replace state file: %w", err)
	}
	cleanup = false
	_ = os.Chmod(s.path, 0o600)
	return nil
}

func (s *StateStore) quarantineLocked() error {
	backup := fmt.Sprintf("%s.corrupt-%d", s.path, time.Now().UnixMilli())
	if err := os.Rename(s.path, backup); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("channel: unable to quarantine corrupt state at %s: %w", s.path, err)
	}
	return nil
}
