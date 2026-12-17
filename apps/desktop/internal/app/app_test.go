package app

import (
	"context"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
)

type recStopper struct {
	name  string
	order *[]string
	err   error
}

func (r *recStopper) Shutdown(context.Context) error {
	*r.order = append(*r.order, r.name)
	return r.err
}

func TestShutdownOrder(t *testing.T) {
	var order []string
	a := &App{}
	a.AddStopper(&recStopper{name: "channel", order: &order})
	a.AddStopper(&recStopper{name: "river", order: &order})
	a.AddStopper(&recStopper{name: "db", order: &order})
	if err := a.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := []string{"channel", "river", "db"}
	if !reflect.DeepEqual(order, want) {
		t.Fatalf("got %v want %v", order, want)
	}
}

func TestShutdownContinuesAfterError(t *testing.T) {
	var order []string
	firstErr := errors.New("channel failed")
	a := &App{}
	a.AddStopper(&recStopper{name: "channel", order: &order, err: firstErr})
	a.AddStopper(&recStopper{name: "db", order: &order, err: errors.New("db failed")})
	err := a.Shutdown(context.Background())
	if !errors.Is(err, firstErr) {
		t.Fatalf("expected first error, got %v", err)
	}
	want := []string{"channel", "db"}
	if !reflect.DeepEqual(order, want) {
		t.Fatalf("got %v want %v", order, want)
	}
}

func TestShutdownIsIdempotent(t *testing.T) {
	var order []string
	a := &App{}
	a.AddStopper(&recStopper{name: "db", order: &order})
	if err := a.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := a.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(order) != 1 {
		t.Fatalf("expected one shutdown call, got %v", order)
	}
}

type ctxStopper struct{}

func (ctxStopper) Shutdown(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(2 * time.Second):
		return nil
	}
}

func TestShutdownWithTimeout(t *testing.T) {
	a := &App{}
	a.AddStopper(ctxStopper{})
	start := time.Now()
	err := a.ShutdownWithTimeout(context.Background(), 20*time.Millisecond)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline exceeded, got %v", err)
	}
	if time.Since(start) > time.Second {
		t.Fatalf("shutdown did not respect timeout")
	}
}

func TestNewEnsuresPaths(t *testing.T) {
	dir := t.TempDir()
	p := paths.Resolve("linux", map[string]string{"XDG_DATA_HOME": dir}, "/home/test")
	a, err := New(Config{Version: "0.2.0", Paths: p})
	if err != nil {
		t.Fatal(err)
	}
	if a.Config().Version != "0.2.0" {
		t.Fatalf("unexpected version: %s", a.Config().Version)
	}
	if _, err := os.Stat(p.UserData); err != nil {
		t.Fatalf("expected user data dir: %v", err)
	}
	if _, err := os.Stat(p.Database); err != nil {
		t.Fatalf("expected database dir: %v", err)
	}
}

type captureSink struct {
	name    string
	payload any
}

func (c *captureSink) Emit(name string, payload any) {
	c.name = name
	c.payload = payload
}

func TestEmitFanout(t *testing.T) {
	a := &App{}
	s1 := &captureSink{}
	s2 := &captureSink{}
	a.AddSink(s1)
	a.AddSink(s2)
	a.Emit("research.task.updated", map[string]any{"id": "t1"})
	for _, s := range []*captureSink{s1, s2} {
		if s.name != "research.task.updated" {
			t.Fatalf("unexpected event %q", s.name)
		}
	}
}

func TestStart(t *testing.T) {
	a := &App{}
	if err := a.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := a.Start(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled, got %v", err)
	}
}
