package services

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
)

type recordedExtensionEvent struct {
	name    string
	payload any
}

type extensionTestSink struct {
	mu     sync.Mutex
	events []recordedExtensionEvent
}

func (s *extensionTestSink) Emit(name string, payload any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, recordedExtensionEvent{name: name, payload: payload})
}

func (s *extensionTestSink) byName(name string) []any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var payloads []any
	for _, event := range s.events {
		if event.name == name {
			payloads = append(payloads, event.payload)
		}
	}
	return payloads
}

func newTestChannelServer(t *testing.T) (*channel.Server, *extensionTestSink) {
	t.Helper()
	dir := t.TempDir()
	statePath := filepath.Join(dir, "channel", "state.json")
	sink := &extensionTestSink{}
	server := channel.NewServer(channel.Options{
		Host:   "127.0.0.1",
		Port:   0,
		State:  channel.NewStateStore(statePath),
		Events: sink,
	})
	if err := server.Start(t.Context()); err != nil {
		t.Fatalf("start channel server: %v", err)
	}
	t.Cleanup(func() {
		_ = server.Stop(t.Context())
	})
	return server, sink
}

func assertServiceAppErr(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.HasPrefix(err.Error(), apperr.IPCErrorPrefix) {
		t.Fatalf("expected IPC error prefix, got %q", err.Error())
	}
	var appErr apperr.Error
	raw := strings.TrimPrefix(err.Error(), apperr.IPCErrorPrefix)
	if unmarshalErr := json.Unmarshal([]byte(raw), &appErr); unmarshalErr != nil {
		t.Fatalf("decode app error: %v (%q)", unmarshalErr, err.Error())
	}
	if appErr.Code != code {
		t.Fatalf("error code = %q, want %q", appErr.Code, code)
	}
}

func TestExtensionServiceNilServerIsSafe(t *testing.T) {
	var nilService *ExtensionService
	status := nilService.GetStatus()
	if status.Installed || status.Connected || status.Auth != "unpaired" {
		t.Fatalf("unexpected status: %#v", status)
	}
	if status.RecommendedVersion != RecommendedExtensionVersion || status.StoreURL != ExtensionStoreURL {
		t.Fatalf("missing compatibility hints: %#v", status)
	}
	if status.UpdateRecommended {
		t.Fatalf("expected updateRecommended false: %#v", status)
	}
	if _, err := nilService.RespondPairing(RespondPairingInput{RequestID: "req-1", Approve: true}); err == nil {
		t.Fatal("expected error when channel server is nil")
	} else {
		assertServiceAppErr(t, err, apperr.CodeInternal)
	}
	if out, err := nilService.RevokePairing(); err != nil || out.Revoked {
		t.Fatalf("unexpected revoke result: %#v %v", out, err)
	}
	if out, err := nilService.OpenStorePage(); err != nil || !out.OK {
		t.Fatalf("unexpected open result: %#v %v", out, err)
	}
}

func TestExtensionServiceGetStatusReportsPortAndUnpaired(t *testing.T) {
	server, _ := newTestChannelServer(t)
	svc := NewExtensionService(server)
	status := svc.GetStatus()
	if status.Installed || status.Connected {
		t.Fatalf("unexpected flags: %#v", status)
	}
	if status.Auth != "unpaired" {
		t.Fatalf("auth = %q, want unpaired", status.Auth)
	}
	if status.Port <= 0 {
		t.Fatalf("expected a bound port, got %d", status.Port)
	}
	if status.ExtensionID != "" || status.ExtensionVersion != "" || status.LastSeenAt != "" || status.PendingRequest != nil {
		t.Fatalf("unexpected paired details: %#v", status)
	}
	if status.RecommendedVersion != RecommendedExtensionVersion || status.StoreURL != ExtensionStoreURL {
		t.Fatalf("missing compatibility hints: %#v", status)
	}
}

func TestExtensionServiceRespondPairingDeny(t *testing.T) {
	server, sink := newTestChannelServer(t)
	svc := NewExtensionServiceWithOptions(ExtensionServiceOptions{Server: server, Events: sink})
	extensionID := strings.Repeat("a", 32)
	begin, err := server.Pairing().RequestPairing(extensionID, "0.1.0")
	if err != nil {
		t.Fatal(err)
	}
	if begin.Kind != channel.PairingPending || begin.Request == nil {
		t.Fatalf("unexpected pairing begin: %#v", begin)
	}
	status := svc.GetStatus()
	if status.Auth != "pending" || status.PendingRequest == nil {
		t.Fatalf("expected pending status: %#v", status)
	}
	if status.PendingRequest.RequestID != begin.Request.RequestID ||
		status.PendingRequest.ExtensionID != extensionID ||
		status.PendingRequest.ExtensionVersion != "0.1.0" {
		t.Fatalf("unexpected pending request: %#v", status.PendingRequest)
	}
	out, err := svc.RespondPairing(RespondPairingInput{RequestID: begin.Request.RequestID, Approve: false})
	if err != nil {
		t.Fatal(err)
	}
	if !out.OK {
		t.Fatalf("expected ok: %#v", out)
	}
	decision := <-begin.Decision
	if decision.Approved || decision.Reason != "denied" {
		t.Fatalf("unexpected decision: %#v", decision)
	}
	status = svc.GetStatus()
	if status.Auth != "unpaired" || status.PendingRequest != nil || status.Installed {
		t.Fatalf("unexpected status after deny: %#v", status)
	}
	events := sink.byName("extension.statusChanged")
	if len(events) == 0 {
		t.Fatal("expected extension.statusChanged event")
	}
	last, ok := events[len(events)-1].(ExtensionStatus)
	if !ok {
		t.Fatalf("unexpected event payload type %T", events[len(events)-1])
	}
	if last.Auth != "unpaired" || last.PendingRequest != nil {
		t.Fatalf("unexpected status event payload: %#v", last)
	}
}

func TestExtensionServiceRespondPairingApproveAndRevoke(t *testing.T) {
	server, sink := newTestChannelServer(t)
	svc := NewExtensionServiceWithOptions(ExtensionServiceOptions{Server: server, Events: sink})
	extensionID := strings.Repeat("a", 32)
	begin, err := server.Pairing().RequestPairing(extensionID, "0.0.9")
	if err != nil {
		t.Fatal(err)
	}
	if begin.Kind != channel.PairingPending || begin.Request == nil {
		t.Fatalf("unexpected pairing begin: %#v", begin)
	}
	out, err := svc.RespondPairing(RespondPairingInput{RequestID: begin.Request.RequestID, Approve: true})
	if err != nil {
		t.Fatal(err)
	}
	if !out.OK {
		t.Fatalf("expected ok: %#v", out)
	}
	decision := <-begin.Decision
	if !decision.Approved || !channel.ValidToken(decision.Token) {
		t.Fatalf("unexpected decision: %#v", decision)
	}
	status := svc.GetStatus()
	if !status.Installed || status.Auth != "paired" || status.Connected {
		t.Fatalf("unexpected paired status: %#v", status)
	}
	if status.ExtensionID != extensionID || status.ExtensionVersion != "0.0.9" || status.LastSeenAt == "" {
		t.Fatalf("unexpected paired details: %#v", status)
	}
	if !status.UpdateRecommended {
		t.Fatalf("expected updateRecommended for older extension: %#v", status)
	}
	raw, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{
		"installed", "connected", "auth", "extensionId", "extensionVersion",
		"lastSeenAt", "port", "recommendedVersion", "storeUrl", "updateRecommended",
	} {
		if _, ok := fields[key]; !ok {
			t.Fatalf("missing JSON field %q in %s", key, raw)
		}
	}
	if _, ok := fields["pendingRequest"]; ok {
		t.Fatalf("pendingRequest should be omitted: %s", raw)
	}

	revoked, err := svc.RevokePairing()
	if err != nil {
		t.Fatal(err)
	}
	if !revoked.Revoked {
		t.Fatalf("expected revoked true: %#v", revoked)
	}
	status = svc.GetStatus()
	if status.Auth != "unpaired" || status.Installed || status.ExtensionID != "" || status.ExtensionVersion != "" {
		t.Fatalf("unexpected status after revoke: %#v", status)
	}
	revoked, err = svc.RevokePairing()
	if err != nil || revoked.Revoked {
		t.Fatalf("unexpected second revoke: %#v %v", revoked, err)
	}
}

func TestExtensionServiceRespondPairingValidationAndUnknown(t *testing.T) {
	server, _ := newTestChannelServer(t)
	svc := NewExtensionService(server)
	if _, err := svc.RespondPairing(RespondPairingInput{RequestID: "   ", Approve: true}); err == nil {
		t.Fatal("expected validation error")
	} else {
		assertServiceAppErr(t, err, apperr.CodeInvalidInput)
	}
	out, err := svc.RespondPairing(RespondPairingInput{RequestID: "missing", Approve: true})
	if err != nil || out.OK {
		t.Fatalf("unexpected unknown request result: %#v %v", out, err)
	}
}

func TestExtensionServiceOpenStorePage(t *testing.T) {
	var openedURL string
	svc := NewExtensionService(nil, StorePageOpenerFunc(func(url string) error {
		openedURL = url
		return nil
	}))
	out, err := svc.OpenStorePage()
	if err != nil || !out.OK {
		t.Fatalf("unexpected open result: %#v %v", out, err)
	}
	if openedURL != ExtensionStoreURL {
		t.Fatalf("opened URL = %q, want %q", openedURL, ExtensionStoreURL)
	}

	failing := NewExtensionService(nil, StorePageOpenerFunc(func(string) error {
		return errors.New("no browser")
	}))
	out, err = failing.OpenStorePage()
	if out.OK || err == nil {
		t.Fatalf("expected failure result, got %#v %v", out, err)
	}
	assertServiceAppErr(t, err, apperr.CodeInternal)

	noOpener := NewExtensionService(nil)
	out, err = noOpener.OpenStorePage()
	if err != nil || !out.OK {
		t.Fatalf("expected frontend-managed open: %#v %v", out, err)
	}
}

func TestExtensionUpdateRecommendedSemver(t *testing.T) {
	cases := []struct {
		version string
		want    bool
	}{
		{"", false},
		{"0.0.9", true},
		{"0.1.0", false},
		{"v0.1.0", false},
		{"0.1.1", false},
		{"0.1.0-beta.1", true},
		{"not-a-version", false},
	}
	for _, tc := range cases {
		if got := extensionUpdateRecommended(tc.version); got != tc.want {
			t.Fatalf("extensionUpdateRecommended(%q) = %v, want %v", tc.version, got, tc.want)
		}
	}
}
