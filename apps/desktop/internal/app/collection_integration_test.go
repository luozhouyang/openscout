package app

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/services"
)

func reservePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func dialExtension(t *testing.T, port int) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	headers := http.Header{}
	headers.Set("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
	conn, _, err := websocket.Dial(ctx, "ws://127.0.0.1:"+strconv.Itoa(port)+"/ws", &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		t.Fatalf("dial extension socket: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })
	return conn
}

func writeWSJSON(t *testing.T, conn *websocket.Conn, v any) {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("write ws frame: %v", err)
	}
}

func readWSJSON(t *testing.T, conn *websocket.Conn) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read ws frame: %v", err)
	}
	var frame map[string]any
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode ws frame: %v", err)
	}
	return frame
}

func TestRuntimeCollectionTaskEndToEnd(t *testing.T) {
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

	research := services.NewResearchService(a.DB(), a.TaskEngine())
	created, err := research.CreateTask(services.ResearchTaskInput{
		Goal:      "ceramic mug",
		Platforms: []string{"etsy"},
		Mode:      "search",
		MarketID:  "US",
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := research.StartTask(services.ResearchIDInput{ID: created.ID}); err != nil {
		t.Fatalf("StartTask: %v", err)
	}

	taskFrame := readWSJSON(t, conn)
	if taskFrame["type"] != "collect.task" {
		t.Fatalf("expected collect.task, got %v", taskFrame)
	}
	payload, ok := taskFrame["payload"].(map[string]any)
	if !ok {
		t.Fatalf("collect.task payload missing: %v", taskFrame)
	}
	extTaskID, _ := payload["taskId"].(string)
	if extTaskID != created.ID+"::etsy" || payload["platform"] != "etsy" || payload["action"] != "search" {
		t.Fatalf("unexpected collect.task payload: %v", payload)
	}
	if payload["url"] != "https://www.etsy.com/us-en/search?q=ceramic+mug" {
		t.Fatalf("unexpected search url: %v", payload["url"])
	}
	if payload["marketId"] != "US" || payload["expectedCurrency"] != "USD" {
		t.Fatalf("unexpected market payload: %v", payload)
	}

	writeWSJSON(t, conn, map[string]any{
		"id":            "evt-accepted",
		"version":       "1",
		"type":          "task.accepted",
		"timestamp":     time.Now().UTC().Format(time.RFC3339),
		"source":        "extension",
		"target":        "desktop",
		"correlationId": extTaskID,
		"payload": map[string]any{
			"taskId":     extTaskID,
			"acceptedAt": time.Now().UTC().Format(time.RFC3339),
		},
	})
	writeWSJSON(t, conn, map[string]any{
		"id":            "res-1",
		"version":       "1",
		"type":          "collect.result",
		"timestamp":     time.Now().UTC().Format(time.RFC3339),
		"source":        "extension",
		"target":        "desktop",
		"correlationId": extTaskID,
		"payload": map[string]any{
			"taskId":   extTaskID,
			"platform": "etsy",
			"action":   "search",
			"pageUrl":  "https://www.etsy.com/search?q=ceramic+mug",
			"records": []any{
				map[string]any{
					"externalId": "987654321",
					"title":      "Glazed Ceramic Mug",
					"url":        "https://www.etsy.com/listing/987654321/glazed-ceramic-mug",
					"price":      map[string]any{"amount": 19.9, "currency": "USD"},
					"images":     []any{"https://i.etsystatic.com/mug.jpg"},
				},
			},
			"extractedAt": time.Now().UTC().Format(time.RFC3339),
			"warnings":    []any{},
			"pageIndex":   0,
			"chunkIndex":  0,
			"totalChunks": 1,
		},
	})
	ack := readWSJSON(t, conn)
	if ack["type"] != "collect.result.ack" {
		t.Fatalf("expected collect.result.ack, got %v", ack)
	}
	writeWSJSON(t, conn, map[string]any{
		"id":            "evt-completed",
		"version":       "1",
		"type":          "task.completed",
		"timestamp":     time.Now().UTC().Format(time.RFC3339),
		"source":        "extension",
		"target":        "desktop",
		"correlationId": extTaskID,
		"payload":       map[string]any{"taskId": extTaskID},
	})

	repo := repositories.NewResearch(a.DB())
	deadline := time.Now().Add(10 * time.Second)
	for {
		task, err := repo.GetResearchTask(context.Background(), created.ID)
		if err == nil && task.Status == "completed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("task did not complete: err=%v task=%+v", err, task)
		}
		time.Sleep(20 * time.Millisecond)
	}
	steps, err := repo.ListSteps(context.Background(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 3 {
		t.Fatalf("steps = %d, want 3", len(steps))
	}
	for _, step := range steps {
		if step.Status != "completed" {
			t.Fatalf("step %s status = %s, want completed", step.Name, step.Status)
		}
	}
	var title string
	if err := a.DB().QueryRow("SELECT title FROM platform_listings WHERE platform_id='etsy' AND external_id='987654321'").Scan(&title); err != nil {
		t.Fatalf("query persisted listing: %v", err)
	}
	if title != "Glazed Ceramic Mug" {
		t.Fatalf("unexpected listing title: %q", title)
	}
}
