// Command channel-e2e runs the desktop channel server for Playwright E2E tests
// and exposes a small loopback control API so a test can approve or deny
// pending pairing requests.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
)

type eventSink struct {
	mu                   sync.Mutex
	pairingRequests      int
	desktopFocusRequests int
}

func (s *eventSink) Emit(name string, _ any) {
	if name != channel.PairingRequestEventName {
		return
	}
	s.mu.Lock()
	s.pairingRequests++
	s.mu.Unlock()
}

func (s *eventSink) PairingRequests() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pairingRequests
}

func (s *eventSink) RecordDesktopFocus() {
	s.mu.Lock()
	s.desktopFocusRequests++
	s.mu.Unlock()
}

func (s *eventSink) DesktopFocusRequests() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.desktopFocusRequests
}

type statusPayload struct {
	Status               channel.ExtensionStatus `json:"status"`
	PairingRequests      int                     `json:"pairingRequests"`
	DesktopFocusRequests int                     `json:"desktopFocusRequests"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func main() {
	port := flag.Int("port", channel.DefaultPort, "loopback channel port")
	stateFile := flag.String("state-file", "", "channel state file path")
	flag.Parse()
	if *stateFile == "" {
		log.Fatal("--state-file is required")
	}

	sink := &eventSink{}
	router := channel.NewRouter(channel.RouterDeps{
		DesktopFocus: channel.MessageHandlerFunc(func(context.Context, channel.MessageEnvelope) error {
			sink.RecordDesktopFocus()
			return nil
		}),
	})
	server := channel.NewServer(channel.Options{
		Host:    "127.0.0.1",
		Port:    *port,
		Version: "e2e",
		Events:  sink,
		Router:  router,
		State:   channel.NewStateStore(*stateFile),
	})
	if err := server.Start(context.Background()); err != nil {
		log.Fatalf("start channel server: %v", err)
	}

	respond := func(approve bool) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			pending := server.Pairing().PendingRequest()
			if pending == nil {
				writeJSON(w, http.StatusConflict, map[string]any{
					"ok":    false,
					"error": "no pending pairing request",
				})
				return
			}
			ok, err := server.Pairing().RespondPairing(pending.RequestID, approve)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{
					"ok":    false,
					"error": err.Error(),
				})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":        ok,
				"requestId": pending.RequestID,
			})
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, statusPayload{
			Status:               server.Status(),
			PairingRequests:      sink.PairingRequests(),
			DesktopFocusRequests: sink.DesktopFocusRequests(),
		})
	})
	mux.HandleFunc("POST /approve", respond(true))
	mux.HandleFunc("POST /deny", respond(false))

	controlLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatalf("listen control server: %v", err)
	}
	controlServer := &http.Server{Handler: mux}
	go func() {
		if err := controlServer.Serve(controlLn); err != nil && err != http.ErrServerClosed {
			log.Printf("control server stopped: %v", err)
		}
	}()

	controlPort := controlLn.Addr().(*net.TCPAddr).Port
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
		"port":        *port,
		"controlPort": controlPort,
	})

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	<-signals

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = controlServer.Shutdown(ctx)
	_ = server.Stop(ctx)
}
