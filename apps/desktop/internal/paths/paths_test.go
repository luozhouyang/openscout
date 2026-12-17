package paths

import (
	"path/filepath"
	"testing"
)

func TestResolveMacOS(t *testing.T) {
	p := Resolve("darwin", map[string]string{}, "/Users/alice")
	want := filepath.Join("/Users/alice", "Library", "Application Support", "OpenScout")
	if p.UserData != want {
		t.Fatalf("got %s want %s", p.UserData, want)
	}
	if p.Database != filepath.Join(want, "database") {
		t.Fatalf("unexpected database path: %s", p.Database)
	}
}

func TestResolveLinux(t *testing.T) {
	p := Resolve("linux", map[string]string{"XDG_DATA_HOME": "/data"}, "/home/a")
	if p.UserData != filepath.Join("/data", "openscout") {
		t.Fatalf("unexpected: %s", p.UserData)
	}
}

func TestResolveWindows(t *testing.T) {
	p := Resolve("windows", map[string]string{"APPDATA": `C:\Users\a\AppData\Roaming`}, `C:\Users\a`)
	if p.UserData != filepath.Join(`C:\Users\a\AppData\Roaming`, "OpenScout") {
		t.Fatalf("unexpected: %s", p.UserData)
	}
}