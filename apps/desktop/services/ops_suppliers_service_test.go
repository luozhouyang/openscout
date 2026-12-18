package services

import (
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func TestOpsSuppliersServiceSaveListAndLinkJSONShape(t *testing.T) {
	db := openOpsServiceTestDB(t)
	svc := NewOpsSuppliersService(db)

	empty, err := svc.ListSuppliers(OpsListInput{})
	if err != nil {
		t.Fatal(err)
	}
	rawEmpty := opsJSONMap(t, empty)
	if suppliers, ok := rawEmpty["suppliers"].([]any); !ok || len(suppliers) != 0 {
		t.Fatalf("expected empty suppliers array, got %v", rawEmpty["suppliers"])
	}

	minQty := 10
	lead := 7
	saved, err := svc.SaveSupplier(OpsSaveSupplierInput{
		Name:                 "Acme Supply",
		Platform:             "1688",
		URL:                  "https://example.test/acme",
		Country:              "CN",
		Contact:              "acme@example.test",
		MinimumOrderQuantity: &minQty,
		LeadTimeDays:         &lead,
		VerificationStatus:   "verified",
		VerifiedAt:           "2026-12-01T00:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.ID == "" || saved.Name != "Acme Supply" || saved.MinimumOrderQuantity == nil || *saved.MinimumOrderQuantity != 10 {
		t.Fatalf("unexpected supplier: %+v", saved)
	}
	assertOpsNoSnakeCaseKeys(t, saved)
	m := opsJSONMap(t, saved)
	assertOpsKeysPresent(t, m, "id", "name", "platform", "url", "country", "contact", "minimumOrderQuantity", "leadTimeDays", "verificationStatus", "verifiedAt", "metadataJson", "createdAt")

	updated, err := svc.SaveSupplier(OpsSaveSupplierInput{
		ID:      saved.ID,
		Name:    "Acme Supply Updated",
		Contact: "new@example.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != saved.ID || updated.Name != "Acme Supply Updated" || updated.Contact == nil || *updated.Contact != "new@example.test" {
		t.Fatalf("unexpected updated supplier: %+v", updated)
	}

	listed, err := svc.ListSuppliers(OpsListInput{Query: "Acme"})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Suppliers) != 1 {
		t.Fatalf("expected 1 supplier, got %+v", listed)
	}
	assertOpsNoSnakeCaseKeys(t, listed)
	listMap := opsJSONMap(t, listed)
	assertOpsKeysPresent(t, listMap, "suppliers")

	orderRecord := seedOpsOrderTest(t, db, "conn-sup", "ext-sup-order", "paid")
	cost := int64(1200)
	link, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		OrderID:           orderRecord.ID,
		SupplierID:        saved.ID,
		PurchaseStatus:    "ordered",
		PurchaseCostMinor: &cost,
		Currency:          "USD",
		Note:              "ship direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	if link.SupplierID != saved.ID || link.PurchaseStatus != "ordered" || link.PurchaseCostMinor == nil || *link.PurchaseCostMinor != 1200 {
		t.Fatalf("unexpected link: %+v", link)
	}
	assertOpsNoSnakeCaseKeys(t, link)
	linkMap := opsJSONMap(t, link)
	assertOpsKeysPresent(t, linkMap, "orderId", "supplierId", "purchaseStatus", "purchaseCostMinor", "currency", "note", "updatedAt")

	// Re-linking the same order replaces the single link.
	link2, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		OrderID:        orderRecord.ID,
		SupplierID:     saved.ID,
		PurchaseStatus: "shipped",
		Note:           "updated",
	})
	if err != nil {
		t.Fatal(err)
	}
	if link2.PurchaseStatus != "shipped" || link2.Note != "updated" {
		t.Fatalf("unexpected replacement link: %+v", link2)
	}
}

func TestOpsSuppliersServiceErrors(t *testing.T) {
	db := openOpsServiceTestDB(t)
	svc := NewOpsSuppliersService(db)

	_, err := svc.ListSuppliers(OpsListInput{Limit: -1})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.SaveSupplier(OpsSaveSupplierInput{Name: ""})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	negative := -1
	_, err = svc.SaveSupplier(OpsSaveSupplierInput{Name: "Bad", LeadTimeDays: &negative})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)

	saved, err := svc.SaveSupplier(OpsSaveSupplierInput{Name: "Local Supplier"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.LinkOrderSupplier(OpsLinkSupplierInput{OrderID: "", SupplierID: saved.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.LinkOrderSupplier(OpsLinkSupplierInput{OrderID: "missing-order", SupplierID: saved.ID})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	orderRecord := seedOpsOrderTest(t, db, "conn-sup-err", "ext-sup-err", "paid")
	_, err = svc.LinkOrderSupplier(OpsLinkSupplierInput{OrderID: orderRecord.ID, SupplierID: "missing-supplier"})
	wantOpsAppErrorCode(t, err, apperr.CodeNotFound)
	cost := int64(-5)
	_, err = svc.LinkOrderSupplier(OpsLinkSupplierInput{OrderID: orderRecord.ID, SupplierID: saved.ID, PurchaseCostMinor: &cost})
	wantOpsAppErrorCode(t, err, apperr.CodeInvalidInput)
	empty, err := svc.ListSuppliers(OpsListInput{Query: "no-such-supplier"})
	if err != nil {
		t.Fatal(err)
	}
	if len(empty.Suppliers) != 0 {
		t.Fatalf("expected empty suppliers, got %+v", empty)
	}
}
