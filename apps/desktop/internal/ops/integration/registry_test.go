package integration

import (
	"context"
	"testing"
	"time"
)

type stubAdapter struct {
	platform string
	caps     Capabilities
}

func (s *stubAdapter) Platform() string           { return s.platform }
func (s *stubAdapter) Capabilities() Capabilities { return s.caps }
func (s *stubAdapter) ListListings(context.Context, ConnectionCredential, string) (ListingPage, error) {
	return ListingPage{}, nil
}
func (s *stubAdapter) UpdateListing(context.Context, ConnectionCredential, ListingUpdate) error {
	return nil
}
func (s *stubAdapter) ListOrders(context.Context, ConnectionCredential, time.Time, string) (OrderPage, error) {
	return OrderPage{}, nil
}
func (s *stubAdapter) PushFulfillment(context.Context, ConnectionCredential, ExternalOrderRef, Shipment) error {
	return nil
}

func TestRegistryGetAndCapabilities(t *testing.T) {
	t.Parallel()

	etsy := NewEtsyAdapter(nil, "https://openapi.etsy.com")
	registry := NewRegistry(etsy)

	got, ok := registry.Get("etsy")
	if !ok || got == nil {
		t.Fatalf("expected etsy adapter, got ok=%v adapter=%v", ok, got)
	}
	if got.Platform() != "etsy" {
		t.Fatalf("unexpected platform: %q", got.Platform())
	}
	if got, ok := registry.Get("Etsy"); !ok || got == nil {
		t.Fatalf("expected platform lookup to be case-insensitive")
	}

	caps, ok := registry.Capabilities("etsy")
	if !ok {
		t.Fatalf("expected etsy capabilities")
	}
	if !caps.ProductsRead || !caps.ProductsWrite || !caps.OrdersRead || !caps.FulfillmentWrite || caps.AdsRead {
		t.Fatalf("unexpected etsy capabilities: %+v", caps)
	}

	if got, ok := registry.Get("unknown"); ok || got != nil {
		t.Fatalf("expected unknown platform to be absent, got ok=%v adapter=%v", ok, got)
	}
	if caps, ok := registry.Capabilities("unknown"); ok || caps != (Capabilities{}) {
		t.Fatalf("expected unknown platform capabilities to be absent, got ok=%v caps=%+v", ok, caps)
	}
}

func TestRegistryCustomAdaptersAndCapabilityUnavailable(t *testing.T) {
	t.Parallel()

	adsDisabled := &stubAdapter{platform: "custom", caps: Capabilities{ProductsRead: true}}
	registry := NewRegistry(nil, adsDisabled)
	caps, ok := registry.Capabilities("custom")
	if !ok || caps != adsDisabled.caps {
		t.Fatalf("unexpected custom capabilities: ok=%v caps=%+v", ok, caps)
	}
	if _, ok := registry.Get("custom"); !ok {
		t.Fatalf("expected custom adapter")
	}

	err := CapabilityUnavailableError("adsRead")
	if err == nil {
		t.Fatal("expected capability unavailable error")
	}
	requireEtsyAppErr(t, err, CodeCapabilityUnavailable)
}
