package app

import "testing"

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
