package apperr

import "encoding/json"

const (
	IPCErrorPrefix = "__PI_IPC_ERROR__:"

	CodeInvalidInput = "INVALID_INPUT"
	CodeNotFound     = "NOT_FOUND"
	CodeInternal     = "INTERNAL_ERROR"
	CodeRateLimited  = "RATE_LIMITED"
	CodeUnauthorized = "UNAUTHORIZED"
	CodeConflict     = "CONFLICT"
)

type Error struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	Retryable bool           `json:"retryable"`
	Context   map[string]any `json:"context,omitempty"`
}

type Option func(*Error)

func WithRetryable(retryable bool) Option {
	return func(e *Error) { e.Retryable = retryable }
}

func WithContext(ctx map[string]any) Option {
	return func(e *Error) { e.Context = ctx }
}

func New(code, message string, opts ...Option) *Error {
	e := &Error{Code: code, Message: message}
	for _, opt := range opts {
		opt(e)
	}
	return e
}

func (e *Error) Error() string {
	data, _ := json.Marshal(e)
	return IPCErrorPrefix + string(data)
}