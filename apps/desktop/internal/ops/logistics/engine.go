package logistics

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

const defaultProviderTimeout = 10 * time.Second

// Engine fans out shipping quote requests to all configured rate providers.
type Engine struct {
	providers       []RateProvider
	providerTimeout time.Duration
	now             func() time.Time
}

// NewEngine creates a quote engine over the given providers.
func NewEngine(providers []RateProvider) *Engine {
	return &Engine{
		providers:       append([]RateProvider(nil), providers...),
		providerTimeout: defaultProviderTimeout,
		now:             time.Now,
	}
}

// SetProviderTimeout configures the per-provider timeout. A non-positive
// duration disables the extra timeout and relies on the caller's context.
func (e *Engine) SetProviderTimeout(timeout time.Duration) {
	if e == nil {
		return
	}
	e.providerTimeout = timeout
}

// HasProviders reports whether at least one non-nil rate provider is configured.
func (e *Engine) HasProviders() bool {
	if e == nil {
		return false
	}
	for _, provider := range e.providers {
		if provider != nil {
			return true
		}
	}
	return false
}

type providerCallResult struct {
	index    int
	id       string
	quotes   []Quote
	err      error
	panicked any
}

// QuoteAll concurrently requests quotes from every provider. A single provider
// error or timeout is recorded as a failed quote without blocking the others.
// Successful quotes are stably sorted by total_minor ascending and failed
// quotes are kept at the end in provider order.
func (e *Engine) QuoteAll(ctx context.Context, req QuoteRequest) ([]Quote, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if req.WeightGrams <= 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "weightGrams must be greater than 0", apperr.WithContext(map[string]any{"weightGrams": req.WeightGrams}))
	}
	if e == nil || len(e.providers) == 0 {
		return []Quote{}, nil
	}
	now := e.now
	if now == nil {
		now = time.Now
	}
	nowValue := now().UTC()

	results := make([]chan providerCallResult, len(e.providers))
	providerIDs := make([]string, len(e.providers))
	startedAt := time.Now()
	for i, provider := range e.providers {
		results[i] = make(chan providerCallResult, 1)
		if provider == nil {
			providerIDs[i] = fmt.Sprintf("provider-%d", i)
			results[i] <- providerCallResult{index: i, id: providerIDs[i], err: errors.New("rate provider is nil")}
			continue
		}
		providerID := strings.TrimSpace(provider.ProviderID())
		if providerID == "" {
			providerID = fmt.Sprintf("provider-%d", i)
		}
		providerIDs[i] = providerID
		go func(index int, id string, p RateProvider, out chan<- providerCallResult) {
			callCtx := ctx
			var cancel context.CancelFunc
			if e.providerTimeout > 0 {
				callCtx, cancel = context.WithTimeout(ctx, e.providerTimeout)
			} else {
				callCtx, cancel = context.WithCancel(ctx)
			}
			defer cancel()
			result := providerCallResult{index: index, id: id}
			defer func() {
				if recovered := recover(); recovered != nil {
					result.err = fmt.Errorf("rate provider %q panicked: %v", id, recovered)
					result.quotes = nil
				}
				out <- result
			}()
			quotes, err := p.Quote(callCtx, req)
			result.quotes = quotes
			result.err = err
		}(i, providerID, provider, results[i])
	}

	byProvider := make([][]Quote, len(e.providers))
	var deadline time.Time
	if e.providerTimeout > 0 {
		deadline = startedAt.Add(e.providerTimeout)
	}
	for i := range e.providers {
		ch := results[i]
		var result providerCallResult
		if e.providerTimeout > 0 && time.Until(deadline) <= 0 {
			select {
			case result = <-ch:
			default:
				result = providerCallResult{index: i, id: providerIDs[i], err: fmt.Errorf("rate provider %q timed out after %s", providerIDs[i], e.providerTimeout)}
			}
		} else if e.providerTimeout > 0 {
			timer := time.NewTimer(time.Until(deadline))
			select {
			case result = <-ch:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
			case <-timer.C:
				select {
				case result = <-ch:
				default:
					result = providerCallResult{index: i, id: providerIDs[i], err: fmt.Errorf("rate provider %q timed out after %s", providerIDs[i], e.providerTimeout)}
				}
			}
		} else {
			result = <-ch
		}
		byProvider[result.index] = e.normalizeResult(req, result, nowValue)
	}

	all := make([]Quote, 0, len(e.providers))
	for _, quotes := range byProvider {
		all = append(all, quotes...)
	}
	sort.SliceStable(all, func(i, j int) bool {
		iFailed := all[i].Status == QuoteStatusFailed
		jFailed := all[j].Status == QuoteStatusFailed
		if iFailed != jFailed {
			return !iFailed
		}
		if iFailed {
			return false
		}
		return all[i].TotalMinor < all[j].TotalMinor
	})
	return all, nil
}

func (e *Engine) normalizeResult(req QuoteRequest, result providerCallResult, now time.Time) []Quote {
	createdAt := now.UTC().Format(time.RFC3339)
	if result.err != nil {
		return []Quote{failedQuote(result.id, req.ID, result.err.Error(), createdAt)}
	}
	out := make([]Quote, 0, len(result.quotes))
	for _, quote := range result.quotes {
		if strings.TrimSpace(quote.RequestID) == "" {
			quote.RequestID = req.ID
		}
		if strings.TrimSpace(quote.Provider) == "" {
			quote.Provider = result.id
		}
		if strings.TrimSpace(quote.Currency) == "" {
			quote.Currency = "USD"
		}
		if strings.TrimSpace(quote.BreakdownJSON) == "" {
			quote.BreakdownJSON = "{}"
		}
		if strings.TrimSpace(quote.RawJSON) == "" {
			quote.RawJSON = "{}"
		}
		if strings.TrimSpace(quote.Status) == "" {
			quote.Status = QuoteStatusAvailable
		}
		if strings.TrimSpace(quote.ID) == "" {
			quote.ID = newID("quote")
		}
		if strings.TrimSpace(quote.CreatedAt) == "" {
			quote.CreatedAt = createdAt
		}
		if err := ValidateQuote(quote); err != nil {
			out = append(out, failedQuote(result.id, req.ID, err.Error(), createdAt))
			continue
		}
		out = append(out, quote)
	}
	return out
}

func failedQuote(provider, requestID, warning, createdAt string) Quote {
	raw, _ := json.Marshal(map[string]string{"warning": warning})
	return Quote{
		ID:            newID("quote"),
		RequestID:     requestID,
		Provider:      provider,
		Currency:      "USD",
		BreakdownJSON: "{}",
		ValidUntil:    "",
		RawJSON:       string(raw),
		Status:        QuoteStatusFailed,
		CreatedAt:     createdAt,
		Warning:       warning,
	}
}

// ValidateQuote enforces quote invariants shared by the engine and repository.
// Failed quotes may omit valid_until but still require a non-negative total.
func ValidateQuote(quote Quote) error {
	if quote.TotalMinor < 0 {
		return apperr.New(apperr.CodeInvalidInput, "quote totalMinor must be >= 0", apperr.WithContext(map[string]any{"totalMinor": quote.TotalMinor}))
	}
	if quote.Status == QuoteStatusFailed {
		return nil
	}
	if strings.TrimSpace(quote.ValidUntil) == "" {
		return apperr.New(apperr.CodeInvalidInput, "quote validUntil is required", apperr.WithContext(map[string]any{"provider": quote.Provider}))
	}
	return nil
}
