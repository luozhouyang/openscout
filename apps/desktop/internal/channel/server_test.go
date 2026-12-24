package channel

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func fetchHealth(t *testing.T, s *Server) ChannelHealth {
	t.Helper()
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get("http://" + s.Addr() + ChannelHealthPath)
	if err != nil {
		t.Fatalf("GET /health: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health status=%d", resp.StatusCode)
	}
	var health ChannelHealth
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	return health
}

func TestHealthEndpoint(t *testing.T) {
	s := NewServer(Options{Host: "127.0.0.1", Port: 0, Version: "0.2.0", Auth: "unpaired"})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content-type=%q", ct)
	}
	var health ChannelHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if health.Service != "openscout" || health.ProtocolVersion != 1 || health.MinProtocolVersion != 1 {
		t.Fatalf("unexpected health: %+v", health)
	}
	if health.AppVersion != "0.2.0" || health.Auth != "unpaired" {
		t.Fatalf("unexpected health fields: %+v", health)
	}
}

func TestHealthEndpointPairedAuthOption(t *testing.T) {
	s := NewServer(Options{Host: "127.0.0.1", Port: 0, Version: "0.2.0", Auth: "paired"})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	var health ChannelHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if health.Auth != "paired" {
		t.Fatalf("auth=%q, want paired", health.Auth)
	}
}

func TestHealthOriginFiltering(t *testing.T) {
	s := NewServer(Options{Host: "127.0.0.1", Port: 0, Version: "0.2.0", Auth: "unpaired"})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set("Origin", extOrigin(testExtensionID))
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("extension origin status=%d", rec.Code)
	}

	bad := httptest.NewRequest(http.MethodGet, "/health", nil)
	bad.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, bad)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bad origin status=%d, want 403", rec.Code)
	}
}

func TestServerRejectsNonLoopbackHost(t *testing.T) {
	s := NewServer(Options{Host: "0.0.0.0", Port: 0, Version: "0.2.0"})
	if err := s.Start(context.Background()); err == nil {
		t.Fatal("expected non-loopback host to be rejected")
	}
	if s.Addr() != "" {
		t.Fatalf("expected no listener, addr=%q", s.Addr())
	}
}

func TestServerStartStopAndAddr(t *testing.T) {
	s := NewServer(Options{Host: "127.0.0.1", Port: 0, Version: "0.2.0", Auth: "unpaired"})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	host, _, err := net.SplitHostPort(s.Addr())
	if err != nil {
		t.Fatal(err)
	}
	if host != "127.0.0.1" {
		t.Fatalf("host=%q, want 127.0.0.1", host)
	}
	health := fetchHealth(t, s)
	if health.Service != ServiceName || health.AppVersion != "0.2.0" {
		t.Fatalf("unexpected health: %+v", health)
	}
	stopCtx, stopCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer stopCancel()
	if err := s.Stop(stopCtx); err != nil {
		t.Fatal(err)
	}
	if err := s.Stop(context.Background()); err != nil {
		t.Fatalf("second stop: %v", err)
	}
	client := &http.Client{Timeout: 300 * time.Millisecond}
	if resp, err := client.Get("http://" + s.Addr() + ChannelHealthPath); err == nil {
		resp.Body.Close()
		t.Fatal("expected health request to fail after stop")
	}
}

func TestWSAcceptsConnection(t *testing.T) {
	s := startTestServer(t, Options{}, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws://"+s.Addr()+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	waitUntil(t, 2*time.Second, func() bool { return s.ConnectionCount() == 1 }, "connection registered")
}

func TestWSRejectsNonExtensionOrigin(t *testing.T) {
	s := startTestServer(t, Options{}, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	headers := http.Header{"Origin": []string{"https://evil.example"}}
	conn, resp, err := websocket.Dial(ctx, "ws://"+s.Addr()+"/ws", &websocket.DialOptions{HTTPHeader: headers})
	if err == nil {
		_ = conn.Close(websocket.StatusNormalClosure, "")
		t.Fatal("expected origin rejection")
	}
	if resp != nil && resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status=%d, want 403", resp.StatusCode)
	}
}

func TestServerStopClosesConnections(t *testing.T) {
	s := NewServer(Options{Host: "127.0.0.1", Port: 0, Version: "0.2.0", Auth: "unpaired"})
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	conn := dialServer(t, s, extOrigin(testExtensionID))
	waitUntil(t, 2*time.Second, func() bool { return s.ConnectionCount() == 1 }, "connection registered")
	stopCtx, stopCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer stopCancel()
	if err := s.Stop(stopCtx); err != nil {
		t.Fatal(err)
	}
	readCtx, readCancel := context.WithTimeout(context.Background(), time.Second)
	defer readCancel()
	if _, _, err := conn.Read(readCtx); err == nil {
		t.Fatal("expected connection to be closed by server stop")
	}
}

func TestServerSupportsFeature(t *testing.T) {
	s := NewServer(Options{
		Host:     "127.0.0.1",
		Version:  "0.2.0",
		Features: []string{FeatureTaskExecutionV2},
	})
	if !s.SupportsFeature(FeatureTaskExecutionV2) {
		t.Fatal("expected negotiated feature to be reported")
	}
	if s.SupportsFeature(FeatureResultBatchV2) {
		t.Fatal("unexpected unnegotiated feature")
	}
	var nilServer *Server
	if nilServer.SupportsFeature(FeatureTaskExecutionV2) {
		t.Fatal("nil server must not report features")
	}
}
