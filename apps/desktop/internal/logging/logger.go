package logging

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/natefinch/lumberjack.v2"
)

const (
	logFileName  = "openscout.log"
	maxSizeMB    = 10
	maxBackups   = 5
	maxAgeDays   = 30
	compressLogs = true
)

func parseLevel(level string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// New creates a JSON slog.Logger rotating openscout.log inside logsDir. The
// returned closer is the underlying *lumberjack.Logger.
func New(logsDir, level string) (*slog.Logger, io.Closer, error) {
	if err := os.MkdirAll(logsDir, 0o700); err != nil {
		return nil, nil, err
	}
	writer := &lumberjack.Logger{
		Filename:   filepath.Join(logsDir, logFileName),
		MaxSize:    maxSizeMB,
		MaxBackups: maxBackups,
		MaxAge:     maxAgeDays,
		Compress:   compressLogs,
	}
	handler := slog.NewJSONHandler(writer, &slog.HandlerOptions{
		Level:       parseLevel(level),
		ReplaceAttr: redactLogAttr,
	})
	return slog.New(handler), writer, nil
}

func redactLogAttr(_ []string, a slog.Attr) slog.Attr {
	if a.Key == slog.TimeKey || a.Key == slog.LevelKey || a.Key == slog.SourceKey {
		return a
	}
	if isSensitiveKey(a.Key) {
		return slog.String(a.Key, Redacted)
	}
	switch a.Value.Kind() {
	case slog.KindString:
		return slog.String(a.Key, Redact(a.Value.String()))
	case slog.KindAny:
		if a.Value.Any() == nil {
			return a
		}
		return slog.Any(a.Key, redactAttrValue(a.Value.Any(), 0))
	default:
		return a
	}
}
