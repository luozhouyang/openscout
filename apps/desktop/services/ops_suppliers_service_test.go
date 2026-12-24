package services

import (
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func TestOpsSuppliersCRUDAndOrderLink(t *testing.T) {
	db := opsRTTestOpenDB(t)
	opsRTTestInsertConnection(t, db, "conn-s", "etsy")
	svc := NewOpsSuppliersService(db)

	if _, err := svc.SaveSupplier(OpsSaveSupplierInput{Name: "  "}); err == nil {
		t.Fatal("expected name validation error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}

	generated, err := svc.SaveSupplier(OpsSaveSupplierInput{
		Name:     "Acme Factory",
		Platform: "1688",
		Country:  "CN",
		Contact:  "sales@acme.example",
	})
	if err != nil {
		t.Fatalf("SaveSupplier generated: %v", err)
	}
	if !strings.HasPrefix(generated.ID, "sup_") || generated.Name != "Acme Factory" {
		t.Fatalf("generated supplier = %+v", generated)
	}
	if generated.MetadataJSON != "{}" || generated.VerificationStatus == "" {
		t.Fatalf("defaults = %+v", generated)
	}

	moq := 100
	lead := 7
	saved, err := svc.SaveSupplier(OpsSaveSupplierInput{
		ID:                   "sup-1",
		Name:                 "Beta Works",
		Platform:             "alibaba",
		URL:                  "https://beta.example",
		Country:              "VN",
		Contact:              "hello@beta.example",
		MinimumOrderQuantity: &moq,
		LeadTimeDays:         &lead,
		VerificationStatus:   "verified",
		VerifiedAt:           "2026-12-01T00:00:00Z",
		MetadataJSON:         `{"tier":"gold"}`,
	})
	if err != nil {
		t.Fatalf("SaveSupplier explicit: %v", err)
	}
	if saved.ID != "sup-1" || saved.MinimumOrderQuantity == nil || *saved.MinimumOrderQuantity != 100 || saved.LeadTimeDays == nil || *saved.LeadTimeDays != 7 {
		t.Fatalf("saved = %+v", saved)
	}
	if saved.URL == nil || *saved.URL != "https://beta.example" || saved.VerificationStatus != "verified" {
		t.Fatalf("saved optional fields = %+v", saved)
	}

	updated, err := svc.SaveSupplier(OpsSaveSupplierInput{
		ID:   "sup-1",
		Name: "Beta Works Updated",
	})
	if err != nil {
		t.Fatalf("update supplier: %v", err)
	}
	if updated.Name != "Beta Works Updated" || updated.URL != nil {
		t.Fatalf("updated = %+v", updated)
	}

	list, err := svc.ListSuppliers(OpsSupplierListInput{Query: "beta", Limit: 10, Offset: 0})
	if err != nil {
		t.Fatalf("ListSuppliers: %v", err)
	}
	if len(list.Suppliers) != 1 || list.Suppliers[0].ID != "sup-1" {
		t.Fatalf("list = %+v", list)
	}
	listJSON := opsRTTestMarshal(t, list)
	if !strings.Contains(listJSON, "\"suppliers\":[") || !strings.Contains(listJSON, "\"metadataJson\"") {
		t.Fatalf("list JSON = %s", listJSON)
	}
	if _, err := svc.ListSuppliers(OpsSupplierListInput{Limit: -1}); err == nil {
		t.Fatal("expected negative limit error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	if _, err := svc.ListSuppliers(OpsSupplierListInput{Offset: -1}); err == nil {
		t.Fatal("expected negative offset error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}

	linkInput := OpsOrderSupplierLinkInput{ConnectionID: "conn-s", ExternalOrderID: "ext-o-1"}
	missingLink, err := svc.GetOrderSupplierLink(linkInput)
	if err != nil {
		t.Fatalf("GetOrderSupplierLink missing: %v", err)
	}
	if missingLink != nil {
		t.Fatalf("missing link = %+v, want nil", missingLink)
	}

	if _, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		ConnectionID:    "conn-s",
		ExternalOrderID: "ext-o-1",
		SupplierID:      "missing",
	}); err == nil {
		t.Fatal("expected supplier not found error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeNotFound)
	}
	if _, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		ConnectionID: "conn-s",
		SupplierID:   "sup-1",
	}); err == nil {
		t.Fatal("expected missing externalOrderId error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}
	neg := int64(-5)
	if _, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		ConnectionID:      "conn-s",
		ExternalOrderID:   "ext-o-1",
		SupplierID:        "sup-1",
		PurchaseCostMinor: &neg,
	}); err == nil {
		t.Fatal("expected negative purchase cost error")
	} else {
		opsRTTestErrorCode(t, err, apperr.CodeInvalidInput)
	}

	linked, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		ConnectionID:    "conn-s",
		ExternalOrderID: "ext-o-1",
		SupplierID:      "sup-1",
		Note:            "first batch",
	})
	if err != nil {
		t.Fatalf("LinkOrderSupplier defaults: %v", err)
	}
	if linked.PurchaseStatus != "pending" || linked.Currency != "USD" || linked.PurchaseCostMinor != nil || linked.ConnectionID != "conn-s" || linked.ExternalOrderID != "ext-o-1" {
		t.Fatalf("linked defaults = %+v", linked)
	}

	cost := int64(12345)
	updatedLink, err := svc.LinkOrderSupplier(OpsLinkSupplierInput{
		ConnectionID:      "conn-s",
		ExternalOrderID:   "ext-o-1",
		SupplierID:        "sup-1",
		PurchaseStatus:    "ordered",
		PurchaseCostMinor: &cost,
		Currency:          "EUR",
		Note:              "paid deposit",
	})
	if err != nil {
		t.Fatalf("LinkOrderSupplier update: %v", err)
	}
	if updatedLink.PurchaseStatus != "ordered" || updatedLink.Currency != "EUR" || updatedLink.PurchaseCostMinor == nil || *updatedLink.PurchaseCostMinor != 12345 || updatedLink.Note != "paid deposit" {
		t.Fatalf("updated link = %+v", updatedLink)
	}
	got, err := svc.GetOrderSupplierLink(linkInput)
	if err != nil {
		t.Fatalf("GetOrderSupplierLink: %v", err)
	}
	if got == nil || got.PurchaseStatus != "ordered" || got.SupplierID != "sup-1" || got.UpdatedAt == "" {
		t.Fatalf("got link = %+v", got)
	}
	linkJSON := opsRTTestMarshal(t, got)
	if !strings.Contains(linkJSON, "\"connectionId\":\"conn-s\"") || !strings.Contains(linkJSON, "\"externalOrderId\":\"ext-o-1\"") {
		t.Fatalf("link JSON = %s", linkJSON)
	}
	opsRTTestAssertNoMirrorTables(t, db)
}
