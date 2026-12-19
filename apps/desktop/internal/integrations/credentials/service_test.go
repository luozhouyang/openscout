package credentials

import (
	"context"
	"strings"
	"testing"
)

type fakeSecrets struct {
	values map[string]string
	sets   int
}

func (f *fakeSecrets) Get(_ context.Context, id string) (string, error) { return f.values[id], nil }
func (f *fakeSecrets) Has(_ context.Context, id string) (bool, error) {
	_, ok := f.values[id]
	return ok, nil
}
func (f *fakeSecrets) Set(_ context.Context, id, value string) error {
	if f.values == nil {
		f.values = map[string]string{}
	}
	f.values[id] = value
	f.sets++
	return nil
}
func (f *fakeSecrets) Delete(_ context.Context, id string) error {
	delete(f.values, id)
	return nil
}

func TestServiceSecretLifecycleAndFingerprint(t *testing.T) {
	ctx := context.Background()
	store := &fakeSecrets{values: map[string]string{}}
	svc := NewService(store)
	if err := svc.Set(ctx, "int_1", "apiKey", "aa_live_secret"); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(SecretID("int_1", "apiKey"), "integration:int_1:") {
		t.Fatal("unexpected secret id")
	}
	if ok, err := svc.Has(ctx, "int_1", "apiKey"); err != nil || !ok {
		t.Fatalf("has = %v err=%v", ok, err)
	}
	if got, err := svc.Get(ctx, "int_1", "apiKey"); err != nil || got != "aa_live_secret" {
		t.Fatalf("get = %q err=%v", got, err)
	}
	fp1, err := svc.Fingerprint(ctx, "anyapi", "aa_live_secret")
	if err != nil || len(fp1) != 64 {
		t.Fatalf("fp1 = %q err=%v", fp1, err)
	}
	fp2, err := svc.Fingerprint(ctx, "anyapi", "aa_live_secret")
	if err != nil || fp1 != fp2 {
		t.Fatalf("fingerprint not stable: %q vs %q err=%v", fp1, fp2, err)
	}
	fpOther, err := svc.Fingerprint(ctx, "anyapi", "aa_live_other")
	if err != nil || fpOther == fp1 || strings.Contains(fpOther, "aa_live_other") {
		t.Fatalf("other fp = %q err=%v", fpOther, err)
	}
	setCount := store.sets
	if _, err := svc.Fingerprint(ctx, "anyapi", "aa_live_third"); err != nil {
		t.Fatal(err)
	}
	if store.sets != setCount {
		t.Fatal("fingerprint key should be created once and reused")
	}
	if err := svc.Delete(ctx, "int_1", "apiKey"); err != nil {
		t.Fatal(err)
	}
	if ok, _ := svc.Has(ctx, "int_1", "apiKey"); ok {
		t.Fatal("secret should be deleted")
	}
}
