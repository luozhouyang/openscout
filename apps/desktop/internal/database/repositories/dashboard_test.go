package repositories

import (
	"context"
	"database/sql"
	"testing"
)

func TestDashboardRepositoryCountsAndRecentTasks(t *testing.T) {
	db := openTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	for _, stmt := range []string{
		`INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES ('p1', 'etsy', 'Etsy', 1, '` + now + `')`,
		`INSERT INTO platform_listings (id, platform_id, external_id, url, title, first_seen_at, last_seen_at) VALUES ('l1', 'p1', 'e1', 'https://e/1', 'L1', '` + now + `', '` + now + `')`,
		`INSERT INTO sellers (id, platform, external_id, created_at, updated_at) VALUES ('s1', 'etsy', 'e1', '` + now + `', '` + now + `')`,
		`INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at) VALUES ('r1', 'l1', 'er1', 5, 'ok', '` + now + `', '` + now + `')`,
		`INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, created_at) VALUES ('o1', 'Opp', '[]', '[]', 'candidate', '` + now + `')`,
		`INSERT INTO products (id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at) VALUES ('pr1', 'Prod', 'physical', '{}', 'provisional', 'watch', '` + now + `', '` + now + `')`,
		`INSERT INTO product_matches (id, source_listing_id, target_listing_id, match_type, confidence, matching_method, created_at) VALUES ('m1', 'l1', 'l1', 'similar', 0.5, 'test', '` + now + `')`,
		`INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, created_at) VALUES ('t1', 'research.collection', 'Old', 'completed', '{"input":{"goal":"old","platforms":["etsy"]},"platforms":["etsy"]}', 1, '` + now + `')`,
		`INSERT INTO task_jobs (id, kind, name, status, payload_json, progress, created_at) VALUES ('t2', 'collection', 'New', 'queued', '{"input":{"goal":"new","platforms":["etsy"]},"platforms":["etsy"]}', 0.5, '2026-12-02T00:00:00.000Z')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("seed %s: %v", stmt, err)
		}
	}
	repo := NewDashboard(db)
	counts, err := repo.Counts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if counts.Platforms != 1 || counts.Listings != 1 || counts.Sellers != 1 || counts.Reviews != 1 ||
		counts.Opportunities != 1 || counts.ResearchTasks != 2 || counts.Products != 1 ||
		counts.ProvisionalProducts != 1 || counts.PendingMerges != 1 || counts.WatchProducts != 1 {
		t.Fatalf("counts = %+v", counts)
	}
	tasks, err := repo.RecentTasks(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 1 || tasks[0].ID != "t2" || tasks[0].Input["goal"] != "new" || tasks[0].Platforms[0] != "etsy" {
		t.Fatalf("tasks = %+v", tasks)
	}
	missing, err := repo.RecentTasks(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(missing) != 2 || missing[0].ID != "t2" || missing[1].ID != "t1" || missing[1].StartedAt != nil {
		t.Fatalf("tasks = %+v", missing)
	}
	var nilRepo *Dashboard
	if _, err := nilRepo.Counts(context.Background()); err == nil {
		t.Fatal("nil repository should fail")
	}
	_ = sql.ErrNoRows
}
