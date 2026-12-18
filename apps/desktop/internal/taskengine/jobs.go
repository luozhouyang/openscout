package taskengine

// Job kinds persisted in task_jobs.kind and used as River job kinds.
const (
	KindCollection      = "collection"
	KindSocialCapture   = "social_capture"
	KindTrackingRefresh = "tracking_refresh"
	KindReviewAnalysis  = "review_analysis"
	KindDemo            = "demo"

	// ReviewAnalysisQueue is the dedicated River queue for LLM review aspect work.
	ReviewAnalysisQueue = "review_analysis"
)

// CollectionJobArgs starts a collection run for a task.
type CollectionJobArgs struct {
	TaskID string `json:"taskId"`
}

func (CollectionJobArgs) Kind() string { return KindCollection }

// SocialCaptureJobArgs captures a social page/run for a task.
type SocialCaptureJobArgs struct {
	TaskID string `json:"taskId"`
	RunID  string `json:"runId"`
}

func (SocialCaptureJobArgs) Kind() string { return KindSocialCapture }

// TrackingRefreshJobArgs refreshes a tracked listing/product.
type TrackingRefreshJobArgs struct {
	TaskID    string `json:"taskId"`
	ProductID string `json:"productId"`
	ListingID string `json:"listingId"`
}

func (TrackingRefreshJobArgs) Kind() string { return KindTrackingRefresh }

// ReviewAnalysisJobArgs runs review analysis for a listing/listing task.
type ReviewAnalysisJobArgs struct {
	TaskID    string `json:"taskId"`
	ListingID string `json:"listingId,omitempty"`
}

func (ReviewAnalysisJobArgs) Kind() string { return KindReviewAnalysis }

// DemoJobArgs is a minimal job used in tests and smoke checks.
type DemoJobArgs struct {
	Message string `json:"message"`
}

func (DemoJobArgs) Kind() string { return KindDemo }
