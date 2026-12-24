package channel

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func MustEnvelope(t *testing.T, typ string, payload any) MessageEnvelope {
	t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return MessageEnvelope{
		ID:        "env-1",
		Version:   "1",
		Type:      typ,
		Timestamp: "2026-01-01T00:00:00Z",
		Source:    "extension",
		Target:    "desktop",
		Data:      data,
	}
}

func mustEnvelopeBytes(t *testing.T, env MessageEnvelope) []byte {
	t.Helper()
	raw, err := json.Marshal(env)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

type fakeHandler struct {
	calls int
	last  MessageEnvelope
	err   error
}

func (f *fakeHandler) Handle(ctx context.Context, envelope MessageEnvelope) error {
	f.calls++
	f.last = envelope
	return f.err
}

type fakeBusinessHandler struct {
	calls int
	last  BusinessEnvelope
	err   error
}

func (f *fakeBusinessHandler) HandleBusiness(_ context.Context, envelope BusinessEnvelope) error {
	f.calls++
	f.last = envelope
	return f.err
}

func TestRouterDispatchesAllCategories(t *testing.T) {
	cases := []struct {
		msgType  string
		category string
	}{
		{"collect.result", "collect"},
		{"collect.quick", "quick"},
		{"collect.quick.request", "quick"},
		{"collect.session", "session"},
		{"social.capture.batch", "social"},
		{"social.capture.status", "social"},
		{"task.accepted", "task_events"},
		{"task.heartbeat", "task_events"},
		{"task.progress", "task_events"},
		{"task.result", "task_events"},
		{"task.completed", "task_events"},
		{"task.failed", "task_events"},
		{"task.pause.ack", "command_ack"},
		{"task.resume.ack", "command_ack"},
		{"task.cancel.ack", "command_ack"},
		{"execution.command.ack", "command_ack"},
		{"desktop.focus", "desktop_focus"},
	}
	for _, tc := range cases {
		t.Run(tc.msgType, func(t *testing.T) {
			collect := &fakeHandler{}
			quick := &fakeHandler{}
			session := &fakeHandler{}
			social := &fakeHandler{}
			tasks := &fakeHandler{}
			focus := &fakeHandler{}
			commandAck := &fakeHandler{}
			r := NewRouter(RouterDeps{
				Collect:      collect,
				Quick:        quick,
				Session:      session,
				Social:       social,
				TaskEvents:   tasks,
				DesktopFocus: focus,
				CommandAck:   commandAck,
			})
			sender := &fakeSender{}
			env := MustEnvelope(t, tc.msgType, map[string]any{"taskId": "t1"})
			if err := r.Handle(context.Background(), sender, env); err != nil {
				t.Fatal(err)
			}
			got := map[string]*fakeHandler{
				"collect":       collect,
				"quick":         quick,
				"session":       session,
				"social":        social,
				"task_events":   tasks,
				"command_ack":   commandAck,
				"desktop_focus": focus,
			}
			for name, h := range got {
				want := 0
				if name == tc.category {
					want = 1
				}
				if h.calls != want {
					t.Fatalf("handler %s calls=%d, want %d", name, h.calls, want)
				}
			}
			if got[tc.category].last.Type != tc.msgType {
				t.Fatalf("handler got type %q, want %q", got[tc.category].last.Type, tc.msgType)
			}
			if frames := sender.Frames(); len(frames) != 0 {
				t.Fatalf("unexpected frames sent: %#v", frames)
			}
		})
	}
}

func TestRouterDispatchesV2BusinessEnvelope(t *testing.T) {
	business := &fakeBusinessHandler{}
	r := NewRouter(RouterDeps{
		Business: business,
		Features: DefaultFeatures(),
	})
	sender := &fakeSender{}
	raw := []byte(`{
		"protocolVersion": 2,
		"messageId": "msg-1",
		"messageType": "task.pause.ack",
		"taskId": "task-1",
		"attemptId": "attempt-1",
		"executionId": "exec-1",
		"timestamp": "2026-01-01T00:00:00Z",
		"payload": {"commandId": "cmd-1", "status": "accepted"}
	}`)
	if err := r.Handle(context.Background(), sender, raw); err != nil {
		t.Fatal(err)
	}
	if business.calls != 1 {
		t.Fatalf("business calls=%d, want 1", business.calls)
	}
	if business.last.MessageType != "task.pause.ack" || business.last.TaskID != "task-1" ||
		business.last.AttemptID != "attempt-1" || business.last.ExecutionID != "exec-1" {
		t.Fatalf("unexpected business envelope: %+v", business.last)
	}
	if frames := sender.Frames(); len(frames) != 0 {
		t.Fatalf("unexpected frames: %#v", frames)
	}
}

func TestRouterRejectsV2WithoutNegotiatedFeature(t *testing.T) {
	business := &fakeBusinessHandler{}
	r := NewRouter(RouterDeps{
		Business: business,
		Features: []string{FeatureCollectQuick},
	})
	sender := &fakeSender{}
	env := BusinessEnvelope{
		ProtocolVersion: 2,
		MessageID:       "msg-1",
		MessageType:     "task.pause.ack",
		TaskID:          "task-1",
		AttemptID:       "attempt-1",
		ExecutionID:     "exec-1",
		Timestamp:       "2026-01-01T00:00:00Z",
		Payload:         json.RawMessage(`{"commandId":"cmd-1","status":"accepted"}`),
	}
	err := r.Handle(context.Background(), sender, env)
	if !errors.Is(err, ErrProtocolMismatch) {
		t.Fatalf("expected ErrProtocolMismatch, got %v", err)
	}
	if business.calls != 0 {
		t.Fatal("business handler must not run without feature negotiation")
	}
	frames := sender.Frames()
	if len(frames) != 1 {
		t.Fatalf("frames=%d, want 1", len(frames))
	}
	chErr, ok := frames[0].(ChannelError)
	if !ok || chErr.Code != ErrorProtocolMismatch {
		t.Fatalf("unexpected frame: %#v", frames[0])
	}
}

func TestRouterDispatchesCollectResult(t *testing.T) {
	sink := &recordSink{}
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Collect: handler, Events: sink})
	env := MustEnvelope(t, "collect.result", map[string]any{"taskId": "t1", "records": []any{}})
	if err := r.Handle(context.Background(), &fakeSender{}, env); err != nil {
		t.Fatal(err)
	}
	if handler.calls != 1 {
		t.Fatalf("expected collect handler called once, got %d", handler.calls)
	}
	if string(handler.last.Data) == "" || handler.last.ID != "env-1" {
		t.Fatalf("unexpected envelope passed to handler: %+v", handler.last)
	}
}

func TestRouterHandleRawEnvelope(t *testing.T) {
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Collect: handler})
	raw := mustEnvelopeBytes(t, MustEnvelope(t, "collect.result", map[string]any{"taskId": "t1"}))
	if err := r.Handle(context.Background(), &fakeSender{}, raw); err != nil {
		t.Fatal(err)
	}
	if handler.calls != 1 {
		t.Fatalf("calls=%d, want 1", handler.calls)
	}
}

func TestRouterRejectsMalformedAndUnexpected(t *testing.T) {
	t.Run("malformed-raw", func(t *testing.T) {
		handler := &fakeHandler{}
		r := NewRouter(RouterDeps{Collect: handler})
		sender := &fakeSender{}
		err := r.Handle(context.Background(), sender, []byte("{not json"))
		if !errors.Is(err, ErrInvalidMessage) {
			t.Fatalf("expected ErrInvalidMessage, got %v", err)
		}
		assertInvalidFrame(t, sender)
		if handler.calls != 0 {
			t.Fatalf("handler should not be called")
		}
	})

	t.Run("unknown-type", func(t *testing.T) {
		handler := &fakeHandler{}
		r := NewRouter(RouterDeps{Collect: handler})
		sender := &fakeSender{}
		env := MustEnvelope(t, "totally.unknown", map[string]any{})
		err := r.Handle(context.Background(), sender, env)
		if !errors.Is(err, ErrInvalidMessage) {
			t.Fatalf("expected ErrInvalidMessage, got %v", err)
		}
		assertInvalidFrame(t, sender)
	})

	t.Run("unconfigured-handler", func(t *testing.T) {
		r := NewRouter(RouterDeps{})
		sender := &fakeSender{}
		err := r.Handle(context.Background(), sender, MustEnvelope(t, "collect.result", map[string]any{}))
		if !errors.Is(err, ErrInvalidMessage) {
			t.Fatalf("expected ErrInvalidMessage, got %v", err)
		}
		assertInvalidFrame(t, sender)
	})

	t.Run("wrong-endpoints", func(t *testing.T) {
		handler := &fakeHandler{}
		r := NewRouter(RouterDeps{Collect: handler})
		sender := &fakeSender{}
		env := MustEnvelope(t, "collect.result", map[string]any{})
		env.Source = "desktop"
		err := r.Handle(context.Background(), sender, env)
		if !errors.Is(err, ErrInvalidMessage) {
			t.Fatalf("expected ErrInvalidMessage, got %v", err)
		}
		assertInvalidFrame(t, sender)
		if handler.calls != 0 {
			t.Fatalf("handler should not be called")
		}
	})

	t.Run("non-object-payload", func(t *testing.T) {
		handler := &fakeHandler{}
		r := NewRouter(RouterDeps{Collect: handler})
		sender := &fakeSender{}
		env := MustEnvelope(t, "collect.result", []any{1, 2})
		err := r.Handle(context.Background(), sender, env)
		if !errors.Is(err, ErrInvalidMessage) {
			t.Fatalf("expected ErrInvalidMessage, got %v", err)
		}
		assertInvalidFrame(t, sender)
	})

	t.Run("handler-error", func(t *testing.T) {
		handler := &fakeHandler{err: errors.New("boom")}
		r := NewRouter(RouterDeps{Collect: handler})
		sender := &fakeSender{}
		err := r.Handle(context.Background(), sender, MustEnvelope(t, "collect.result", map[string]any{}))
		if err == nil {
			t.Fatal("expected handler error")
		}
		frames := sender.Frames()
		if len(frames) != 1 {
			t.Fatalf("frames=%d, want 1", len(frames))
		}
		if chErr, ok := frames[0].(ChannelError); !ok || chErr.Code != ErrorInvalidMessage || chErr.Type != "channel.error" {
			t.Fatalf("unexpected frame: %#v", frames[0])
		}
	})
}

func assertInvalidFrame(t *testing.T, sender *fakeSender) {
	t.Helper()
	frames := sender.Frames()
	if len(frames) != 1 {
		t.Fatalf("frames=%d, want 1", len(frames))
	}
	chErr, ok := frames[0].(ChannelError)
	if !ok {
		t.Fatalf("frame type=%T, want ChannelError", frames[0])
	}
	if chErr.Type != "channel.error" || chErr.Code != ErrorInvalidMessage || chErr.Message == "" {
		t.Fatalf("unexpected error frame: %+v", chErr)
	}
}

func TestSessionRequiresHelloFirst(t *testing.T) {
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Collect: handler})
	sender := &fakeSender{}
	pairing := NewPairingManager(PairingOptions{})
	session := NewSession(r, pairing, sender, testExtensionID, nil)
	raw := mustEnvelopeBytes(t, MustEnvelope(t, "collect.result", map[string]any{"taskId": "t1"}))
	err := session.HandleRaw(context.Background(), raw)
	if !errors.Is(err, ErrSessionClosed) {
		t.Fatalf("expected ErrSessionClosed, got %v", err)
	}
	if session.Authenticated() {
		t.Fatal("session must not be authenticated")
	}
	assertInvalidFrame(t, sender)
	if sender.CloseCode() != 4002 {
		t.Fatalf("close code=%d, want 4002", sender.CloseCode())
	}
	if handler.calls != 0 {
		t.Fatalf("handler should not be called")
	}
}

func TestSessionRejectsClientPairingAsFirstFrame(t *testing.T) {
	r := NewRouter(RouterDeps{})
	sender := &fakeSender{}
	pairing := NewPairingManager(PairingOptions{})
	session := NewSession(r, pairing, sender, testExtensionID, nil)
	raw := readFixture(t, "pairing-valid.json")
	if err := session.HandleRaw(context.Background(), raw); !errors.Is(err, ErrSessionClosed) {
		t.Fatalf("expected ErrSessionClosed, got %v", err)
	}
	assertInvalidFrame(t, sender)
}

func TestSessionRejectsMalformedAndInvalidTokenHello(t *testing.T) {
	for name, raw := range map[string][]byte{
		"not-json":      []byte("{"),
		"bad-token":     mustJSON(t, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0", Token: "not-a-token"}),
		"empty-version": mustJSON(t, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: ""}),
	} {
		t.Run(name, func(t *testing.T) {
			r := NewRouter(RouterDeps{})
			sender := &fakeSender{}
			pairing := NewPairingManager(PairingOptions{})
			session := NewSession(r, pairing, sender, testExtensionID, nil)
			if err := session.HandleRaw(context.Background(), raw); !errors.Is(err, ErrSessionClosed) {
				t.Fatalf("expected ErrSessionClosed, got %v", err)
			}
			assertInvalidFrame(t, sender)
			if sender.CloseCode() != 4002 {
				t.Fatalf("close code=%d, want 4002", sender.CloseCode())
			}
		})
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestSessionHelloWithValidTokenSendsReadyAndRoutes(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(pairedState(testExtensionID, testToken)); err != nil {
		t.Fatal(err)
	}
	pairing := NewPairingManager(PairingOptions{Store: store})
	if err := pairing.Load(); err != nil {
		t.Fatal(err)
	}
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Collect: handler})
	sender := &fakeSender{}
	authed := make(chan struct{}, 1)
	session := NewSession(r, pairing, sender, testExtensionID, func() { authed <- struct{}{} })
	hello := mustJSON(t, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            testToken,
	})
	if err := session.HandleRaw(context.Background(), hello); err != nil {
		t.Fatal(err)
	}
	if !session.Authenticated() {
		t.Fatal("expected authenticated session")
	}
	select {
	case <-authed:
	case <-time.After(time.Second):
		t.Fatal("onAuthenticated not called")
	}
	frames := sender.Frames()
	if len(frames) != 1 {
		t.Fatalf("frames=%d, want 1", len(frames))
	}
	ready, ok := frames[0].(ChannelReady)
	if !ok || ready.Type != "channel.ready" || ready.ProtocolVersion != 1 {
		t.Fatalf("unexpected ready frame: %#v", frames[0])
	}

	envRaw := mustEnvelopeBytes(t, MustEnvelope(t, "collect.result", map[string]any{"taskId": "t1"}))
	if err := session.HandleRaw(context.Background(), envRaw); err != nil {
		t.Fatal(err)
	}
	if handler.calls != 1 {
		t.Fatalf("handler calls=%d, want 1", handler.calls)
	}
}

func TestSessionHelloWithoutTokenApprovesAndRoutes(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	sink := &recordSink{}
	pairing := NewPairingManager(PairingOptions{Store: store, Events: sink, PendingTimeout: 5 * time.Second})
	if err := pairing.Load(); err != nil {
		t.Fatal(err)
	}
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Quick: handler})
	sender := &fakeSender{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	session := NewSession(r, pairing, sender, testExtensionID, nil)
	hello := mustJSON(t, ChannelHello{Type: "channel.hello", ProtocolVersion: 1, ExtensionVersion: "0.1.0"})
	if err := session.HandleRaw(ctx, hello); err != nil {
		t.Fatal(err)
	}
	frames, ok := sender.WaitFrames(1, time.Second)
	if !ok {
		t.Fatal("missing pairing frame")
	}
	pairingFrame, ok := frames[0].(ChannelPairing)
	if !ok || pairingFrame.RequestID == "" {
		t.Fatalf("unexpected first frame: %#v", frames[0])
	}
	if _, ok := sink.WaitFor(PairingRequestEventName, time.Second); !ok {
		t.Fatal("missing pairingRequest event")
	}
	if ok, err := pairing.RespondPairing(pairingFrame.RequestID, true); err != nil || !ok {
		t.Fatalf("approve ok=%v err=%v", ok, err)
	}
	frames, ok = sender.WaitFrames(2, time.Second)
	if !ok {
		t.Fatal("missing paired frame")
	}
	paired, ok := frames[1].(ChannelPaired)
	if !ok || !ValidToken(paired.Token) {
		t.Fatalf("unexpected paired frame: %#v", frames[1])
	}
	waitUntil(t, time.Second, session.Authenticated, "session authenticated after approval")
	envRaw := mustEnvelopeBytes(t, MustEnvelope(t, "collect.quick.request", map[string]any{"quickId": "quick-1"}))
	if err := session.HandleRaw(ctx, envRaw); err != nil {
		t.Fatal(err)
	}
	if handler.calls != 1 {
		t.Fatalf("handler calls=%d, want 1", handler.calls)
	}
}

func TestSessionAuthenticatedRejectsMalformedEnvelope(t *testing.T) {
	store := NewStateStore(filepath.Join(t.TempDir(), "state.json"))
	if err := store.Write(pairedState(testExtensionID, testToken)); err != nil {
		t.Fatal(err)
	}
	pairing := NewPairingManager(PairingOptions{Store: store})
	if err := pairing.Load(); err != nil {
		t.Fatal(err)
	}
	handler := &fakeHandler{}
	r := NewRouter(RouterDeps{Collect: handler})
	sender := &fakeSender{}
	session := NewSession(r, pairing, sender, testExtensionID, nil)
	hello := mustJSON(t, ChannelHello{
		Type:             "channel.hello",
		ProtocolVersion:  1,
		ExtensionVersion: "0.1.0",
		Token:            testToken,
	})
	if err := session.HandleRaw(context.Background(), hello); err != nil {
		t.Fatal(err)
	}
	if err := session.HandleRaw(context.Background(), []byte("{bad")); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected ErrInvalidMessage, got %v", err)
	}
	if session.Closed() {
		t.Fatal("malformed business frame should not close the session")
	}
	if handler.calls != 0 {
		t.Fatal("handler should not be called")
	}
	frames := sender.Frames()
	if len(frames) != 2 {
		t.Fatalf("frames=%d, want 2 (ready + error)", len(frames))
	}
	if _, ok := frames[1].(ChannelError); !ok {
		t.Fatalf("expected error frame, got %#v", frames[1])
	}
}
