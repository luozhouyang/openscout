package channel

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

const (
	DefaultPairingTimeout   = 60 * time.Second
	DefaultRateLimitWindow  = 10 * time.Minute
	DefaultRateLimitMax     = 3
	FallbackExtensionID     = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	PairingRequestEventName = "extension.pairingRequest"
)

// PairingRequest matches packages/contracts ExtensionPairingRequestSchema.
type PairingRequest struct {
	RequestID        string `json:"requestId"`
	ExtensionID      string `json:"extensionId"`
	ExtensionVersion string `json:"extensionVersion"`
	RequestedAt      string `json:"requestedAt"`
}

type PairingStatus struct {
	Auth             string `json:"auth"`
	ExtensionID      string `json:"extensionId,omitempty"`
	ExtensionVersion string `json:"extensionVersion,omitempty"`
	LastSeenAt       string `json:"lastSeenAt,omitempty"`
}

type AuthResultKind string

const (
	AuthOK           AuthResultKind = "ok"
	AuthUnpaired     AuthResultKind = "unpaired"
	AuthUnauthorized AuthResultKind = "unauthorized"
	AuthOccupied     AuthResultKind = "occupied"
)

type AuthResult struct {
	Kind        AuthResultKind
	ExtensionID string
}

type PairingDecision struct {
	Approved bool
	Token    string
	Reason   string
}

type BeginPairingKind string

const (
	PairingPending     BeginPairingKind = "pending"
	PairingBusy        BeginPairingKind = "busy"
	PairingRateLimited BeginPairingKind = "rate-limited"
)

type BeginPairingResult struct {
	Kind     BeginPairingKind
	Request  *PairingRequest
	Decision <-chan PairingDecision
}

type HelloOutcomeKind string

const (
	OutcomeReady   HelloOutcomeKind = "ready"
	OutcomePairing HelloOutcomeKind = "pairing"
	OutcomeError   HelloOutcomeKind = "error"
)

type HelloOutcome struct {
	Kind         HelloOutcomeKind
	Frame        any
	Request      *PairingRequest
	Decision     <-chan PairingDecision
	ErrorCode    ChannelErrorCode
	ErrorMessage string
	CloseCode    int
}

type PairingOptions struct {
	Store              *StateStore
	Events             events.Sink
	Now                func() time.Time
	CreateID           func() string
	CreateToken        func() (string, error)
	PendingTimeout     time.Duration
	RateLimitWindow    time.Duration
	RateLimitMax       int
	ProtocolVersion    int
	MinProtocolVersion int
	Features           []string
}

type pendingApproval struct {
	request  PairingRequest
	decision chan PairingDecision
	timer    *time.Timer
}

type PairingManager struct {
	mu sync.Mutex

	store              *StateStore
	sink               events.Sink
	now                func() time.Time
	createID           func() string
	createToken        func() (string, error)
	pendingTimeout     time.Duration
	rateLimitWindow    time.Duration
	rateLimitMax       int
	protocolVersion    int
	minProtocolVersion int
	features           []string

	state      ChannelState
	loaded     bool
	pending    *pendingApproval
	attempts   map[string][]time.Time
	revokeHook func()
}

func NewPairingManager(opts PairingOptions) *PairingManager {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	createID := opts.CreateID
	if createID == nil {
		createID = newRequestID
	}
	createToken := opts.CreateToken
	if createToken == nil {
		createToken = newToken
	}
	pendingTimeout := opts.PendingTimeout
	if pendingTimeout <= 0 {
		pendingTimeout = DefaultPairingTimeout
	}
	rateWindow := opts.RateLimitWindow
	if rateWindow <= 0 {
		rateWindow = DefaultRateLimitWindow
	}
	rateMax := opts.RateLimitMax
	if rateMax <= 0 {
		rateMax = DefaultRateLimitMax
	}
	protocolVersion := opts.ProtocolVersion
	if protocolVersion <= 0 {
		protocolVersion = ProtocolVersion
	}
	minProtocolVersion := opts.MinProtocolVersion
	if minProtocolVersion <= 0 {
		minProtocolVersion = MinProtocolVersion
	}
	features := append([]string(nil), opts.Features...)
	return &PairingManager{
		store:              opts.Store,
		sink:               opts.Events,
		now:                now,
		createID:           createID,
		createToken:        createToken,
		pendingTimeout:     pendingTimeout,
		rateLimitWindow:    rateWindow,
		rateLimitMax:       rateMax,
		protocolVersion:    protocolVersion,
		minProtocolVersion: minProtocolVersion,
		features:           features,
		state:              DefaultChannelState(),
		attempts:           make(map[string][]time.Time),
	}
}

func NewPairing(opts PairingOptions) *PairingManager {
	return NewPairingManager(opts)
}

func (m *PairingManager) SetRevokeHook(hook func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.revokeHook = hook
}

func (m *PairingManager) Load() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.loadLocked()
}

func (m *PairingManager) loadLocked() error {
	if m.loaded {
		return nil
	}
	if m.store == nil {
		m.state = DefaultChannelState()
		m.loaded = true
		return nil
	}
	state, err := m.store.Read()
	if err != nil {
		return err
	}
	m.state = state
	m.loaded = true
	return nil
}

func (m *PairingManager) loadIfNeededLocked() {
	if m.loaded {
		return
	}
	if m.store == nil {
		m.state = DefaultChannelState()
		m.loaded = true
		return
	}
	if state, err := m.store.Read(); err == nil {
		m.state = state
		m.loaded = true
	}
}

func (m *PairingManager) emit(name string, payload any) {
	if m.sink != nil {
		m.sink.Emit(name, payload)
	}
}

func (m *PairingManager) Status() PairingStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.loadIfNeededLocked()
	if m.state.ExtensionID == "" || m.state.Token == "" {
		return PairingStatus{Auth: "unpaired"}
	}
	return PairingStatus{
		Auth:             "paired",
		ExtensionID:      m.state.ExtensionID,
		ExtensionVersion: m.state.ExtensionVersion,
		LastSeenAt:       m.state.LastSeenAt,
	}
}

func (m *PairingManager) State() ChannelState {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.loadIfNeededLocked()
	return m.state
}

func (m *PairingManager) PendingRequest() *PairingRequest {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending == nil {
		return nil
	}
	req := m.pending.request
	return &req
}

func (m *PairingManager) Authenticate(extensionID, token string) (AuthResult, error) {
	m.mu.Lock()
	if err := m.loadLocked(); err != nil {
		m.mu.Unlock()
		return AuthResult{}, err
	}
	if m.state.ExtensionID == "" || m.state.Token == "" {
		m.mu.Unlock()
		return AuthResult{Kind: AuthUnpaired}, nil
	}
	if m.state.ExtensionID != extensionID {
		occupied := m.state.ExtensionID
		m.mu.Unlock()
		return AuthResult{Kind: AuthOccupied, ExtensionID: occupied}, nil
	}
	if token == "" || !tokensEqual(m.state.Token, token) {
		m.mu.Unlock()
		return AuthResult{Kind: AuthUnauthorized}, nil
	}
	m.state.LastSeenAt = formatISO(m.now())
	if m.store != nil {
		if err := m.store.Write(m.state); err != nil {
			m.mu.Unlock()
			return AuthResult{}, err
		}
	}
	m.mu.Unlock()
	return AuthResult{Kind: AuthOK}, nil
}

func (m *PairingManager) handleSecuredHelloLocked(extensionID string, token string) (AuthResult, error) {
	if err := m.loadLocked(); err != nil {
		return AuthResult{}, err
	}
	if m.state.ExtensionID == "" || m.state.Token == "" {
		return AuthResult{Kind: AuthUnpaired}, nil
	}
	if m.state.ExtensionID != extensionID {
		return AuthResult{Kind: AuthOccupied, ExtensionID: m.state.ExtensionID}, nil
	}
	if token == "" || !tokensEqual(m.state.Token, token) {
		return AuthResult{Kind: AuthUnauthorized}, nil
	}
	m.state.LastSeenAt = formatISO(m.now())
	if m.store != nil {
		if err := m.store.Write(m.state); err != nil {
			return AuthResult{}, err
		}
	}
	return AuthResult{Kind: AuthOK}, nil
}

func (m *PairingManager) RequestPairing(extensionID, extensionVersion string) (BeginPairingResult, error) {
	extensionID = strings.TrimSpace(extensionID)
	if extensionID == "" {
		return BeginPairingResult{}, errors.New("channel: extension id is required")
	}

	m.mu.Lock()
	if err := m.loadLocked(); err != nil {
		m.mu.Unlock()
		return BeginPairingResult{}, err
	}
	if m.pending != nil {
		m.mu.Unlock()
		return BeginPairingResult{Kind: PairingBusy}, nil
	}
	now := m.now()
	if !m.allowAttemptLocked(extensionID, now) {
		m.mu.Unlock()
		return BeginPairingResult{Kind: PairingRateLimited}, nil
	}
	request := PairingRequest{
		RequestID:        m.createID(),
		ExtensionID:      extensionID,
		ExtensionVersion: extensionVersion,
		RequestedAt:      formatISO(now),
	}
	decision := make(chan PairingDecision, 1)
	m.pending = &pendingApproval{
		request:  request,
		decision: decision,
	}
	requestID := request.RequestID
	m.pending.timer = time.AfterFunc(m.pendingTimeout, func() {
		m.timeoutPending(requestID)
	})
	m.mu.Unlock()

	m.emit(PairingRequestEventName, request)
	reqCopy := request
	return BeginPairingResult{
		Kind:     PairingPending,
		Request:  &reqCopy,
		Decision: decision,
	}, nil
}

func (m *PairingManager) timeoutPending(requestID string) {
	m.mu.Lock()
	pending := m.pending
	if pending == nil || pending.request.RequestID != requestID {
		m.mu.Unlock()
		return
	}
	m.pending = nil
	if pending.timer != nil {
		pending.timer.Stop()
	}
	sendDecision(pending.decision, PairingDecision{Approved: false, Reason: "timeout"})
	m.mu.Unlock()
}

func (m *PairingManager) allowAttemptLocked(extensionID string, now time.Time) bool {
	cutoff := now.Add(-m.rateLimitWindow)
	recent := m.attempts[extensionID]
	filtered := recent[:0]
	for _, at := range recent {
		if at.After(cutoff) {
			filtered = append(filtered, at)
		}
	}
	if len(filtered) >= m.rateLimitMax {
		m.attempts[extensionID] = filtered
		return false
	}
	filtered = append(filtered, now)
	m.attempts[extensionID] = filtered
	return true
}

func (m *PairingManager) Approve(requestID string) (bool, error) {
	m.mu.Lock()
	pending := m.pending
	if pending == nil || pending.request.RequestID != requestID {
		m.mu.Unlock()
		return false, nil
	}
	token, err := m.createToken()
	if err != nil {
		m.mu.Unlock()
		return false, fmt.Errorf("channel: create pairing token: %w", err)
	}
	if !ValidToken(token) {
		m.mu.Unlock()
		return false, errors.New("channel: generated token is invalid")
	}
	now := formatISO(m.now())
	state := ChannelState{
		Version:              1,
		LegacyCleanupVersion: m.state.LegacyCleanupVersion,
		ExtensionID:          pending.request.ExtensionID,
		ExtensionVersion:     pending.request.ExtensionVersion,
		Token:                token,
		PairedAt:             now,
		LastSeenAt:           now,
	}
	if m.store != nil {
		if err := m.store.Write(state); err != nil {
			m.mu.Unlock()
			return false, err
		}
	}
	if pending.timer != nil {
		pending.timer.Stop()
	}
	m.pending = nil
	m.state = state
	sendDecision(pending.decision, PairingDecision{Approved: true, Token: token, Reason: "approved"})
	m.mu.Unlock()
	return true, nil
}

func (m *PairingManager) Deny(requestID string) bool {
	m.mu.Lock()
	pending := m.pending
	if pending == nil || pending.request.RequestID != requestID {
		m.mu.Unlock()
		return false
	}
	m.pending = nil
	if pending.timer != nil {
		pending.timer.Stop()
	}
	sendDecision(pending.decision, PairingDecision{Approved: false, Reason: "denied"})
	m.mu.Unlock()
	return true
}

func (m *PairingManager) RespondPairing(requestID string, approve bool) (bool, error) {
	if approve {
		return m.Approve(requestID)
	}
	return m.Deny(requestID), nil
}

func (m *PairingManager) Revoke() (bool, error) {
	m.mu.Lock()
	if err := m.loadLocked(); err != nil {
		m.mu.Unlock()
		return false, err
	}
	hadPairing := m.state.ExtensionID != ""
	if m.pending != nil {
		pending := m.pending
		m.pending = nil
		if pending.timer != nil {
			pending.timer.Stop()
		}
		sendDecision(pending.decision, PairingDecision{Approved: false, Reason: "denied"})
	}
	next := ChannelState{
		Version:              1,
		LegacyCleanupVersion: m.state.LegacyCleanupVersion,
	}
	if m.store != nil {
		if err := m.store.Write(next); err != nil {
			m.mu.Unlock()
			return false, err
		}
	}
	m.state = next
	hook := m.revokeHook
	m.mu.Unlock()
	if hook != nil {
		hook()
	}
	return hadPairing, nil
}

// HandleHello evaluates a parsed channel.hello frame and returns either the
// ready/pairing control frame to send or an error outcome to reject the socket.
func (m *PairingManager) HandleHello(extensionID string, hello ChannelHello) (HelloOutcome, error) {
	if err := ValidateProtocolVersion(hello.ProtocolVersion); err != nil {
		return HelloOutcome{
			Kind:         OutcomeError,
			ErrorCode:    ErrorProtocolMismatch,
			ErrorMessage: "Protocol version mismatch",
			CloseCode:    4002,
		}, nil
	}
	if hello.Token != "" && !ValidToken(hello.Token) {
		return HelloOutcome{
			Kind:         OutcomeError,
			ErrorCode:    ErrorInvalidMessage,
			ErrorMessage: "Invalid channel token",
			CloseCode:    4002,
		}, nil
	}
	if extensionID == "" {
		extensionID = FallbackExtensionID
	}

	auth, err := m.Authorize(extensionID, hello.Token)
	if err != nil {
		return HelloOutcome{}, err
	}
	switch auth.Kind {
	case AuthOK:
		return HelloOutcome{
			Kind:  OutcomeReady,
			Frame: m.readyFrame(),
		}, nil
	case AuthUnauthorized:
		if !hello.Repair {
			return HelloOutcome{
				Kind:         OutcomeError,
				ErrorCode:    ErrorAuthFailed,
				ErrorMessage: "Token rejected",
				CloseCode:    4001,
			}, nil
		}
	case AuthOccupied, AuthUnpaired:
		// Fall through to pairing, matching apps/daemon/src/ws/server.ts.
	}

	begin, err := m.RequestPairing(extensionID, hello.ExtensionVersion)
	if err != nil {
		return HelloOutcome{}, err
	}
	switch begin.Kind {
	case PairingPending:
		return HelloOutcome{
			Kind:     OutcomePairing,
			Frame:    m.pairingFrame(begin.Request.RequestID),
			Request:  begin.Request,
			Decision: begin.Decision,
		}, nil
	case PairingBusy:
		return HelloOutcome{
			Kind:         OutcomeError,
			ErrorCode:    ErrorPairingDenied,
			ErrorMessage: "Another approval is pending",
			CloseCode:    4003,
		}, nil
	case PairingRateLimited:
		return HelloOutcome{
			Kind:         OutcomeError,
			ErrorCode:    ErrorRateLimited,
			ErrorMessage: "Too many pairing requests",
			CloseCode:    4009,
		}, nil
	default:
		return HelloOutcome{}, errors.New("channel: unknown pairing result")
	}
}

// Authorize performs authentication with persistence and is exported as the
// semantic alias used by the state machine.
func (m *PairingManager) Authorize(extensionID, token string) (AuthResult, error) {
	m.mu.Lock()
	res, err := m.handleSecuredHelloLocked(extensionID, token)
	m.mu.Unlock()
	return res, err
}

func (m *PairingManager) readyFrame() ChannelReady {
	frame := ChannelReady{
		Type:               "channel.ready",
		ProtocolVersion:    m.protocolVersion,
		MinProtocolVersion: m.minProtocolVersion,
	}
	if len(m.features) > 0 {
		frame.Features = append([]string(nil), m.features...)
	}
	return frame
}

func (m *PairingManager) pairingFrame(requestID string) ChannelPairing {
	return ChannelPairing{
		Type:            "channel.pairing",
		ProtocolVersion: m.protocolVersion,
		RequestID:       requestID,
	}
}

func (m *PairingManager) PairedFrame(token string) ChannelPaired {
	frame := ChannelPaired{
		Type:               "channel.paired",
		ProtocolVersion:    m.protocolVersion,
		MinProtocolVersion: m.minProtocolVersion,
		Token:              token,
	}
	if len(m.features) > 0 {
		frame.Features = append([]string(nil), m.features...)
	}
	return frame
}

func newToken() (string, error) {
	buf := make([]byte, ChannelTokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func CreateChannelToken() (string, error) {
	return newToken()
}

func tokensEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func newRequestID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", buf[0:4], buf[4:6], buf[6:8], buf[8:10], buf[10:16])
}

func formatISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func sendDecision(ch chan PairingDecision, decision PairingDecision) {
	select {
	case ch <- decision:
	default:
	}
}
