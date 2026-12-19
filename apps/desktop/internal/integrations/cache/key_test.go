package cache

import (
	"strings"
	"testing"
)

func baseDescriptor() KeyDescriptor {
	return KeyDescriptor{
		ProviderID: "anyapi", AdapterVersion: "1", ConnectionID: "int_1",
		CredentialScope: "scope", Operation: "run", Target: "tiktok.profile",
		SchemaVersion: "schema-1", Input: map[string]any{"b": 2, "a": 1},
	}
}

func TestBuildKeyCanonicalAndStable(t *testing.T) {
	first, err := BuildKey(baseDescriptor())
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 64 || strings.ContainsAny(first, "ABCDEF") {
		t.Fatalf("unexpected key format: %q", first)
	}
	desc := baseDescriptor()
	desc.Input = map[string]any{"a": 1, "b": 2}
	second, err := BuildKey(desc)
	if err != nil || first != second {
		t.Fatalf("key should be stable across map order: %q vs %q err=%v", first, second, err)
	}
	other := baseDescriptor()
	other.Input = map[string]any{"a": 1, "b": 3}
	if third, _ := BuildKey(other); third == first {
		t.Fatal("different input must produce different key")
	}
}

func TestBuildKeyRequiredFields(t *testing.T) {
	cases := []func(*KeyDescriptor){
		func(d *KeyDescriptor) { d.ProviderID = "" },
		func(d *KeyDescriptor) { d.ConnectionID = "" },
		func(d *KeyDescriptor) { d.Operation = "" },
	}
	for i, mutate := range cases {
		d := baseDescriptor()
		mutate(&d)
		if _, err := BuildKey(d); err == nil {
			t.Fatalf("case %d expected error", i)
		}
	}
}

func TestCanonicalJSONNormalizesNumbersAndKeys(t *testing.T) {
	got, err := CanonicalJSON(map[string]any{"x": 1.0, "y": []any{true, "v", 1e3}})
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != `{"x":1,"y":[true,"v",1000]}` {
		t.Fatalf("canonical = %s", got)
	}
}
