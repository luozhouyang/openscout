package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func socialTestOpenDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "openscout.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	for _, platformID := range []string{"reddit", "tiktok", "pinterest", "instagram", "youtube", "x", "etsy", "*"} {
		gdsoEnsurePlatform(t, db, platformID)
	}
	gdsoEnsureMarket(t, db, "US")
	return db
}

func socialTestExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func socialTestRequireCode(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("code = %s, want %s (%v)", appErr.Code, code, err)
	}
	return appErr
}

func socialTestSeedPost(t *testing.T, db *sql.DB, id, platform, externalID, title, text, authorHandle, publishedAt, lastSeenAt string, deletedAt any) {
	t.Helper()
	socialTestExec(t, db, `
		INSERT INTO social_posts (
			id, platform_id, external_id, kind, url, title, text, author_handle,
			published_at, first_seen_at, last_seen_at, attributes_json,
			quality_flags_json, deleted_at
		) VALUES (?, ?, ?, 'thread', ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''),
			NULLIF(?, ''), ?, ?, '{}', '[]', ?)`,
		id, platform, externalID, "https://example.test/"+id,
		title, text, authorHandle, publishedAt, lastSeenAt, lastSeenAt, deletedAt,
	)
}

func socialTestSeedRun(t *testing.T, db *sql.DB, id, platform, mode, status, query, subjectJSON, postIDsJSON, warningsJSON, errorsJSON, createdAt string) {
	t.Helper()
	var modeValue any
	if mode != "" {
		modeValue = mode
	}
	var queryValue any
	if query != "" {
		queryValue = query
	}
	var subjectValue any
	if subjectJSON != "" {
		subjectValue = subjectJSON
	}
	socialTestExec(t, db, `
		INSERT INTO social_ingest_runs (
			id, kind, access_method, provider, mode, target_json, subject_json,
			post_count, comment_count, post_ids_json, batch_ids_json, query,
			platforms_json, status, cost_json, warnings_json, errors_json,
			started_at, created_at
		) VALUES (?, 'user-assisted', 'user-assisted', 'chrome-extension', ?, NULL, ?,
			0, 0, ?, '[]', ?, ?, ?, '{}', ?, ?, NULL, ?)`,
		id, modeValue, subjectValue, postIDsJSON, queryValue,
		fmt.Sprintf("[%q]", platform), status, warningsJSON, errorsJSON, createdAt,
	)
}

func TestSocialListPostsFiltersPaginationAndProductBridge(t *testing.T) {
	db := socialTestOpenDB(t)
	socialTestSeedPost(t, db, "p1", "reddit", "ext-1", "Ceramic mug review", "keeps coffee hot", "alice", "2026-12-01T00:00:00.000Z", "2026-12-05T00:00:00.000Z", nil)
	socialTestSeedPost(t, db, "p2", "tiktok", "ext-2", "Mug ASMR", "", "bob", "2026-12-02T00:00:00.000Z", "2026-12-06T00:00:00.000Z", nil)
	socialTestSeedPost(t, db, "p3", "reddit", "ext-3", "Deleted post", "ceramic vanished", "", "", "2026-12-04T00:00:00.000Z", "2026-12-04T00:00:00.000Z")
	socialTestSeedPost(t, db, "p4", "reddit", "ext-4", "Ceramic mug deal", "discount", "carol", "2026-12-03T00:00:00.000Z", "2026-12-07T00:00:00.000Z", nil)
	gdsoEnsureProduct(t, db, "product-1")
	socialTestExec(t, db, `
		INSERT INTO product_listings (
			id, product_id, platform_id, external_id, url, title, first_seen_at, last_seen_at
		) VALUES ('l1', 'product-1', 'etsy', 'listing-ext-1', 'https://example.test/l1', 'Mug', ?, ?)`,
		"2026-12-01T00:00:00.000Z", "2026-12-07T00:00:00.000Z")
	socialTestExec(t, db, `
		INSERT INTO social_post_listings (post_id, listing_id, mention_type, method, confidence, created_at)
		VALUES ('p4', 'l1', 'mention', 'manual', 0.9, '2026-12-07T00:00:00.000Z')`)

	svc := NewSocialServiceWithOptions(SocialServiceOptions{
		DB:       db,
		Now:      func() time.Time { return time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC) },
		CreateID: func() string { return "generated-id" },
	})
	// Make sure the deleted post really carries a tombstone.
	socialTestExec(t, db, `UPDATE social_posts SET deleted_at = '2026-12-08T00:00:00.000Z' WHERE id = 'p3'`)

	all, err := svc.ListPosts(SocialListPostsInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if all.Total != 3 || len(all.Items) != 3 {
		t.Fatalf("total/items = %d/%d, want 3/3: %+v", all.Total, len(all.Items), all)
	}
	if all.Items[0].ID != "p4" || all.Items[1].ID != "p2" || all.Items[2].ID != "p1" {
		t.Fatalf("order = %+v", all.Items)
	}
	if len(all.Warnings) != 0 {
		t.Fatalf("unexpected warnings: %v", all.Warnings)
	}
	if all.Items[0].AuthorHandle == nil || *all.Items[0].AuthorHandle != "carol" {
		t.Fatalf("author handle = %+v", all.Items[0].AuthorHandle)
	}
	encoded, err := json.Marshal(all.Items[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"externalId", "lastSeenAt", "authorHandle", "publishedAt"} {
		if !strings.Contains(string(encoded), key) {
			t.Fatalf("json %s missing %s", encoded, key)
		}
	}

	byPlatform, err := svc.ListPosts(SocialListPostsInput{Platform: "tiktok", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if byPlatform.Total != 1 || byPlatform.Items[0].ID != "p2" {
		t.Fatalf("tiktok filter = %+v", byPlatform)
	}

	byQuery, err := svc.ListPosts(SocialListPostsInput{Query: "ceramic", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if byQuery.Total != 2 {
		t.Fatalf("query total = %d, items=%+v", byQuery.Total, byQuery.Items)
	}
	if byQuery.Items[0].ID != "p4" || byQuery.Items[1].ID != "p1" {
		t.Fatalf("query order = %+v", byQuery.Items)
	}

	byProduct, err := svc.ListPosts(SocialListPostsInput{ProductID: "product-1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if byProduct.Total != 1 || len(byProduct.Items) != 1 || byProduct.Items[0].ID != "p4" {
		t.Fatalf("product filter = %+v", byProduct)
	}
	if len(byProduct.Warnings) != 0 {
		t.Fatalf("product filter warnings = %v", byProduct.Warnings)
	}

	paged, err := svc.ListPosts(SocialListPostsInput{Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(paged.Items) != 1 || paged.Items[0].ID != "p2" {
		t.Fatalf("paged items = %+v", paged.Items)
	}
	// Bounded window: offset+limit=2 per platform, and reddit/tiktok each have
	// at least one row, so the bounded read reports a truncation warning.
	if len(paged.Warnings) != 1 || !strings.Contains(paged.Warnings[0], "per platform") {
		t.Fatalf("paged warnings = %v", paged.Warnings)
	}

	_, err = svc.ListPosts(SocialListPostsInput{Platform: "facebook"})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListPosts(SocialListPostsInput{Query: strings.Repeat("x", 201)})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListPosts(SocialListPostsInput{Offset: -1})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
}

func TestSocialCommentsCapturesAndCancel(t *testing.T) {
	db := socialTestOpenDB(t)
	socialTestSeedPost(t, db, "p1", "reddit", "ext-1", "Post 1", "body", "alice", "2026-12-01T00:00:00.000Z", "2026-12-05T00:00:00.000Z", nil)
	socialTestSeedPost(t, db, "p2", "reddit", "ext-2", "Post 2", "body", "bob", "2026-12-02T00:00:00.000Z", "2026-12-06T00:00:00.000Z", nil)
	socialTestSeedRun(t, db, "run-1", "reddit", "task", "running", "ceramic mug",
		`{"type":"keyword","id":"keyword-1"}`, `["p1","p2"]`, `["stopped early"]`,
		`[{"code":"E_RATE","message":"rate limited"}]`, "2026-12-10T00:00:00.000Z")
	socialTestSeedRun(t, db, "run-2", "tiktok", "session", "completed", "", "", "[]", "[]", "[]", "2026-12-11T00:00:00.000Z")
	socialTestExec(t, db, `UPDATE social_ingest_runs SET started_at = '2026-12-10T00:01:00.000Z', post_count = 2, comment_count = 2 WHERE id = 'run-1'`)
	socialTestExec(t, db, `UPDATE social_ingest_runs SET completed_at = '2026-12-11T00:01:00.000Z' WHERE id = 'run-2'`)

	for _, id := range []string{"ev-1", "ev-2", "ev-3"} {
		gdsoEnsureEvidence(t, db, id)
	}
	socialTestExec(t, db, `
		INSERT INTO social_comments (
			id, post_id, platform_id, external_id, author_handle, text, published_at,
			collected_at, source_run_id
		) VALUES
			('c1', 'p1', 'reddit', 'ce-1', 'alice', 'First comment', '2026-12-02T00:00:00.000Z', '2026-12-10T00:00:00.000Z', 'run-1'),
			('c2', 'p1', 'reddit', 'ce-2', 'bob', 'Second comment', '2026-12-03T00:00:00.000Z', '2026-12-10T00:00:00.000Z', 'run-1'),
			('c3', 'p1', 'reddit', 'ce-3', 'carol', 'Deleted comment', '2026-12-04T00:00:00.000Z', '2026-12-10T00:00:00.000Z', 'run-1')`)
	socialTestExec(t, db, `
		INSERT INTO social_comment_evidence (comment_id, evidence_id, field_path, created_at) VALUES
			('c1', 'ev-1', 'comment', '2026-12-10T00:00:00.000Z'),
			('c2', 'ev-2', 'comment', '2026-12-10T00:00:00.000Z'),
			('c3', 'ev-3', 'comment', '2026-12-10T00:00:00.000Z')`)
	socialTestExec(t, db, `UPDATE social_comments SET deleted_at = '2026-12-11T00:00:00.000Z' WHERE id = 'c3'`)

	transport := &socialTestTransport{connected: true}
	svc := NewSocialServiceWithOptions(SocialServiceOptions{
		DB:        db,
		Transport: transport,
		Now:       func() time.Time { return time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC) },
		CreateID:  func() string { return "generated-id" },
	})

	comments, err := svc.ListComments(SocialListCommentsInput{PostID: "p1", Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if !comments.Truncated || len(comments.Comments) != 1 {
		t.Fatalf("limited comments = %+v", comments)
	}
	if comments.Comments[0].ID != "c2" {
		t.Fatalf("newest comment = %+v", comments.Comments[0])
	}
	if len(comments.Comments[0].EvidenceIDs) != 1 || comments.Comments[0].EvidenceIDs[0] != "ev-2" {
		t.Fatalf("evidence ids = %+v", comments.Comments[0].EvidenceIDs)
	}
	allComments, err := svc.ListComments(SocialListCommentsInput{PostID: "p1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if allComments.Truncated || len(allComments.Comments) != 2 {
		t.Fatalf("all comments = %+v", allComments)
	}

	captures, err := svc.ListCaptures(SocialListCapturesInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(captures.Runs) != 2 || captures.Runs[0].ID != "run-2" || captures.Runs[1].ID != "run-1" {
		t.Fatalf("captures order = %+v", captures.Runs)
	}
	run1 := captures.Runs[1]
	if run1.PlatformID != "reddit" || run1.Mode != "task" || run1.Status != "running" {
		t.Fatalf("run1 = %+v", run1)
	}
	if run1.Query == nil || *run1.Query != "ceramic mug" {
		t.Fatalf("run1 query = %+v", run1.Query)
	}
	if run1.Subject == nil || run1.Subject.Type != "keyword" || run1.Subject.ID != "keyword-1" {
		t.Fatalf("run1 subject = %+v", run1.Subject)
	}
	if run1.PostCount != 2 || run1.CommentCount != 2 || run1.ErrorCount != 0 {
		t.Fatalf("run1 counts = %+v", run1)
	}
	if len(run1.Warnings) != 1 || run1.Warnings[0] != "stopped early" {
		t.Fatalf("run1 warnings = %+v", run1.Warnings)
	}
	if len(run1.Errors) != 1 || run1.Errors[0].Code != "E_RATE" || run1.Errors[0].Message != "rate limited" {
		t.Fatalf("run1 errors = %+v", run1.Errors)
	}
	if run1.StartedAt == nil || *run1.StartedAt != "2026-12-10T00:01:00.000Z" {
		t.Fatalf("run1 startedAt = %+v", run1.StartedAt)
	}
	run2 := captures.Runs[0]
	if run2.Query != nil || run2.Subject != nil {
		t.Fatalf("run2 optional fields leaked: %+v", run2)
	}
	if run2.CompletedAt == nil || *run2.CompletedAt != "2026-12-11T00:01:00.000Z" {
		t.Fatalf("run2 completedAt = %+v", run2.CompletedAt)
	}

	completed, err := svc.ListCaptures(SocialListCapturesInput{Status: "completed"})
	if err != nil {
		t.Fatal(err)
	}
	if len(completed.Runs) != 1 || completed.Runs[0].ID != "run-2" {
		t.Fatalf("status filter = %+v", completed.Runs)
	}
	truncated, err := svc.ListCaptures(SocialListCapturesInput{Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if !truncated.Truncated || len(truncated.Runs) != 1 {
		t.Fatalf("limit captures = %+v", truncated)
	}

	detail, err := svc.GetCapture(SocialGetCaptureInput{RunID: "run-1", PostLimit: 1, CommentLimit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if !detail.Truncated {
		t.Fatalf("detail should be truncated: %+v", detail)
	}
	if len(detail.Posts) != 1 || detail.Posts[0].ID != "p2" {
		t.Fatalf("detail posts = %+v", detail.Posts)
	}
	if len(detail.Comments) != 1 || detail.Comments[0].ID != "c2" {
		t.Fatalf("detail comments = %+v", detail.Comments)
	}
	fullDetail, err := svc.GetCapture(SocialGetCaptureInput{RunID: "run-1"})
	if err != nil {
		t.Fatal(err)
	}
	if fullDetail.Truncated || len(fullDetail.Posts) != 2 || fullDetail.Posts[0].ID != "p1" || fullDetail.Posts[1].ID != "p2" {
		t.Fatalf("full detail = %+v", fullDetail)
	}
	if len(fullDetail.Comments) != 2 {
		t.Fatalf("full detail comments = %+v", fullDetail.Comments)
	}

	_, err = svc.GetCapture(SocialGetCaptureInput{RunID: "missing"})
	socialTestRequireCode(t, err, apperr.CodeNotFound)

	cancelled, err := svc.CancelCapture(SocialCancelCaptureInput{RunID: "run-1"})
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != "cancelled" || cancelled.CompletedAt == nil {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	if len(transport.cancelled) != 1 || transport.cancelled[0] != "run-1" {
		t.Fatalf("transport cancelled = %+v", transport.cancelled)
	}
	again, err := svc.CancelCapture(SocialCancelCaptureInput{RunID: "run-1"})
	if err != nil {
		t.Fatal(err)
	}
	if again.Status != "cancelled" || len(transport.cancelled) != 1 {
		t.Fatalf("terminal cancel should not call transport: %+v %+v", again, transport.cancelled)
	}
	_, err = svc.CancelCapture(SocialCancelCaptureInput{RunID: "missing"})
	socialTestRequireCode(t, err, apperr.CodeNotFound)
}

type socialTestTransport struct {
	connected   bool
	startErr    error
	requestID   string
	started     []SocialCaptureTask
	cancelled   []string
	sessionReqs []SocialStartSessionInput
}

func (t *socialTestTransport) IsConnected() bool { return t.connected }
func (t *socialTestTransport) StartTask(_ context.Context, task SocialCaptureTask) error {
	t.started = append(t.started, task)
	return t.startErr
}
func (t *socialTestTransport) CancelTask(_ context.Context, runID string) error {
	t.cancelled = append(t.cancelled, runID)
	return nil
}
func (t *socialTestTransport) RequestSession(_ context.Context, input SocialStartSessionInput) (string, error) {
	t.sessionReqs = append(t.sessionReqs, input)
	if t.requestID == "" {
		return "req-1", nil
	}
	return t.requestID, nil
}

func TestSocialStartCaptureAndSessionState(t *testing.T) {
	db := socialTestOpenDB(t)
	fixedNow := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	validInput := SocialStartCaptureInput{
		Platform: "reddit",
		Target:   SocialCaptureTarget{Kind: "search", Query: "ceramic mug"},
		Depth:    "posts",
		Subject:  SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
		MaxItems: 10,
		MaxPages: 2,
		Window:   &SocialCaptureWindow{From: "2026-12-01T00:00:00.000Z", To: "2026-12-02T00:00:00.000Z"},
	}

	// No transport configured: capture templates must not fabricate runs.
	noTransport := NewSocialServiceWithOptions(SocialServiceOptions{
		DB: db, Now: func() time.Time { return fixedNow }, CreateID: func() string { return "run-x" },
	})
	_, err := noTransport.StartCapture(validInput)
	appErr := socialTestRequireCode(t, err, "BROWSER_DISCONNECTED")
	if !strings.Contains(appErr.Message, "extension") {
		t.Fatalf("disconnect message = %q", appErr.Message)
	}
	_, err = noTransport.StartSession(SocialStartSessionInput{
		Platform: "reddit", Query: "ceramic mug", Subject: SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
	})
	socialTestRequireCode(t, err, "BROWSER_DISCONNECTED")
	var runCount int
	if err := db.QueryRow(`SELECT count(*) FROM social_ingest_runs`).Scan(&runCount); err != nil {
		t.Fatal(err)
	}
	if runCount != 0 {
		t.Fatalf("disconnected start created %d runs", runCount)
	}

	transport := &socialTestTransport{connected: true, requestID: "session-req-1"}
	nextID := 0
	svc := NewSocialServiceWithOptions(SocialServiceOptions{
		DB: db, Transport: transport,
		Now: func() time.Time { return fixedNow },
		CreateID: func() string {
			nextID++
			return fmt.Sprintf("run-%d", nextID)
		},
	})

	// Validation must reject bad input before touching the transport.
	for _, bad := range []SocialStartCaptureInput{
		func() SocialStartCaptureInput { v := validInput; v.Platform = "facebook"; return v }(),
		func() SocialStartCaptureInput { v := validInput; v.Depth = "comments"; return v }(),
		func() SocialStartCaptureInput {
			v := validInput
			v.Subject = SocialCaptureSubject{Type: "keyword", ID: ""}
			return v
		}(),
		func() SocialStartCaptureInput { v := validInput; v.MaxItems = 101; return v }(),
		func() SocialStartCaptureInput { v := validInput; v.MaxComments = 501; return v }(),
		func() SocialStartCaptureInput {
			v := validInput
			v.Window = &SocialCaptureWindow{From: "2026-12-03T00:00:00.000Z", To: "2026-12-01T00:00:00.000Z"}
			return v
		}(),
	} {
		_, err := svc.StartCapture(bad)
		socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	}
	if len(transport.started) != 0 {
		t.Fatalf("invalid inputs reached transport: %+v", transport.started)
	}

	summary, err := svc.StartCapture(validInput)
	if err != nil {
		t.Fatal(err)
	}
	if summary.ID != "run-1" || summary.PlatformID != "reddit" || summary.Mode != "task" || summary.Status != "pending" {
		t.Fatalf("summary = %+v", summary)
	}
	if summary.Query == nil || *summary.Query != "ceramic mug" {
		t.Fatalf("summary query = %+v", summary.Query)
	}
	if summary.Subject == nil || summary.Subject.ID != "kw-1" {
		t.Fatalf("summary subject = %+v", summary.Subject)
	}
	if summary.PostCount != 0 || summary.CommentCount != 0 || summary.ErrorCount != 0 {
		t.Fatalf("summary counts should be zero: %+v", summary)
	}
	if summary.StartedAt == nil || *summary.StartedAt != "2026-12-17T10:00:00.000Z" {
		t.Fatalf("summary startedAt = %+v", summary.StartedAt)
	}
	if len(transport.started) != 1 {
		t.Fatalf("transport started = %+v", transport.started)
	}
	task := transport.started[0]
	if task.TaskID != "run-1" || task.Platform != "reddit" || task.Target.Query != "ceramic mug" {
		t.Fatalf("task = %+v", task)
	}
	if task.MaxItems != 10 || task.MaxPages != 2 || task.MaxDetailPosts != 10 || task.MaxCommentsPerPost != 100 || task.MaxComments != 500 {
		t.Fatalf("task caps = %+v", task)
	}
	if task.Subject.Type != "keyword" || task.Subject.ID != "kw-1" {
		t.Fatalf("task subject = %+v", task.Subject)
	}
	var (
		mode, status, platformsJSON, targetJSON, subjectJSON string
		windowDeclared, postCount, commentCount              int
	)
	if err := db.QueryRow(`
		SELECT mode, status, platforms_json, target_json, subject_json, window_declared, post_count, comment_count
		  FROM social_ingest_runs WHERE id = 'run-1'`,
	).Scan(&mode, &status, &platformsJSON, &targetJSON, &subjectJSON, &windowDeclared, &postCount, &commentCount); err != nil {
		t.Fatal(err)
	}
	if mode != "task" || status != "pending" || platformsJSON != `["reddit"]` || windowDeclared != 1 || postCount != 0 || commentCount != 0 {
		t.Fatalf("persisted run mode=%s status=%s platforms=%s declared=%d counts=%d/%d target=%s subject=%s",
			mode, status, platformsJSON, windowDeclared, postCount, commentCount, targetJSON, subjectJSON)
	}
	if !strings.Contains(targetJSON, "ceramic mug") || !strings.Contains(subjectJSON, "kw-1") {
		t.Fatalf("target/subject json = %s / %s", targetJSON, subjectJSON)
	}

	session, err := svc.StartSession(SocialStartSessionInput{
		Platform: "reddit", Query: "ceramic mug",
		Subject: SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
		Caps:    &SocialSessionCaptureCaps{MaxPages: 20, MaxItems: 5},
	})
	if err != nil {
		t.Fatal(err)
	}
	if session.RequestID != "session-req-1" || len(transport.sessionReqs) != 1 {
		t.Fatalf("session = %+v transport=%+v", session, transport.sessionReqs)
	}
	if err := db.QueryRow(`SELECT count(*) FROM social_ingest_runs`).Scan(&runCount); err != nil {
		t.Fatal(err)
	}
	if runCount != 1 {
		t.Fatalf("startSession created a run row: %d", runCount)
	}
	_, err = svc.StartSession(SocialStartSessionInput{
		Platform: "reddit", Query: "ceramic mug",
		Subject: SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
		Caps:    &SocialSessionCaptureCaps{MaxPages: 21},
	})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)

	// Transport start failure must mark the persisted row failed, not leave it running.
	transport.startErr = errors.New("browser start failed")
	_, err = svc.StartCapture(validInput)
	if err == nil {
		t.Fatal("expected transport error")
	}
	var (
		failedStatus string
		failedErrors string
		failedCount  int
		completedAt  sql.NullString
	)
	if err := db.QueryRow(`
		SELECT status, errors_json, error_count, completed_at FROM social_ingest_runs WHERE id = 'run-2'`,
	).Scan(&failedStatus, &failedErrors, &failedCount, &completedAt); err != nil {
		t.Fatal(err)
	}
	if failedStatus != "failed" || failedCount != 1 || !completedAt.Valid || !strings.Contains(failedErrors, "CAPTURE_START_FAILED") {
		t.Fatalf("failed run = status:%s errors:%s count:%d completed:%v", failedStatus, failedErrors, failedCount, completedAt)
	}
}

func TestSocialReadModelsSignalsTrendsAuthors(t *testing.T) {
	db := socialTestOpenDB(t)
	socialTestSeedRun(t, db, "run-src", "reddit", "task", "completed", "mug", "", "[]", "[]", "[]", "2026-12-01T00:00:00.000Z")
	socialTestExec(t, db, `UPDATE social_ingest_runs SET started_at = '2026-12-01T00:00:00.000Z', provider = 'chrome-extension' WHERE id = 'run-src'`)
	socialTestExec(t, db, `
		INSERT INTO social_signals (
			id, subject_type, subject_id, platform_id, signal_type, score, confidence,
			sample_size, window_from, window_to, methodology, version, computed_at,
			evidence_ids_json, created_at
		) VALUES
			('sig-1', 'keyword', 'kw-1', 'reddit', 'demand', 42.5, 0.8, 10,
			 '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'social-signal-v1', 'v1',
			 '2026-12-01T00:00:00.000Z', '["ev-1","ev-2"]', '2026-12-01T00:00:00.000Z'),
			('sig-2', 'keyword', 'kw-1', '*', 'demand', NULL, 0.5, 4,
			 '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'social-signal-v1', 'v1',
			 '2026-12-02T00:00:00.000Z', '[]', '2026-12-02T00:00:00.000Z')`)
	socialTestExec(t, db, `
		INSERT INTO social_trend_points (
			id, platform_id, provider, term, term_kind, region, granularity, observed_at,
			rank, value, change_pct, source_run_id, created_at
		) VALUES
			('tp-1', 'tiktok', 'chrome-extension', 'cottagecore', 'hashtag', 'US', 'day',
			 '2026-12-01T00:00:00.000Z', 3, 75.5, 1.2, 'run-src', '2026-12-01T00:00:00.000Z')`)
	socialTestExec(t, db, `
		INSERT INTO social_authors (
			id, platform_id, external_id, handle, display_name, avatar_url, bio, profile_url,
			follower_count, following_count, post_count, is_verified, joined_at, metadata_json,
			first_seen_at, last_seen_at
		) VALUES
			('author-1', 'reddit', 'u-1', 'demo', 'Demo User', 'https://example.test/a.png', 'bio',
			 'https://example.test/u', 120, 10, 5, 1, '2024-01-01T00:00:00.000Z', '{}',
			 '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'),
			('author-2', 'tiktok', 'u-2', 'other', 'Other', NULL, NULL, NULL,
			 5, 2, 1, NULL, NULL, '{}', '2026-12-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z')`)

	svc := NewSocialService(db)
	signals, err := svc.ListSignals(SocialListSignalsInput{SubjectType: "keyword", SubjectID: "kw-1", Platform: "reddit", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if signals.Total != 1 || len(signals.Items) != 1 {
		t.Fatalf("signals = %+v", signals)
	}
	sig := signals.Items[0]
	if sig.ID != "sig-1" || sig.Score == nil || *sig.Score != 42.5 || sig.SampleSize != 10 {
		t.Fatalf("signal = %+v", sig)
	}
	if sig.Window.From != "2026-11-01T00:00:00.000Z" || len(sig.EvidenceIDs) != 2 || sig.EvidenceIDs[1] != "ev-2" {
		t.Fatalf("signal window/evidence = %+v", sig)
	}
	star, err := svc.ListSignals(SocialListSignalsInput{Platform: "*"})
	if err != nil {
		t.Fatal(err)
	}
	if star.Total != 1 || star.Items[0].ID != "sig-2" || star.Items[0].Score != nil {
		t.Fatalf("* platform signals = %+v", star)
	}

	trends, err := svc.ListTrends(SocialListTrendsInput{Query: "cottage"})
	if err != nil {
		t.Fatal(err)
	}
	if trends.Total != 1 || len(trends.Items) != 1 {
		t.Fatalf("social trends = %+v", trends)
	}
	point := trends.Items[0]
	if point.Term != "cottagecore" || point.Kind != "hashtag" || point.Rank == nil || *point.Rank != 3 {
		t.Fatalf("trend point = %+v", point)
	}
	if point.Value == nil || *point.Value != 75.5 || point.ChangePct == nil || *point.ChangePct != 1.2 {
		t.Fatalf("trend values = %+v", point)
	}
	if point.Provenance == nil || point.Provenance.AccessMethod != "user-assisted" {
		t.Fatalf("trend provenance = %+v", point.Provenance)
	}

	authors, err := svc.ListAuthors(SocialListAuthorsInput{Platform: "reddit", Query: "demo"})
	if err != nil {
		t.Fatal(err)
	}
	if authors.Total != 1 || len(authors.Items) != 1 {
		t.Fatalf("authors = %+v", authors)
	}
	author := authors.Items[0]
	if author.ExternalID != "u-1" || author.Handle == nil || *author.Handle != "demo" {
		t.Fatalf("author = %+v", author)
	}
	if author.FollowerCount == nil || *author.FollowerCount != 120 || author.IsVerified == nil || !*author.IsVerified {
		t.Fatalf("author counts = %+v", author)
	}
	allAuthors, err := svc.ListAuthors(SocialListAuthorsInput{Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if allAuthors.Total != 2 || len(allAuthors.Items) != 1 {
		t.Fatalf("author pagination = %+v", allAuthors)
	}
}

func TestSocialDeleteCapturesRemovesRunsAndKeepsCapturedData(t *testing.T) {
	db := socialTestOpenDB(t)
	socialTestSeedPost(t, db, "p1", "reddit", "ext-1", "Post 1", "body", "alice", "2026-12-01T00:00:00.000Z", "2026-12-05T00:00:00.000Z", nil)
	socialTestSeedRun(t, db, "run-1", "reddit", "task", "running", "ceramic mug",
		`{"type":"keyword","id":"keyword-1"}`, `["p1"]`, "[]", "[]", "2026-12-10T00:00:00.000Z")
	socialTestSeedRun(t, db, "run-2", "tiktok", "session", "completed", "", "", "[]", "[]", "[]", "2026-12-11T00:00:00.000Z")
	socialTestExec(t, db, `
		INSERT INTO social_comments (
			id, post_id, platform_id, external_id, author_handle, text, published_at,
			collected_at, source_run_id
		) VALUES ('c1', 'p1', 'reddit', 'ce-1', 'alice', 'First comment', '2026-12-02T00:00:00.000Z', '2026-12-10T00:00:00.000Z', 'run-1')`)
	socialTestExec(t, db, `
		INSERT INTO social_post_metrics (
			id, post_id, observed_at, collected_at, view_count, source_run_id
		) VALUES ('m1', 'p1', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z', 42, 'run-1')`)

	transport := &socialTestTransport{connected: true}
	svc := NewSocialServiceWithOptions(SocialServiceOptions{
		DB:        db,
		Transport: transport,
		Now:       func() time.Time { return time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC) },
	})

	result, err := svc.DeleteCaptures(SocialDeleteCapturesInput{IDs: []string{"run-1", "run-2", "run-1", "missing"}})
	if err != nil {
		t.Fatal(err)
	}
	if result.Deleted != 2 {
		t.Fatalf("deleted = %d, want 2", result.Deleted)
	}
	if len(transport.cancelled) != 1 || transport.cancelled[0] != "run-1" {
		t.Fatalf("transport cancelled = %+v", transport.cancelled)
	}
	captures, err := svc.ListCaptures(SocialListCapturesInput{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(captures.Runs) != 0 {
		t.Fatalf("runs still present: %+v", captures.Runs)
	}
	var posts, comments, metrics int
	for query, target := range map[string]*int{
		"SELECT COUNT(*) FROM social_posts WHERE id = 'p1'":        &posts,
		"SELECT COUNT(*) FROM social_comments WHERE id = 'c1'":     &comments,
		"SELECT COUNT(*) FROM social_post_metrics WHERE id = 'm1'": &metrics,
	} {
		if err := db.QueryRow(query).Scan(target); err != nil {
			t.Fatal(err)
		}
	}
	if posts != 1 || comments != 1 || metrics != 1 {
		t.Fatalf("captured data removed: posts=%d comments=%d metrics=%d", posts, comments, metrics)
	}

	again, err := svc.DeleteCaptures(SocialDeleteCapturesInput{IDs: []string{"run-1"}})
	if err != nil {
		t.Fatal(err)
	}
	if again.Deleted != 0 {
		t.Fatalf("second delete = %d, want 0", again.Deleted)
	}
	_, err = svc.DeleteCaptures(SocialDeleteCapturesInput{})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.DeleteCaptures(SocialDeleteCapturesInput{IDs: []string{" "}})
	socialTestRequireCode(t, err, apperr.CodeInvalidInput)
}
