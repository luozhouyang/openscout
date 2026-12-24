package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/services"
)

func compatNow() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func compatEnvelope(typ, correlationID string, payload any) map[string]any {
	return map[string]any{
		"id":            "env-" + typ + "-" + correlationID,
		"version":       "1",
		"type":          typ,
		"timestamp":     compatNow(),
		"source":        "extension",
		"target":        "desktop",
		"correlationId": correlationID,
		"payload":       payload,
	}
}

func compatFeatures(t *testing.T, frame map[string]any) {
	t.Helper()
	raw, ok := frame["features"].([]any)
	if !ok || len(raw) == 0 {
		t.Fatalf("frame %v has no features", frame)
	}
	seen := make(map[string]bool, len(raw))
	for _, entry := range raw {
		value, _ := entry.(string)
		seen[value] = true
	}
	for _, want := range []string{
		"collect.quick",
		"collect.session",
		"task-execution-v2",
		"result-batch-v2",
		"checkpoint-sync-v1",
	} {
		if !seen[want] {
			t.Fatalf("features %v missing %s", raw, want)
		}
	}
}

func waitCompat(t *testing.T, check func() bool, message string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if check() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal(message)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestRuntimeCompatHandlersPersistAckAndV2CommandAck(t *testing.T) {
	port := reservePort(t)
	dir := t.TempDir()
	p := paths.Resolve("linux", map[string]string{"XDG_DATA_HOME": dir}, "/home/test")
	a, err := New(Config{Version: "test", Paths: p, EnableRuntime: true, ChannelPort: port})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Shutdown(context.Background()) }()

	conn := dialExtension(t, port)
	writeWSJSON(t, conn, map[string]any{
		"type":             "channel.hello",
		"protocolVersion":  1,
		"extensionVersion": "0.1.0",
	})
	pairing := readWSJSON(t, conn)
	if pairing["type"] != "channel.pairing" {
		t.Fatalf("expected channel.pairing, got %v", pairing)
	}
	requestID, _ := pairing["requestId"].(string)
	ok, err := a.Channel().Pairing().RespondPairing(requestID, true)
	if err != nil || !ok {
		t.Fatalf("approve pairing ok=%v err=%v", ok, err)
	}
	paired := readWSJSON(t, conn)
	if paired["type"] != "channel.paired" {
		t.Fatalf("expected channel.paired, got %v", paired)
	}
	compatFeatures(t, paired)
	token, _ := paired["token"].(string)
	if token == "" {
		t.Fatal("paired frame missing token")
	}

	// Reconnect with the token: channel.ready must advertise the same set.
	conn2 := dialExtension(t, port)
	writeWSJSON(t, conn2, map[string]any{
		"type":             "channel.hello",
		"protocolVersion":  1,
		"extensionVersion": "0.1.0",
		"token":            token,
	})
	ready := readWSJSON(t, conn2)
	if ready["type"] != "channel.ready" {
		t.Fatalf("expected channel.ready, got %v", ready)
	}
	compatFeatures(t, ready)

	// --- Quick request ---
	quickID := "quick:11111111-1111-4111-8111-111111111111"
	quickReq := compatEnvelope("collect.quick.request", quickID, map[string]any{
		"quickId":    quickID,
		"platform":   "etsy",
		"url":        "https://www.etsy.com/listing/123456",
		"pageUrl":    "https://www.etsy.com/listing/123456",
		"targetKind": "listing",
		"title":      "Ceramic mug",
	})
	writeWSJSON(t, conn2, quickReq)
	ack := readWSJSON(t, conn2)
	if ack["type"] != "collect.quick.ack" {
		t.Fatalf("expected collect.quick.ack, got %v", ack)
	}
	payload, _ := ack["payload"].(map[string]any)
	if payload["status"] != "accepted" || payload["quickId"] != quickID {
		t.Fatalf("unexpected quick request ack: %v", ack)
	}
	var quickTasks int
	if err := a.DB().QueryRow(`SELECT COUNT(*) FROM tasks WHERE id = ? AND type = 'quick'`, quickID).Scan(&quickTasks); err != nil {
		t.Fatal(err)
	}
	if quickTasks != 1 {
		t.Fatalf("quick request task rows = %d, want 1", quickTasks)
	}
	writeWSJSON(t, conn2, quickReq)
	ack = readWSJSON(t, conn2)
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" {
		t.Fatalf("duplicate quick request rejected: %v", ack)
	}

	// --- Quick collect payload with one listing record ---
	quickRecord := map[string]any{
		"platform":   "etsy",
		"externalId": "123456",
		"title":      "Ceramic mug",
		"url":        "https://www.etsy.com/listing/123456",
		"price":      map[string]any{"amount": 19.9, "currency": "USD"},
		"images":     []any{"https://i.etsystatic.com/mug.jpg"},
	}
	quickCollect := compatEnvelope("collect.quick", quickID, map[string]any{
		"quickId":      quickID,
		"platform":     "etsy",
		"action":       "listing_detail",
		"targetKind":   "listing",
		"url":          "https://www.etsy.com/listing/123456",
		"pageUrl":      "https://www.etsy.com/listing/123456",
		"records":      []any{quickRecord},
		"extractedAt":  compatNow(),
		"warnings":     []any{},
		"completeness": 1,
	})
	writeWSJSON(t, conn2, quickCollect)
	ack = readWSJSON(t, conn2)
	if ack["type"] != "collect.quick.ack" {
		t.Fatalf("expected collect.quick.ack, got %v", ack)
	}
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" {
		t.Fatalf("quick collect ack = %v", ack)
	}
	waitCompat(t, func() bool {
		var count int
		return a.DB().QueryRow(`SELECT COUNT(*) FROM product_listings WHERE platform_id = 'etsy' AND external_id = '123456'`).Scan(&count) == nil && count == 1
	}, "quick listing was not persisted")
	writeWSJSON(t, conn2, quickCollect)
	ack = readWSJSON(t, conn2)
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" {
		t.Fatalf("duplicate quick collect ack = %v", ack)
	}
	waitCompat(t, func() bool {
		var listings, batches int
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM product_listings WHERE platform_id='etsy' AND external_id='123456'`).Scan(&listings); err != nil {
			return false
		}
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM collection_result_batches WHERE task_id = ?`, quickID).Scan(&batches); err != nil {
			return false
		}
		return listings == 1 && batches == 1
	}, "duplicate quick collect was not idempotent")

	// --- Session batches including done marker ---
	sessionID := "session:22222222-2222-4222-8222-222222222222"
	sessionRecord := map[string]any{
		"platform":   "etsy",
		"externalId": "654321",
		"title":      "Session mug",
		"url":        "https://www.etsy.com/listing/654321",
	}
	sessionEnv := compatEnvelope("collect.session", sessionID, map[string]any{
		"sessionId":    sessionID,
		"platform":     "etsy",
		"query":        "mug",
		"pageUrl":      "https://www.etsy.com/search?q=mug",
		"batchIndex":   0,
		"records":      []any{sessionRecord},
		"extractedAt":  compatNow(),
		"warnings":     []any{},
		"completeness": 1,
		"done":         false,
	})
	writeWSJSON(t, conn2, sessionEnv)
	ack = readWSJSON(t, conn2)
	if ack["type"] != "collect.session.ack" {
		t.Fatalf("expected collect.session.ack, got %v", ack)
	}
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" || payload["batchIndex"] != float64(0) {
		t.Fatalf("session ack = %v", ack)
	}
	writeWSJSON(t, conn2, sessionEnv)
	ack = readWSJSON(t, conn2)
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" {
		t.Fatalf("duplicate session ack = %v", ack)
	}
	waitCompat(t, func() bool {
		var listings, batches int
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM product_listings WHERE platform_id='etsy' AND external_id='654321'`).Scan(&listings); err != nil {
			return false
		}
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM collection_result_batches WHERE task_id = ?`, sessionID).Scan(&batches); err != nil {
			return false
		}
		return listings == 1 && batches == 1
	}, "session batch was not persisted idempotently")
	doneEnv := compatEnvelope("collect.session", sessionID, map[string]any{
		"sessionId":    sessionID,
		"platform":     "etsy",
		"pageUrl":      "https://www.etsy.com/search?q=mug",
		"batchIndex":   1,
		"records":      []any{},
		"extractedAt":  compatNow(),
		"warnings":     []any{},
		"completeness": 1,
		"done":         true,
	})
	writeWSJSON(t, conn2, doneEnv)
	ack = readWSJSON(t, conn2)
	if ack["type"] != "collect.session.ack" {
		t.Fatalf("expected done collect.session.ack, got %v", ack)
	}
	waitCompat(t, func() bool {
		var status string
		return a.DB().QueryRow(`SELECT status FROM tasks WHERE id = ?`, sessionID).Scan(&status) == nil && status == "completed"
	}, "session done marker did not complete the compat task")

	// --- Social capture batch + status ---
	socialTaskID := "social-task-1"
	capturedAt := compatNow()
	provenance := map[string]any{
		"accessMethod": "user-assisted",
		"provider":     "chrome-extension",
		"sourceUrl":    "https://www.reddit.com/r/test",
		"capturedAt":   capturedAt,
	}
	socialBatch := compatEnvelope("social.capture.batch", socialTaskID, map[string]any{
		"batchId":    "batch-1",
		"taskId":     socialTaskID,
		"platform":   "reddit",
		"mode":       "task",
		"batchIndex": 0,
		"records": []any{map[string]any{
			"schemaVersion": 1,
			"captureId":     "cap-1",
			"platform":      "reddit",
			"externalId":    "post-1",
			"kind":          "post",
			"url":           "https://www.reddit.com/r/test/comments/post-1",
			"title":         "Mug thread",
			"text":          "Ceramic mug discussion",
			"author": map[string]any{
				"externalId": "author-1",
				"handle":     "mugfan",
			},
			"metrics": map[string]any{
				"viewCount": 100,
				"likeCount": 10,
			},
			"provenance": provenance,
		}},
		"comments": []any{map[string]any{
			"schemaVersion":  1,
			"captureId":      "cap-2",
			"platform":       "reddit",
			"postExternalId": "post-1",
			"externalId":     "comment-1",
			"text":           "Nice mug",
			"provenance":     provenance,
		}},
		"done":       false,
		"warnings":   []any{},
		"capturedAt": capturedAt,
	})
	writeWSJSON(t, conn2, socialBatch)
	ack = readWSJSON(t, conn2)
	if ack["type"] != "social.capture.ack" {
		t.Fatalf("expected social.capture.ack, got %v", ack)
	}
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" || payload["batchId"] != "batch-1" {
		t.Fatalf("social batch ack = %v", ack)
	}
	waitCompat(t, func() bool {
		var posts, comments, runs int
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM social_posts WHERE platform_id='reddit' AND external_id='post-1'`).Scan(&posts); err != nil {
			return false
		}
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM social_comments WHERE platform_id='reddit' AND external_id='comment-1'`).Scan(&comments); err != nil {
			return false
		}
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM social_ingest_runs WHERE id = ?`, socialTaskID).Scan(&runs); err != nil {
			return false
		}
		return posts == 1 && comments == 1 && runs == 1
	}, "social batch was not persisted")
	writeWSJSON(t, conn2, socialBatch)
	ack = readWSJSON(t, conn2)
	if payload, _ = ack["payload"].(map[string]any); payload["status"] != "accepted" {
		t.Fatalf("duplicate social batch ack = %v", ack)
	}
	waitCompat(t, func() bool {
		var posts, comments int
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM social_posts WHERE platform_id='reddit' AND external_id='post-1'`).Scan(&posts); err != nil {
			return false
		}
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM social_comments WHERE platform_id='reddit' AND external_id='comment-1'`).Scan(&comments); err != nil {
			return false
		}
		return posts == 1 && comments == 1
	}, "duplicate social batch was not idempotent")
	writeWSJSON(t, conn2, compatEnvelope("social.capture.status", socialTaskID, map[string]any{
		"taskId": socialTaskID,
		"status": "completed",
	}))
	waitCompat(t, func() bool {
		var status string
		return a.DB().QueryRow(`SELECT status FROM social_ingest_runs WHERE id = ?`, socialTaskID).Scan(&status) == nil && status == "completed"
	}, "social status was not persisted")

	// --- Command ACKs (v1 + v2) persisted idempotently by taskengine ---
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	cmdTaskID := "compat-command-task"
	attemptID := "compat-command-attempt"
	executionID := "compat-command-exec"
	cmdID := "cmd-v1-ack"
	cmdIDV2 := "cmd-v2-ack"
	statements := []struct {
		query string
		args  []any
	}{
		{`INSERT INTO tasks (id, type, name, status, priority, input_json, config_json, payload_json, progress, created_at, updated_at)
		  VALUES (?, 'collection', 'command task', 'running', 0, '{}', '{}', '{}', 0, ?, ?)`, []any{cmdTaskID, nowISO, nowISO}},
		{`INSERT INTO task_attempts (id, task_id, attempt_number, status, created_at)
		  VALUES (?, ?, 1, 'running', ?)`, []any{attemptID, cmdTaskID, nowISO}},
		{`INSERT INTO task_executions (id, task_id, attempt_id, execution_type, platform, status, created_at, updated_at)
		  VALUES (?, ?, ?, 'collection', 'etsy', 'running', ?, ?)`, []any{executionID, cmdTaskID, attemptID, nowISO, nowISO}},
		{`INSERT INTO task_execution_commands (id, task_id, attempt_id, execution_id, command_type, payload_json, state, created_at)
		  VALUES (?, ?, ?, ?, 'pause', '{}', 'sent', ?)`, []any{cmdID, cmdTaskID, attemptID, executionID, nowISO}},
		{`INSERT INTO task_execution_commands (id, task_id, attempt_id, execution_id, command_type, payload_json, state, created_at)
		  VALUES (?, ?, ?, ?, 'pause', '{}', 'sent', ?)`, []any{cmdIDV2, cmdTaskID, attemptID, executionID, nowISO}},
	}
	for _, statement := range statements {
		if _, err := a.DB().ExecContext(context.Background(), statement.query, statement.args...); err != nil {
			t.Fatalf("seed command row: %v", err)
		}
	}
	v1Ack := compatEnvelope("task.pause.ack", cmdTaskID, map[string]any{
		"commandId":   cmdID,
		"commandType": "pause",
		"status":      "accepted",
		"ackedAt":     compatNow(),
	})
	writeWSJSON(t, conn2, v1Ack)
	waitCompat(t, func() bool {
		var state string
		return a.DB().QueryRow(`SELECT state FROM task_execution_commands WHERE id = ?`, cmdID).Scan(&state) == nil && state == "acked"
	}, "v1 command ack did not mark command acked")
	writeWSJSON(t, conn2, v1Ack)
	waitCompat(t, func() bool {
		var events int
		if err := a.DB().QueryRow(`SELECT COUNT(*) FROM task_execution_events WHERE task_id = ? AND event_type = 'task.command.acked'`, cmdTaskID).Scan(&events); err != nil {
			return false
		}
		return events == 1
	}, "duplicate v1 command ack was not idempotent")
	writeWSJSON(t, conn2, map[string]any{
		"protocolVersion": 2,
		"messageId":       "v2-msg-1",
		"messageType":     "task.pause.ack",
		"taskId":          cmdTaskID,
		"attemptId":       attemptID,
		"executionId":     executionID,
		"timestamp":       compatNow(),
		"payload": map[string]any{
			"commandId":   cmdIDV2,
			"commandType": "pause",
			"status":      "accepted",
			"ackedAt":     compatNow(),
		},
	})
	waitCompat(t, func() bool {
		var state string
		return a.DB().QueryRow(`SELECT state FROM task_execution_commands WHERE id = ?`, cmdIDV2).Scan(&state) == nil && state == "acked"
	}, "v2 command ack did not mark command acked over the real websocket")
}

func TestRuntimeSocialServiceTransportSendsCaptureEnvelopes(t *testing.T) {
	port := reservePort(t)
	dir := t.TempDir()
	p := paths.Resolve("linux", map[string]string{"XDG_DATA_HOME": dir}, "/home/test")
	a, err := New(Config{Version: "test", Paths: p, EnableRuntime: true, ChannelPort: port})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Shutdown(context.Background()) }()

	conn := dialExtension(t, port)
	writeWSJSON(t, conn, map[string]any{
		"type":             "channel.hello",
		"protocolVersion":  1,
		"extensionVersion": "0.1.0",
	})
	pairing := readWSJSON(t, conn)
	requestID, _ := pairing["requestId"].(string)
	if ok, err := a.Channel().Pairing().RespondPairing(requestID, true); err != nil || !ok {
		t.Fatalf("approve pairing ok=%v err=%v", ok, err)
	}
	_ = readWSJSON(t, conn) // channel.paired

	svc := services.NewSocialServiceWithOptions(services.SocialServiceOptions{
		DB:        a.DB(),
		Transport: services.NewChannelSocialTransport(a.Channel()),
	})
	started, err := svc.StartCapture(services.SocialStartCaptureInput{
		Platform: "reddit",
		Target:   services.SocialCaptureTarget{Kind: "search", Query: "ceramic mug"},
		Depth:    "posts",
		Subject:  services.SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
		MaxItems: 10,
		MaxPages: 2,
	})
	if err != nil {
		t.Fatalf("StartCapture: %v", err)
	}
	taskFrame := readWSJSON(t, conn)
	if taskFrame["type"] != "social.capture.task" {
		t.Fatalf("expected social.capture.task, got %v", taskFrame)
	}
	taskPayload, _ := taskFrame["payload"].(map[string]any)
	if taskPayload["taskId"] != started.ID || taskPayload["platform"] != "reddit" {
		t.Fatalf("unexpected social.capture.task payload: %v", taskPayload)
	}
	cancelled, err := svc.CancelCapture(services.SocialCancelCaptureInput{RunID: started.ID})
	if err != nil {
		t.Fatalf("CancelCapture: %v", err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("cancelled status = %s", cancelled.Status)
	}
	cancelFrame := readWSJSON(t, conn)
	if cancelFrame["type"] != "social.capture.cancel" {
		t.Fatalf("expected social.capture.cancel, got %v", cancelFrame)
	}
	cancelPayload, _ := cancelFrame["payload"].(map[string]any)
	if cancelPayload["taskId"] != started.ID {
		t.Fatalf("unexpected social.capture.cancel payload: %v", cancelPayload)
	}

	session, err := svc.StartSession(services.SocialStartSessionInput{
		Platform: "reddit",
		Query:    "ceramic mug",
		Subject:  services.SocialCaptureSubject{Type: "keyword", ID: "kw-1"},
	})
	if err != nil {
		t.Fatalf("StartSession: %v", err)
	}
	if strings.TrimSpace(session.RequestID) == "" {
		t.Fatal("StartSession did not return a request id")
	}
	sessionFrame := readWSJSON(t, conn)
	if sessionFrame["type"] != "social.capture.session.request" {
		t.Fatalf("expected social.capture.session.request, got %v", sessionFrame)
	}
	sessionPayload, _ := sessionFrame["payload"].(map[string]any)
	if sessionPayload["requestId"] != session.RequestID || sessionPayload["platform"] != "reddit" {
		t.Fatalf("unexpected session request payload: %v", sessionPayload)
	}
	if _, ok := sessionPayload["subject"].(map[string]any); !ok {
		t.Fatalf("session request missing subject: %v", sessionPayload)
	}
}
