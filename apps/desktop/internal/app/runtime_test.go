package app

import (
	"context"
	"net"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
)

func TestRuntimeWiringStartsAndStops(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	dir := t.TempDir()
	p := paths.Resolve("linux", map[string]string{"XDG_DATA_HOME": dir}, "/home/test")
	a, err := New(Config{Version: "0.2.0", Paths: p, EnableRuntime: true, ChannelPort: port})
	if err != nil {
		t.Fatal(err)
	}
	if a.DB() == nil || a.TaskEngine() == nil || a.Channel() == nil {
		t.Fatalf("runtime not wired: %+v", a)
	}
	for _, messageType := range []string{"collect.result", "task.accepted", "task.completed", "task.failed"} {
		if !a.Channel().Router().HasHandler(messageType) {
			t.Fatalf("channel router is missing handler for %s", messageType)
		}
	}
	if err := a.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := a.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestRuntimeRoutesDesktopFocusToHandler(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	dir := t.TempDir()
	p := paths.Resolve("linux", map[string]string{"XDG_DATA_HOME": dir}, "/home/test")
	a, err := New(Config{Version: "0.2.0", Paths: p, EnableRuntime: true, ChannelPort: port})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := a.Shutdown(context.Background()); err != nil {
			t.Fatal(err)
		}
	}()

	focused := 0
	a.SetDesktopFocusHandler(func() { focused++ })
	now := time.Now().UTC().Format(time.RFC3339)
	envelope := channel.MessageEnvelope{
		ID:        "focus-1",
		Version:   "1",
		Type:      "desktop.focus",
		Timestamp: now,
		Source:    "extension",
		Target:    "desktop",
		Data:      []byte("{}"),
	}
	if err := a.Channel().Router().Dispatch(context.Background(), nil, envelope); err != nil {
		t.Fatalf("dispatch desktop.focus: %v", err)
	}
	if focused != 1 {
		t.Fatalf("expected focus handler to run once, got %d", focused)
	}
}
