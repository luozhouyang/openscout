package channel

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

const (
	ServiceName         = "openscout"
	ProtocolVersion     = 1
	MinProtocolVersion  = 1
	DefaultPort         = 47831
	ChannelPath         = "/ws"
	ChannelHealthPath   = "/health"
	MaxWSMessageBytes   = 4 * 1024 * 1024
	ChannelTokenBytes   = 32
	ExtensionIDPattern  = "^[a-p]{32}$"
	ChannelTokenPattern = "^[0-9a-f]{64}$"
)

var (
	ErrMessageTooLarge  = errors.New("channel: message exceeds maximum size")
	ErrInvalidMessage   = errors.New("channel: invalid message")
	ErrProtocolMismatch = errors.New("channel: protocol version mismatch")
	ErrAuthFailed       = errors.New("channel: authentication failed")
	ErrSessionClosed    = errors.New("channel: session closed")
	ErrConnectionClosed = errors.New("channel: connection closed")

	tokenRegexp       = regexp.MustCompile(ChannelTokenPattern)
	extensionIDRegexp = regexp.MustCompile(ExtensionIDPattern)
)

type ChannelErrorCode string

const (
	ErrorAuthFailed       ChannelErrorCode = "AUTH_FAILED"
	ErrorProtocolMismatch ChannelErrorCode = "PROTOCOL_MISMATCH"
	ErrorPairingDenied    ChannelErrorCode = "PAIRING_DENIED"
	ErrorRateLimited      ChannelErrorCode = "RATE_LIMITED"
	ErrorInvalidMessage   ChannelErrorCode = "INVALID_MESSAGE"
	ErrorRevoked          ChannelErrorCode = "REVOKED"
)

func (c ChannelErrorCode) Valid() bool {
	switch c {
	case ErrorAuthFailed, ErrorProtocolMismatch, ErrorPairingDenied,
		ErrorRateLimited, ErrorInvalidMessage, ErrorRevoked:
		return true
	default:
		return false
	}
}

type ChannelHello struct {
	Type             string `json:"type"`
	ProtocolVersion  int    `json:"protocolVersion"`
	ExtensionVersion string `json:"extensionVersion"`
	Token            string `json:"token,omitempty"`
	Repair           bool   `json:"repair,omitempty"`
}

type ChannelPairing struct {
	Type            string `json:"type"`
	ProtocolVersion int    `json:"protocolVersion"`
	RequestID       string `json:"requestId"`
}

type ChannelPaired struct {
	Type               string   `json:"type"`
	ProtocolVersion    int      `json:"protocolVersion"`
	MinProtocolVersion int      `json:"minProtocolVersion,omitempty"`
	Token              string   `json:"token"`
	Features           []string `json:"features,omitempty"`
}

type ChannelReady struct {
	Type               string   `json:"type"`
	ProtocolVersion    int      `json:"protocolVersion"`
	MinProtocolVersion int      `json:"minProtocolVersion,omitempty"`
	Features           []string `json:"features,omitempty"`
}

type ChannelError struct {
	Type    string           `json:"type"`
	Code    ChannelErrorCode `json:"code"`
	Message string           `json:"message"`
}

type ChannelHealth struct {
	Service            string `json:"service"`
	ProtocolVersion    int    `json:"protocolVersion"`
	MinProtocolVersion int    `json:"minProtocolVersion,omitempty"`
	AppVersion         string `json:"appVersion"`
	Auth               string `json:"auth"`
}

// MessageEnvelope is the wire envelope used for extension business messages.
// The payload is exposed as Data to match the Go implementation plan while the
// JSON field stays "payload" for compatibility with packages/contracts.
type MessageEnvelope struct {
	ID            string          `json:"id"`
	Version       string          `json:"version"`
	Type          string          `json:"type"`
	Timestamp     string          `json:"timestamp"`
	Source        string          `json:"source"`
	Target        string          `json:"target"`
	CorrelationID string          `json:"correlationId,omitempty"`
	Data          json.RawMessage `json:"payload"`
}

// Envelope is an alias kept for the interface name in the implementation plan.
type Envelope = MessageEnvelope

func NewChannelError(code ChannelErrorCode, message string) ChannelError {
	return ChannelError{Type: "channel.error", Code: code, Message: message}
}

func ValidToken(token string) bool {
	return tokenRegexp.MatchString(token)
}

func ValidExtensionID(id string) bool {
	return extensionIDRegexp.MatchString(id)
}

func ValidateProtocolVersion(v int) error {
	if v < MinProtocolVersion || v > ProtocolVersion {
		return fmt.Errorf("%w: got %d, supported %d..%d", ErrProtocolMismatch, v, MinProtocolVersion, ProtocolVersion)
	}
	return nil
}

func isValidFeatures(features []string) bool {
	if len(features) > 32 {
		return false
	}
	for _, f := range features {
		if len(f) == 0 || len(f) > 64 {
			return false
		}
	}
	return true
}

// DecodeHello validates a channel.hello control frame.
func DecodeHello(raw []byte) (ChannelHello, error) {
	var hello ChannelHello
	if err := json.Unmarshal(raw, &hello); err != nil {
		return hello, fmt.Errorf("%w: invalid channel.hello: %v", ErrInvalidMessage, err)
	}
	if hello.Type != "channel.hello" {
		return hello, fmt.Errorf("%w: expected channel.hello", ErrInvalidMessage)
	}
	if hello.ProtocolVersion <= 0 {
		return hello, fmt.Errorf("%w: protocolVersion must be positive", ErrInvalidMessage)
	}
	if strings.TrimSpace(hello.ExtensionVersion) == "" {
		return hello, fmt.Errorf("%w: extensionVersion is required", ErrInvalidMessage)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err == nil {
		if rawToken, ok := fields["token"]; ok {
			if bytes.Equal(bytes.TrimSpace(rawToken), []byte("null")) {
				return hello, fmt.Errorf("%w: invalid channel token", ErrInvalidMessage)
			}
			var token string
			if err := json.Unmarshal(rawToken, &token); err != nil || !ValidToken(token) {
				return hello, fmt.Errorf("%w: invalid channel token", ErrInvalidMessage)
			}
			hello.Token = token
		}
	}
	if hello.Token != "" && !ValidToken(hello.Token) {
		return hello, fmt.Errorf("%w: invalid channel token", ErrInvalidMessage)
	}
	return hello, nil
}

func DecodePairing(raw []byte) (ChannelPairing, error) {
	var msg ChannelPairing
	if err := json.Unmarshal(raw, &msg); err != nil {
		return msg, fmt.Errorf("%w: invalid channel.pairing: %v", ErrInvalidMessage, err)
	}
	if msg.Type != "channel.pairing" || msg.ProtocolVersion <= 0 || msg.RequestID == "" {
		return msg, fmt.Errorf("%w: invalid channel.pairing", ErrInvalidMessage)
	}
	return msg, nil
}

func DecodePaired(raw []byte) (ChannelPaired, error) {
	var msg ChannelPaired
	if err := json.Unmarshal(raw, &msg); err != nil {
		return msg, fmt.Errorf("%w: invalid channel.paired: %v", ErrInvalidMessage, err)
	}
	if msg.Type != "channel.paired" || msg.ProtocolVersion <= 0 || !ValidToken(msg.Token) {
		return msg, fmt.Errorf("%w: invalid channel.paired", ErrInvalidMessage)
	}
	if msg.MinProtocolVersion < 0 || !isValidFeatures(msg.Features) {
		return msg, fmt.Errorf("%w: invalid channel.paired", ErrInvalidMessage)
	}
	return msg, nil
}

func DecodeReady(raw []byte) (ChannelReady, error) {
	var msg ChannelReady
	if err := json.Unmarshal(raw, &msg); err != nil {
		return msg, fmt.Errorf("%w: invalid channel.ready: %v", ErrInvalidMessage, err)
	}
	if msg.Type != "channel.ready" || msg.ProtocolVersion <= 0 {
		return msg, fmt.Errorf("%w: invalid channel.ready", ErrInvalidMessage)
	}
	if msg.MinProtocolVersion < 0 || !isValidFeatures(msg.Features) {
		return msg, fmt.Errorf("%w: invalid channel.ready", ErrInvalidMessage)
	}
	return msg, nil
}

func DecodeChannelError(raw []byte) (ChannelError, error) {
	var msg ChannelError
	if err := json.Unmarshal(raw, &msg); err != nil {
		return msg, fmt.Errorf("%w: invalid channel.error: %v", ErrInvalidMessage, err)
	}
	if msg.Type != "channel.error" || !msg.Code.Valid() || strings.TrimSpace(msg.Message) == "" {
		return msg, fmt.Errorf("%w: invalid channel.error", ErrInvalidMessage)
	}
	return msg, nil
}

// DecodeControl decodes any channel.* control frame into its concrete struct.
func DecodeControl(raw []byte) (any, error) {
	if len(raw) > MaxWSMessageBytes {
		return nil, ErrMessageTooLarge
	}
	var probe struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil, fmt.Errorf("%w: frame is not JSON", ErrInvalidMessage)
	}
	switch probe.Type {
	case "channel.hello":
		return DecodeHello(raw)
	case "channel.pairing":
		return DecodePairing(raw)
	case "channel.paired":
		return DecodePaired(raw)
	case "channel.ready":
		return DecodeReady(raw)
	case "channel.error":
		return DecodeChannelError(raw)
	default:
		return nil, fmt.Errorf("%w: unknown control type %q", ErrInvalidMessage, probe.Type)
	}
}

func isControlType(t string) bool {
	switch t {
	case "channel.hello", "channel.pairing", "channel.paired", "channel.ready", "channel.error":
		return true
	default:
		return false
	}
}

// DecodeEnvelope parses and validates a business message envelope. For
// convenience with the implementation plan's fixture tests, a bare channel.*
// control frame is also accepted and wrapped with its raw bytes in Data.
func DecodeEnvelope(raw []byte) (Envelope, error) {
	if len(raw) > MaxWSMessageBytes {
		return Envelope{}, ErrMessageTooLarge
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return Envelope{}, fmt.Errorf("%w: empty frame", ErrInvalidMessage)
	}
	var probe struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(trimmed, &probe); err != nil {
		return Envelope{}, fmt.Errorf("%w: frame is not JSON", ErrInvalidMessage)
	}
	if isControlType(probe.Type) {
		var fields map[string]json.RawMessage
		_ = json.Unmarshal(trimmed, &fields)
		if _, hasPayload := fields["payload"]; !hasPayload {
			if _, hasID := fields["id"]; !hasID {
				return MessageEnvelope{Type: probe.Type, Data: append(json.RawMessage(nil), trimmed...)}, nil
			}
		}
	}

	var env MessageEnvelope
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return Envelope{}, fmt.Errorf("%w: invalid envelope: %v", ErrInvalidMessage, err)
	}
	if env.ID == "" {
		return Envelope{}, fmt.Errorf("%w: envelope id is required", ErrInvalidMessage)
	}
	if env.Version != "1" {
		return Envelope{}, fmt.Errorf("%w: envelope version must be 1", ErrInvalidMessage)
	}
	if env.Type == "" {
		return Envelope{}, fmt.Errorf("%w: envelope type is required", ErrInvalidMessage)
	}
	if env.Source != "desktop" && env.Source != "extension" {
		return Envelope{}, fmt.Errorf("%w: invalid envelope source", ErrInvalidMessage)
	}
	if env.Target != "desktop" && env.Target != "extension" {
		return Envelope{}, fmt.Errorf("%w: invalid envelope target", ErrInvalidMessage)
	}
	if _, err := time.Parse(time.RFC3339, env.Timestamp); err != nil {
		return Envelope{}, fmt.Errorf("%w: invalid envelope timestamp", ErrInvalidMessage)
	}
	data := bytes.TrimSpace(env.Data)
	if len(data) == 0 || data[0] != '{' || !json.Valid(data) {
		return Envelope{}, fmt.Errorf("%w: envelope payload must be an object", ErrInvalidMessage)
	}
	return env, nil
}

func MarshalMessage(v any) ([]byte, error) {
	return json.Marshal(v)
}
