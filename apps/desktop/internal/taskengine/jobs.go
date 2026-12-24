package taskengine

// Job kinds persisted in tasks.type and used as River job kinds.
const (
	KindCollection       = "collection"
	KindCollectionIngest = "collection.ingest"
	KindSocialCapture    = "social_capture"
	KindTrackingRefresh  = "tracking_refresh"
	KindReviewAnalysis   = "review_analysis"
	KindDemo             = "demo"

	// ReviewAnalysisQueue is the dedicated River queue for LLM review aspect work.
	ReviewAnalysisQueue = "review_analysis"
)

// CollectionJobArgs starts a collection run for a task.
type CollectionJobArgs struct {
	TaskID    string `json:"taskId"`
	AttemptID string `json:"attemptId,omitempty"`
}

func (CollectionJobArgs) Kind() string { return KindCollection }

// CollectionIngestJobArgs processes one persisted collection ResultBatch.
type CollectionIngestJobArgs struct {
	BatchID     string `json:"batchId"`
	TaskID      string `json:"taskId,omitempty"`
	AttemptID   string `json:"attemptId,omitempty"`
	ExecutionID string `json:"executionId,omitempty"`
}

func (CollectionIngestJobArgs) Kind() string { return KindCollectionIngest }

// SocialCaptureJobArgs captures a social page/run for a task.
type SocialCaptureJobArgs struct {
	TaskID    string `json:"taskId"`
	AttemptID string `json:"attemptId,omitempty"`
	RunID     string `json:"runId"`
}

func (SocialCaptureJobArgs) Kind() string { return KindSocialCapture }

// TrackingRefreshJobArgs refreshes a tracked listing/product.
type TrackingRefreshJobArgs struct {
	TaskID    string `json:"taskId"`
	AttemptID string `json:"attemptId,omitempty"`
	ProductID string `json:"productId"`
	ListingID string `json:"listingId"`
}

func (TrackingRefreshJobArgs) Kind() string { return KindTrackingRefresh }

// ReviewAnalysisJobArgs runs review analysis for a listing/listing task.
type ReviewAnalysisJobArgs struct {
	TaskID    string `json:"taskId"`
	AttemptID string `json:"attemptId,omitempty"`
	ListingID string `json:"listingId,omitempty"`
}

func (ReviewAnalysisJobArgs) Kind() string { return KindReviewAnalysis }

// DemoJobArgs is a minimal job used in tests and smoke checks.
type DemoJobArgs struct {
	Message string `json:"message"`
}

func (DemoJobArgs) Kind() string { return KindDemo }
