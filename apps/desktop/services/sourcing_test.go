package services

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
)

func openSourcingServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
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

func requireSourcingAppErrCode(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
	return appErr
}

func strPtrSourcingTest(v string) *string { return &v }
func intPtrSourcingTest(v int) *int       { return &v }

func newDeterministicSourcingService(db *sql.DB) *SourcingService {
	svc := NewSourcingService(db)
	idx := 0
	base := []string{
		"2026-01-01T00:00:00.000Z",
		"2026-01-02T00:00:00.000Z",
		"2026-01-03T00:00:00.000Z",
		"2026-01-04T00:00:00.000Z",
		"2026-01-05T00:00:00.000Z",
		"2026-01-06T00:00:00.000Z",
		"2026-01-07T00:00:00.000Z",
		"2026-01-08T00:00:00.000Z",
	}
	svc.now = func() string {
		if idx < len(base) {
			value := base[idx]
			idx++
			return value
		}
		idx++
		return fmt.Sprintf("2026-01-%02dT00:00:00.000Z", idx)
	}
	counter := 0
	svc.newID = func(prefix string) string {
		counter++
		return fmt.Sprintf("%s-%d", prefix, counter)
	}
	return svc
}

func TestSourcingServiceSupplierCRUDValidationAndJSON(t *testing.T) {
	db := openSourcingServiceTestDB(t)
	svc := newDeterministicSourcingService(db)

	if _, err := svc.SaveSupplier(SourcingSaveSupplierInput{Name: "   "}); requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput).Message == "" {
		t.Fatal("blank name error message is empty")
	}
	_, err := svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Acme", VerificationStatus: "bogus"})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Acme", MinimumOrderQuantity: intPtrSourcingTest(0)})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Acme", LeadTimeDays: intPtrSourcingTest(-1)})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Acme", URL: strPtrSourcingTest("not a url")})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)

	created, err := svc.SaveSupplier(SourcingSaveSupplierInput{Name: "  Acme Factory  "})
	if err != nil {
		t.Fatalf("save supplier: %v", err)
	}
	if created.ID != "supplier-1" || created.Name != "Acme Factory" {
		t.Fatalf("created supplier = %+v", created)
	}
	if created.VerificationStatus != "unverified" {
		t.Fatalf("verificationStatus = %q, want unverified", created.VerificationStatus)
	}
	if created.Metadata == nil || len(created.Metadata) != 0 {
		t.Fatalf("metadata = %#v, want empty object", created.Metadata)
	}
	raw, err := json.Marshal(created)
	if err != nil {
		t.Fatalf("marshal supplier: %v", err)
	}
	var supplierJSON map[string]any
	if err := json.Unmarshal(raw, &supplierJSON); err != nil {
		t.Fatalf("unmarshal supplier json: %v", err)
	}
	if _, ok := supplierJSON["platform"]; ok {
		t.Fatalf("omitted platform leaked into JSON: %s", raw)
	}
	if supplierJSON["verificationStatus"] != "unverified" {
		t.Fatalf("verificationStatus json = %v", supplierJSON["verificationStatus"])
	}
	if _, ok := supplierJSON["metadata"].(map[string]any); !ok {
		t.Fatalf("metadata json = %s", raw)
	}

	updated, err := svc.SaveSupplier(SourcingSaveSupplierInput{
		ID:                   created.ID,
		Name:                 "Acme Factory Ltd",
		Platform:             strPtrSourcingTest("1688"),
		URL:                  strPtrSourcingTest("https://acme.example.com"),
		Country:              strPtrSourcingTest("CN"),
		Contact:              strPtrSourcingTest("sales@acme.example.com"),
		MinimumOrderQuantity: intPtrSourcingTest(100),
		LeadTimeDays:         intPtrSourcingTest(7),
		VerificationStatus:   "verified",
		VerifiedAt:           strPtrSourcingTest("2026-01-02T00:00:00.000Z"),
		Metadata:             map[string]any{"note": "trusted", "tier": float64(1)},
	})
	if err != nil {
		t.Fatalf("update supplier: %v", err)
	}
	if updated.ID != created.ID || updated.Name != "Acme Factory Ltd" {
		t.Fatalf("updated supplier = %+v", updated)
	}
	if updated.MinimumOrderQuantity == nil || *updated.MinimumOrderQuantity != 100 ||
		updated.LeadTimeDays == nil || *updated.LeadTimeDays != 7 {
		t.Fatalf("updated ints = %+v", updated)
	}
	if updated.Metadata["note"] != "trusted" {
		t.Fatalf("updated metadata = %#v", updated.Metadata)
	}
	raw, err = json.Marshal(updated)
	if err != nil {
		t.Fatalf("marshal updated supplier: %v", err)
	}
	var updatedJSON map[string]any
	if err := json.Unmarshal(raw, &updatedJSON); err != nil {
		t.Fatalf("unmarshal updated json: %v", err)
	}
	for _, key := range []string{"id", "name", "platform", "url", "country", "contact", "minimumOrderQuantity", "leadTimeDays", "verificationStatus", "verifiedAt", "metadata"} {
		if _, ok := updatedJSON[key]; !ok {
			t.Fatalf("supplier JSON missing %q: %s", key, raw)
		}
	}
	if updatedJSON["minimumOrderQuantity"].(float64) != 100 || updatedJSON["metadata"].(map[string]any)["note"] != "trusted" {
		t.Fatalf("supplier JSON values = %s", raw)
	}
	var metadataJSON string
	if err := db.QueryRow(`SELECT metadata_json FROM suppliers WHERE id = ?`, created.ID).Scan(&metadataJSON); err != nil {
		t.Fatalf("read metadata_json: %v", err)
	}
	var storedMetadata map[string]any
	if err := json.Unmarshal([]byte(metadataJSON), &storedMetadata); err != nil || storedMetadata["note"] != "trusted" {
		t.Fatalf("stored metadata_json = %q err=%v", metadataJSON, err)
	}

	second, err := svc.SaveSupplier(SourcingSaveSupplierInput{
		Name: "Beta Supplies", Platform: strPtrSourcingTest("Alibaba"), VerificationStatus: "stale",
	})
	if err != nil {
		t.Fatalf("save second supplier: %v", err)
	}
	third, err := svc.SaveSupplier(SourcingSaveSupplierInput{
		Name: "Acme Trading", Platform: strPtrSourcingTest("1688"),
	})
	if err != nil {
		t.Fatalf("save third supplier: %v", err)
	}
	_ = third

	listed, err := svc.ListSuppliers(SourcingListSuppliersInput{Query: " ACME ", Platform: " 1688 "})
	if err != nil {
		t.Fatalf("list suppliers: %v", err)
	}
	if len(listed) != 2 {
		t.Fatalf("filtered suppliers len = %d, want 2", len(listed))
	}
	if listed[0].Name != "Acme Trading" || listed[1].Name != "Acme Factory Ltd" {
		t.Fatalf("filtered order = %+v", listed)
	}
	paged, err := svc.ListSuppliers(SourcingListSuppliersInput{Limit: 1, Offset: 1})
	if err != nil {
		t.Fatalf("paged suppliers: %v", err)
	}
	if len(paged) != 1 || paged[0].Name != second.Name {
		t.Fatalf("paged suppliers = %+v", paged)
	}
	_, err = svc.ListSuppliers(SourcingListSuppliersInput{Limit: 201})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.ListSuppliers(SourcingListSuppliersInput{Offset: -1})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestSourcingServiceQuotesValidationFiltersAndDelete(t *testing.T) {
	db := openSourcingServiceTestDB(t)
	gdsoEnsureProduct(t, db, "p1")
	gdsoEnsureProduct(t, db, "p2")
	gdsoEnsureEvidence(t, db, "ev-1")
	svc := newDeterministicSourcingService(db)

	supplier, err := svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Acme Factory"})
	if err != nil {
		t.Fatalf("save supplier: %v", err)
	}
	other, err := svc.SaveSupplier(SourcingSaveSupplierInput{Name: "Other Factory"})
	if err != nil {
		t.Fatalf("save other supplier: %v", err)
	}

	_, err = svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID: "missing", UnitPrice: 1, Currency: "USD", MinimumOrderQuantity: 10,
	})
	appErr := requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	if appErr.Context["reason"] != "supplier_not_found" || appErr.Context["supplierId"] != "missing" {
		t.Fatalf("supplier not found context = %#v", appErr.Context)
	}
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{SupplierID: supplier.ID, UnitPrice: -1, Currency: "USD", MinimumOrderQuantity: 10})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{SupplierID: supplier.ID, UnitPrice: math.NaN(), Currency: "USD", MinimumOrderQuantity: 10})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{SupplierID: supplier.ID, UnitPrice: 1, Currency: "US", MinimumOrderQuantity: 10})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{SupplierID: supplier.ID, UnitPrice: 1, Currency: "USD", MinimumOrderQuantity: 0})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID: supplier.ID, UnitPrice: 1, Currency: "USD", MinimumOrderQuantity: 10,
		LeadTimeDays: intPtrSourcingTest(-1),
	})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID: supplier.ID, UnitPrice: 1, Currency: "USD", MinimumOrderQuantity: 10,
		SourceURL: strPtrSourcingTest("nope"),
	})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)

	q1, err := svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID:           supplier.ID,
		ProductID:            strPtrSourcingTest("p1"),
		UnitPrice:            3.25,
		Currency:             " usd ",
		MinimumOrderQuantity: 100,
		LeadTimeDays:         intPtrSourcingTest(7),
		SourceURL:            strPtrSourcingTest("https://acme.example.com/q1"),
		VerifiedAt:           strPtrSourcingTest("2026-01-03T00:00:00.000Z"),
		EvidenceID:           strPtrSourcingTest("ev-1"),
	})
	if err != nil {
		t.Fatalf("save quote q1: %v", err)
	}
	if !strings.HasPrefix(q1.ID, "quote-") || q1.Currency != "USD" || q1.SupplierID != supplier.ID {
		t.Fatalf("q1 = %+v", q1)
	}
	raw, err := json.Marshal(q1)
	if err != nil {
		t.Fatalf("marshal quote: %v", err)
	}
	var quoteJSON map[string]any
	if err := json.Unmarshal(raw, &quoteJSON); err != nil {
		t.Fatalf("unmarshal quote json: %v", err)
	}
	for _, key := range []string{"id", "supplierId", "productId", "unitPrice", "currency", "minimumOrderQuantity", "leadTimeDays", "sourceUrl", "verifiedAt", "evidenceId"} {
		if _, ok := quoteJSON[key]; !ok {
			t.Fatalf("quote JSON missing %q: %s", key, raw)
		}
	}
	if quoteJSON["currency"] != "USD" || quoteJSON["minimumOrderQuantity"].(float64) != 100 || quoteJSON["unitPrice"].(float64) != 3.25 {
		t.Fatalf("quote JSON values = %s", raw)
	}

	q2, err := svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID: supplier.ID, ProductID: strPtrSourcingTest("p2"), UnitPrice: 2, Currency: "EUR", MinimumOrderQuantity: 200,
	})
	if err != nil {
		t.Fatalf("save quote q2: %v", err)
	}
	q3, err := svc.SaveQuote(SourcingSaveQuoteInput{
		SupplierID: other.ID, UnitPrice: 1.5, Currency: "USD", MinimumOrderQuantity: 50,
	})
	if err != nil {
		t.Fatalf("save quote q3: %v", err)
	}

	all, err := svc.GetQuotes(SourcingGetQuotesInput{})
	if err != nil || len(all) != 3 {
		t.Fatalf("all quotes = %+v err=%v", all, err)
	}
	bySupplier, err := svc.GetQuotes(SourcingGetQuotesInput{SupplierID: strPtrSourcingTest(supplier.ID)})
	if err != nil || len(bySupplier) != 2 || bySupplier[0].ID != q2.ID || bySupplier[1].ID != q1.ID {
		t.Fatalf("by supplier = %+v err=%v", bySupplier, err)
	}
	byProduct, err := svc.GetQuotes(SourcingGetQuotesInput{ProductID: strPtrSourcingTest("p1")})
	if err != nil || len(byProduct) != 1 || byProduct[0].ID != q1.ID {
		t.Fatalf("by product = %+v err=%v", byProduct, err)
	}
	both, err := svc.GetQuotes(SourcingGetQuotesInput{
		SupplierID: strPtrSourcingTest(supplier.ID), ProductID: strPtrSourcingTest("p2"),
	})
	if err != nil || len(both) != 1 || both[0].ID != q2.ID {
		t.Fatalf("both filters = %+v err=%v", both, err)
	}

	// Updating an existing quote replaces its fields.
	q1Updated, err := svc.SaveQuote(SourcingSaveQuoteInput{
		ID: q1.ID, SupplierID: supplier.ID, ProductID: strPtrSourcingTest("p1"),
		UnitPrice: 3, Currency: "GBP", MinimumOrderQuantity: 150,
	})
	if err != nil {
		t.Fatalf("update quote: %v", err)
	}
	if q1Updated.ID != q1.ID || q1Updated.Currency != "GBP" || q1Updated.UnitPrice != 3 || q1Updated.LeadTimeDays != nil {
		t.Fatalf("updated quote = %+v", q1Updated)
	}

	_, err = svc.DeleteQuote(SourcingIDInput{})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
	deleted, err := svc.DeleteQuote(SourcingIDInput{ID: q3.ID})
	if err != nil || !deleted.Deleted {
		t.Fatalf("delete q3 = %+v err=%v", deleted, err)
	}
	deletedAgain, err := svc.DeleteQuote(SourcingIDInput{ID: q3.ID})
	if err != nil || deletedAgain.Deleted {
		t.Fatalf("delete q3 again = %+v err=%v", deletedAgain, err)
	}

	// Deleting a supplier removes its quotes.
	deletedSupplier, err := svc.DeleteSupplier(SourcingIDInput{ID: supplier.ID})
	if err != nil || !deletedSupplier.Deleted {
		t.Fatalf("delete supplier = %+v err=%v", deletedSupplier, err)
	}
	remaining, err := svc.GetQuotes(SourcingGetQuotesInput{SupplierID: strPtrSourcingTest(supplier.ID)})
	if err != nil {
		t.Fatalf("get remaining quotes: %v", err)
	}
	if len(remaining) != 0 {
		t.Fatalf("remaining quotes = %+v", remaining)
	}
	_, err = svc.DeleteSupplier(SourcingIDInput{})
	requireSourcingAppErrCode(t, err, apperr.CodeInvalidInput)
}
