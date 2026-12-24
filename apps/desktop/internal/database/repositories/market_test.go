package repositories

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestMarketRepositoryQueries(t *testing.T) {
	db := openTestDB(t)
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsurePlatform(t, db, "etsy")
	gdsoEnsureMarket(t, db, "US")
	gdsoEnsureMarket(t, db, "SG")
	gdsoExec(t, db, `INSERT INTO sellers (id, platform_id, external_id, created_at, updated_at) VALUES ('s1', 'etsy', 'es1', '`+now+`', '`+now+`')`)
	for _, stmt := range []string{
		`INSERT INTO markets (id, country_code, name, currency, language, created_at) VALUES ('jp', 'JP', 'Japan', 'jpy', 'ja', '` + now + `')`,
		`INSERT INTO product_listings (id, platform_id, external_id, url, title, price, currency, seller_id, market_id, first_seen_at, last_seen_at) VALUES ('l1', 'etsy', 'e1', 'https://e/1', 'L1', 12.5, 'USD', 's1', 'US', '` + now + `', '` + now + `')`,
		`INSERT INTO keywords (id, term, normalized_term, market_id, created_at) VALUES ('k1', 'mug', 'mug', 'US', '` + now + `')`,
		`INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t1', 'k1', '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z', 10, 'manual', '` + now + `')`,
		`INSERT INTO trend_observations (id, keyword_id, period_start, period_end, value, source_id, created_at) VALUES ('t2', 'k1', '2026-11-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 20, 'manual', '` + now + `')`,
		`INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r1', 'l1', 'er1', 4, 'first', 'US', '2026-12-01T00:00:00.000Z', '` + now + `')`,
		`INSERT INTO reviews (id, listing_id, external_id, rating, content, country, created_at, collected_at) VALUES ('r2', 'l1', 'er2', 5, 'second', 'GB', '2026-12-02T00:00:00.000Z', '` + now + `')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("seed %s: %v", stmt, err)
		}
	}
	repo := NewMarket(db)
	ctx := context.Background()
	found, err := repo.FindMarket(ctx, "Jp")
	if err != nil {
		t.Fatal(err)
	}
	if found.ID != "jp" || found.CountryCode != "JP" || found.Currency != "jpy" || found.Language == nil || *found.Language != "ja" {
		t.Fatalf("market = %+v", found)
	}
	if _, err := repo.FindMarket(ctx, "ZZ"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing market error = %v", err)
	}
	listings, err := repo.ListListings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(listings) != 1 || listings[0].ID != "l1" || listings[0].Price == nil || *listings[0].Price != 12.5 ||
		listings[0].MarketID == nil || *listings[0].MarketID != "US" || listings[0].SellerID == nil || *listings[0].SellerID != "s1" {
		t.Fatalf("listings = %+v", listings)
	}
	us := "US"
	count, err := repo.CountKeywords(ctx, &us)
	if err != nil || count != 1 {
		t.Fatalf("count keywords = %d err=%v", count, err)
	}
	total, err := repo.CountKeywords(ctx, nil)
	if err != nil || total != 1 {
		t.Fatalf("total keywords = %d err=%v", total, err)
	}
	keywords, err := repo.ListKeywords(ctx, &us)
	if err != nil || len(keywords) != 1 || keywords[0].ID != "k1" {
		t.Fatalf("keywords = %+v err=%v", keywords, err)
	}
	limit := 1
	trends, err := repo.ListTrends(ctx, []string{"k1"}, &limit)
	if err != nil || len(trends) != 1 || trends[0].ID != "t2" {
		t.Fatalf("trends = %+v err=%v", trends, err)
	}
	allTrends, err := repo.ListTrends(ctx, []string{"k1"}, nil)
	if err != nil || len(allTrends) != 2 || allTrends[0].ID != "t2" || allTrends[1].ID != "t1" {
		t.Fatalf("all trends = %+v err=%v", allTrends, err)
	}
	emptyTrends, err := repo.ListTrends(ctx, nil, nil)
	if err != nil || len(emptyTrends) != 0 {
		t.Fatalf("empty trends = %+v err=%v", emptyTrends, err)
	}
	reviewCount, err := repo.ReviewCount(ctx)
	if err != nil || reviewCount != 2 {
		t.Fatalf("review count = %d err=%v", reviewCount, err)
	}
	reviews, err := repo.ListReviews(ctx, 1)
	if err != nil || len(reviews) != 1 || reviews[0].ID != "r2" || reviews[0].Country == nil || *reviews[0].Country != "GB" {
		t.Fatalf("reviews = %+v err=%v", reviews, err)
	}
}
