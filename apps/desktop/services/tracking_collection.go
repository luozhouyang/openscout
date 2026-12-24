package services

import (
	"context"
	"errors"
)

// trackingCollectionRunner is the minimal collection dispatch surface needed
// to refresh one tracked listing through the browser extension.
type trackingCollectionRunner interface {
	RefreshListing(ctx context.Context, taskID, platform, listingURL string) error
}

// CollectionTrackingRefresher adapts the collection runner to the tracking
// refresh handler's TrackingListingRefresher interface.
type CollectionTrackingRefresher struct {
	runner trackingCollectionRunner
}

// NewCollectionTrackingRefresher creates a tracking refresher backed by the
// desktop collection runner.
func NewCollectionTrackingRefresher(runner trackingCollectionRunner) *CollectionTrackingRefresher {
	return &CollectionTrackingRefresher{runner: runner}
}

// RefreshListing dispatches a listing detail refresh through the extension.
func (r *CollectionTrackingRefresher) RefreshListing(ctx context.Context, input TrackingListingRefreshInput) error {
	if r == nil || r.runner == nil {
		return errors.New("tracking refresh: extension is not connected")
	}
	return r.runner.RefreshListing(ctx, input.TaskID, input.PlatformID, input.URL)
}
