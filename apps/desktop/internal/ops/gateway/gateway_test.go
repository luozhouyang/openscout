package gateway

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

type retryAfterTestError struct {
	code       string
	message    string
	retryAfter time.Duration
}

func (e *retryAfterTestError) Error() string             { return e.code + ": " + e.message }
func (e *retryAfterTestError) RetryAfter() time.Duration { return e.retryAfter }

func testExecutor(opts ExecutorOptions) *Executor {
	if opts.Timeout == 0 {
		opts.Timeout = time.Second
	}
	if opts.MaxConcurrent == 0 {
		opts.MaxConcurrent = 1
	}
	if opts.MaxAttempts == 0 {
		opts.MaxAttempts = 1
	}
	return NewExecutor(opts)
}

func TestDoRespectsPerKeyConcurrencyLimit(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 2,
		MaxAttempts:   1,
	})
	const total = 6
	started := make(chan struct{}, total)
	release := make(chan struct{})
	var active int32
	var maxActive int32
	var wg sync.WaitGroup

	for i := 0; i < total; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := exec.Do(context.Background(), "conn-1", func(ctx context.Context) error {
				cur := atomic.AddInt32(&active, 1)
				for {
					prev := atomic.LoadInt32(&maxActive)
					if cur <= prev || atomic.CompareAndSwapInt32(&maxActive, prev, cur) {
						break
					}
				}
				started <- struct{}{}
				select {
				case <-release:
				case <-ctx.Done():
					atomic.AddInt32(&active, -1)
					return ctx.Err()
				}
				atomic.AddInt32(&active, -1)
				return nil
			})
			if err != nil {
				t.Errorf("Do error: %v", err)
			}
		}()
	}

	for i := 0; i < 2; i++ {
		select {
		case <-started:
		case <-time.After(time.Second):
			t.Fatal("expected two concurrent calls to start")
		}
	}
	select {
	case <-started:
		t.Fatal("third call started while concurrency limit was 2")
	case <-time.After(25 * time.Millisecond):
	}
	close(release)
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Do calls did not finish")
	}
	if got := atomic.LoadInt32(&maxActive); got > 2 {
		t.Fatalf("max active = %d, want <= 2", got)
	}
}

func TestDoDifferentKeysDoNotBlockEachOther(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   1,
	})
	blockingStarted := make(chan struct{})
	release := make(chan struct{})
	defer close(release)

	go func() {
		_ = exec.Do(context.Background(), "key-a", func(ctx context.Context) error {
			close(blockingStarted)
			<-release
			return nil
		})
	}()
	select {
	case <-blockingStarted:
	case <-time.After(time.Second):
		t.Fatal("blocking key-a call did not start")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if err := exec.Do(ctx, "key-b", func(ctx context.Context) error { return nil }); err != nil {
		t.Fatalf("key-b should not be blocked by key-a: %v", err)
	}
}

func TestDoTimeoutAndCancellation(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       20 * time.Millisecond,
		MaxConcurrent: 1,
		MaxAttempts:   1,
	})
	start := time.Now()
	err := exec.Do(context.Background(), "slow", func(ctx context.Context) error {
		<-ctx.Done()
		return ctx.Err()
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("timeout took too long: %v", elapsed)
	}

	// fn executes synchronously on the caller goroutine; a panic is recovered
	// and still releases the per-key semaphore.
	if err := exec.Do(context.Background(), "panic", func(ctx context.Context) error {
		panic("boom")
	}); err == nil {
		t.Fatalf("expected recovered panic to return an error")
	}
	if err := exec.Do(context.Background(), "after-panic", func(ctx context.Context) error { return nil }); err != nil {
		t.Fatalf("semaphore was not released after panic: %v", err)
	}

	// Caller cancellation is respected.
	longExec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   1,
	})
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	go func() {
		<-started
		cancel()
	}()
	err = longExec.Do(ctx, "cancel", func(ctx context.Context) error {
		close(started)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
			return nil
		}
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel err = %v, want context.Canceled", err)
	}
}

func TestDoCancellationWhileWaitingForSemaphore(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   1,
	})
	started := make(chan struct{})
	release := make(chan struct{})
	firstDone := make(chan struct{})
	go func() {
		defer close(firstDone)
		_ = exec.Do(context.Background(), "same", func(ctx context.Context) error {
			close(started)
			<-release
			return nil
		})
	}()
	<-started
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	start := time.Now()
	err := exec.Do(ctx, "same", func(ctx context.Context) error { return nil })
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiting call err = %v, want context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("waiting call cancellation took too long: %v", elapsed)
	}
	close(release)
	<-firstDone
}

func TestDoEnforcesMinIntervalPerKey(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   1,
		MinInterval:   35 * time.Millisecond,
	})
	var mu sync.Mutex
	var starts []time.Time
	for i := 0; i < 3; i++ {
		if err := exec.Do(context.Background(), "limited", func(ctx context.Context) error {
			mu.Lock()
			starts = append(starts, time.Now())
			mu.Unlock()
			return nil
		}); err != nil {
			t.Fatalf("Do error: %v", err)
		}
	}
	if len(starts) != 3 {
		t.Fatalf("starts = %d, want 3", len(starts))
	}
	for i := 1; i < len(starts); i++ {
		if gap := starts[i].Sub(starts[i-1]); gap < 25*time.Millisecond {
			t.Fatalf("gap[%d] = %v, want >= MinInterval", i, gap)
		}
	}
}

func TestDoReadRetriesWithExponentialBackoff(t *testing.T) {
	var mu sync.Mutex
	var sleeps []time.Duration
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   4,
		BaseBackoff:   10 * time.Millisecond,
		Sleep: func(d time.Duration) {
			mu.Lock()
			sleeps = append(sleeps, d)
			mu.Unlock()
		},
	})
	var calls int
	err := exec.DoRead(context.Background(), "read", func(ctx context.Context) error {
		calls++
		return UpstreamError{Code: "upstream_unavailable", Message: "try again", Retryable: true}
	})
	if err == nil {
		t.Fatal("expected error after retries exhausted")
	}
	if calls != 4 {
		t.Fatalf("calls = %d, want 4", calls)
	}
	mu.Lock()
	gotSleeps := append([]time.Duration(nil), sleeps...)
	mu.Unlock()
	want := []time.Duration{10 * time.Millisecond, 20 * time.Millisecond, 40 * time.Millisecond}
	if len(gotSleeps) != len(want) {
		t.Fatalf("sleeps = %v, want %v", gotSleeps, want)
	}
	for i := range want {
		if gotSleeps[i] != want[i] {
			t.Fatalf("sleep[%d] = %v, want %v", i, gotSleeps[i], want[i])
		}
	}
}

func TestDoReadEventuallySucceedsAndDoesNotRetryNonRetryable(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   3,
		BaseBackoff:   5 * time.Millisecond,
		Sleep:         func(time.Duration) {},
	})
	var calls int
	err := exec.DoRead(context.Background(), "ok", func(ctx context.Context) error {
		calls++
		if calls < 3 {
			return UpstreamError{Code: "503", Message: "busy", Retryable: true}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("DoRead error: %v", err)
	}
	if calls != 3 {
		t.Fatalf("calls = %d, want 3", calls)
	}

	calls = 0
	err = exec.DoRead(context.Background(), "bad", func(ctx context.Context) error {
		calls++
		return UpstreamError{Code: "400", Message: "bad request", Retryable: false}
	})
	if err == nil {
		t.Fatal("expected non-retryable error")
	}
	if calls != 1 {
		t.Fatalf("non-retryable calls = %d, want 1", calls)
	}

	calls = 0
	err = exec.DoRead(context.Background(), "app", func(ctx context.Context) error {
		calls++
		if calls == 1 {
			return apperr.New(apperr.CodeRateLimited, "slow down", apperr.WithRetryable(true))
		}
		return nil
	})
	if err != nil {
		t.Fatalf("apperr retry error: %v", err)
	}
	if calls != 2 {
		t.Fatalf("apperr retry calls = %d, want 2", calls)
	}
}

func TestDoReadHonorsRetryAfter(t *testing.T) {
	var sleeps []time.Duration
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   3,
		BaseBackoff:   5 * time.Millisecond,
		Sleep: func(d time.Duration) {
			sleeps = append(sleeps, d)
		},
	})
	var calls int
	err := exec.DoRead(context.Background(), "ra", func(ctx context.Context) error {
		calls++
		if calls == 1 {
			return &retryAfterTestError{code: "429", message: "rate limited", retryAfter: 120 * time.Millisecond}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("DoRead error: %v", err)
	}
	if calls != 2 {
		t.Fatalf("calls = %d, want 2", calls)
	}
	if len(sleeps) != 1 || sleeps[0] != 120*time.Millisecond {
		t.Fatalf("sleeps = %v, want [120ms]", sleeps)
	}

	sleeps = nil
	calls = 0
	err = exec.DoRead(context.Background(), "ra-field", func(ctx context.Context) error {
		calls++
		if calls == 1 {
			return UpstreamError{Code: "429", Message: "rate limited", RetryAfter: 75 * time.Millisecond}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("DoRead field error: %v", err)
	}
	if len(sleeps) != 1 || sleeps[0] != 75*time.Millisecond {
		t.Fatalf("field sleeps = %v, want [75ms]", sleeps)
	}
}

func TestDoReadRetryAfterFromApperrContextAndDeadline(t *testing.T) {
	var sleeps []time.Duration
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   3,
		BaseBackoff:   5 * time.Millisecond,
		Sleep: func(d time.Duration) {
			sleeps = append(sleeps, d)
		},
	})
	calls := 0
	err := exec.DoRead(context.Background(), "ctx-ra", func(ctx context.Context) error {
		calls++
		if calls == 1 {
			return apperr.New(apperr.CodeRateLimited, "slow down", apperr.WithRetryable(true), apperr.WithContext(map[string]any{"retryAfter": 30 * time.Millisecond}))
		}
		return nil
	})
	if err != nil {
		t.Fatalf("DoRead apperr context retryAfter: %v", err)
	}
	if calls != 2 || len(sleeps) != 1 || sleeps[0] != 30*time.Millisecond {
		t.Fatalf("calls=%d sleeps=%v", calls, sleeps)
	}

	calls = 0
	shortCtx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	start := time.Now()
	err = exec.DoRead(shortCtx, "ctx-ra-deadline", func(ctx context.Context) error {
		calls++
		return apperr.New(apperr.CodeRateLimited, "slow down", apperr.WithRetryable(true), apperr.WithContext(map[string]any{"retryAfter": 2 * time.Second}))
	})
	if calls != 1 {
		t.Fatalf("retryAfter beyond deadline should not retry, calls=%d", calls)
	}
	if err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected original rate-limit error, got %v", err)
	}
	if elapsed := time.Since(start); elapsed > 50*time.Millisecond {
		t.Fatalf("expected immediate return without waiting for retryAfter, elapsed=%v", elapsed)
	}
}

func TestDoReadRespectsContextDuringBackoff(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   3,
		BaseBackoff:   500 * time.Millisecond,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	var calls int32
	start := time.Now()
	err := exec.DoRead(ctx, "cancel-backoff", func(ctx context.Context) error {
		atomic.AddInt32(&calls, 1)
		return UpstreamError{Code: "upstream_unavailable", Message: "retry", Retryable: true}
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want context.DeadlineExceeded", err)
	}
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("calls = %d, want 1", got)
	}
	if elapsed := time.Since(start); elapsed > 300*time.Millisecond {
		t.Fatalf("backoff cancellation took too long: %v", elapsed)
	}
}

func TestDoReadRetriesTimeout(t *testing.T) {
	var calls int
	exec := testExecutor(ExecutorOptions{
		Timeout:       15 * time.Millisecond,
		MaxConcurrent: 1,
		MaxAttempts:   3,
		BaseBackoff:   1 * time.Millisecond,
		Sleep:         func(time.Duration) {},
	})
	err := exec.DoRead(context.Background(), "timeout", func(ctx context.Context) error {
		calls++
		<-ctx.Done()
		return ctx.Err()
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want context.DeadlineExceeded", err)
	}
	if calls != 3 {
		t.Fatalf("timeout retries = %d, want 3", calls)
	}
}

func TestDoWriteDoesNotRetry(t *testing.T) {
	exec := testExecutor(ExecutorOptions{
		Timeout:       time.Second,
		MaxConcurrent: 1,
		MaxAttempts:   5,
		BaseBackoff:   time.Millisecond,
		Sleep: func(time.Duration) {
			t.Fatal("write must not sleep for retry")
		},
	})
	var calls int
	err := exec.DoWrite(context.Background(), "write", func(ctx context.Context) error {
		calls++
		return UpstreamError{Code: "503", Message: "unavailable", Retryable: true}
	})
	if err == nil {
		t.Fatal("expected error")
	}
	if calls != 1 {
		t.Fatalf("write calls = %d, want 1", calls)
	}
}

func TestIsRetryable(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{name: "nil", err: nil, want: false},
		{name: "upstream retryable", err: UpstreamError{Code: "503", Message: "x", Retryable: true}, want: true},
		{name: "upstream pointer retryable", err: &UpstreamError{Code: "503", Message: "x", Retryable: true}, want: true},
		{name: "upstream not retryable", err: UpstreamError{Code: "400", Message: "x"}, want: false},
		{name: "wrapped upstream", err: fmt.Errorf("wrap: %w", UpstreamError{Code: "429", Message: "x", Retryable: true}), want: true},
		{name: "apperr retryable", err: apperr.New(apperr.CodeRateLimited, "x", apperr.WithRetryable(true)), want: true},
		{name: "apperr not retryable", err: apperr.New(apperr.CodeNotFound, "x"), want: false},
		{name: "deadline", err: context.DeadlineExceeded, want: true},
		{name: "canceled", err: context.Canceled, want: false},
		{name: "retry after method", err: &retryAfterTestError{code: "429", message: "x", retryAfter: time.Second}, want: true},
		{name: "plain", err: errors.New("boom"), want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsRetryable(tc.err); got != tc.want {
				t.Fatalf("IsRetryable(%v) = %v, want %v", tc.err, got, tc.want)
			}
		})
	}
}
