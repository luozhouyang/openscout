package app

import (
	"context"
	"time"
)

// DefaultShutdownTimeout is the default grace period for graceful shutdown.
const DefaultShutdownTimeout = 10 * time.Second

// ShutdownWithTimeout runs Shutdown bounded by a timeout derived from parent.
func (a *App) ShutdownWithTimeout(parent context.Context, timeout time.Duration) error {
	if parent == nil {
		parent = context.Background()
	}
	if timeout <= 0 {
		timeout = DefaultShutdownTimeout
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	return a.Shutdown(ctx)
}
