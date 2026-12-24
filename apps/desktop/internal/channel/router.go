package channel

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

// MessageHandler handles one envelope category. Domain logic lives outside
// this package; tests and the app inject concrete handlers.
type MessageHandler interface {
	Handle(ctx context.Context, envelope MessageEnvelope) error
}

type MessageHandlerFunc func(ctx context.Context, envelope MessageEnvelope) error

func (f MessageHandlerFunc) Handle(ctx context.Context, envelope MessageEnvelope) error {
	return f(ctx, envelope)
}

// BusinessHandler handles a v2 BusinessEnvelope. The app injects one handler
// for desktop-managed execution messages; unsupported message types are
// rejected explicitly by that handler instead of silently succeeding.
type BusinessHandler interface {
	HandleBusiness(ctx context.Context, envelope BusinessEnvelope) error
}

type BusinessHandlerFunc func(ctx context.Context, envelope BusinessEnvelope) error

func (f BusinessHandlerFunc) HandleBusiness(ctx context.Context, envelope BusinessEnvelope) error {
	return f(ctx, envelope)
}

// Sender is implemented by Connection and by fake senders in tests.
type Sender interface {
	Send(v any) error
}

// CloseErrorSender lets the session send a final channel.error frame and then
// close the socket with a protocol/application close code.
type CloseErrorSender interface {
	SendErrorAndClose(code ChannelErrorCode, message string, closeCode int) error
}

type RouterDeps struct {
	Collect      MessageHandler
	Quick        MessageHandler
	Session      MessageHandler
	Social       MessageHandler
	TaskEvents   MessageHandler
	DesktopFocus MessageHandler
	CommandAck   MessageHandler
	Business     BusinessHandler
	Events       events.Sink
	// Features is the capability set advertised in channel.ready/paired. When
	// non-nil, v2 BusinessEnvelope frames require their feature to be present.
	Features []string
}

type Router struct {
	mu       sync.RWMutex
	handlers map[string]MessageHandler
	business BusinessHandler
	features []string
	deps     RouterDeps
}

var incomingMessageCategories = map[string]string{
	"collect.result":        "collect",
	"collect.quick":         "quick",
	"collect.quick.request": "quick",
	"collect.session":       "session",
	"social.capture.batch":  "social",
	"social.capture.status": "social",
	"task.accepted":         "task_events",
	"task.heartbeat":        "task_events",
	"task.progress":         "task_events",
	"task.result":           "task_events",
	"task.completed":        "task_events",
	"task.failed":           "task_events",
	"task.pause.ack":        "command_ack",
	"task.resume.ack":       "command_ack",
	"task.cancel.ack":       "command_ack",
	"execution.command.ack": "command_ack",
	"desktop.focus":         "desktop_focus",
}

func NewRouter(deps RouterDeps) *Router {
	var features []string
	if deps.Features != nil {
		features = append([]string{}, deps.Features...)
	}
	r := &Router{
		handlers: make(map[string]MessageHandler),
		business: deps.Business,
		features: features,
		deps:     deps,
	}
	for msgType, category := range incomingMessageCategories {
		var handler MessageHandler
		switch category {
		case "collect":
			handler = deps.Collect
		case "quick":
			handler = deps.Quick
		case "session":
			handler = deps.Session
		case "social":
			handler = deps.Social
		case "task_events":
			handler = deps.TaskEvents
		case "command_ack":
			handler = deps.CommandAck
		case "desktop_focus":
			handler = deps.DesktopFocus
		}
		if handler != nil {
			r.handlers[msgType] = handler
		}
	}
	return r
}

func (r *Router) Register(msgType string, handler MessageHandler) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if handler == nil {
		delete(r.handlers, msgType)
		return
	}
	r.handlers[msgType] = handler
}

func (r *Router) HasHandler(msgType string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, ok := r.handlers[msgType]
	return ok
}

// Handle accepts a decoded envelope, a pointer to one, or raw envelope bytes.
// Raw control frames are not valid here; connections must use Session.HandleRaw
// so the first frame is validated as channel.hello.
func (r *Router) Handle(ctx context.Context, sender Sender, message any) error {
	switch m := message.(type) {
	case BusinessEnvelope:
		return r.DispatchBusiness(ctx, sender, m)
	case *BusinessEnvelope:
		if m == nil {
			return r.sendInvalid(sender, "Message envelope is required")
		}
		return r.DispatchBusiness(ctx, sender, *m)
	case MessageEnvelope:
		return r.Dispatch(ctx, sender, m)
	case *MessageEnvelope:
		if m == nil {
			return r.sendInvalid(sender, "Message envelope is required")
		}
		return r.Dispatch(ctx, sender, *m)
	case json.RawMessage:
		return r.handleRawEnvelope(ctx, sender, []byte(m))
	case []byte:
		return r.handleRawEnvelope(ctx, sender, m)
	default:
		return r.sendInvalid(sender, "Unsupported message value")
	}
}

func (r *Router) handleRawEnvelope(ctx context.Context, sender Sender, raw []byte) error {
	if isBusinessEnvelopeRaw(raw) {
		env, err := DecodeBusinessEnvelope(raw)
		if err != nil {
			return r.sendInvalid(sender, "Invalid message envelope")
		}
		return r.DispatchBusiness(ctx, sender, env)
	}
	env, err := DecodeEnvelope(raw)
	if err != nil {
		return r.sendInvalid(sender, "Invalid message envelope")
	}
	return r.Dispatch(ctx, sender, env)
}

func (r *Router) DispatchBusiness(ctx context.Context, sender Sender, env BusinessEnvelope) error {
	if err := validateBusinessEnvelope(env); err != nil {
		return r.sendInvalid(sender, "Invalid message envelope")
	}
	required := requiredFeatureForExecutionType(env.MessageType)
	if r.features != nil && !supportsFeature(r.features, required) {
		message := fmt.Sprintf("Protocol feature %q is not negotiated", required)
		_ = r.sendError(sender, ErrorProtocolMismatch, message)
		return fmt.Errorf("%w: %s", ErrProtocolMismatch, message)
	}
	if r.business == nil {
		return r.sendInvalid(sender, fmt.Sprintf("Unsupported message type %q", env.MessageType))
	}
	if err := r.business.HandleBusiness(ctx, env); err != nil {
		_ = r.sendError(sender, ErrorInvalidMessage, fmt.Sprintf("Failed to handle message type %q", env.MessageType))
		return err
	}
	return nil
}

func (r *Router) Dispatch(ctx context.Context, sender Sender, env MessageEnvelope) error {
	if env.ID == "" || env.Version != "1" || env.Type == "" {
		return r.sendInvalid(sender, "Invalid message envelope")
	}
	if _, err := time.Parse(time.RFC3339, env.Timestamp); err != nil {
		return r.sendInvalid(sender, "Invalid message timestamp")
	}
	if env.Source != "extension" || env.Target != "desktop" {
		return r.sendInvalid(sender, "Envelope must be from extension to desktop")
	}
	data := strings.TrimSpace(string(env.Data))
	if data == "" || !strings.HasPrefix(data, "{") {
		return r.sendInvalid(sender, "Envelope payload must be an object")
	}
	r.mu.RLock()
	handler, ok := r.handlers[env.Type]
	r.mu.RUnlock()
	if !ok || handler == nil {
		return r.sendInvalid(sender, fmt.Sprintf("Unsupported message type %q", env.Type))
	}
	if err := handler.Handle(ctx, env); err != nil {
		_ = r.sendError(sender, ErrorInvalidMessage, fmt.Sprintf("Failed to handle message type %q", env.Type))
		return err
	}
	return nil
}

func (r *Router) sendInvalid(sender Sender, message string) error {
	_ = r.sendError(sender, ErrorInvalidMessage, message)
	return fmt.Errorf("%w: %s", ErrInvalidMessage, message)
}

func (r *Router) sendError(sender Sender, code ChannelErrorCode, message string) error {
	if sender == nil {
		return nil
	}
	return sender.Send(NewChannelError(code, message))
}

// Session wraps one WebSocket connection with its handshake state. The first
// frame must be channel.hello; once authenticated (ready or paired) envelopes
// are routed to the Router's injectable handlers.
type Session struct {
	router      *Router
	pairing     *PairingManager
	sender      Sender
	extensionID string
	onAuth      func()

	mu            sync.Mutex
	authenticated bool
	pending       bool
	closed        bool
}

func NewSession(router *Router, pairing *PairingManager, sender Sender, extensionID string, onAuthenticated func()) *Session {
	if extensionID == "" {
		extensionID = FallbackExtensionID
	}
	return &Session{
		router:      router,
		pairing:     pairing,
		sender:      sender,
		extensionID: extensionID,
		onAuth:      onAuthenticated,
	}
}

func (s *Session) Authenticated() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.authenticated
}

func (s *Session) Closed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *Session) HandleRaw(ctx context.Context, raw []byte) error {
	if len(raw) > MaxWSMessageBytes {
		return s.reject(ErrorInvalidMessage, "Frame is too large", 4002)
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrSessionClosed
	}
	authenticated := s.authenticated
	pending := s.pending
	s.mu.Unlock()

	if !authenticated {
		if pending {
			return s.reject(ErrorInvalidMessage, "Pairing approval is still pending", 4002)
		}
		return s.handleFirstFrame(ctx, raw)
	}
	return s.handleAuthenticated(ctx, raw)
}

func (s *Session) handleFirstFrame(ctx context.Context, raw []byte) error {
	var probe struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return s.reject(ErrorInvalidMessage, "Frame is not JSON", 4002)
	}
	if probe.Type != "channel.hello" {
		return s.reject(ErrorInvalidMessage, "Invalid channel.hello", 4002)
	}
	hello, err := DecodeHello(raw)
	if err != nil {
		return s.reject(ErrorInvalidMessage, "Invalid channel.hello", 4002)
	}
	if s.pairing == nil {
		return s.reject(ErrorInvalidMessage, "Pairing is not configured", 4002)
	}
	outcome, err := s.pairing.HandleHello(s.extensionID, hello)
	if err != nil {
		return s.reject(ErrorInvalidMessage, "Channel handshake failed", 4002)
	}
	switch outcome.Kind {
	case OutcomeError:
		return s.reject(outcome.ErrorCode, outcome.ErrorMessage, outcome.CloseCode)
	case OutcomeReady:
		if outcome.Frame != nil {
			if err := s.sender.Send(outcome.Frame); err != nil {
				return err
			}
		}
		s.markAuthenticated()
		return nil
	case OutcomePairing:
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return ErrSessionClosed
		}
		s.pending = true
		s.mu.Unlock()
		if err := s.sender.Send(outcome.Frame); err != nil {
			if outcome.Request != nil {
				_ = s.pairing.Deny(outcome.Request.RequestID)
			}
			return err
		}
		s.waitForDecision(ctx, outcome)
		return nil
	default:
		return s.reject(ErrorInvalidMessage, "Unknown handshake result", 4002)
	}
}

func (s *Session) waitForDecision(ctx context.Context, outcome HelloOutcome) {
	requestID := ""
	if outcome.Request != nil {
		requestID = outcome.Request.RequestID
	}
	go func() {
		select {
		case decision, ok := <-outcome.Decision:
			if !ok {
				return
			}
			if decision.Approved {
				frame := s.pairing.PairedFrame(decision.Token)
				if err := s.sender.Send(frame); err != nil {
					return
				}
				s.mu.Lock()
				if s.closed {
					s.mu.Unlock()
					return
				}
				s.authenticated = true
				s.pending = false
				onAuth := s.onAuth
				s.mu.Unlock()
				if onAuth != nil {
					onAuth()
				}
				return
			}
			reasonMessage := "Pairing was not approved"
			if decision.Reason == "timeout" {
				reasonMessage = "Pairing approval timed out"
			}
			_ = s.reject(ErrorPairingDenied, reasonMessage, 4003)
		case <-ctx.Done():
			if requestID != "" {
				_ = s.pairing.Deny(requestID)
			}
		}
	}()
}

func (s *Session) handleAuthenticated(ctx context.Context, raw []byte) error {
	var probe struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return s.sendInvalid("Frame is not JSON")
	}
	if isControlType(probe.Type) {
		return s.sendInvalid("Unexpected control frame after handshake")
	}
	if isBusinessEnvelopeRaw(raw) {
		env, err := DecodeBusinessEnvelope(raw)
		if err != nil {
			return s.sendInvalid("Invalid message envelope")
		}
		if s.router == nil {
			return s.sendInvalid("Message router is not configured")
		}
		return s.router.DispatchBusiness(ctx, s.sender, env)
	}
	env, err := DecodeEnvelope(raw)
	if err != nil {
		return s.sendInvalid("Invalid message envelope")
	}
	if env.Source != "extension" || env.Target != "desktop" {
		return s.sendInvalid("Envelope must be from extension to desktop")
	}
	if s.router == nil {
		return s.sendInvalid("Message router is not configured")
	}
	return s.router.Dispatch(ctx, s.sender, env)
}

func (s *Session) sendInvalid(message string) error {
	if s.sender != nil {
		_ = s.sender.Send(NewChannelError(ErrorInvalidMessage, message))
	}
	return fmt.Errorf("%w: %s", ErrInvalidMessage, message)
}

func (s *Session) reject(code ChannelErrorCode, message string, closeCode int) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrSessionClosed
	}
	s.closed = true
	s.pending = false
	s.mu.Unlock()
	if closer, ok := s.sender.(CloseErrorSender); ok {
		_ = closer.SendErrorAndClose(code, message, closeCode)
	} else if s.sender != nil {
		_ = s.sender.Send(NewChannelError(code, message))
	}
	return fmt.Errorf("%w: %s", ErrSessionClosed, code)
}

func (s *Session) markAuthenticated() {
	s.mu.Lock()
	s.authenticated = true
	s.pending = false
	onAuth := s.onAuth
	s.mu.Unlock()
	if onAuth != nil {
		onAuth()
	}
}
