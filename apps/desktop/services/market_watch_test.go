package services

import (
	"strconv"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func TestMarketWatchServiceCreateCheckEventsAndSchedulerTick(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureListing(t, db, "l1", "p1", "etsy", "ext-l1", "Linen tote", "2026-12-01T00:00:00.000Z")
	gdsoEnsureListing(t, db, "l2", "p1", "etsy", "ext-l2", "Linen bag", "2026-12-01T00:00:00.000Z")
	gdsoExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'linen tote', 'linen tote', 'US', '2026-12-01T00:00:00.000Z')`)

	nextID := 0
	svc := NewMarketWatchServiceWithOptions(MarketWatchServiceOptions{
		DB:  db,
		Now: func() time.Time { return now },
		NewID: func(prefix string) string {
			nextID++
			return prefix + "-test-" + strconv.Itoa(nextID)
		},
	})

	target, err := svc.CreateWatchTarget(WatchCreateInput{TargetType: "listing", TargetID: "l1", Cadence: "daily"})
	if err != nil {
		t.Fatal(err)
	}
	if target.Label != "Linen tote" || target.Status != "active" || target.Cadence != "daily" ||
		target.NextCheckAt == nil || *target.NextCheckAt != "2026-12-11T12:00:00.000Z" ||
		target.LastCheckStatus == nil || *target.LastCheckStatus != "ok" {
		t.Fatalf("created watch target = %+v", target)
	}
	if _, err := svc.CreateWatchTarget(WatchCreateInput{TargetType: "listing", TargetID: "l1"}); err == nil {
		t.Fatal("expected duplicate target conflict")
	} else if appErr, ok := err.(*apperr.Error); !ok || appErr.Code != apperr.CodeConflict {
		t.Fatalf("duplicate error = %#v", err)
	}
	if _, err := svc.CreateWatchTarget(WatchCreateInput{TargetType: "listing", TargetID: "missing"}); err == nil {
		t.Fatal("expected missing target validation error")
	}

	initial, err := svc.CheckWatchTarget(WatchIdInput{ID: target.ID})
	if err != nil {
		t.Fatal(err)
	}
	if initial.Changed || len(initial.Events) != 0 {
		t.Fatalf("baseline check should have no events: %+v", initial)
	}

	gdsoExec(t, db, `
		INSERT INTO product_listing_observations (
			id, listing_id, observed_at, price, currency, review_count, rating,
			source_id, observation_key, created_at
		) VALUES ('o1', 'l1', '2026-12-10T12:00:00.000Z', 12.5, 'USD', 10, 4.6,
			'marketplace', 'o1-key', '2026-12-10T12:00:00.000Z')`)

	checked, err := svc.CheckWatchTarget(WatchIdInput{ID: target.ID})
	if err != nil {
		t.Fatal(err)
	}
	if !checked.Changed || len(checked.Events) < 2 {
		t.Fatalf("changed check = %+v", checked)
	}
	if checked.Target.LastCheckStatus == nil || *checked.Target.LastCheckStatus != "changed" ||
		checked.Target.EventCount != len(checked.Events) {
		t.Fatalf("changed target = %+v", checked.Target)
	}
	events, err := svc.ListWatchEvents(WatchEventsInput{TargetID: target.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != len(checked.Events) {
		t.Fatalf("events = %+v", events)
	}
	foundPrice := false
	for _, event := range events {
		if event.Field != nil && *event.Field == "latestPrice" {
			foundPrice = true
			if event.PreviousValue == nil || *event.PreviousValue != "unavailable" ||
				event.CurrentValue == nil || *event.CurrentValue != "12.5" {
				t.Fatalf("price event = %+v", event)
			}
		}
	}
	if !foundPrice {
		t.Fatalf("missing price event: %+v", events)
	}

	// Advance the clock and make the scheduled target due; Tick must check it
	// and create no new events without new persisted data.
	now = time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	if err := svc.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	updated, err := svc.ListWatchTargets(WatchListInput{})
	if err != nil {
		t.Fatal(err)
	}
	if len(updated.Items) != 1 || updated.Items[0].LastCheckedAt == nil ||
		*updated.Items[0].LastCheckedAt != "2026-12-11T12:00:00.000Z" {
		t.Fatalf("tick updated target = %+v", updated)
	}
	if updated.Items[0].NextCheckAt == nil || *updated.Items[0].NextCheckAt != "2026-12-12T12:00:00.000Z" {
		t.Fatalf("next check after tick = %+v", updated.Items[0])
	}

	paused, err := svc.UpdateWatchTarget(WatchUpdateInput{ID: target.ID, Status: "paused"})
	if err != nil {
		t.Fatal(err)
	}
	if paused.Status != "paused" || paused.NextCheckAt != nil {
		t.Fatalf("paused target = %+v", paused)
	}
	deleted, err := svc.DeleteWatchTarget(WatchIdInput{ID: target.ID})
	if err != nil || !deleted.Deleted {
		t.Fatalf("delete target = %+v, err=%v", deleted, err)
	}
	remaining, err := svc.ListWatchEvents(WatchEventsInput{TargetID: target.ID})
	if err != nil || len(remaining) != 0 {
		t.Fatalf("events after cascade delete = %+v, err=%v", remaining, err)
	}
}

func TestMarketWatchServiceSnapshotsAllTargetTypes(t *testing.T) {
	db := openKeywordsServiceTestDB(t)
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureListing(t, db, "l1", "p1", "etsy", "ext-l1", "Linen tote", "2026-12-01T00:00:00.000Z")
	gdsoEnsureListing(t, db, "l2", "p1", "etsy", "ext-l2", "Linen bag", "2026-12-01T00:00:00.000Z")
	gdsoEnsureNiche(t, db, "n1", "2026-12-01T00:00:00.000Z")
	gdsoEnsureSeller(t, db, "s1", "etsy")
	gdsoExec(t, db, `INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'linen tote', 'linen tote', 'US', '2026-12-01T00:00:00.000Z')`)
	gdsoExec(t, db, `INSERT INTO niche_listings (niche_id, listing_id, created_at) VALUES ('n1', 'l1', '2026-12-01T00:00:00.000Z')`)
	gdsoExec(t, db, `INSERT INTO product_listings (id, product_id, platform_id, market_id, seller_id, external_id, url, title, price, currency, first_seen_at, last_seen_at) VALUES ('l3', 'p1', 'etsy', 'US', 's1', 'ext-l3', 'https://e/l3', 'Seller listing', 20, 'USD', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)

	svc := NewMarketWatchService(db)
	for _, input := range []WatchCreateInput{
		{TargetType: "product", TargetID: "p1"},
		{TargetType: "listing", TargetID: "l1"},
		{TargetType: "keyword", TargetID: "k1"},
		{TargetType: "niche", TargetID: "n1"},
		{TargetType: "seller", TargetID: "s1"},
	} {
		target, err := svc.CreateWatchTarget(input)
		if err != nil {
			t.Fatalf("create %s watch: %v", input.TargetType, err)
		}
		if target.Label == "" || target.Cadence != "manual" || target.NextCheckAt != nil {
			t.Fatalf("%s watch target = %+v", input.TargetType, target)
		}
	}
	list, err := svc.ListWatchTargets(WatchListInput{Limit: 10})
	if err != nil || list.Total != 5 || len(list.Items) != 5 {
		t.Fatalf("list all targets = %+v, err=%v", list, err)
	}
	productList, err := svc.ListWatchTargets(WatchListInput{TargetType: "product"})
	if err != nil || productList.Total != 1 || productList.Items[0].Label == "" {
		t.Fatalf("list product target = %+v, err=%v", productList, err)
	}
	if _, err := svc.ListWatchTargets(WatchListInput{TargetType: "invalid"}); err == nil {
		t.Fatal("expected invalid target type error")
	}
}
