package logging

import (
	"fmt"
	"regexp"
)

// Redacted replaces sensitive values in logs.
const Redacted = "[REDACTED]"

var (
	authorizationPattern  = regexp.MustCompile(`(?i)\b(authorization)(\s*["']?\s*[:=]\s*["']?)(?:bearer\s+|basic\s+)?[A-Za-z0-9._~+/=-]+`)
	sensitiveFieldPattern = regexp.MustCompile(`(?i)\b([A-Za-z0-9_-]*(?:api[-_]?key|access[-_]?key|private[-_]?key|token|authorization|cookie|password|passwd|secrets?|secret|credential|session))(\s*["']?\s*[:=]\s*["']?)(\[REDACTED\]|[^\s"',;&{}\[\]]+)`)
	bearerPattern         = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)
	apiKeyPattern         = regexp.MustCompile(`\bsk-[A-Za-z0-9][A-Za-z0-9_-]{2,}`)
	hex64Pattern          = regexp.MustCompile(`\b[0-9a-fA-F]{64}\b`)
	sensitiveKeyPattern   = regexp.MustCompile(`(?i)(api[-_]?key|access[-_]?key|private[-_]?key|token|authorization|cookie|password|passwd|secrets?|secret|credential|session)`)
)

// Redact scrubs common secret shapes from a message: 64-hex channel tokens,
// sk-... API keys, Bearer/Authorization headers and sensitive field values.
func Redact(message string) string {
	out := authorizationPattern.ReplaceAllString(message, "${1}${2}"+Redacted)
	out = sensitiveFieldPattern.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = bearerPattern.ReplaceAllString(out, "Bearer "+Redacted)
	out = apiKeyPattern.ReplaceAllString(out, Redacted)
	out = hex64Pattern.ReplaceAllString(out, Redacted)
	return out
}

func isSensitiveKey(key string) bool {
	return sensitiveKeyPattern.MatchString(key)
}

func redactAttrValue(value any, depth int) any {
	if depth > 16 {
		return Redacted
	}
	switch v := value.(type) {
	case nil:
		return nil
	case string:
		return Redact(v)
	case error:
		return Redact(v.Error())
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = redactAttrValue(item, depth+1)
		}
		return out
	case []string:
		out := make([]string, len(v))
		for i, item := range v {
			out[i] = Redact(item)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, item := range v {
			if isSensitiveKey(k) {
				out[k] = Redacted
			} else {
				out[k] = redactAttrValue(item, depth+1)
			}
		}
		return out
	case map[string]string:
		out := make(map[string]string, len(v))
		for k, item := range v {
			if isSensitiveKey(k) {
				out[k] = Redacted
			} else {
				out[k] = Redact(item)
			}
		}
		return out
	default:
		return fmt.Sprint(v)
	}
}
