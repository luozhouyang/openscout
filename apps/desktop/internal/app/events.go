package app

import (
	"encoding/json"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// Event names match the existing UI event channel names.
const (
	EventResearchTaskUpdated          = "research.task.updated"
	EventResearchTaskProgress         = "research.task.progress"
	EventProductReviewAnalysisUpdated = "products.reviewAnalysis.updated"
	EventResearchRunUpdated           = "research.run.updated"
	EventSocialCaptureUpdated         = "social.capture.updated"
	EventExtensionPairingRequest      = "extension.pairingRequest"
	EventExtensionStatus              = "extension.statusChanged"
	EventUpdateStatusChanged          = "update.statusChanged"
)

// ResearchTaskUpdated mirrors the ResearchTask contract JSON fields.
type ResearchTaskUpdated struct {
	ID                  string         `json:"id"`
	Name                string         `json:"name,omitempty"`
	Status              string         `json:"status,omitempty"`
	Progress            float64        `json:"progress,omitempty"`
	Input               map[string]any `json:"input,omitempty"`
	Platforms           []string       `json:"platforms,omitempty"`
	StartedAt           string         `json:"startedAt,omitempty"`
	CompletedAt         string         `json:"completedAt,omitempty"`
	CreatedAt           string         `json:"createdAt,omitempty"`
	LastStage           string         `json:"lastStage,omitempty"`
	LastProgressMessage string         `json:"lastProgressMessage,omitempty"`
	LastActivityAt      string         `json:"lastActivityAt,omitempty"`
	NextAttemptAt       string         `json:"nextAttemptAt,omitempty"`
	AttemptCount        int            `json:"attemptCount,omitempty"`
}

// ResearchTaskProgress mirrors ResearchTaskProgressEventSchema.
type ResearchTaskProgress struct {
	TaskID   string  `json:"taskId"`
	Status   string  `json:"status"`
	Progress float64 `json:"progress"`
	StepID   string  `json:"stepId,omitempty"`
	Message  string  `json:"message,omitempty"`
}

// ProductReviewAnalysisUpdated mirrors ProductReviewAnalysisUpdatedEventSchema.
type ProductReviewAnalysisUpdated struct {
	ListingIDs []string `json:"listingIds"`
	Status     string   `json:"status"`
	UpdatedAt  string   `json:"updatedAt"`
}

// ResearchRunUpdated mirrors the ResearchRun contract JSON fields.
type ResearchRunUpdated struct {
	ID          string         `json:"id"`
	SessionID   string         `json:"sessionId,omitempty"`
	Objective   string         `json:"objective,omitempty"`
	Markets     []string       `json:"markets,omitempty"`
	Platforms   []string       `json:"platforms,omitempty"`
	Constraints map[string]any `json:"constraints,omitempty"`
	Status      string         `json:"status,omitempty"`
	CreatedAt   string         `json:"createdAt,omitempty"`
	UpdatedAt   string         `json:"updatedAt,omitempty"`
}

// SocialCaptureError describes one capture error entry.
type SocialCaptureError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// SocialCaptureUpdated mirrors SocialCaptureRunSummarySchema.
type SocialCaptureUpdated struct {
	ID           string               `json:"id"`
	Platform     string               `json:"platform"`
	Mode         string               `json:"mode"`
	Status       string               `json:"status"`
	Query        string               `json:"query,omitempty"`
	Subject      map[string]any       `json:"subject,omitempty"`
	PostCount    int                  `json:"postCount"`
	CommentCount int                  `json:"commentCount"`
	ErrorCount   int                  `json:"errorCount"`
	Warnings     []string             `json:"warnings"`
	Errors       []SocialCaptureError `json:"errors"`
	StartedAt    string               `json:"startedAt,omitempty"`
	CompletedAt  string               `json:"completedAt,omitempty"`
	CreatedAt    string               `json:"createdAt"`
}

// PendingPairingRequest mirrors PendingPairingRequestSchema.
type PendingPairingRequest struct {
	RequestID        string `json:"requestId"`
	ExtensionID      string `json:"extensionId"`
	ExtensionVersion string `json:"extensionVersion"`
	RequestedAt      string `json:"requestedAt"`
}

// ExtensionStatus mirrors ExtensionStatusSchema.
type ExtensionStatus struct {
	Installed          bool                   `json:"installed"`
	Connected          bool                   `json:"connected"`
	ExtensionID        string                 `json:"extensionId,omitempty"`
	ExtensionVersion   string                 `json:"extensionVersion,omitempty"`
	LastSeenAt         string                 `json:"lastSeenAt,omitempty"`
	Port               int                    `json:"port,omitempty"`
	Auth               string                 `json:"auth,omitempty"`
	PendingRequest     *PendingPairingRequest `json:"pendingRequest,omitempty"`
	RecommendedVersion string                 `json:"recommendedVersion,omitempty"`
	StoreURL           string                 `json:"storeUrl,omitempty"`
	UpdateRecommended  bool                   `json:"updateRecommended,omitempty"`
}

// ExtensionPairingRequest mirrors ExtensionPairingRequestSchema.
type ExtensionPairingRequest struct {
	RequestID        string `json:"requestId"`
	ExtensionID      string `json:"extensionId"`
	ExtensionVersion string `json:"extensionVersion"`
	RequestedAt      string `json:"requestedAt"`
}

// UpdateStatusChangedEvent is re-exported so typed registration in the main
// package can reference the update event payload without extra imports.
type UpdateStatusChangedEvent = system.UpdateStatus

// EventEmitter is the minimal emit surface needed by WailsEventSink.
type EventEmitter interface {
	Emit(name string, data ...any) bool
}

// WailsEventSink adapts Wails' EventManager to the internal events.Sink
// interface. The EventManager satisfies EventEmitter directly.
type WailsEventSink struct {
	emitter EventEmitter
}

// NewWailsEventSink creates a sink backed by a Wails event emitter.
func NewWailsEventSink(emitter EventEmitter) *WailsEventSink {
	return &WailsEventSink{emitter: emitter}
}

// Emit forwards an event to Wails. Wails only delivers an event when the
// payload has the exact Go type registered with application.RegisterEvent, so
// payloads emitted by internal packages are converted to the app event types.
func (s *WailsEventSink) Emit(name string, payload any) {
	if s == nil || s.emitter == nil {
		return
	}
	s.emitter.Emit(name, normalizeWailsEventPayload(name, payload))
}

func normalizeWailsEventPayload(name string, payload any) any {
	switch name {
	case EventExtensionPairingRequest:
		switch v := payload.(type) {
		case channel.PairingRequest:
			return pairingRequestFromChannel(v)
		case *channel.PairingRequest:
			if v != nil {
				return pairingRequestFromChannel(*v)
			}
		}
	case EventExtensionStatus:
		switch v := payload.(type) {
		case channel.ExtensionStatus:
			return extensionStatusFromChannel(v)
		case *channel.ExtensionStatus:
			if v != nil {
				return extensionStatusFromChannel(*v)
			}
		}
	case EventResearchTaskUpdated:
		switch v := payload.(type) {
		case taskengine.TaskRecord:
			return researchTaskUpdatedFromEngine(v)
		case *taskengine.TaskRecord:
			if v != nil {
				return researchTaskUpdatedFromEngine(*v)
			}
		}
	case EventProductReviewAnalysisUpdated:
		switch v := payload.(type) {
		case events.ProductReviewAnalysisUpdated:
			return ProductReviewAnalysisUpdated{
				ListingIDs: v.ListingIDs,
				Status:     v.Status,
				UpdatedAt:  v.UpdatedAt,
			}
		case *events.ProductReviewAnalysisUpdated:
			if v != nil {
				return ProductReviewAnalysisUpdated{
					ListingIDs: v.ListingIDs,
					Status:     v.Status,
					UpdatedAt:  v.UpdatedAt,
				}
			}
		}
	case EventResearchTaskProgress:
		switch v := payload.(type) {
		case taskengine.ResearchTaskProgressEvent:
			return ResearchTaskProgress{
				TaskID:   v.TaskID,
				Status:   v.Status,
				Progress: v.Progress,
				Message:  v.Message,
			}
		case *taskengine.ResearchTaskProgressEvent:
			if v != nil {
				return ResearchTaskProgress{
					TaskID:   v.TaskID,
					Status:   v.Status,
					Progress: v.Progress,
					Message:  v.Message,
				}
			}
		}
	}
	return payload
}

func researchTaskUpdatedFromEngine(task taskengine.TaskRecord) ResearchTaskUpdated {
	out := ResearchTaskUpdated{
		ID:           task.ID,
		Name:         task.Name,
		Status:       task.Status,
		Progress:     task.Progress,
		AttemptCount: task.AttemptCount,
		CreatedAt:    task.CreatedAt,
	}
	if task.StartedAt != nil {
		out.StartedAt = *task.StartedAt
	}
	if task.CompletedAt != nil {
		out.CompletedAt = *task.CompletedAt
	}
	if task.LastStage != nil {
		out.LastStage = *task.LastStage
	}
	if task.LastProgressMessage != nil {
		out.LastProgressMessage = *task.LastProgressMessage
	}
	if task.LastActivityAt != nil {
		out.LastActivityAt = *task.LastActivityAt
	}
	if task.NextAttemptAt != nil {
		out.NextAttemptAt = *task.NextAttemptAt
	}
	if len(task.Payload) > 0 {
		var decoded struct {
			Input     map[string]any `json:"input"`
			Platforms []string       `json:"platforms"`
		}
		if json.Unmarshal(task.Payload, &decoded) == nil {
			out.Input = decoded.Input
			out.Platforms = decoded.Platforms
		}
	}
	return out
}

func pairingRequestFromChannel(req channel.PairingRequest) ExtensionPairingRequest {
	return ExtensionPairingRequest{
		RequestID:        req.RequestID,
		ExtensionID:      req.ExtensionID,
		ExtensionVersion: req.ExtensionVersion,
		RequestedAt:      req.RequestedAt,
	}
}

func extensionStatusFromChannel(status channel.ExtensionStatus) ExtensionStatus {
	out := ExtensionStatus{
		Installed:        status.Installed,
		Connected:        status.Connected,
		ExtensionID:      status.ExtensionID,
		ExtensionVersion: status.ExtensionVersion,
		LastSeenAt:       status.LastSeenAt,
		Port:             status.Port,
		Auth:             status.Auth,
	}
	if status.PendingRequest != nil {
		converted := pairingRequestFromChannel(*status.PendingRequest)
		out.PendingRequest = &PendingPairingRequest{
			RequestID:        converted.RequestID,
			ExtensionID:      converted.ExtensionID,
			ExtensionVersion: converted.ExtensionVersion,
			RequestedAt:      converted.RequestedAt,
		}
	}
	return out
}
