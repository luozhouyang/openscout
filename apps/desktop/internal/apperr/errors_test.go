package apperr

import (
	"strings"
	"testing"
)

func TestErrorFormat(t *testing.T) {
	err := New(CodeNotFound, "product not found", WithContext(map[string]any{"id": "p1"}))
	msg := err.Error()
	if !strings.HasPrefix(msg, IPCErrorPrefix) {
		t.Fatalf("missing prefix: %s", msg)
	}
	if !strings.Contains(msg, `"code":"NOT_FOUND"`) || !strings.Contains(msg, `"message":"product not found"`) {
		t.Fatalf("unexpected payload: %s", msg)
	}
}