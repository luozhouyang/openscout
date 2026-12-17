package data

import (
	"net/url"
	"strings"
)

func isTrackingParam(key string) bool {
	lower := strings.ToLower(key)
	if lower == "gclid" || lower == "fbclid" {
		return true
	}
	return strings.HasPrefix(lower, "utm_")
}

// CanonicalizeURL normalizes a URL for de-duplication: it drops the fragment
// and marketing parameters (utm_*, gclid, fbclid), lower-cases the scheme and
// host, drops default ports, and preserves business query parameters. Invalid
// URLs are returned unchanged so callers can still store raw input.
func CanonicalizeURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" {
		return raw
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme == "http" || scheme == "https") && parsed.Host == "" {
		return raw
	}
	parsed.Scheme = scheme
	parsed.Fragment = ""
	parsed.RawFragment = ""

	if parsed.Host != "" {
		host := strings.ToLower(parsed.Hostname())
		port := parsed.Port()
		if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
			port = ""
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		if port != "" {
			parsed.Host = host + ":" + port
		} else {
			parsed.Host = host
		}
		if parsed.Path == "" {
			parsed.Path = "/"
		}
	}

	parsed.RawQuery = canonicalizeQuery(parsed.RawQuery)
	parsed.ForceQuery = false
	return parsed.String()
}

func canonicalizeQuery(raw string) string {
	if raw == "" {
		return ""
	}
	parts := strings.Split(raw, "&")
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" {
			continue
		}
		keyRaw, valueRaw, _ := strings.Cut(part, "=")
		key, err := url.QueryUnescape(keyRaw)
		if err != nil {
			key = keyRaw
		}
		if isTrackingParam(key) {
			continue
		}
		value, err := url.QueryUnescape(valueRaw)
		if err != nil {
			value = valueRaw
		}
		kept = append(kept, url.QueryEscape(key)+"="+url.QueryEscape(value))
	}
	return strings.Join(kept, "&")
}

// IsHTTPURL reports whether raw parses as an absolute http or https URL. It
// mirrors the adapter image filter, which drops non-HTTP candidates instead of
// failing the listing.
func IsHTTPURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	return scheme == "http" || scheme == "https"
}
