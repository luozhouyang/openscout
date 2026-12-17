// Package data ports the OpenScout data engine to pure Go: text and
// listing normalization, price and URL parsing, deduplication, quality
// assessment, evidence generation, observations, and the collection pipeline.
//
// The package has no Wails, SQLite, or filesystem dependencies so every stage
// can be unit-tested in isolation.
package data

import (
	"strings"
	"unicode"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// TextNormalizeOptions controls CleanText.
type TextNormalizeOptions struct {
	// NormalizeUnicode applies NFKC compatibility composition.
	NormalizeUnicode bool
	// CaseFold applies full Unicode case folding (not locale-specific).
	CaseFold bool
	// CollapseWhitespace replaces every run of Unicode whitespace with a
	// single ASCII space and trims the result.
	CollapseWhitespace bool
	// StripControl removes C0 controls (except tab/newline/carriage return)
	// and DEL, matching the social text sanitizer.
	StripControl bool
	// NormalizeLineEndings converts CRLF and lone CR to LF before trimming.
	NormalizeLineEndings bool
}

// NormalizeUnicode returns the NFKC compatibility composition of value.
func NormalizeUnicode(value string) string {
	return norm.NFKC.String(value)
}

// FoldCase returns value with full Unicode case folding applied.
func FoldCase(value string) string {
	return cases.Fold().String(value)
}

// IsTextWhitespace reports whether r is treated as whitespace for text
// normalization. It covers Unicode whitespace plus the BOM code point that
// JavaScript's \s class also matches.
func IsTextWhitespace(r rune) bool {
	return unicode.IsSpace(r) || r == '\uFEFF'
}

// CollapseWhitespace replaces every run of Unicode whitespace with a single
// ASCII space and trims leading/trailing whitespace.
func CollapseWhitespace(value string) string {
	var b strings.Builder
	b.Grow(len(value))
	pendingSpace := false
	wrote := false
	for _, r := range value {
		if IsTextWhitespace(r) {
			if wrote {
				pendingSpace = true
			}
			continue
		}
		if pendingSpace {
			b.WriteByte(' ')
			pendingSpace = false
		}
		b.WriteRune(r)
		wrote = true
	}
	return b.String()
}

// CleanText normalizes untrusted text according to options. Empty input
// yields an empty string; callers that need "missing" should check for
// emptiness instead of inventing placeholder text.
func CleanText(value string, opts TextNormalizeOptions) string {
	if value == "" {
		return ""
	}
	if opts.NormalizeLineEndings {
		value = strings.ReplaceAll(value, "\r\n", "\n")
		value = strings.ReplaceAll(value, "\r", "\n")
	}
	if opts.StripControl {
		var b strings.Builder
		b.Grow(len(value))
		for _, r := range value {
			if isStrippedControl(r) {
				continue
			}
			b.WriteRune(r)
		}
		value = b.String()
	}
	if opts.NormalizeUnicode {
		value = norm.NFKC.String(value)
	}
	if opts.CaseFold {
		value = cases.Fold().String(value)
	}
	if opts.CollapseWhitespace {
		return CollapseWhitespace(value)
	}
	return strings.TrimSpace(value)
}

func isStrippedControl(r rune) bool {
	if r == '\t' || r == '\n' || r == '\r' {
		return false
	}
	return (r >= 0x00 && r <= 0x08) ||
		(r >= 0x0B && r <= 0x0C) ||
		(r >= 0x0E && r <= 0x1F) ||
		r == 0x7F
}

// NormalizeKey produces a canonical comparison key: line endings normalized,
// controls stripped, NFKC applied, case folded, and whitespace collapsed.
func NormalizeKey(value string) string {
	return CleanText(value, TextNormalizeOptions{
		NormalizeLineEndings: true,
		StripControl:         true,
		NormalizeUnicode:     true,
		CaseFold:             true,
		CollapseWhitespace:   true,
	})
}

// NormalizeDisplayText cleans display text without changing letter case. It
// normalizes Unicode form and line endings, strips control characters and
// collapses whitespace.
func NormalizeDisplayText(value string) string {
	return CleanText(value, TextNormalizeOptions{
		NormalizeLineEndings: true,
		StripControl:         true,
		NormalizeUnicode:     true,
		CollapseWhitespace:   true,
	})
}

func optionalCollapsed(value string) string {
	return CollapseWhitespace(value)
}
