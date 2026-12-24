package channel

// Protocol features advertised in channel.ready / channel.paired. The names
// match packages/contracts messaging/quick.ts, messaging/session.ts and
// messaging/execution.ts so the extension can negotiate capabilities.
const (
	FeatureCollectQuick     = "collect.quick"
	FeatureCollectSession   = "collect.session"
	FeatureTaskExecutionV2  = "task-execution-v2"
	FeatureResultBatchV2    = "result-batch-v2"
	FeatureCheckpointSyncV1 = "checkpoint-sync-v1"
)

// DefaultFeatures is the capability set the desktop channel advertises.
func DefaultFeatures() []string {
	return []string{
		FeatureCollectQuick,
		FeatureCollectSession,
		FeatureTaskExecutionV2,
		FeatureResultBatchV2,
		FeatureCheckpointSyncV1,
	}
}

func supportsFeature(features []string, feature string) bool {
	for _, candidate := range features {
		if candidate == feature {
			return true
		}
	}
	return false
}

// SupportsTaskExecutionV2 reports whether the v2 execution envelope was
// negotiated.
func SupportsTaskExecutionV2(features []string) bool {
	return supportsFeature(features, FeatureTaskExecutionV2)
}

// SupportsResultBatchV2 reports whether ResultBatch v2 transport was
// negotiated.
func SupportsResultBatchV2(features []string) bool {
	return supportsFeature(features, FeatureResultBatchV2)
}

// SupportsCheckpointSyncV1 reports whether checkpoint sync was negotiated.
func SupportsCheckpointSyncV1(features []string) bool {
	return supportsFeature(features, FeatureCheckpointSyncV1)
}
