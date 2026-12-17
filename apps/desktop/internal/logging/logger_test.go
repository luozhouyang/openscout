package logging

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/natefinch/lumberjack.v2"
)

var (
	testHexToken = strings.Repeat("ab", 32)
	testSKKey    = "sk-" + "proj-" + "abcdef123456"
)

func TestRedactSecrets(t *testing.T) {
	input := "failed with token " + testHexToken + " and key " + testSKKey +
		" Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig" +
		` apiKey="field-secret" secret=plain-secret "password":"hunter2" "access_token":"tok123"`
	got := Redact(input)
	for _, leaked := range []string{
		testHexToken,
		testSKKey,
		"eyJhbGciOiJIUzI1NiJ9",
		"field-secret",
		"plain-secret",
		"hunter2",
		"tok123",
	} {
		if strings.Contains(got, leaked) {
			t.Fatalf("secret %q leaked in %q", leaked, got)
		}
	}
	if !strings.Contains(got, "[REDACTED]") {
		t.Fatalf("expected redaction marker: %q", got)
	}
}

func TestRedactAuthorizationHeaderVariants(t *testing.T) {
	cases := []struct {
		input string
		leak  string
	}{
		{"Authorization: Bearer topsecret123", "topsecret123"},
		{"authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"},
		{`"Authorization":"Bearer json-token-value"`, "json-token-value"},
		{"Bearer standalone-token", "standalone-token"},
		{"api_key=my-secret-key", "my-secret-key"},
		{`{"secret":"ciphertext-value"}`, "ciphertext-value"},
	}
	for _, tc := range cases {
		got := Redact(tc.input)
		if strings.Contains(got, tc.leak) {
			t.Fatalf("input %q leaked %q: %q", tc.input, tc.leak, got)
		}
	}
}

func TestRedactPreservesBenignText(t *testing.T) {
	input := "task 123 finished in 45ms with 3 items"
	if got := Redact(input); got != input {
		t.Fatalf("benign text changed: %q", got)
	}
}

func TestNewCreatesRotatingJSONLogger(t *testing.T) {
	logsDir := filepath.Join(t.TempDir(), "logs", "nested")
	logger, closer, err := New(logsDir, "debug")
	if err != nil {
		t.Fatal(err)
	}
	lj, ok := closer.(*lumberjack.Logger)
	if !ok {
		t.Fatalf("closer is %T, want *lumberjack.Logger", closer)
	}
	if lj.Filename != filepath.Join(logsDir, "openscout.log") {
		t.Fatalf("filename = %s", lj.Filename)
	}
	if lj.MaxSize != 10 || lj.MaxBackups != 5 || lj.MaxAge != 30 || !lj.Compress {
		t.Fatalf("unexpected rotation config: size=%d backups=%d age=%d compress=%v", lj.MaxSize, lj.MaxBackups, lj.MaxAge, lj.Compress)
	}

	logger.Debug("debug-visible", "component", "test")
	logger.Info("hello", "apiKey", "sk-should-not-leak", "token", "secret-token-value")
	logger.Error("boom "+testHexToken, "error", errors.New("failed with Bearer error-token"))
	if err := closer.Close(); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(lj.Filename)
	if err != nil {
		t.Fatal(err)
	}
	content := string(raw)
	if strings.Contains(content, "sk-should-not-leak") || strings.Contains(content, "secret-token-value") || strings.Contains(content, "error-token") || strings.Contains(content, testHexToken) {
		t.Fatalf("secret leaked into log: %s", content)
	}
	if !strings.Contains(content, "[REDACTED]") {
		t.Fatalf("missing redacted marker: %s", content)
	}
	lines := strings.Split(strings.TrimSpace(content), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 log lines, got %d: %s", len(lines), content)
	}
	for _, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("invalid json log line %q: %v", line, err)
		}
		if entry["msg"] == "hello" {
			if entry["apiKey"] != "[REDACTED]" || entry["token"] != "[REDACTED]" {
				t.Fatalf("sensitive fields not redacted: %v", entry)
			}
		}
		if entry["msg"] == "debug-visible" && entry["component"] != "test" {
			t.Fatalf("missing structured field: %v", entry)
		}
	}
}

func TestLogLevelFiltering(t *testing.T) {
	logsDir := t.TempDir()
	logger, closer, err := New(logsDir, "warn")
	if err != nil {
		t.Fatal(err)
	}
	logger.Info("should-not-appear")
	logger.Warn("appears")
	if err := closer.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(logsDir, "openscout.log"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "should-not-appear") {
		t.Fatalf("info log was not filtered: %s", raw)
	}
	if !strings.Contains(string(raw), "appears") {
		t.Fatalf("warn log missing: %s", raw)
	}
}

func TestParseLevel(t *testing.T) {
	cases := map[string]string{
		"debug":   "DEBUG",
		"DEBUG":   "DEBUG",
		"warn":    "WARN",
		"warning": "WARN",
		"error":   "ERROR",
		"info":    "INFO",
		"":        "INFO",
		"other":   "INFO",
	}
	for input, want := range cases {
		if got := parseLevel(input).String(); got != want {
			t.Fatalf("parseLevel(%q) = %s want %s", input, got, want)
		}
	}
}

func TestNewErrorsWhenLogsDirIsFile(t *testing.T) {
	dir := t.TempDir()
	filePath := filepath.Join(dir, "not-a-dir")
	if err := os.WriteFile(filePath, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := New(filePath, "info"); err == nil {
		t.Fatal("expected error when logsDir is a file")
	}
}

func TestRedactNestedStructuredAttr(t *testing.T) {
	logsDir := t.TempDir()
	logger, closer, err := New(logsDir, "info")
	if err != nil {
		t.Fatal(err)
	}
	logger.Info("nested", "payload", map[string]any{
		"apiKey": "nested-key-value",
		"note":   "Bearer nested-bearer",
		"safe":   "visible",
	})
	if err := closer.Close(); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(logsDir, "openscout.log"))
	content := string(raw)
	if strings.Contains(content, "nested-key-value") || strings.Contains(content, "nested-bearer") {
		t.Fatalf("nested secret leaked: %s", content)
	}
	if !strings.Contains(content, "visible") {
		t.Fatalf("safe value missing: %s", content)
	}
}
