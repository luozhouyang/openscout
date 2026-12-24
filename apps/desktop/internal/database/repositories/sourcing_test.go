package repositories

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func strPtrRepoTest(v string) *string { return &v }
func intPtrRepoTest(v int) *int       { return &v }

func TestSourcingRepositorySuppliersAndQuotes(t *testing.T) {
	db := openTestDB(t)
	repo := NewSourcing(db)
	ctx := context.Background()

	if _, err := repo.GetSupplier(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("GetSupplier missing = %v, want sql.ErrNoRows", err)
	}

	s1, err := repo.UpsertSupplier(ctx, Supplier{
		ID:                   "s1",
		Name:                 "Acme Factory",
		Platform:             strPtrRepoTest("1688"),
		URL:                  strPtrRepoTest("https://acme.example.com"),
		Country:              strPtrRepoTest("CN"),
		Contact:              strPtrRepoTest("sales@acme.example.com"),
		MinimumOrderQuantity: intPtrRepoTest(100),
		LeadTimeDays:         intPtrRepoTest(7),
		VerificationStatus:   "verified",
		VerifiedAt:           strPtrRepoTest("2026-01-01T00:00:00.000Z"),
		MetadataJSON:         `{"note":"trusted"}`,
		CreatedAt:            "2026-01-01T00:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("upsert s1: %v", err)
	}
	if s1.Name != "Acme Factory" || s1.Platform == nil || *s1.Platform != "1688" {
		t.Fatalf("s1 = %+v", s1)
	}
	if s1.MinimumOrderQuantity == nil || *s1.MinimumOrderQuantity != 100 || s1.LeadTimeDays == nil || *s1.LeadTimeDays != 7 {
		t.Fatalf("s1 ints = %+v", s1)
	}
	if s1.MetadataJSON != `{"note":"trusted"}` || s1.VerificationStatus != "verified" {
		t.Fatalf("s1 json/status = %+v", s1)
	}

	// Conflict updates columns but keeps created_at.
	s1Updated, err := repo.UpsertSupplier(ctx, Supplier{
		ID:                 "s1",
		Name:               "Acme Factory Renamed",
		VerificationStatus: "stale",
		MetadataJSON:       "",
		CreatedAt:          "2026-02-01T00:00:00.000Z",
	})
	if err != nil {
		t.Fatalf("update s1: %v", err)
	}
	if s1Updated.Name != "Acme Factory Renamed" || s1Updated.Platform != nil || s1Updated.MetadataJSON != "{}" {
		t.Fatalf("s1Updated = %+v", s1Updated)
	}
	if s1Updated.CreatedAt != "2026-01-01T00:00:00.000Z" {
		t.Fatalf("created_at overwritten: %q", s1Updated.CreatedAt)
	}

	for _, supplier := range []Supplier{
		{ID: "s2", Name: "Beta Supplies", Platform: strPtrRepoTest(" Alibaba "), VerificationStatus: "unverified", MetadataJSON: "{}", CreatedAt: "2026-01-03T00:00:00.000Z"},
		{ID: "s3", Name: "Acme Trading", Platform: strPtrRepoTest("1688"), VerificationStatus: "unverified", MetadataJSON: "{}", CreatedAt: "2026-01-02T00:00:00.000Z"},
	} {
		if _, err := repo.UpsertSupplier(ctx, supplier); err != nil {
			t.Fatalf("seed %s: %v", supplier.ID, err)
		}
	}

	all, err := repo.ListSuppliers(ctx, SupplierFilter{Limit: 10})
	if err != nil {
		t.Fatalf("list suppliers: %v", err)
	}
	if len(all) != 3 || all[0].ID != "s2" || all[1].ID != "s3" || all[2].ID != "s1" {
		t.Fatalf("supplier order = %+v", all)
	}
	filtered, err := repo.ListSuppliers(ctx, SupplierFilter{Query: "acme", Platform: " 1688 ", Limit: 10})
	if err != nil {
		t.Fatalf("filtered suppliers: %v", err)
	}
	if len(filtered) != 1 || filtered[0].ID != "s3" {
		t.Fatalf("filtered = %+v", filtered)
	}
	page, err := repo.ListSuppliers(ctx, SupplierFilter{Limit: 2, Offset: 1})
	if err != nil {
		t.Fatalf("paged suppliers: %v", err)
	}
	if len(page) != 2 || page[0].ID != "s3" || page[1].ID != "s1" {
		t.Fatalf("page = %+v", page)
	}

	gdsoEnsureProduct(t, db, "p1", "provisional", "undecided")
	gdsoEnsureProduct(t, db, "p2", "provisional", "undecided")
	gdsoEnsureEvidence(t, db, "ev1")
	quotes := []SupplierQuote{
		{ID: "q1", SupplierID: "s1", ProductID: strPtrRepoTest("p1"), UnitPrice: 3.2, Currency: "USD", MinimumOrderQuantity: 100, LeadTimeDays: intPtrRepoTest(7), SourceURL: strPtrRepoTest("https://acme.example.com/q1"), EvidenceID: strPtrRepoTest("ev1"), CreatedAt: "2026-01-01T00:00:00.000Z"},
		{ID: "q2", SupplierID: "s1", ProductID: strPtrRepoTest("p2"), UnitPrice: 2.5, Currency: "USD", MinimumOrderQuantity: 200, CreatedAt: "2026-01-02T00:00:00.000Z"},
		{ID: "q3", SupplierID: "s2", UnitPrice: 4, Currency: "EUR", MinimumOrderQuantity: 50, CreatedAt: "2026-01-03T00:00:00.000Z"},
	}
	for _, quote := range quotes {
		got, err := repo.UpsertQuote(ctx, quote)
		if err != nil {
			t.Fatalf("upsert %s: %v", quote.ID, err)
		}
		if got.ID != quote.ID || got.SupplierID != quote.SupplierID {
			t.Fatalf("quote = %+v", got)
		}
	}
	allQuotes, err := repo.ListQuotes(ctx, QuoteFilter{})
	if err != nil {
		t.Fatalf("list all quotes: %v", err)
	}
	if len(allQuotes) != 3 || allQuotes[0].ID != "q3" || allQuotes[1].ID != "q2" || allQuotes[2].ID != "q1" {
		t.Fatalf("quote order = %+v", allQuotes)
	}
	bySupplier, err := repo.ListQuotes(ctx, QuoteFilter{SupplierID: strPtrRepoTest("s1")})
	if err != nil || len(bySupplier) != 2 {
		t.Fatalf("by supplier = %+v err=%v", bySupplier, err)
	}
	byProduct, err := repo.ListQuotes(ctx, QuoteFilter{ProductID: strPtrRepoTest("p2")})
	if err != nil || len(byProduct) != 1 || byProduct[0].ID != "q2" {
		t.Fatalf("by product = %+v err=%v", byProduct, err)
	}
	both, err := repo.ListQuotes(ctx, QuoteFilter{SupplierID: strPtrRepoTest("s1"), ProductID: strPtrRepoTest("p1")})
	if err != nil || len(both) != 1 || both[0].ID != "q1" {
		t.Fatalf("both filters = %+v err=%v", both, err)
	}
	if both[0].LeadTimeDays == nil || *both[0].LeadTimeDays != 7 || both[0].SourceURL == nil || *both[0].SourceURL != "https://acme.example.com/q1" || both[0].EvidenceID == nil || *both[0].EvidenceID != "ev1" {
		t.Fatalf("optional quote fields = %+v", both[0])
	}

	deletedQuote, err := repo.DeleteQuote(ctx, "q3")
	if err != nil || !deletedQuote {
		t.Fatalf("delete q3 = %v err=%v", deletedQuote, err)
	}
	deletedAgain, err := repo.DeleteQuote(ctx, "q3")
	if err != nil || deletedAgain {
		t.Fatalf("delete q3 again = %v err=%v", deletedAgain, err)
	}

	deletedSupplier, err := repo.DeleteSupplier(ctx, "s1")
	if err != nil || !deletedSupplier {
		t.Fatalf("delete s1 = %v err=%v", deletedSupplier, err)
	}
	remainingQuotes, err := repo.ListQuotes(ctx, QuoteFilter{SupplierID: strPtrRepoTest("s1")})
	if err != nil {
		t.Fatalf("list remaining quotes: %v", err)
	}
	if len(remainingQuotes) != 0 {
		t.Fatalf("supplier quotes not cascaded: %+v", remainingQuotes)
	}
	deletedSupplierAgain, err := repo.DeleteSupplier(ctx, "s1")
	if err != nil || deletedSupplierAgain {
		t.Fatalf("delete s1 again = %v err=%v", deletedSupplierAgain, err)
	}
}
