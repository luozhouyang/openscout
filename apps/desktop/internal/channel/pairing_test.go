package channel

import (
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func receiveDecision(t *testing.T, ch <-chan PairingDecision) PairingDecision {
	t.Helper()
	select {
	case d := <-ch:
		return d
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for pairing decision")
		return PairingDecision{}
	}
}

func TestPairingManagerHelloWithoutTokenRequestsPairing(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "channel", "state.json"))
	sink := &recordSink{}
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	m := NewPairingManager(PairingOptions{
		Store:    store,
		Events:   sink,
		Now:      func() time.Time { return now },
		CreateID: func() string { return "req-fixed" },
	})
	if err := m.Load(); err != nil {
		t.Fatal(err)
	}
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Kind != OutcomePairing {
		t.Fatalf("kind=%s, want pairing", outcome.Kind)
	}
	frame, ok := outcome.Frame.(ChannelPairing)
	if !ok {
		t.Fatalf("frame=%T, want ChannelPairing", outcome.Frame)
	}
	if frame.Type != "channel.pairing" || frame.ProtocolVersion != 1 || frame.RequestID != "req-fixed" {
		t.Fatalf("unexpected pairing frame: %+v", frame)
	}
	events := sink.Find(PairingRequestEventName)
	if len(events) != 1 {
		t.Fatalf("pairingRequest events=%d, want 1", len(events))
	}
	req, ok := events[0].(PairingRequest)
	if !ok {
		t.Fatalf("event payload=%T, want PairingRequest", events[0])
	}
	if req.RequestID != "req-fixed" || req.ExtensionID != testExtensionID || req.ExtensionVersion != "0.1.0" {
		t.Fatalf("unexpected request event: %+v", req)
	}
	if req.RequestedAt != "2026-01-02T03:04:05.000Z" {
		t.Fatalf("requestedAt=%q", req.RequestedAt)
	}
	if pending := m.PendingRequest(); pending == nil || pending.RequestID != "req-fixed" {
		t.Fatalf("unexpected pending request: %+v", pending)
	}
	if status := m.Status(); status.Auth != "unpaired" {
		t.Fatalf("status auth=%q, want unpaired", status.Auth)
	}
	if !m.Deny("req-fixed") {
		t.Fatal("expected deny to succeed")
	}
}

func TestPairingManagerApprovePersistsAndAuthenticates(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "channel", "state.json"))
	if err := store.Write(ChannelState{Version: 1, LegacyCleanupVersion: 4}); err != nil {
		t.Fatal(err)
	}
	m := NewPairingManager(PairingOptions{Store: store})
	if err := m.Load(); err != nil {
		t.Fatal(err)
	}
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.2.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Kind != OutcomePairing {
		t.Fatalf("kind=%s, want pairing", outcome.Kind)
	}
	reqID := outcome.Request.RequestID
	ok, err := m.RespondPairing(reqID, true)
	if err != nil || !ok {
		t.Fatalf("approve ok=%v err=%v", ok, err)
	}
	decision := receiveDecision(t, outcome.Decision)
	if !decision.Approved || !ValidToken(decision.Token) || decision.Reason != "approved" {
		t.Fatalf("unexpected decision: %+v", decision)
	}
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Version != 1 || state.LegacyCleanupVersion != 4 {
		t.Fatalf("unexpected version fields: %+v", state)
	}
	if state.ExtensionID != testExtensionID || state.ExtensionVersion != "0.2.0" || state.Token != decision.Token {
		t.Fatalf("unexpected persisted state: %+v", state)
	}
	if !ValidToken(state.Token) || state.PairedAt == "" || state.LastSeenAt == "" {
		t.Fatalf("incomplete persisted state: %+v", state)
	}
	status := m.Status()
	if status.Auth != "paired" || status.ExtensionID != testExtensionID || status.ExtensionVersion != "0.2.0" {
		t.Fatalf("unexpected status: %+v", status)
	}
	if m.PendingRequest() != nil {
		t.Fatal("pending request should be cleared")
	}

	ready, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.2.0",
		Token:            decision.Token,
	})
	if err != nil {
		t.Fatal(err)
	}
	if ready.Kind != OutcomeReady {
		t.Fatalf("kind=%s, want ready", ready.Kind)
	}
	readyFrame, ok := ready.Frame.(ChannelReady)
	if !ok || readyFrame.Type != "channel.ready" || readyFrame.ProtocolVersion != 1 || readyFrame.MinProtocolVersion != 1 {
		t.Fatalf("unexpected ready frame: %#v", ready.Frame)
	}

	wrong, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.2.0",
		Token:            testOtherToken,
	})
	if err != nil {
		t.Fatal(err)
	}
	if wrong.Kind != OutcomeError || wrong.ErrorCode != ErrorAuthFailed || wrong.CloseCode != 4001 {
		t.Fatalf("unexpected wrong token outcome: %+v", wrong)
	}

	mismatch, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  2,
		ExtensionVersion: "0.2.0",
		Token:            decision.Token,
	})
	if err != nil {
		t.Fatal(err)
	}
	if mismatch.Kind != OutcomeError || mismatch.ErrorCode != ErrorProtocolMismatch || mismatch.CloseCode != 4002 {
		t.Fatalf("unexpected mismatch outcome: %+v", mismatch)
	}
}

func TestPairingManagerRepairReplacesStaleToken(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(pairedState(testExtensionID, testToken)); err != nil {
		t.Fatal(err)
	}
	m := NewPairingManager(PairingOptions{Store: store})
	if err := m.Load(); err != nil {
		t.Fatal(err)
	}
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            testOtherToken,
		Repair:           true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Kind != OutcomePairing {
		t.Fatalf("kind=%s, want pairing", outcome.Kind)
	}
	if _, err := m.RespondPairing(outcome.Request.RequestID, true); err != nil {
		t.Fatal(err)
	}
	decision := receiveDecision(t, outcome.Decision)
	if !decision.Approved || decision.Token == testToken {
		t.Fatalf("expected replacement token, got %+v", decision)
	}
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Token != decision.Token {
		t.Fatalf("state token not replaced")
	}
}

func TestPairingManagerDeny(t *testing.T) {
	sink := &recordSink{}
	m := NewPairingManager(PairingOptions{Events: sink})
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !m.Deny(outcome.Request.RequestID) {
		t.Fatal("expected deny to return true")
	}
	if m.Deny(outcome.Request.RequestID) {
		t.Fatal("second deny should return false")
	}
	decision := receiveDecision(t, outcome.Decision)
	if decision.Approved || decision.Reason != "denied" {
		t.Fatalf("unexpected decision: %+v", decision)
	}
	if status := m.Status(); status.Auth != "unpaired" {
		t.Fatalf("auth=%q after deny", status.Auth)
	}
}

func TestPairingManagerTimeout(t *testing.T) {
	m := NewPairingManager(PairingOptions{PendingTimeout: 30 * time.Millisecond})
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	decision := receiveDecision(t, outcome.Decision)
	if decision.Approved || decision.Reason != "timeout" {
		t.Fatalf("unexpected decision: %+v", decision)
	}
	waitUntil(t, time.Second, func() bool { return m.PendingRequest() == nil }, "pending request cleared after timeout")
}

func TestPairingManagerRateLimit(t *testing.T) {
	fixed := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	m := NewPairingManager(PairingOptions{Now: func() time.Time { return fixed }})
	for i := 0; i < DefaultRateLimitMax; i++ {
		outcome, err := m.HandleHello(testExtensionID, ChannelHello{
			Type:             "channel.hello",
			ProtocolVersion:  1,
			ExtensionVersion: "0.1.0",
		})
		if err != nil {
			t.Fatal(err)
		}
		if outcome.Kind != OutcomePairing {
			t.Fatalf("attempt %d kind=%s, want pairing", i, outcome.Kind)
		}
		if !m.Deny(outcome.Request.RequestID) {
			t.Fatalf("attempt %d deny failed", i)
		}
	}
	limited, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if limited.Kind != OutcomeError || limited.ErrorCode != ErrorRateLimited || limited.CloseCode != 4009 {
		t.Fatalf("unexpected limited outcome: %+v", limited)
	}
}

func TestPairingManagerRevoke(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(ChannelState{Version: 1, LegacyCleanupVersion: 2}); err != nil {
		t.Fatal(err)
	}
	var hooks atomic.Int32
	m := NewPairingManager(PairingOptions{Store: store})
	m.SetRevokeHook(func() { hooks.Add(1) })
	if err := m.Load(); err != nil {
		t.Fatal(err)
	}
	outcome, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.RespondPairing(outcome.Request.RequestID, true); err != nil {
		t.Fatal(err)
	}
	decision := receiveDecision(t, outcome.Decision)
	if !decision.Approved {
		t.Fatal("expected approval")
	}

	revoked, err := m.Revoke()
	if err != nil || !revoked {
		t.Fatalf("revoke revoked=%v err=%v", revoked, err)
	}
	if hooks.Load() != 1 {
		t.Fatalf("revoke hook calls=%d, want 1", hooks.Load())
	}
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Version != 1 || state.LegacyCleanupVersion != 2 || state.ExtensionID != "" || state.Token != "" {
		t.Fatalf("unexpected state after revoke: %+v", state)
	}
	if status := m.Status(); status.Auth != "unpaired" {
		t.Fatalf("auth=%q after revoke", status.Auth)
	}

	after, err := m.HandleHello(testExtensionID, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            decision.Token,
	})
	if err != nil {
		t.Fatal(err)
	}
	if after.Kind == OutcomeReady {
		t.Fatal("revoked token must not authenticate")
	}
	if after.Kind == OutcomePairing && after.Request != nil {
		_ = m.Deny(after.Request.RequestID)
	}
}

func TestServerPairingApproveReadyAndRevoke(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "channel", "state.json"))
	sink := &recordSink{}
	s := startTestServer(t, Options{State: store, Events: sink}, func(o *Options) {
		o.PairingTimeout = 5 * time.Second
	})

	if health := fetchHealth(t, s); health.Auth != "unpaired" || health.Service != ServiceName {
		t.Fatalf("unexpected initial health: %+v", health)
	}

	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})

	pairingFrame := mustReadFrame(t, conn)
	if pairingFrame["type"] != "channel.pairing" {
		t.Fatalf("expected channel.pairing, got %v", pairingFrame)
	}
	requestID, _ := pairingFrame["requestId"].(string)
	if requestID == "" {
		t.Fatalf("missing requestId: %v", pairingFrame)
	}
	eventPayload, ok := sink.WaitFor(PairingRequestEventName, 2*time.Second)
	if !ok {
		t.Fatal("missing extension.pairingRequest event")
	}
	eventReq, ok := eventPayload.(PairingRequest)
	if !ok || eventReq.RequestID != requestID || eventReq.ExtensionID != testExtensionID {
		t.Fatalf("unexpected pairing event: %#v", eventPayload)
	}

	approved, err := s.Pairing().RespondPairing(requestID, true)
	if err != nil || !approved {
		t.Fatalf("approve approved=%v err=%v", approved, err)
	}
	pairedFrame := mustReadFrame(t, conn)
	if pairedFrame["type"] != "channel.paired" {
		t.Fatalf("expected channel.paired, got %v", pairedFrame)
	}
	token, _ := pairedFrame["token"].(string)
	if !ValidToken(token) || pairedFrame["protocolVersion"] != float64(1) || pairedFrame["minProtocolVersion"] != float64(1) {
		t.Fatalf("unexpected paired frame: %v", pairedFrame)
	}
	state, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if state.Token != token || state.ExtensionID != testExtensionID || state.LegacyCleanupVersion != 0 {
		t.Fatalf("unexpected persisted state: %+v", state)
	}
	waitUntil(t, 2*time.Second, func() bool { return s.Status().Connected }, "connection authenticated")
	if health := fetchHealth(t, s); health.Auth != "paired" {
		t.Fatalf("health auth=%q, want paired", health.Auth)
	}
	_ = conn.Close(websocket.StatusNormalClosure, "")

	conn2 := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn2, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            token,
	})
	readyFrame := mustReadFrame(t, conn2)
	if readyFrame["type"] != "channel.ready" || readyFrame["protocolVersion"] != float64(1) {
		t.Fatalf("expected channel.ready, got %v", readyFrame)
	}
	waitUntil(t, 2*time.Second, func() bool { return s.Status().Connected }, "second connection authenticated")

	revoked, err := s.RevokePairing()
	if err != nil || !revoked {
		t.Fatalf("revoke revoked=%v err=%v", revoked, err)
	}
	expectErrorFrame(t, conn2, ErrorRevoked)
	expectCloseStatus(t, conn2, websocket.StatusCode(4004))
	waitUntil(t, 2*time.Second, func() bool { return s.Pairing().Status().Auth == "unpaired" }, "pairing unpaired after revoke")

	conn3 := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn3, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            token,
	})
	afterRevoke := mustReadFrame(t, conn3)
	if afterRevoke["type"] != "channel.pairing" {
		t.Fatalf("expected revoked token to fall back to pairing, got %v", afterRevoke)
	}
	if reqID, _ := afterRevoke["requestId"].(string); reqID != "" {
		_, _ = s.Pairing().RespondPairing(reqID, false)
	}
}

func TestServerPairingDeny(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	s := startTestServer(t, Options{State: store}, func(o *Options) { o.PairingTimeout = 5 * time.Second })
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})
	pairingFrame := mustReadFrame(t, conn)
	requestID, _ := pairingFrame["requestId"].(string)
	ok, err := s.Pairing().RespondPairing(requestID, false)
	if err != nil || !ok {
		t.Fatalf("deny ok=%v err=%v", ok, err)
	}
	expectErrorFrame(t, conn, ErrorPairingDenied)
	expectCloseStatus(t, conn, websocket.StatusCode(4003))
}

func TestServerRejectsWrongToken(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(pairedState(testExtensionID, testToken)); err != nil {
		t.Fatal(err)
	}
	s := startTestServer(t, Options{State: store}, nil)
	if health := fetchHealth(t, s); health.Auth != "paired" {
		t.Fatalf("health auth=%q, want paired", health.Auth)
	}
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            testOtherToken,
	})
	expectErrorFrame(t, conn, ErrorAuthFailed)
	expectCloseStatus(t, conn, websocket.StatusCode(4001))
}

func TestServerProtocolMismatch(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	s := startTestServer(t, Options{State: store}, nil)
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  ProtocolVersion + 1,
		ExtensionVersion: "0.1.0",
	})
	expectErrorFrame(t, conn, ErrorProtocolMismatch)
	expectCloseStatus(t, conn, websocket.StatusCode(4002))
}

func TestServerRateLimitedPairing(t *testing.T) {
	fixed := time.Now().UTC()
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	s := startTestServer(t, Options{
		State: store,
		Pairing: NewPairingManager(PairingOptions{
			Store:          store,
			Now:            func() time.Time { return fixed },
			PendingTimeout: 5 * time.Second,
		}),
	}, nil)
	for i := 0; i < DefaultRateLimitMax; i++ {
		conn := dialServer(t, s, extOrigin(testExtensionID))
		writeJSON(t, conn, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})
		frame := mustReadFrame(t, conn)
		if frame["type"] != "channel.pairing" {
			t.Fatalf("attempt %d expected pairing, got %v", i, frame)
		}
		reqID, _ := frame["requestId"].(string)
		if _, err := s.Pairing().RespondPairing(reqID, false); err != nil {
			t.Fatal(err)
		}
		expectErrorFrame(t, conn, ErrorPairingDenied)
		expectCloseStatus(t, conn, websocket.StatusCode(4003))
	}
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})
	expectErrorFrame(t, conn, ErrorRateLimited)
	expectCloseStatus(t, conn, websocket.StatusCode(4009))
}

func TestServerRevokeWhilePending(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	s := startTestServer(t, Options{State: store}, func(o *Options) { o.PairingTimeout = 5 * time.Second })
	conn := dialServer(t, s, extOrigin(testExtensionID))
	writeJSON(t, conn, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})
	_ = mustReadFrame(t, conn)
	if _, err := s.RevokePairing(); err != nil {
		t.Fatal(err)
	}
	expectErrorFrame(t, conn, ErrorPairingDenied)
	expectCloseStatus(t, conn, websocket.StatusCode(4003))
}
