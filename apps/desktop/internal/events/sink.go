package events

type Sink interface {
	Emit(name string, payload any)
}

type NopSink struct{}

func (NopSink) Emit(string, any) {}

// ProductReviewAnalysisUpdated mirrors ProductReviewAnalysisUpdatedEventSchema
// for event sinks shared across internal packages without app import cycles.
type ProductReviewAnalysisUpdated struct {
	ListingIDs []string `json:"listingIds"`
	Status     string   `json:"status"`
	UpdatedAt  string   `json:"updatedAt"`
}
