package connect

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

func TestCredentialFromBundlePreservesCredentialsMap(t *testing.T) {
	conn := store.Connection{
		Platform:       "amazon",
		ShopExternalID: "amazon-shop",
		ShopName:       "Amazon Test Shop",
		Marketplace:    "US",
	}
	bundle := credentialBundle{
		Kind: "credentials",
		Credentials: map[string]string{
			"sellerId":        "seller-test-value",
			"clientId":        "client-id-test-value",
			"clientSecret":    "client-secret-test-value",
			"refreshToken":    "refresh-token-test-value",
			"accessKeyId":     "access-key-id-test-value",
			"secretAccessKey": "secret-access-key-test-value",
			"customField":     "custom-field-test-value",
			"marketplaceId":   "marketplace-test-value",
		},
	}

	cred := credentialFromBundle(conn, bundle, "app-key-test-value")
	if cred.Platform != conn.Platform || cred.ShopID != conn.ShopExternalID || cred.ShopName != conn.ShopName || cred.Marketplace != conn.Marketplace {
		t.Fatalf("unexpected connection fields: %+v", cred)
	}
	if !reflect.DeepEqual(cred.Credentials, bundle.Credentials) {
		t.Fatalf("credentials map not preserved: got %+v want %+v", cred.Credentials, bundle.Credentials)
	}
	encoded, err := json.Marshal(cred)
	if err != nil {
		t.Fatalf("json.Marshal(ConnectionCredential): %v", err)
	}
	jsonText := strings.ToLower(string(encoded))
	if strings.Contains(jsonText, "credentials") {
		t.Fatalf("serialized credential leaked credentials field name: %s", string(encoded))
	}
	for key, value := range bundle.Credentials {
		if strings.Contains(string(encoded), value) {
			t.Fatalf("serialized credential leaked %s value %q: %s", key, value, string(encoded))
		}
	}
}
