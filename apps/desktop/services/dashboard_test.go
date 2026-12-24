package services

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openDashboardServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "dashboard.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustExecDashboardTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func TestDashboardServiceGetSummaryCountsAndOrdering(t *testing.T) {
	db := openDashboardServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	for _, id := range []string{"plat-1", "plat-2"} {
		mustExecDashboardTest(t, db, `INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES (?, ?, ?, 1, ?)`, id, id, id, now)
	}
	for _, id := range []string{"l1", "l2", "l3"} {
		mustExecDashboardTest(t, db, `INSERT INTO product_listings (id, platform_id, external_id, url, title, first_seen_at, last_seen_at) VALUES (?, 'plat-1', ?, ?, ?, ?, ?)`, id, id, "https://example/"+id, id, now, now)
	}
	mustExecDashboardTest(t, db, `INSERT INTO sellers (id, platform_id, external_id, created_at, updated_at) VALUES ('s1', 'plat-1', 'ext-s1', ?, ?)`, now, now)
	for i := 1; i <= 2; i++ {
		mustExecDashboardTest(t, db, `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at) VALUES (?, 'l1', ?, 4.5, 'nice', ?, ?)`, "rev-"+string(rune('0'+i)), "ext-r"+string(rune('0'+i)), now, now)
	}
	opps := []struct {
		id        string
		score     any
		createdAt string
	}{
		{"low", 20.0, "2026-12-03T00:00:00.000Z"},
		{"high", 80.0, "2026-12-01T00:00:00.000Z"},
		{"none", nil, "2026-12-04T00:00:00.000Z"},
		{"mid", 50.0, "2026-12-02T00:00:00.000Z"},
		{"mid2", 50.0, "2026-12-05T00:00:00.000Z"},
		{"older", 10.0, "2026-11-01T00:00:00.000Z"},
	}
	for _, opp := range opps {
		mustExecDashboardTest(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, score, created_at) VALUES (?, ?, '["US"]', '["etsy"]', 'candidate', ?, ?)`, opp.id, opp.id, opp.score, opp.createdAt)
	}
	for i := 0; i < 7; i++ {
		id := "t" + string(rune('0'+i))
		created := "2026-12-0" + string(rune('1'+i)) + "T00:00:00.000Z"
		mustExecDashboardTest(t, db, `INSERT INTO tasks (id, type, legacy_kind, name, status, input_json, payload_json, progress, created_at, updated_at) VALUES (?, 'collection.product_detail', 'research.collection', ?, 'completed', ?, '{}', 1, ?, ?)`, id, id, `{"goal":"`+id+`","platforms":["etsy"]}`, created, created)
	}
	productCreated := "2026-12-01T00:00:00.000Z"
	mustExecDashboardTest(t, db, `INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES ('p1', 'Mug', 'physical', '{}', 'provisional', 'watch', ?, ?)`, productCreated, productCreated)

	svc := NewDashboardService(db)
	summary, err := svc.GetSummary()
	if err != nil {
		t.Fatal(err)
	}
	if !summary.Available {
		t.Fatal("expected available summary")
	}
	if summary.Counts.Platforms != 2 || summary.Counts.Listings != 3 || summary.Counts.Sellers != 1 ||
		summary.Counts.Reviews != 2 || summary.Counts.Opportunities != 6 || summary.Counts.ResearchTasks != 7 ||
		summary.Counts.Products != 1 || summary.Counts.ProvisionalProducts != 1 || summary.Counts.WatchProducts != 1 {
		t.Fatalf("unexpected counts: %+v", summary.Counts)
	}
	gotTop := make([]string, 0, len(summary.TopOpportunities))
	for _, item := range summary.TopOpportunities {
		gotTop = append(gotTop, item.ID)
	}
	wantTop := []string{"high", "mid2", "mid", "low", "older"}
	if strings.Join(gotTop, ",") != strings.Join(wantTop, ",") {
		t.Fatalf("top opportunities = %v, want %v", gotTop, wantTop)
	}
	gotNew := make([]string, 0, len(summary.NewOpportunities))
	for _, item := range summary.NewOpportunities {
		gotNew = append(gotNew, item.ID)
	}
	wantNew := []string{"mid2", "none", "low", "mid", "high"}
	if strings.Join(gotNew, ",") != strings.Join(wantNew, ",") {
		t.Fatalf("new opportunities = %v, want %v", gotNew, wantNew)
	}
	if len(summary.RecentTasks) != 5 || summary.RecentTasks[0].ID != "t6" || summary.RecentTasks[4].ID != "t2" {
		t.Fatalf("recent tasks = %+v", summary.RecentTasks)
	}
	if summary.RecentTasks[0].Input["goal"] != "t6" || len(summary.RecentTasks[0].Platforms) != 1 {
		t.Fatalf("task input not decoded: %+v", summary.RecentTasks[0])
	}
	if summary.CollectionStatus == nil {
		t.Fatal("expected collection status")
	}
	if summary.CollectionStatus.Connected != nil {
		t.Fatalf("expected unknown connection without probe, got %v", *summary.CollectionStatus.Connected)
	}
	if summary.CollectionStatus.PendingTasks != 0 || summary.CollectionStatus.ActiveTasks != 0 {
		t.Fatalf("unexpected collection counts: %+v", summary.CollectionStatus)
	}
	if len(summary.Warnings) != 2 || !strings.Contains(summary.Warnings[0], "locally persisted data") || !strings.Contains(summary.Warnings[1], "Growing niches") {
		t.Fatalf("warnings = %v", summary.Warnings)
	}

	raw, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"available", "counts", "recentTasks", "topOpportunities", "newOpportunities", "collectionStatus", "warnings"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("missing JSON key %q in %s", key, raw)
		}
	}
	if _, exists := decoded["Available"]; exists {
		t.Fatalf("unexpected PascalCase key in %s", raw)
	}
	tasks, ok := decoded["recentTasks"].([]any)
	if !ok || len(tasks) != 5 {
		t.Fatalf("recentTasks JSON = %s", raw)
	}
	firstTask, ok := tasks[0].(map[string]any)
	if !ok {
		t.Fatalf("task JSON not object: %s", raw)
	}
	for _, key := range []string{"id", "name", "status", "input", "platforms", "progress", "createdAt"} {
		if _, ok := firstTask[key]; !ok {
			t.Fatalf("task missing key %q: %v", key, firstTask)
		}
	}
	var counts map[string]any
	counts, _ = decoded["counts"].(map[string]any)
	for _, key := range []string{"platforms", "listings", "sellers", "reviews", "opportunities", "researchTasks", "products", "provisionalProducts", "pendingMerges", "watchProducts", "pursueProducts"} {
		if _, ok := counts[key]; !ok {
			t.Fatalf("counts missing key %q: %v", key, counts)
		}
	}
}

func TestDashboardServiceCollectionStatusPendingActiveAndProbe(t *testing.T) {
	db := openDashboardServiceTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	statuses := []string{"pending", "queued", "retry_scheduled", "running", "waiting_for_browser", "paused", "completed", "failed"}
	for _, status := range statuses {
		id := "t-" + status
		mustExecDashboardTest(t, db, `INSERT INTO tasks (id, type, legacy_kind, name, status, input_json, payload_json, progress, created_at, updated_at) VALUES (?, 'collection.search_products', 'collection', ?, ?, '{}', '{}', 0, ?, ?)`,
			id, id, status, now, now)
	}
	mustExecDashboardTest(t, db, `INSERT INTO tasks (id, type, legacy_kind, name, status, input_json, payload_json, progress, created_at, updated_at) VALUES ('analysis-1', 'review.analysis', 'analysis', 'Analysis', 'pending', '{}', '{}', 0, ?, ?)`, now, now)

	svc := NewDashboardService(db)
	summary, err := svc.GetSummary()
	if err != nil {
		t.Fatal(err)
	}
	if summary.CollectionStatus == nil {
		t.Fatal("expected collection status")
	}
	if summary.CollectionStatus.PendingTasks != 3 || summary.CollectionStatus.ActiveTasks != 2 {
		t.Fatalf("collection counts = %+v", summary.CollectionStatus)
	}
	if summary.CollectionStatus.Connected != nil {
		t.Fatalf("expected unknown connection, got %v", *summary.CollectionStatus.Connected)
	}
	raw, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"connected"`) {
		t.Fatalf("unknown connection must be omitted: %s", raw)
	}

	connected := true
	svc = NewDashboardServiceWithOptions(db, DashboardServiceOptions{
		CollectionConnected: func() bool { return connected },
	})
	summary, err = svc.GetSummary()
	if err != nil {
		t.Fatal(err)
	}
	if summary.CollectionStatus == nil || summary.CollectionStatus.Connected == nil || !*summary.CollectionStatus.Connected {
		t.Fatalf("expected connected status: %+v", summary.CollectionStatus)
	}
	connected = false
	summary, err = svc.GetSummary()
	if err != nil {
		t.Fatal(err)
	}
	if summary.CollectionStatus == nil || summary.CollectionStatus.Connected == nil || *summary.CollectionStatus.Connected {
		t.Fatalf("expected disconnected status: %+v", summary.CollectionStatus)
	}
	if summary.CollectionStatus.PendingTasks != 3 || summary.CollectionStatus.ActiveTasks != 2 {
		t.Fatalf("collection counts changed = %+v", summary.CollectionStatus)
	}
}

func TestDashboardServiceEmptyDatabaseUsesEmptyArrays(t *testing.T) {
	db := openDashboardServiceTestDB(t)
	svc := NewDashboardService(db)
	summary, err := svc.GetSummary()
	if err != nil {
		t.Fatal(err)
	}
	if !summary.Available || summary.Counts.Opportunities != 0 {
		t.Fatalf("unexpected empty summary: %+v", summary)
	}
	raw, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"recentTasks":[]`) || !strings.Contains(string(raw), `"topOpportunities":[]`) {
		t.Fatalf("empty lists should serialize as arrays, got %s", raw)
	}
	if strings.Contains(string(raw), "null") {
		t.Fatalf("dashboard arrays must not be null: %s", raw)
	}
	for _, key := range []string{`"products":0`, `"provisionalProducts":0`, `"pendingMerges":0`, `"watchProducts":0`, `"pursueProducts":0`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("expected zero count %s in %s", key, raw)
		}
	}
	if summary.CollectionStatus == nil || summary.CollectionStatus.PendingTasks != 0 || summary.CollectionStatus.ActiveTasks != 0 {
		t.Fatalf("unexpected empty collection status: %+v", summary.CollectionStatus)
	}
}
