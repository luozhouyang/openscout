package app

import (
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
)

type fakeEmitter struct {
	name    string
	payload any
	calls   int
}

func (f *fakeEmitter) Emit(name string, data ...any) bool {
	f.name = name
	f.calls++
	if len(data) > 0 {
		f.payload = data[0]
	}
	return true
}

func TestWailsEventSink(t *testing.T) {
	emitter := &fakeEmitter{}
	sink := NewWailsEventSink(emitter)
	payload := ResearchTaskUpdated{ID: "t1", Name: "Test"}
	sink.Emit(EventResearchTaskUpdated, payload)
	if emitter.name != EventResearchTaskUpdated || emitter.calls != 1 {
		t.Fatalf("unexpected emit: %#v", emitter)
	}
	if got, ok := emitter.payload.(ResearchTaskUpdated); !ok || got.ID != "t1" {
		t.Fatalf("unexpected payload: %#v", emitter.payload)
	}
}

func TestWailsEventSinkConvertsChannelPairingRequest(t *testing.T) {
	emitter := &fakeEmitter{}
	sink := NewWailsEventSink(emitter)
	sink.Emit(EventExtensionPairingRequest, channel.PairingRequest{
		RequestID:        "req-1",
		ExtensionID:      "jjkbnihikjamjkgajhhjnjjkhaonaide",
		ExtensionVersion: "0.1.0",
		RequestedAt:      "2026-12-17T11:19:00.000Z",
	})
	got, ok := emitter.payload.(ExtensionPairingRequest)
	if !ok {
		t.Fatalf("unexpected payload type: %T", emitter.payload)
	}
	if got.RequestID != "req-1" || got.ExtensionID != "jjkbnihikjamjkgajhhjnjjkhaonaide" ||
		got.ExtensionVersion != "0.1.0" || got.RequestedAt != "2026-12-17T11:19:00.000Z" {
		t.Fatalf("unexpected payload: %#v", got)
	}
}

func TestWailsEventSinkConvertsChannelExtensionStatus(t *testing.T) {
	emitter := &fakeEmitter{}
	sink := NewWailsEventSink(emitter)
	sink.Emit(EventExtensionStatus, channel.ExtensionStatus{
		Installed:        true,
		Connected:        true,
		ExtensionID:      "jjkbnihikjamjkgajhhjnjjkhaonaide",
		ExtensionVersion: "0.1.0",
		LastSeenAt:       "2026-12-17T11:19:00.000Z",
		Port:             47831,
		Auth:             "pending",
		PendingRequest: &channel.PairingRequest{
			RequestID:        "req-1",
			ExtensionID:      "jjkbnihikjamjkgajhhjnjjkhaonaide",
			ExtensionVersion: "0.1.0",
			RequestedAt:      "2026-12-17T11:19:00.000Z",
		},
	})
	got, ok := emitter.payload.(ExtensionStatus)
	if !ok {
		t.Fatalf("unexpected payload type: %T", emitter.payload)
	}
	if !got.Installed || !got.Connected || got.Port != 47831 || got.Auth != "pending" {
		t.Fatalf("unexpected payload: %#v", got)
	}
	if got.PendingRequest == nil || got.PendingRequest.RequestID != "req-1" {
		t.Fatalf("unexpected pending request: %#v", got.PendingRequest)
	}
}

func TestWailsEventSinkNilSafe(t *testing.T) {
	var sink *WailsEventSink
	sink.Emit("x", nil)
	NewWailsEventSink(nil).Emit("x", nil)
}

func TestEventNames(t *testing.T) {
	names := map[string]string{
		"research.task.updated":           EventResearchTaskUpdated,
		"research.task.progress":          EventResearchTaskProgress,
		"products.reviewAnalysis.updated": EventProductReviewAnalysisUpdated,
		"research.run.updated":            EventResearchRunUpdated,
		"social.capture.updated":          EventSocialCaptureUpdated,
		"extension.pairingRequest":        EventExtensionPairingRequest,
		"extension.statusChanged":         EventExtensionStatus,
		"update.statusChanged":            EventUpdateStatusChanged,
	}
	for want, got := range names {
		if got != want {
			t.Fatalf("event constant mismatch: got %q want %q", got, want)
		}
	}
}
