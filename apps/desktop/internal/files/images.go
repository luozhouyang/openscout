package files

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	DefaultMaxImageBytes = 10 * 1024 * 1024
	MaxImageRedirects    = 3
)

var MIMEExtensions = map[string]string{
	"image/jpeg": "jpg",
	"image/png":  "png",
	"image/webp": "webp",
	"image/gif":  "gif",
	"image/avif": "avif",
	"image/bmp":  "bmp",
}

type ImageStoreErrorCode string

const (
	ErrInvalidURL         ImageStoreErrorCode = "invalid_url"
	ErrInsecureURL        ImageStoreErrorCode = "insecure_url"
	ErrInsecureRedirect   ImageStoreErrorCode = "insecure_redirect"
	ErrTooManyRedirects   ImageStoreErrorCode = "too_many_redirects"
	ErrDownloadFailed     ImageStoreErrorCode = "download_failed"
	ErrInvalidContentType ImageStoreErrorCode = "invalid_content_type"
	ErrTooLarge           ImageStoreErrorCode = "too_large"
	ErrWriteFailed        ImageStoreErrorCode = "write_failed"
)

type ImageStoreError struct {
	Code    ImageStoreErrorCode
	Message string
}

func (e *ImageStoreError) Error() string { return e.Message }

func newImageStoreError(code ImageStoreErrorCode, format string, args ...any) *ImageStoreError {
	return &ImageStoreError{Code: code, Message: fmt.Sprintf(format, args...)}
}

type StoredImage struct {
	ID           string `json:"id"`
	SourceURL    string `json:"sourceUrl"`
	LocalPath    string `json:"localPath,omitempty"`
	ContentHash  string `json:"contentHash,omitempty"`
	MimeType     string `json:"mimeType,omitempty"`
	DownloadedAt string `json:"downloadedAt,omitempty"`
	Width        *int   `json:"width,omitempty"`
	Height       *int   `json:"height,omitempty"`
}

// HTTPDoer is the injectable transport used to download images.
type HTTPDoer interface {
	Do(req *http.Request) (*http.Response, error)
}

// FetchFunc is an injectable fetch function matching the TS ImageFetch shape.
type FetchFunc func(ctx context.Context, rawURL string) (*http.Response, error)

type ImageStoreOptions struct {
	// Fetch overrides HTTPClient and is called once per redirect hop.
	Fetch FetchFunc
	// HTTPClient is used when Fetch is nil. Redirects are handled by the store
	// so every hop is revalidated as https and capped at 3 redirects.
	HTTPClient HTTPDoer
	// MaxBytes defaults to DefaultMaxImageBytes (10 MB).
	MaxBytes int64
	// Now returns an ISO timestamp; defaults to the current UTC time.
	Now func() string
	// IDGen optionally overrides id generation (primarily for tests).
	IDGen func() string
}

type ImageStore struct {
	dir      string
	fetch    func(ctx context.Context, rawURL string) (*http.Response, error)
	maxBytes int64
	now      func() string
	idGen    func() string
	mu       sync.Mutex
	bySource map[string]StoredImage
	byHash   map[string]StoredImage
	warnings []string
}

func defaultNow() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func defaultID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("img-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func newDefaultClient() *http.Client {
	return &http.Client{
		Timeout: 30 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func NewImageStore(dir string, options ImageStoreOptions) *ImageStore {
	maxBytes := options.MaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultMaxImageBytes
	}
	now := options.Now
	if now == nil {
		now = defaultNow
	}
	idGen := options.IDGen
	if idGen == nil {
		idGen = defaultID
	}

	var fetch func(ctx context.Context, rawURL string) (*http.Response, error)
	if options.Fetch != nil {
		fetch = options.Fetch
	} else {
		doer := options.HTTPClient
		if doer == nil {
			doer = newDefaultClient()
		}
		fetch = func(ctx context.Context, rawURL string) (*http.Response, error) {
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
			if err != nil {
				return nil, err
			}
			return doer.Do(req)
		}
	}

	absDir, err := filepath.Abs(dir)
	if err != nil {
		absDir = dir
	}
	return &ImageStore{
		dir:      absDir,
		fetch:    fetch,
		maxBytes: maxBytes,
		now:      now,
		idGen:    idGen,
		bySource: make(map[string]StoredImage),
		byHash:   make(map[string]StoredImage),
	}
}

func (s *ImageStore) Dir() string { return s.dir }

func (s *ImageStore) addWarning(message string) {
	s.mu.Lock()
	s.warnings = append(s.warnings, message)
	s.mu.Unlock()
}

func (s *ImageStore) GetWarnings() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, len(s.warnings))
	copy(out, s.warnings)
	return out
}

func (s *ImageStore) TakeWarnings() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, len(s.warnings))
	copy(out, s.warnings)
	s.warnings = nil
	return out
}

// download follows redirects manually so an https URL can never be downgraded
// to http. Each hop is revalidated and the chain is capped.
func (s *ImageStore) download(ctx context.Context, sourceURL string) (*http.Response, error) {
	current := sourceURL
	for hop := 0; hop <= MaxImageRedirects; hop++ {
		response, err := s.fetch(ctx, current)
		if err != nil {
			return nil, newImageStoreError(ErrDownloadFailed, "image download failed: %v (%s)", err, current)
		}
		if response == nil {
			return nil, newImageStoreError(ErrDownloadFailed, "image download failed: empty response (%s)", current)
		}

		if response.StatusCode >= 300 && response.StatusCode < 400 {
			location := response.Header.Get("Location")
			if response.Body != nil {
				_ = response.Body.Close()
			}
			if location == "" {
				return nil, newImageStoreError(ErrDownloadFailed, "redirect without location: %s", current)
			}
			base, err := url.Parse(current)
			if err != nil {
				return nil, newImageStoreError(ErrDownloadFailed, "invalid redirect base: %v", err)
			}
			nextRef, err := url.Parse(location)
			if err != nil {
				return nil, newImageStoreError(ErrDownloadFailed, "invalid redirect location: %s", location)
			}
			next := base.ResolveReference(nextRef)
			if next.Scheme != "https" {
				s.addWarning(fmt.Sprintf("image redirect rejected: non-https location (%s)", next.String()))
				return nil, newImageStoreError(ErrInsecureRedirect, "image redirect must use https: %s", next.String())
			}
			current = next.String()
			continue
		}
		return response, nil
	}
	return nil, newImageStoreError(ErrTooManyRedirects, "too many redirects (max %d): %s", MaxImageRedirects, sourceURL)
}

func readBodyLimited(body io.Reader, maxBytes int64) ([]byte, bool, error) {
	if body == nil {
		return []byte{}, false, nil
	}
	limited := io.LimitReader(body, maxBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, false, err
	}
	if int64(len(data)) > maxBytes {
		return nil, true, nil
	}
	return data, false, nil
}

func (s *ImageStore) Store(ctx context.Context, rawURL string) (StoredImage, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return StoredImage{}, newImageStoreError(ErrInvalidURL, "invalid image URL: %s", rawURL)
	}
	if parsed.Scheme != "https" {
		return StoredImage{}, newImageStoreError(ErrInsecureURL, "image URL must use https: %s", rawURL)
	}
	sourceURL := parsed.String()
	now := s.now()

	s.mu.Lock()
	if existing, ok := s.bySource[sourceURL]; ok && existing.LocalPath != "" {
		existing.DownloadedAt = now
		s.bySource[sourceURL] = existing
		s.mu.Unlock()
		return existing, nil
	}
	s.mu.Unlock()

	response, err := s.download(ctx, sourceURL)
	if err != nil {
		return StoredImage{}, err
	}
	defer func() {
		if response.Body != nil {
			_ = response.Body.Close()
		}
	}()

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return StoredImage{}, newImageStoreError(
			ErrDownloadFailed,
			"image download failed with status %d: %s", response.StatusCode, sourceURL,
		)
	}

	if contentLengthHeader := strings.TrimSpace(response.Header.Get("Content-Length")); contentLengthHeader != "" {
		if contentLength, err := strconv.ParseInt(contentLengthHeader, 10, 64); err == nil && contentLength > s.maxBytes {
			s.addWarning(fmt.Sprintf("image skipped: exceeds %d bytes (%s)", s.maxBytes, sourceURL))
			return StoredImage{}, newImageStoreError(ErrTooLarge, "image exceeds size limit: %s", sourceURL)
		}
	}

	mimeType := ""
	if contentType := response.Header.Get("Content-Type"); contentType != "" {
		parts := strings.SplitN(contentType, ";", 2)
		mimeType = strings.ToLower(strings.TrimSpace(parts[0]))
	}
	extension, ok := MIMEExtensions[mimeType]
	if !ok {
		s.addWarning(fmt.Sprintf("image skipped: unsupported content type %q (%s)", mimeType, sourceURL))
		return StoredImage{}, newImageStoreError(ErrInvalidContentType, "unsupported image content type: %s", mimeType)
	}

	bytes, tooLarge, err := readBodyLimited(response.Body, s.maxBytes)
	if err != nil {
		return StoredImage{}, newImageStoreError(ErrDownloadFailed, "failed to read image body: %v (%s)", err, sourceURL)
	}
	if tooLarge {
		s.addWarning(fmt.Sprintf("image skipped: exceeds %d bytes (%s)", s.maxBytes, sourceURL))
		return StoredImage{}, newImageStoreError(ErrTooLarge, "image exceeds size limit: %s", sourceURL)
	}
	if len(bytes) == 0 {
		return StoredImage{}, newImageStoreError(ErrDownloadFailed, "empty image response: %s", sourceURL)
	}

	sum := sha256.Sum256(bytes)
	contentHash := hex.EncodeToString(sum[:])

	s.mu.Lock()
	if existing, ok := s.bySource[sourceURL]; ok && existing.LocalPath != "" {
		existing.DownloadedAt = now
		s.bySource[sourceURL] = existing
		s.mu.Unlock()
		return existing, nil
	}

	var localPath string
	if duplicate, ok := s.byHash[contentHash]; ok && duplicate.LocalPath != "" {
		localPath = duplicate.LocalPath
	} else {
		localPath = filepath.Join(s.dir, contentHash+"."+extension)
		if err := s.ensureFile(localPath, bytes); err != nil {
			s.mu.Unlock()
			return StoredImage{}, err
		}
	}

	stored := StoredImage{
		ID:           s.idGen(),
		SourceURL:    sourceURL,
		LocalPath:    localPath,
		ContentHash:  contentHash,
		MimeType:     mimeType,
		DownloadedAt: now,
	}
	s.bySource[sourceURL] = stored
	if _, ok := s.byHash[contentHash]; !ok {
		s.byHash[contentHash] = stored
	}
	s.mu.Unlock()
	return stored, nil
}

// ensureFile writes bytes with exclusive creation, tolerating an existing file
// for the same content hash (dedupe). Caller must hold s.mu.
func (s *ImageStore) ensureFile(path string, data []byte) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return newImageStoreError(ErrWriteFailed, "failed to create image directory: %v", err)
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if os.IsExist(err) {
			return nil
		}
		return newImageStoreError(ErrWriteFailed, "failed to write image %s: %v", filepath.Base(path), err)
	}
	if _, writeErr := file.Write(data); writeErr != nil {
		_ = file.Close()
		_ = os.Remove(path)
		return newImageStoreError(ErrWriteFailed, "failed to write image %s: %v", filepath.Base(path), writeErr)
	}
	if closeErr := file.Close(); closeErr != nil {
		_ = os.Remove(path)
		return newImageStoreError(ErrWriteFailed, "failed to write image %s: %v", filepath.Base(path), closeErr)
	}
	return nil
}
