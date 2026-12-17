package files_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/files"
)

var pngBytes = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03}

func response(status int, headers map[string]string, body []byte) *http.Response {
	h := make(http.Header)
	for k, v := range headers {
		h.Set(k, v)
	}
	var reader io.ReadCloser
	if body == nil {
		reader = io.NopCloser(strings.NewReader(""))
	} else {
		reader = io.NopCloser(strings.NewReader(string(body)))
	}
	return &http.Response{StatusCode: status, Header: h, Body: reader}
}

func requireStoreErrorCode(t *testing.T, err error, want files.ImageStoreErrorCode) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var storeErr *files.ImageStoreError
	if !errors.As(err, &storeErr) {
		t.Fatalf("expected ImageStoreError, got %T: %v", err, err)
	}
	if storeErr.Code != want {
		t.Fatalf("error code = %s (%v), want %s", storeErr.Code, storeErr, want)
	}
}

func TestImageStoreDownloadsHTTPSImageAndDedupes(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "image/png; charset=binary")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pngBytes)
	}))
	defer server.Close()

	dir := t.TempDir()
	now := "2026-12-17T00:00:00.000Z"
	store := files.NewImageStore(dir, files.ImageStoreOptions{
		HTTPClient: server.Client(),
		Now:        func() string { return now },
	})

	urlA := server.URL + "/a.png"
	first, err := store.Store(context.Background(), urlA)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(pngBytes)
	wantHash := hex.EncodeToString(sum[:])
	if first.ID == "" || first.SourceURL != urlA {
		t.Fatalf("unexpected metadata: %+v", first)
	}
	if first.ContentHash != wantHash || first.MimeType != "image/png" {
		t.Fatalf("unexpected hash/mime: %+v", first)
	}
	if filepath.Dir(first.LocalPath) != store.Dir() || filepath.Base(first.LocalPath) != wantHash+".png" {
		t.Fatalf("unexpected local path: %s", first.LocalPath)
	}
	if first.DownloadedAt != now {
		t.Fatalf("downloadedAt = %s, want %s", first.DownloadedAt, now)
	}
	onDisk, err := os.ReadFile(first.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(onDisk) != string(pngBytes) {
		t.Fatal("stored bytes differ")
	}
	info, err := os.Stat(first.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("image perm = %o, want 600", info.Mode().Perm())
	}
	if len(store.GetWarnings()) != 0 {
		t.Fatalf("unexpected warnings: %v", store.GetWarnings())
	}

	// Repeat download of the same source URL is served from metadata cache.
	now = "2026-12-18T00:00:00.000Z"
	second, err := store.Store(context.Background(), urlA)
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID || second.DownloadedAt != now {
		t.Fatalf("repeat store metadata = %+v, first = %+v", second, first)
	}
	if hits.Load() != 1 {
		t.Fatalf("server hits = %d, want 1", hits.Load())
	}

	// Different source URL with identical bytes shares one file (SHA-256 dedupe).
	urlB := server.URL + "/b.png"
	third, err := store.Store(context.Background(), urlB)
	if err != nil {
		t.Fatal(err)
	}
	if third.LocalPath != first.LocalPath || third.ContentHash != wantHash {
		t.Fatalf("dedupe mismatch: first=%+v third=%+v", first, third)
	}
	if third.ID == first.ID {
		t.Fatal("expected distinct metadata id for distinct source URL")
	}
	if third.SourceURL != urlB {
		t.Fatalf("sourceUrl = %s", third.SourceURL)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	fileCount := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			fileCount++
		}
	}
	if fileCount != 1 {
		t.Fatalf("files in store dir = %d, want 1", fileCount)
	}
	if hits.Load() != 2 {
		t.Fatalf("server hits = %d, want 2", hits.Load())
	}
}

func TestImageStoreContentTypes(t *testing.T) {
	cases := []struct {
		contentType string
		ext         string
	}{
		{"image/jpeg", "jpg"},
		{"image/png; charset=utf-8", "png"},
		{"IMAGE/WEBP", "webp"},
		{"image/gif", "gif"},
		{"image/avif", "avif"},
		{"image/bmp", "bmp"},
	}
	for _, tc := range cases {
		t.Run(tc.contentType, func(t *testing.T) {
			dir := t.TempDir()
			store := files.NewImageStore(dir, files.ImageStoreOptions{
				Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
					return response(200, map[string]string{"Content-Type": tc.contentType}, pngBytes), nil
				},
			})
			stored, err := store.Store(context.Background(), "https://cdn.example/image")
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasSuffix(stored.LocalPath, "."+tc.ext) {
				t.Fatalf("local path = %s, want extension %s", stored.LocalPath, tc.ext)
			}
		})
	}

	dir := t.TempDir()
	store := files.NewImageStore(dir, files.ImageStoreOptions{
		Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
			return response(200, map[string]string{"Content-Type": "text/html"}, []byte("<html>")), nil
		},
	})
	_, err := store.Store(context.Background(), "https://cdn.example/page")
	requireStoreErrorCode(t, err, files.ErrInvalidContentType)
	warnings := store.TakeWarnings()
	if len(warnings) != 1 || !strings.Contains(warnings[0], "unsupported content type") {
		t.Fatalf("warnings = %v", warnings)
	}
	if len(store.GetWarnings()) != 0 {
		t.Fatal("TakeWarnings did not drain warnings")
	}
}

func TestImageStoreURLValidation(t *testing.T) {
	store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{})
	cases := []struct {
		url  string
		code files.ImageStoreErrorCode
	}{
		{"not a url", files.ErrInvalidURL},
		{"https://", files.ErrInvalidURL},
		{"/relative.png", files.ErrInvalidURL},
		{"http://example.com/a.png", files.ErrInsecureURL},
		{"ftp://example.com/a.png", files.ErrInsecureURL},
	}
	for _, tc := range cases {
		_, err := store.Store(context.Background(), tc.url)
		requireStoreErrorCode(t, err, tc.code)
	}
}

func TestImageStoreSizeLimits(t *testing.T) {
	t.Run("streaming body exceeds custom max", func(t *testing.T) {
		dir := t.TempDir()
		store := files.NewImageStore(dir, files.ImageStoreOptions{
			MaxBytes: 4,
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(200, map[string]string{"Content-Type": "image/png"}, []byte("12345")), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/big.png")
		requireStoreErrorCode(t, err, files.ErrTooLarge)
		if !strings.Contains(strings.Join(store.GetWarnings(), " "), "exceeds 4 bytes") {
			t.Fatalf("warnings = %v", store.GetWarnings())
		}
		entries, _ := os.ReadDir(dir)
		if len(entries) != 0 {
			t.Fatalf("expected no file written, found %d", len(entries))
		}
	})

	t.Run("content-length exceeds default 10 MB", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(200, map[string]string{
					"Content-Type":   "image/png",
					"Content-Length": strconv.Itoa(files.DefaultMaxImageBytes + 1),
				}, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/huge.png")
		requireStoreErrorCode(t, err, files.ErrTooLarge)
		if !strings.Contains(strings.Join(store.GetWarnings(), " "), strconv.Itoa(files.DefaultMaxImageBytes)) {
			t.Fatalf("warnings = %v", store.GetWarnings())
		}
	})
}

func TestImageStoreDownloadFailures(t *testing.T) {
	t.Run("non-2xx status", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(404, nil, []byte("missing")), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/missing.png")
		requireStoreErrorCode(t, err, files.ErrDownloadFailed)
	})

	t.Run("empty body", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(200, map[string]string{"Content-Type": "image/png"}, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/empty.png")
		requireStoreErrorCode(t, err, files.ErrDownloadFailed)
	})

	t.Run("fetch error", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return nil, fmt.Errorf("network down")
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/x.png")
		requireStoreErrorCode(t, err, files.ErrDownloadFailed)
	})
}

func TestImageStoreRedirects(t *testing.T) {
	t.Run("three redirects allowed", func(t *testing.T) {
		var hops atomic.Int32
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				hops.Add(1)
				switch rawURL {
				case "https://cdn.example/r0":
					return response(302, map[string]string{"Location": "/r1"}, nil), nil
				case "https://cdn.example/r1":
					return response(301, map[string]string{"Location": "https://cdn.example/r2"}, nil), nil
				case "https://cdn.example/r2":
					return response(307, map[string]string{"Location": "/r3"}, nil), nil
				default:
					return response(200, map[string]string{"Content-Type": "image/png"}, pngBytes), nil
				}
			},
		})
		stored, err := store.Store(context.Background(), "https://cdn.example/r0")
		if err != nil {
			t.Fatal(err)
		}
		if stored.SourceURL != "https://cdn.example/r0" {
			t.Fatalf("sourceUrl = %s", stored.SourceURL)
		}
		if hops.Load() != 4 {
			t.Fatalf("hops = %d, want 4", hops.Load())
		}
	})

	t.Run("fourth redirect fails", func(t *testing.T) {
		var hops atomic.Int32
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				hops.Add(1)
				return response(302, map[string]string{"Location": "/loop"}, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/loop")
		requireStoreErrorCode(t, err, files.ErrTooManyRedirects)
		if hops.Load() != int32(files.MaxImageRedirects+1) {
			t.Fatalf("hops = %d, want %d", hops.Load(), files.MaxImageRedirects+1)
		}
	})

	t.Run("https downgrade rejected", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(302, map[string]string{"Location": "http://cdn.example/insecure.png"}, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/start.png")
		requireStoreErrorCode(t, err, files.ErrInsecureRedirect)
		if !strings.Contains(strings.Join(store.GetWarnings(), " "), "non-https location") {
			t.Fatalf("warnings = %v", store.GetWarnings())
		}
	})

	t.Run("redirect without location", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(302, nil, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/start.png")
		requireStoreErrorCode(t, err, files.ErrDownloadFailed)
	})

	t.Run("invalid redirect location", func(t *testing.T) {
		store := files.NewImageStore(t.TempDir(), files.ImageStoreOptions{
			Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
				return response(302, map[string]string{"Location": "http://[::1"}, nil), nil
			},
		})
		_, err := store.Store(context.Background(), "https://cdn.example/start.png")
		requireStoreErrorCode(t, err, files.ErrDownloadFailed)
	})
}

func TestImageStoreConcurrentDedupe(t *testing.T) {
	dir := t.TempDir()
	var fetchCount atomic.Int32
	store := files.NewImageStore(dir, files.ImageStoreOptions{
		Fetch: func(ctx context.Context, rawURL string) (*http.Response, error) {
			fetchCount.Add(1)
			return response(200, map[string]string{"Content-Type": "image/png"}, pngBytes), nil
		},
	})
	const workers = 8
	var wg sync.WaitGroup
	results := make([]files.StoredImage, workers)
	errs := make([]error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			results[index], errs[index] = store.Store(context.Background(), "https://cdn.example/shared.png")
		}(i)
	}
	wg.Wait()

	var id string
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("worker %d: %v", i, errs[i])
		}
		if id == "" {
			id = results[i].ID
		} else if results[i].ID != id {
			t.Fatalf("worker %d id = %s, want %s", i, results[i].ID, id)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("files in dir = %d, want 1", len(entries))
	}
	if len(store.GetWarnings()) != 0 {
		t.Fatalf("warnings = %v", store.GetWarnings())
	}
}
