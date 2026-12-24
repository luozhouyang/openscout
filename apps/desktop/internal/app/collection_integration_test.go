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
	"github.com/shopspring/decimal"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/profit"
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
	if taskFrame["messageType"] != "execution.dispatch" || taskFrame["protocolVersion"] != float64(2) {
		t.Fatalf("expected v2 execution.dispatch, got %v", taskFrame)
	}
	extTaskID, _ := taskFrame["taskId"].(string)
	attemptID, _ := taskFrame["attemptId"].(string)
	executionID, _ := taskFrame["executionId"].(string)
	if extTaskID != created.ID+"::etsy" || attemptID == "" || executionID == "" {
		t.Fatalf("unexpected execution.dispatch envelope: %v", taskFrame)
	}
	payload, ok := taskFrame["payload"].(map[string]any)
	if !ok {
		t.Fatalf("execution.dispatch payload missing: %v", taskFrame)
	}
	input, _ := payload["input"].(map[string]any)
	config, _ := payload["config"].(map[string]any)
	if payload["executionType"] != "extension" || payload["platform"] != "etsy" ||
		payload["collectorType"] != "search" || payload["action"] != "search" {
		t.Fatalf("unexpected execution.dispatch payload: %v", payload)
	}
	if input["action"] != "search" || input["query"] != "ceramic mug" ||
		input["url"] != "https://www.etsy.com/us-en/search?q=ceramic+mug" ||
		input["marketId"] != "US" || input["expectedCurrency"] != "USD" {
		t.Fatalf("unexpected execution.dispatch input: %v", input)
	}
	if config["mode"] != "start" || config["attemptId"] != attemptID {
		t.Fatalf("unexpected execution.dispatch config: %v", config)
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
	batchID := "batch-e2e-1"
	writeWSJSON(t, conn, map[string]any{
		"protocolVersion": 2,
		"messageId":       "msg-result-1",
		"messageType":     "result.batch",
		"taskId":          extTaskID,
		"attemptId":       attemptID,
		"executionId":     executionID,
		"timestamp":       time.Now().UTC().Format(time.RFC3339),
		"payload": map[string]any{
			"batchId":       batchID,
			"taskId":        extTaskID,
			"attemptId":     attemptID,
			"executionId":   executionID,
			"platform":      "etsy",
			"collectorType": "search",
			"action":        "search",
			"pageUrl":       "https://www.etsy.com/search?q=ceramic+mug",
			"records": []any{
				map[string]any{
					"externalId":  "987654321",
					"title":       "Glazed Ceramic Mug",
					"url":         "https://www.etsy.com/listing/987654321/glazed-ceramic-mug",
					"price":       map[string]any{"amount": 19.9, "currency": "USD"},
					"rating":      4.8,
					"reviewCount": 120,
					"category":    "Mugs",
					"seller":      map[string]any{"externalId": "seller-clay", "name": "Clay Studio"},
					"images":      []any{"https://i.etsystatic.com/mug.jpg"},
				},
				map[string]any{
					"externalId":  "987654322",
					"title":       "Ceramic Mug Blue",
					"url":         "https://www.etsy.com/listing/987654322/ceramic-mug-blue",
					"price":       map[string]any{"amount": 24.5, "currency": "USD"},
					"rating":      4.6,
					"reviewCount": 80,
					"category":    "Mugs",
					"seller":      map[string]any{"externalId": "seller-clay", "name": "Clay Studio"},
					"images":      []any{"https://i.etsystatic.com/mug-blue.jpg"},
				},
				map[string]any{
					"externalId":  "987654323",
					"title":       "Ceramic Mug Green",
					"url":         "https://www.etsy.com/listing/987654323/ceramic-mug-green",
					"price":       map[string]any{"amount": 21.0, "currency": "USD"},
					"rating":      4.7,
					"reviewCount": 64,
					"category":    "Mugs",
					"seller":      map[string]any{"externalId": "seller-clay", "name": "Clay Studio"},
					"images":      []any{"https://i.etsystatic.com/mug-green.jpg"},
				},
			},
			"extractedAt":   time.Now().UTC().Format(time.RFC3339),
			"warnings":      []any{},
			"pageIndex":     0,
			"chunkIndex":    0,
			"totalChunks":   1,
			"isFinal":       true,
			"schemaVersion": 1,
			"createdAt":     time.Now().UTC().Format(time.RFC3339),
		},
	})
	ack := readWSJSON(t, conn)
	if ack["messageType"] != "result.batch.ack" || ack["protocolVersion"] != float64(2) {
		t.Fatalf("expected v2 result.batch.ack, got %v", ack)
	}
	ackPayload, _ := ack["payload"].(map[string]any)
	if ackPayload["batchId"] != batchID || ackPayload["idempotencyKey"] != executionID+":0:0" ||
		ackPayload["status"] != "accepted" || ackPayload["receivedAt"] == nil {
		t.Fatalf("unexpected result.batch.ack payload: %v", ackPayload)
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
	var processedBatches, rawRecords int
	if err := a.DB().QueryRow("SELECT COUNT(*) FROM collection_result_batches WHERE status = 'processed'").Scan(&processedBatches); err != nil {
		t.Fatal(err)
	}
	if err := a.DB().QueryRow("SELECT COUNT(*) FROM collection_raw_records").Scan(&rawRecords); err != nil {
		t.Fatal(err)
	}
	if processedBatches != 1 || rawRecords != 3 {
		t.Fatalf("batches=%d rawRecords=%d, want 1/3", processedBatches, rawRecords)
	}
	var title string
	if err := a.DB().QueryRow("SELECT title FROM product_listings WHERE platform_id='etsy' AND external_id='987654321'").Scan(&title); err != nil {
		t.Fatalf("query persisted listing: %v", err)
	}
	if title != "Glazed Ceramic Mug" {
		t.Fatalf("unexpected listing title: %q", title)
	}

	// Etsy vertical slice: collection -> Product Library -> Product Workspace
	// -> analysis -> comparison -> profit. Reports were intentionally removed.
	products := services.NewProductsService(a.DB())
	backfill, err := products.BackfillKeywords(services.BackfillKeywordsInput{})
	if err != nil {
		t.Fatalf("BackfillKeywords: %v", err)
	}
	if backfill.TasksScanned != 1 || backfill.TasksWithChunks != 1 || backfill.ListingsScanned != 3 ||
		backfill.KeywordsCreated != 1 || backfill.LinksCreated != 3 || backfill.LinksConfirmed != 3 {
		t.Fatalf("unexpected backfill result: %+v", backfill)
	}

	productRows, err := a.DB().Query(`SELECT id FROM products ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	var productIDs []string
	for productRows.Next() {
		var id string
		if err := productRows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		productIDs = append(productIDs, id)
	}
	if err := productRows.Err(); err != nil {
		t.Fatal(err)
	}
	if err := productRows.Close(); err != nil {
		t.Fatal(err)
	}
	if len(productIDs) != 3 {
		t.Fatalf("products created = %d, want 3", len(productIDs))
	}

	workspace, err := products.GetProduct(services.ProductIDInput{ID: productIDs[0]})
	if err != nil {
		t.Fatalf("GetProduct: %v", err)
	}
	if len(workspace.Listings) != 1 || len(workspace.Keywords) == 0 || len(workspace.EvidenceIDs) == 0 {
		t.Fatalf("incomplete product workspace: listings=%d keywords=%d evidence=%d",
			len(workspace.Listings), len(workspace.Keywords), len(workspace.EvidenceIDs))
	}
	evidence, err := products.GetProductEvidence(services.GetProductEvidenceInput{
		ProductID: productIDs[0],
		Limit:     20,
	})
	if err != nil {
		t.Fatalf("GetProductEvidence: %v", err)
	}
	if len(evidence) == 0 {
		t.Fatal("expected persisted Etsy evidence in the product workspace")
	}

	now := time.Now().UTC()
	demand, err := products.GetDemandAnalysis(services.GetDemandAnalysisInput{
		ProductID: productIDs[0],
		MarketID:  "US",
		Period: services.ProductPeriod{
			Start: now.Add(-time.Hour).Format(time.RFC3339),
			End:   now.Add(time.Hour).Format(time.RFC3339),
		},
	})
	if err != nil {
		t.Fatalf("GetDemandAnalysis: %v", err)
	}
	if demand.MarketID != "US" || demand.Status == "" {
		t.Fatalf("unexpected demand analysis: %+v", demand)
	}

	profitSvc := services.NewProfitService(a.DB())
	scenario, err := profitSvc.SaveScenario(services.ProfitSaveScenarioInput{
		ProductID: productIDs[0],
		Name:      "Etsy base case",
		Input: profit.ProfitCalculationInput{
			SellingPrice: decimal.NewFromInt(30),
			Quantity:     1,
			Costs: profit.ProductCostProfile{
				PurchaseCost: decimal.NewFromInt(8),
				Currency:     "USD",
			},
			FeeRule: profit.PlatformFeeRule{
				PlatformID:    "etsy",
				MarketID:      "US",
				EffectiveFrom: "2026-01-01T00:00:00.000Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveScenario: %v", err)
	}
	if scenario.Result.NetMargin.IsZero() {
		t.Fatalf("unexpected profit result: %+v", scenario.Result)
	}

	comparison, err := services.NewComparisonService(a.DB()).Compare(services.ComparisonInput{
		ProductIDs: productIDs,
	})
	if err != nil {
		t.Fatalf("Compare: %v", err)
	}
	if len(comparison.Items) != 3 || comparison.Summary.ProductCount != 3 {
		t.Fatalf("comparison = %+v, want 3 products", comparison.Summary)
	}
	var comparedProfit bool
	for _, item := range comparison.Items {
		if item.Product.ID != productIDs[0] {
			continue
		}
		if item.Profit == nil || item.Profit.NetMargin.IsZero() {
			t.Fatalf("comparison missing profit for %s: %+v", productIDs[0], item)
		}
		comparedProfit = true
	}
	if !comparedProfit {
		t.Fatalf("product %s absent from comparison", productIDs[0])
	}
}
