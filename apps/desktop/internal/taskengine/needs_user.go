package taskengine

import (
	"encoding/json"
)

// NeedsUserError marks a handler failure as awaiting explicit user action
// (sign-in, captcha or access challenge). The task becomes blocked and is not
// retried automatically.
type NeedsUserError struct {
	Err     error
	Code    string
	Failure json.RawMessage
}

func (e *NeedsUserError) Error() string {
	if e == nil || e.Err == nil {
		return "task requires user action"
	}
	return e.Err.Error()
}

func (e *NeedsUserError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// NeedsUser wraps err so runTaskJob records blocked state without River retries.
func NeedsUser(err error, code string, failure json.RawMessage) error {
	if err == nil {
		return nil
	}
	return &NeedsUserError{Err: err, Code: code, Failure: failure}
}

func asNeedsUser(err error) (*NeedsUserError, bool) {
	var target *NeedsUserError
	for err != nil {
		if e, ok := err.(*NeedsUserError); ok {
			return e, true
		}
		u, ok := err.(interface{ Unwrap() error })
		if !ok {
			break
		}
		err = u.Unwrap()
	}
	return target, false
}
