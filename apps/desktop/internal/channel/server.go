package channel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

var extensionOriginRegexp = regexp.MustCompile(`^chrome-extension://([a-p]{32})/?$`)

type Options struct {
	Host               string
	Port               int
	Version            string
	Auth               string
	Events             events.Sink
	Router             *Router
	State              *StateStore
	Pairing            *PairingManager
	Features           []string
	ProtocolVersion    int
	MinProtocolVersion int
	PingInterval       time.Duration
	PingTimeout        time.Duration
	WriteTimeout       time.Duration
	HelloTimeout       time.Duration
	PairingTimeout     time.Duration
}

func (o Options) pinginterval() time.Duration {
	if o.PingInterval > 0 {
		return o.PingInterval
	}
	if o.PingInterval < 0 {
		return 0
	}
	return 20 * time.Second
}

func (o Options) pingtimeout() time.Duration {
	if o.PingTimeout > 0 {
		return o.PingTimeout
	}
	return 10 * time.Second
}

func (o Options) writetimeout() time.Duration {
	if o.WriteTimeout > 0 {
		return o.WriteTimeout
	}
	return 5 * time.Second
}

func (o Options) hellotimeout() time.Duration {
	if o.HelloTimeout > 0 {
		return o.HelloTimeout
	}
	return 5 * time.Second
}

type ExtensionStatus struct {
	Installed        bool            `json:"installed"`
	Connected        bool            `json:"connected"`
	ExtensionID      string          `json:"extensionId,omitempty"`
	ExtensionVersion string          `json:"extensionVersion,omitempty"`
	LastSeenAt       string          `json:"lastSeenAt,omitempty"`
	Port             int             `json:"port,omitempty"`
	Auth             string          `json:"auth"`
	PendingRequest   *PairingRequest `json:"pendingRequest,omitempty"`
}

type Server struct {
	opts       Options
	mux        *http.ServeMux
	http       *http.Server
	ln         net.Listener
	baseCtx    context.Context
	baseCancel context.CancelFunc
	router     *Router
	pairing    *PairingManager
	sink       events.Sink
	initErr    error

	authOverride string
	stopCh       chan struct{}
	stopOnce     sync.Once
	serveDone    chan struct{}

	mu           sync.Mutex
	conns        map[uint64]*Connection
	active       *Connection
	latestAuthID uint64
	nextID       uint64
	started      bool
	stopped      bool
	serveErr     error
}

func NewServer(opts Options) *Server {
	originalState := opts.State
	originalPairing := opts.Pairing
	if opts.Host == "" {
		opts.Host = "127.0.0.1"
	}
	if opts.Version == "" {
		opts.Version = "0.1.0"
	}
	if opts.Auth == "" {
		opts.Auth = "unpaired"
	}
	if opts.Port == 0 {
		opts.Port = 0
	}
	if opts.Events == nil {
		opts.Events = events.NopSink{}
	}
	if opts.ProtocolVersion <= 0 {
		opts.ProtocolVersion = ProtocolVersion
	}
	if opts.MinProtocolVersion <= 0 {
		opts.MinProtocolVersion = MinProtocolVersion
	}

	sink := opts.Events
	pairing := originalPairing
	if pairing == nil {
		pairing = NewPairingManager(PairingOptions{
			Store:              originalState,
			Events:             sink,
			PendingTimeout:     opts.PairingTimeout,
			ProtocolVersion:    opts.ProtocolVersion,
			MinProtocolVersion: opts.MinProtocolVersion,
			Features:           opts.Features,
		})
	}
	router := opts.Router
	if router == nil {
		router = NewRouter(RouterDeps{Events: sink, Features: opts.Features})
	}

	baseCtx, baseCancel := context.WithCancel(context.Background())
	s := &Server{
		opts:       opts,
		baseCtx:    baseCtx,
		baseCancel: baseCancel,
		router:     router,
		pairing:    pairing,
		sink:       sink,
		stopCh:     make(chan struct{}),
		serveDone:  make(chan struct{}),
		conns:      make(map[uint64]*Connection),
		mux:        http.NewServeMux(),
	}
	if originalPairing == nil && (opts.Auth == "paired" || opts.Auth == "unpaired") && originalState == nil {
		s.authOverride = opts.Auth
	}
	if err := pairing.Load(); err != nil {
		s.initErr = err
	}
	pairing.SetRevokeHook(func() { s.onPairingRevoked() })

	s.mux.HandleFunc("GET /health", s.handleHealth)
	s.mux.HandleFunc("GET /ws", s.handleWS)
	s.http = &http.Server{
		Handler:           s.mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) Pairing() *PairingManager {
	return s.pairing
}

func (s *Server) Router() *Router {
	return s.router
}

func extensionIDFromOrigin(origin string) string {
	m := extensionOriginRegexp.FindStringSubmatch(strings.TrimSpace(origin))
	if len(m) != 2 {
		return ""
	}
	return m[1]
}

func sameHostOrigin(origin, host string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	return strings.EqualFold(u.Host, host)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin != "" && extensionIDFromOrigin(origin) == "" && !sameHostOrigin(origin, r.Host) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	health := ChannelHealth{
		Service:            ServiceName,
		ProtocolVersion:    s.opts.ProtocolVersion,
		MinProtocolVersion: s.opts.MinProtocolVersion,
		AppVersion:         s.opts.Version,
		Auth:               s.auth(),
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(health)
}

func (s *Server) auth() string {
	if s.authOverride != "" {
		return s.authOverride
	}
	if s.pairing != nil {
		return s.pairing.Status().Auth
	}
	switch s.opts.Auth {
	case "paired":
		return "paired"
	default:
		return "unpaired"
	}
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	extensionID := extensionIDFromOrigin(origin)
	if origin != "" && extensionID == "" && !sameHostOrigin(origin, r.Host) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns:  []string{"chrome-extension://*"},
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		return
	}
	if extensionID == "" {
		extensionID = FallbackExtensionID
	}
	conn := newConnection(s, ws, extensionID)
	s.addConnection(conn)
	conn.start()
}

func (s *Server) nextConnectionID() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextID++
	return s.nextID
}

func (s *Server) addConnection(c *Connection) {
	s.mu.Lock()
	s.conns[c.id] = c
	s.mu.Unlock()
}

func (s *Server) removeConnection(c *Connection) {
	s.mu.Lock()
	delete(s.conns, c.id)
	wasActive := s.active == c
	if wasActive {
		s.active = nil
	}
	s.mu.Unlock()
	if wasActive {
		s.emitStatus()
	}
}

func (s *Server) connectionAuthenticated(c *Connection) {
	s.mu.Lock()
	if c.id < s.latestAuthID {
		s.mu.Unlock()
		_ = c.CloseWithStatus(websocket.StatusCode(4000), "Replaced")
		return
	}
	s.latestAuthID = c.id
	previous := s.active
	s.active = c
	s.mu.Unlock()
	if previous != nil && previous != c {
		_ = previous.CloseWithStatus(websocket.StatusCode(4000), "Replaced")
	}
	s.emitStatus()
}

func (s *Server) onPairingRevoked() {
	s.mu.Lock()
	conns := make([]*Connection, 0, len(s.conns))
	for _, c := range s.conns {
		conns = append(conns, c)
	}
	s.mu.Unlock()
	for _, c := range conns {
		if c.IsAuthenticated() {
			_ = c.SendErrorAndClose(ErrorRevoked, "Authorization was revoked", 4004)
		}
	}
	s.emitStatus()
}

func (s *Server) RevokePairing() (bool, error) {
	if s.pairing == nil {
		return false, nil
	}
	return s.pairing.Revoke()
}

func (s *Server) Revoke() (bool, error) {
	return s.RevokePairing()
}

func (s *Server) Status() ExtensionStatus {
	s.mu.Lock()
	connected := s.active != nil
	s.mu.Unlock()
	var pairingStatus PairingStatus
	var pending *PairingRequest
	if s.pairing != nil {
		pairingStatus = s.pairing.Status()
		pending = s.pairing.PendingRequest()
	}
	auth := s.auth()
	if pending != nil {
		auth = "pending"
	}
	status := ExtensionStatus{
		Installed:        pairingStatus.Auth == "paired",
		Connected:        connected,
		ExtensionID:      pairingStatus.ExtensionID,
		ExtensionVersion: pairingStatus.ExtensionVersion,
		LastSeenAt:       pairingStatus.LastSeenAt,
		Port:             s.port(),
		Auth:             auth,
		PendingRequest:   pending,
	}
	if s.authOverride == "paired" {
		status.Installed = true
	}
	return status
}

// SupportsFeature reports whether the channel was configured with feature.
func (s *Server) SupportsFeature(feature string) bool {
	if s == nil {
		return false
	}
	return supportsFeature(s.opts.Features, feature)
}

func (s *Server) port() int {
	s.mu.Lock()
	ln := s.ln
	s.mu.Unlock()
	if ln == nil {
		return s.opts.Port
	}
	_, portStr, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		return s.opts.Port
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		return s.opts.Port
	}
	return port
}

func (s *Server) emitStatus() {
	if s.sink == nil {
		return
	}
	status := s.Status()
	// Re-check pending/connected after snapshot is not critical; Status already
	// takes the locks it needs without holding them while emitting.
	s.sink.Emit("extension.statusChanged", status)
}

// Send writes a message to the currently authenticated extension socket.
func (s *Server) Send(v any) error {
	s.mu.Lock()
	active := s.active
	s.mu.Unlock()
	if active == nil {
		return ErrConnectionClosed
	}
	return active.Send(v)
}

func (s *Server) Addr() string {
	s.mu.Lock()
	ln := s.ln
	s.mu.Unlock()
	if ln == nil {
		return ""
	}
	return ln.Addr().String()
}

func (s *Server) ConnectionCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.conns)
}

func (s *Server) Start(ctx context.Context) error {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return errors.New("channel: server already started")
	}
	if s.initErr != nil {
		err := s.initErr
		s.mu.Unlock()
		return err
	}
	if s.opts.Host != "127.0.0.1" {
		s.mu.Unlock()
		return fmt.Errorf("channel: refusing to bind non-loopback host %q", s.opts.Host)
	}
	if s.opts.Port < 0 || s.opts.Port > 65535 {
		s.mu.Unlock()
		return fmt.Errorf("channel: invalid port %d", s.opts.Port)
	}
	host := s.opts.Host
	port := s.opts.Port
	s.mu.Unlock()

	ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return fmt.Errorf("channel: listen on %s:%d: %w", host, port, err)
	}
	s.mu.Lock()
	s.ln = ln
	s.started = true
	s.stopped = false
	s.mu.Unlock()

	go func() {
		defer close(s.serveDone)
		err := s.http.Serve(ln)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			s.mu.Lock()
			s.serveErr = err
			s.mu.Unlock()
		}
	}()

	if ctx != nil {
		go func() {
			select {
			case <-ctx.Done():
				_ = s.Stop(context.Background())
			case <-s.stopCh:
			}
		}()
	}
	return nil
}

func (s *Server) Stop(ctx context.Context) error {
	s.mu.Lock()
	if !s.started || s.stopped {
		s.mu.Unlock()
		return nil
	}
	s.stopped = true
	conns := make([]*Connection, 0, len(s.conns))
	for _, c := range s.conns {
		conns = append(conns, c)
	}
	s.mu.Unlock()

	s.stopOnce.Do(func() { close(s.stopCh) })
	s.baseCancel()
	for _, c := range conns {
		c.forceClose()
	}

	shutdownCtx := ctx
	if shutdownCtx == nil {
		shutdownCtx = context.Background()
	}
	err := s.http.Shutdown(shutdownCtx)
	select {
	case <-s.serveDone:
	case <-shutdownCtx.Done():
		if err == nil {
			err = shutdownCtx.Err()
		}
	}
	s.mu.Lock()
	serveErr := s.serveErr
	s.mu.Unlock()
	if err == nil && serveErr != nil {
		err = serveErr
	}
	return err
}
