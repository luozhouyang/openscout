package channel

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

const (
	testExtensionID = "abcdefghijklmnopabcdefghijklmnop"
	testToken       = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	testOtherToken  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

type recordedEvent struct {
	Name    string
	Payload any
}

type recordSink struct {
	mu     sync.Mutex
	events []recordedEvent
}

func (s *recordSink) Emit(name string, payload any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, recordedEvent{Name: name, Payload: payload})
}

func (s *recordSink) Events() []recordedEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]recordedEvent, len(s.events))
	copy(out, s.events)
	return out
}

func (s *recordSink) Find(name string) []any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []any
	for _, ev := range s.events {
		if ev.Name == name {
			out = append(out, ev.Payload)
		}
	}
	return out
}

func (s *recordSink) WaitFor(name string, timeout time.Duration) (any, bool) {
	deadline := time.Now().Add(timeout)
	for {
		matches := s.Find(name)
		if len(matches) > 0 {
			return matches[len(matches)-1], true
		}
		if time.Now().After(deadline) {
			return nil, false
		}
		time.Sleep(5 * time.Millisecond)
	}
}

var _ events.Sink = (*recordSink)(nil)

type fakeSender struct {
	mu        sync.Mutex
	frames    []any
	closeCode int
}

func (f *fakeSender) Send(v any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.frames = append(f.frames, v)
	return nil
}

func (f *fakeSender) SendErrorAndClose(code ChannelErrorCode, message string, closeCode int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.frames = append(f.frames, NewChannelError(code, message))
	f.closeCode = closeCode
	return nil
}

func (f *fakeSender) Frames() []any {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]any, len(f.frames))
	copy(out, f.frames)
	return out
}

func (f *fakeSender) CloseCode() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closeCode
}

func (f *fakeSender) WaitFrames(n int, timeout time.Duration) ([]any, bool) {
	deadline := time.Now().Add(timeout)
	for {
		frames := f.Frames()
		if len(frames) >= n {
			return frames, true
		}
		if time.Now().After(deadline) {
			return frames, false
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func extOrigin(id string) string {
	return "chrome-extension://" + id
}

func dialServer(t *testing.T, s *Server, origin string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	opts := &websocket.DialOptions{}
	if origin != "" {
		headers := http.Header{}
		headers.Set("Origin", origin)
		opts.HTTPHeader = headers
	}
	conn, resp, err := websocket.Dial(ctx, "ws://"+s.Addr()+ChannelPath, opts)
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("dial failed (status=%d): %v", status, err)
	}
	t.Cleanup(func() {
		_ = conn.Close(websocket.StatusNormalClosure, "")
	})
	return conn
}

func writeJSON(t *testing.T, conn *websocket.Conn, v any) {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("write failed: %v", err)
	}
}

func readJSONFrame(conn *websocket.Conn, timeout time.Duration) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	typ, data, err := conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageText {
		return nil, fmt.Errorf("expected text frame, got %v", typ)
	}
	var frame map[string]any
	if err := json.Unmarshal(data, &frame); err != nil {
		return nil, err
	}
	return frame, nil
}

func mustReadFrame(t *testing.T, conn *websocket.Conn) map[string]any {
	t.Helper()
	frame, err := readJSONFrame(conn, 3*time.Second)
	if err != nil {
		t.Fatalf("read frame failed: %v", err)
	}
	return frame
}

func expectErrorFrame(t *testing.T, conn *websocket.Conn, code ChannelErrorCode) map[string]any {
	t.Helper()
	frame := mustReadFrame(t, conn)
	if frame["type"] != "channel.error" {
		t.Fatalf("expected channel.error, got %v", frame)
	}
	if frame["code"] != string(code) {
		t.Fatalf("expected error code %s, got %v", code, frame["code"])
	}
	if msg, _ := frame["message"].(string); strings.TrimSpace(msg) == "" {
		t.Fatalf("expected non-empty error message, got %v", frame)
	}
	return frame
}

func expectCloseStatus(t *testing.T, conn *websocket.Conn, want websocket.StatusCode) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		_, _, err := conn.Read(ctx)
		if err != nil {
			got := websocket.CloseStatus(err)
			if got != want {
				t.Fatalf("expected close status %d, got %d (err=%v)", want, got, err)
			}
			return
		}
	}
}

func startTestServer(t *testing.T, opts Options, mutate func(*Options)) *Server {
	t.Helper()
	if opts.Host == "" {
		opts.Host = "127.0.0.1"
	}
	if opts.Version == "" {
		opts.Version = "0.2.0"
	}
	if mutate != nil {
		mutate(&opts)
	}
	s := NewServer(opts)
	ctx, cancel := context.WithCancel(context.Background())
	if err := s.Start(ctx); err != nil {
		t.Fatalf("start server: %v", err)
	}
	t.Cleanup(func() {
		cancel()
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer stopCancel()
		_ = s.Stop(stopCtx)
	})
	return s
}

func waitUntil(t *testing.T, timeout time.Duration, cond func() bool, message string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if cond() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", message)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func pairedState(extensionID, token string) ChannelState {
	return ChannelState{
		Version:              1,
		LegacyCleanupVersion: 0,
		ExtensionID:          extensionID,
		ExtensionVersion:     "0.1.0",
		Token:                token,
		PairedAt:             "2026-01-01T00:00:00.000Z",
		LastSeenAt:           "2026-01-01T00:00:00.000Z",
	}
}
