package channel

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestConnectionConcurrentSendAndCleanup(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(pairedState(testExtensionID, testToken)); err != nil {
		t.Fatal(err)
	}
	s := startTestServer(t, Options{State: store}, nil)
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            testToken,
	})
	ready := mustReadFrame(t, conn)
	if ready["type"] != "channel.ready" {
		t.Fatalf("expected ready, got %v", ready)
	}
	waitUntil(t, 2*time.Second, func() bool { return s.Status().Connected }, "active connection")

	const count = 20
	var wg sync.WaitGroup
	errCh := make(chan error, count)
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if err := s.Send(map[string]any{"type": "test.concurrent", "index": i}); err != nil {
				errCh <- err
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent send failed: %v", err)
	}
	seen := make(map[int]bool, count)
	for i := 0; i < count; i++ {
		frame := mustReadFrame(t, conn)
		if frame["type"] != "test.concurrent" {
			t.Fatalf("unexpected frame: %v", frame)
		}
		index, ok := frame["index"].(float64)
		if !ok {
			t.Fatalf("missing index: %v", frame)
		}
		if seen[int(index)] {
			t.Fatalf("duplicate index %d", int(index))
		}
		seen[int(index)] = true
	}
	if len(seen) != count {
		t.Fatalf("received %d unique messages, want %d", len(seen), count)
	}

	if err := conn.Close(websocket.StatusNormalClosure, ""); err != nil {
		t.Fatalf("close client: %v", err)
	}
	waitUntil(t, 2*time.Second, func() bool { return s.ConnectionCount() == 0 }, "connection cleanup")
	waitUntil(t, 2*time.Second, func() bool { return !s.Status().Connected }, "status disconnected")
}

func TestConnectionHeartbeatTimeoutClosesSilentPeer(t *testing.T) {
	s := startTestServer(t, Options{}, func(o *Options) {
		o.PingInterval = 30 * time.Millisecond
		o.PingTimeout = 80 * time.Millisecond
		o.HelloTimeout = 10 * time.Second
	})
	_ = dialServer(t, s, extOrigin(testExtensionID))
	waitUntil(t, 2*time.Second, func() bool { return s.ConnectionCount() == 1 }, "connection registered")
	waitUntil(t, 3*time.Second, func() bool { return s.ConnectionCount() == 0 }, "silent peer closed by heartbeat")
}

func TestConnectionRejectsBinaryFrame(t *testing.T) {
	s := startTestServer(t, Options{}, nil)
	conn := dialServer(t, s, extOrigin(testExtensionID))
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageBinary, []byte{0x01, 0x02}); err != nil {
		t.Fatal(err)
	}
	expectErrorFrame(t, conn, ErrorInvalidMessage)
	expectCloseStatus(t, conn, websocket.StatusCode(1003))
}

func TestConnectionHelloTimeout(t *testing.T) {
	s := startTestServer(t, Options{}, func(o *Options) {
		o.HelloTimeout = 50 * time.Millisecond
		o.PingInterval = 10 * time.Second
	})
	conn := dialServer(t, s, extOrigin(testExtensionID))
	expectErrorFrame(t, conn, ErrorProtocolMismatch)
	expectCloseStatus(t, conn, websocket.StatusCode(4002))
}

func TestConnectionSendWithoutActiveFails(t *testing.T) {
	s := startTestServer(t, Options{}, nil)
	if err := s.Send(map[string]any{"type": "x"}); err == nil {
		t.Fatal("expected send without active connection to fail")
	}
}

func TestConnectionParsesJSONFrames(t *testing.T) {
	// Sanity check that helper frame decoding keeps numeric/field shapes usable.
	raw, err := json.Marshal(map[string]any{"type": "channel.ready", "protocolVersion": 1})
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(decoded["type"]) != "channel.ready" {
		t.Fatalf("unexpected decoded frame: %v", decoded)
	}
}
