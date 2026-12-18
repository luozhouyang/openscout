package store

import (
	"context"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func TestGetConnectionByNaturalKey(t *testing.T) {
	db := openTestDB(t)
	repo := New(db)
	ctx := context.Background()
	created, err := repo.UpsertConnection(ctx, Connection{
		ID:             "conn-natural",
		Platform:       "etsy",
		AuthMethod:     "oauth2",
		ShopExternalID: "shop-1",
		Marketplace:    "etsy",
		Status:         "connected",
		TokenSecretRef: ptr("ops:conn-natural"),
	})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	found, err := repo.GetConnectionByNaturalKey(ctx, "etsy", "shop-1", "etsy")
	if err != nil {
		t.Fatalf("get natural key: %v", err)
	}
	if found.ID != created.ID || *found.TokenSecretRef != "ops:conn-natural" {
		t.Fatalf("found = %+v", found)
	}
	if _, err := repo.GetConnectionByNaturalKey(ctx, "etsy", "shop-1", "UK"); err == nil {
		t.Fatal("expected not found for mismatched marketplace")
	} else {
		assertAppErrorCode(t, err, apperr.CodeNotFound)
	}
	if _, err := repo.GetConnectionByNaturalKey(ctx, "", "shop-1", "etsy"); err == nil {
		t.Fatal("expected invalid input for empty platform")
	} else {
		assertAppErrorCode(t, err, apperr.CodeInvalidInput)
	}
}
