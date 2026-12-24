package channel

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readFixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestDecodeHelloFixture(t *testing.T) {
	raw := readFixture(t, "hello-valid.json")
	env, err := DecodeEnvelope(raw)
	if err != nil {
		t.Fatal(err)
	}
	if env.Type != "channel.hello" {
		t.Fatalf("unexpected type: %s", env.Type)
	}
	var hello ChannelHello
	if err := json.Unmarshal(env.Data, &hello); err != nil {
		t.Fatal(err)
	}
	if hello.ProtocolVersion == 0 {
		t.Fatal("missing protocol version")
	}
	decoded, err := DecodeHello(raw)
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Token != strings.Repeat("a", 64) || decoded.ExtensionVersion != "0.1.0" {
		t.Fatalf("unexpected hello: %+v", decoded)
	}
	control, err := DecodeControl(raw)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := control.(ChannelHello); !ok {
		t.Fatalf("expected ChannelHello, got %T", control)
	}
}

func TestRejectInvalidToken(t *testing.T) {
	raw := readFixture(t, "hello-bad-token.json")
	env, err := DecodeEnvelope(raw)
	if err != nil {
		t.Fatal(err)
	}
	var hello ChannelHello
	if err := json.Unmarshal(env.Data, &hello); err == nil && ValidToken(hello.Token) {
		t.Fatal("expected invalid token to be rejected")
	}
	if _, err := DecodeHello(raw); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected DecodeHello to reject invalid token, got %v", err)
	}
	if _, err := DecodeControl(raw); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected DecodeControl to reject invalid token, got %v", err)
	}
}

func TestHelloWithoutTokenFixture(t *testing.T) {
	raw := readFixture(t, "hello-no-token.json")
	hello, err := DecodeHello(raw)
	if err != nil {
		t.Fatal(err)
	}
	if hello.Token != "" {
		t.Fatalf("expected no token, got %q", hello.Token)
	}
	if hello.Repair {
		t.Fatal("expected repair to default false")
	}
}

func TestControlFixtures(t *testing.T) {
	pairingRaw := readFixture(t, "pairing-valid.json")
	msg, err := DecodeControl(pairingRaw)
	if err != nil {
		t.Fatal(err)
	}
	pairing, ok := msg.(ChannelPairing)
	if !ok || pairing.RequestID != "req-1" || pairing.ProtocolVersion != 1 {
		t.Fatalf("unexpected pairing: %#v", msg)
	}

	pairedRaw := readFixture(t, "paired-valid.json")
	msg, err = DecodeControl(pairedRaw)
	if err != nil {
		t.Fatal(err)
	}
	paired, ok := msg.(ChannelPaired)
	if !ok || !ValidToken(paired.Token) || paired.ProtocolVersion != 1 {
		t.Fatalf("unexpected paired: %#v", msg)
	}
	if len(paired.Features) != 1 || paired.Features[0] != "collect.quick" {
		t.Fatalf("unexpected features: %#v", paired.Features)
	}

	readyRaw := readFixture(t, "ready-valid.json")
	msg, err = DecodeControl(readyRaw)
	if err != nil {
		t.Fatal(err)
	}
	ready, ok := msg.(ChannelReady)
	if !ok || ready.ProtocolVersion != 1 || ready.MinProtocolVersion != 1 {
		t.Fatalf("unexpected ready: %#v", msg)
	}

	errorRaw := readFixture(t, "error-auth-failed.json")
	msg, err = DecodeControl(errorRaw)
	if err != nil {
		t.Fatal(err)
	}
	chErr, ok := msg.(ChannelError)
	if !ok || chErr.Code != ErrorAuthFailed || chErr.Message == "" {
		t.Fatalf("unexpected error: %#v", msg)
	}
}

func TestEnvelopeFixtures(t *testing.T) {
	cases := map[string]string{
		"collect-result.json": "collect.result",
		"quick-request.json":  "collect.quick.request",
		"session-event.json":  "collect.session",
		"social-capture.json": "social.capture.batch",
	}
	for file, wantType := range cases {
		t.Run(file, func(t *testing.T) {
			raw := readFixture(t, file)
			env, err := DecodeEnvelope(raw)
			if err != nil {
				t.Fatal(err)
			}
			if env.Type != wantType {
				t.Fatalf("type=%s, want %s", env.Type, wantType)
			}
			if env.Source != "extension" || env.Target != "desktop" {
				t.Fatalf("unexpected endpoints: %s -> %s", env.Source, env.Target)
			}
			if !json.Valid(env.Data) || !strings.HasPrefix(strings.TrimSpace(string(env.Data)), "{") {
				t.Fatalf("payload is not an object: %s", env.Data)
			}
		})
	}
}

func TestDecodeBusinessEnvelope(t *testing.T) {
	valid := []byte(`{
		"protocolVersion": 2,
		"messageId": "msg-1",
		"messageType": "task.pause.ack",
		"taskId": "task-1",
		"attemptId": "attempt-1",
		"executionId": "exec-1",
		"timestamp": "2026-01-01T00:00:00Z",
		"payload": {"commandId": "cmd-1", "status": "accepted"}
	}`)
	env, err := DecodeBusinessEnvelope(valid)
	if err != nil {
		t.Fatal(err)
	}
	if env.ProtocolVersion != 2 || env.MessageID != "msg-1" || env.MessageType != "task.pause.ack" ||
		env.TaskID != "task-1" || env.AttemptID != "attempt-1" || env.ExecutionID != "exec-1" {
		t.Fatalf("unexpected v2 envelope: %+v", env)
	}
	if string(env.Payload) != `{"commandId": "cmd-1", "status": "accepted"}` {
		t.Fatalf("unexpected payload: %s", env.Payload)
	}

	badCases := map[string]string{
		"not-object":      `[]`,
		"v1":              `{"protocolVersion":1,"messageId":"m","messageType":"task.pause.ack","taskId":"t","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"missing-id":      `{"protocolVersion":2,"messageType":"task.pause.ack","taskId":"t","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"missing-type":    `{"protocolVersion":2,"messageId":"m","taskId":"t","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"unknown-type":    `{"protocolVersion":2,"messageId":"m","messageType":"nope","taskId":"t","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"missing-task":    `{"protocolVersion":2,"messageId":"m","messageType":"task.pause.ack","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"missing-attempt": `{"protocolVersion":2,"messageId":"m","messageType":"task.pause.ack","taskId":"t","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"missing-exec":    `{"protocolVersion":2,"messageId":"m","messageType":"task.pause.ack","taskId":"t","attemptId":"a","timestamp":"2026-01-01T00:00:00Z","payload":{}}`,
		"bad-timestamp":   `{"protocolVersion":2,"messageId":"m","messageType":"task.pause.ack","taskId":"t","attemptId":"a","executionId":"e","timestamp":"yesterday","payload":{}}`,
		"payload-array":   `{"protocolVersion":2,"messageId":"m","messageType":"task.pause.ack","taskId":"t","attemptId":"a","executionId":"e","timestamp":"2026-01-01T00:00:00Z","payload":[]}`,
	}
	for name, raw := range badCases {
		t.Run(name, func(t *testing.T) {
			if _, err := DecodeBusinessEnvelope([]byte(raw)); !errors.Is(err, ErrInvalidMessage) {
				t.Fatalf("expected ErrInvalidMessage, got %v", err)
			}
		})
	}
	if _, err := DecodeEnvelope(valid); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("v1 DecodeEnvelope must reject v2 frames, got %v", err)
	}
}

func TestValidToken(t *testing.T) {
	if !ValidToken(testToken) {
		t.Fatal("expected valid token")
	}
	if !ValidToken(strings.Repeat("0123456789abcdef", 4)) {
		t.Fatal("expected valid hex token")
	}
	for _, bad := range []string{
		"",
		strings.Repeat("A", 64),
		strings.Repeat("a", 63),
		strings.Repeat("a", 65),
		strings.Repeat("g", 64),
		"not-a-token",
	} {
		if ValidToken(bad) {
			t.Fatalf("expected invalid token %q", bad)
		}
	}
}

func TestValidateProtocolVersion(t *testing.T) {
	if err := ValidateProtocolVersion(ProtocolVersion); err != nil {
		t.Fatal(err)
	}
	for _, v := range []int{-1, 0, ProtocolVersion + 1} {
		if err := ValidateProtocolVersion(v); !errors.Is(err, ErrProtocolMismatch) {
			t.Fatalf("version %d: expected ErrProtocolMismatch, got %v", v, err)
		}
	}
}

func TestDecodeEnvelopeRejectsMalformed(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{"empty", ""},
		{"not-json", "{"},
		{"missing-id", `{"version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"extension","target":"desktop","payload":{}}`},
		{"bad-version", `{"id":"1","version":"2","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"extension","target":"desktop","payload":{}}`},
		{"bad-timestamp", `{"id":"1","version":"1","type":"collect.result","timestamp":"yesterday","source":"extension","target":"desktop","payload":{}}`},
		{"missing-timestamp-offset", `{"id":"1","version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00","source":"extension","target":"desktop","payload":{}}`},
		{"bad-source", `{"id":"1","version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"browser","target":"desktop","payload":{}}`},
		{"bad-target", `{"id":"1","version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"extension","target":"server","payload":{}}`},
		{"payload-array", `{"id":"1","version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"extension","target":"desktop","payload":[]}`},
		{"payload-missing", `{"id":"1","version":"1","type":"collect.result","timestamp":"2026-01-01T00:00:00Z","source":"extension","target":"desktop"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := DecodeEnvelope([]byte(tc.raw)); !errors.Is(err, ErrInvalidMessage) {
				t.Fatalf("expected ErrInvalidMessage, got %v", err)
			}
		})
	}
}

func TestDecodeEnvelopeRejectsOversizedMessage(t *testing.T) {
	raw := make([]byte, MaxWSMessageBytes+1)
	for i := range raw {
		raw[i] = 'a'
	}
	if _, err := DecodeEnvelope(raw); !errors.Is(err, ErrMessageTooLarge) {
		t.Fatalf("expected ErrMessageTooLarge, got %v", err)
	}
	if _, err := DecodeControl(raw); !errors.Is(err, ErrMessageTooLarge) {
		t.Fatalf("expected ErrMessageTooLarge from control decode, got %v", err)
	}
}

func TestDecodeControlRejectsUnknownAndBadFields(t *testing.T) {
	if _, err := DecodeControl([]byte(`{"type":"channel.unknown"}`)); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected unknown control error, got %v", err)
	}
	if _, err := DecodeControl([]byte(`{"type":"channel.hello","protocolVersion":1,"extensionVersion":""}`)); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected invalid hello error, got %v", err)
	}
	badPaired := `{"type":"channel.paired","protocolVersion":1,"token":"` + strings.Repeat("A", 64) + `"}`
	if _, err := DecodeControl([]byte(badPaired)); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected uppercase token rejection, got %v", err)
	}
	if _, err := DecodeControl([]byte(`{"type":"channel.error","code":"NOPE","message":"x"}`)); !errors.Is(err, ErrInvalidMessage) {
		t.Fatalf("expected invalid error code rejection, got %v", err)
	}
}

func TestEncodeControlShapes(t *testing.T) {
	data, err := json.Marshal(ChannelHealth{
		Service:            ServiceName,
		ProtocolVersion:    ProtocolVersion,
		MinProtocolVersion: MinProtocolVersion,
		AppVersion:         "0.2.0",
		Auth:               "unpaired",
	})
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"service", "protocolVersion", "minProtocolVersion", "appVersion", "auth"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("missing key %q in health JSON: %s", key, data)
		}
	}
	if decoded["service"] != "openscout" || decoded["protocolVersion"] != float64(1) || decoded["minProtocolVersion"] != float64(1) {
		t.Fatalf("unexpected health JSON: %s", data)
	}

	readyData, err := json.Marshal(ChannelReady{Type: "channel.ready", ProtocolVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(readyData), "features") || strings.Contains(string(readyData), "minProtocolVersion") {
		t.Fatalf("omitempty fields leaked: %s", readyData)
	}
}
