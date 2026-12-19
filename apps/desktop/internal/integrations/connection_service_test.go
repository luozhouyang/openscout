package integrations

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
)

type fakeCreds struct{ values map[string]string }

func (f *fakeCreds) Has(_ context.Context, connectionID, field string) (bool, error) {
	_, ok := f.values[connectionID+":"+field]
	return ok, nil
}
func (f *fakeCreds) Get(_ context.Context, connectionID, field string) (string, error) {
	return f.values[connectionID+":"+field], nil
}
func (f *fakeCreds) Set(_ context.Context, connectionID, field, value string) error {
	if f.values == nil {
		f.values = map[string]string{}
	}
	f.values[connectionID+":"+field] = value
	return nil
}
func (f *fakeCreds) Delete(_ context.Context, connectionID, field string) error {
	delete(f.values, connectionID+":"+field)
	return nil
}
func (f *fakeCreds) Fingerprint(_ context.Context, providerID, credential string) (string, error) {
	return providerID + ":" + credential, nil
}

type fakeCacheCleaner struct{ deletedConnections []string }

func (f *fakeCacheCleaner) Get(_ context.Context, _ string) (*cache.Entry, bool, error) {
	return nil, false, nil
}
func (f *fakeCacheCleaner) Put(_ context.Context, _ cache.Entry) error { return nil }
func (f *fakeCacheCleaner) DeleteByConnection(_ context.Context, id string) (int64, error) {
	f.deletedConnections = append(f.deletedConnections, id)
	return 1, nil
}

type fakeAdapter struct {
	providerID      string
	testCalls       int
	lastKey         string
	lastCredentials map[string]string
	err             error
}

func (f *fakeAdapter) ProviderID() string {
	if f.providerID != "" {
		return f.providerID
	}
	return "anyapi"
}
func (f *fakeAdapter) AdapterVersion() string { return "1" }
func (f *fakeAdapter) TestConnection(_ context.Context, req TestConnectionRequest) (TestConnectionResult, error) {
	f.testCalls++
	f.lastKey = req.Credential
	f.lastCredentials = map[string]string{}
	for key, value := range req.Credentials {
		f.lastCredentials[key] = value
	}
	return TestConnectionResult{}, f.err
}
func (f *fakeAdapter) Invoke(context.Context, ProviderCallRequest) (ProviderCallResponse, error) {
	return ProviderCallResponse{}, errors.New("not used")
}

func newTestConnectionService(t *testing.T) (*ConnectionService, *fakeCreds, *fakeCacheCleaner, *fakeAdapter) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "svc.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	creds := &fakeCreds{}
	cacheCleaner := &fakeCacheCleaner{}
	adapter := &fakeAdapter{}
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	svc := NewConnectionService(ConnectionServiceOptions{
		Repo: connections.NewRepository(db), Credentials: creds, Catalog: cat,
		Adapters: NewRegistry(adapter), CacheCleaner: cacheCleaner,
		Now:   func() time.Time { return now },
		NewID: func() string { return "int_test" },
	})
	return svc, creds, cacheCleaner, adapter
}

func TestConnectionServiceSaveUpdateDeleteAndSecretHandling(t *testing.T) {
	ctx := context.Background()
	svc, creds, cleaner, _ := newTestConnectionService(t)
	key := "aa_live_secret"
	created, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "anyapi", Label: "Main", APIKey: &key})
	if err != nil || created.Record.ID != "int_test" || !created.HasAPIKey || !created.Record.Enabled || !created.Record.CacheEnabled {
		t.Fatalf("created = %+v err=%v", created, err)
	}
	if creds.values["int_test:apiKey"] != key {
		t.Fatal("secret not stored through credential service")
	}
	raw, _ := json.Marshal(created)
	if strings.Contains(string(raw), key) {
		t.Fatalf("connection view leaked key: %s", raw)
	}
	renamed, err := svc.SaveConnection(ctx, ConnectionSaveInput{ID: "int_test", ProviderID: "anyapi", Label: "Renamed"})
	if err != nil || renamed.Record.Label != "Renamed" || !renamed.HasAPIKey || creds.values["int_test:apiKey"] != key {
		t.Fatalf("renamed = %+v err=%v", renamed, err)
	}
	ok, err := svc.DeleteConnection(ctx, "int_test")
	if err != nil || !ok || len(cleaner.deletedConnections) != 1 || creds.values["int_test:apiKey"] != "" {
		t.Fatalf("delete = %v err=%v", ok, err)
	}
	if ok, err := svc.DeleteConnection(ctx, "int_test"); err != nil || ok {
		t.Fatalf("repeat delete = %v err=%v", ok, err)
	}
}

func TestConnectionServiceValidationAndTestConnection(t *testing.T) {
	ctx := context.Background()
	svc, _, _, adapter := newTestConnectionService(t)
	if _, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "missing", Label: "x"}); err == nil {
		t.Fatal("expected provider validation error")
	}
	if _, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "anyapi", Label: "x"}); err == nil {
		t.Fatal("expected api key required error")
	}
	key := "aa_live_draft"
	draft, err := svc.TestConnection(ctx, TestConnectionInput{ProviderID: "anyapi", APIKey: &key})
	if err != nil || !draft.OK || adapter.testCalls != 1 || adapter.lastKey != key {
		t.Fatalf("draft = %+v err=%v calls=%d", draft, err, adapter.testCalls)
	}
	// Draft tests must not create a connection.
	list, _ := svc.ListConnections(ctx)
	if len(list) != 0 {
		t.Fatalf("draft created connection: %+v", list)
	}
	created, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "anyapi", Label: "Main", APIKey: &key})
	if err != nil {
		t.Fatal(err)
	}
	adapter.err = apperr.New(CodeAuthFailed, "AnyAPI rejected the API key")
	result, err := svc.TestConnection(ctx, TestConnectionInput{ConnectionID: created.Record.ID})
	if err != nil || result.OK || !strings.Contains(result.Error, "rejected") {
		t.Fatalf("failed saved test = %+v err=%v", result, err)
	}
	got, _ := svc.GetConnection(ctx, created.Record.ID)
	if got.Record.LastTestedAt == nil || got.Record.LastTestOK == nil || *got.Record.LastTestOK || !strings.Contains(got.Record.LastError, "rejected") {
		t.Fatalf("failure metadata = %+v", got.Record)
	}
}

func TestConnectionServiceMultiFieldCredentials(t *testing.T) {
	ctx := context.Background()
	db, err := database.Open(filepath.Join(t.TempDir(), "multi.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.NewBuiltin()
	if err != nil {
		t.Fatal(err)
	}
	creds := &fakeCreds{}
	cleaner := &fakeCacheCleaner{}
	adapter := &fakeAdapter{providerID: "amazon_sp"}
	svc := NewConnectionService(ConnectionServiceOptions{
		Repo: connections.NewRepository(db), Credentials: creds, Catalog: cat,
		Adapters: NewRegistry(adapter), CacheCleaner: cleaner,
		NewID: func() string { return "int_amz" },
	})
	incomplete := map[string]string{"clientId": "client-1", "clientSecret": "secret"}
	if _, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "amazon_sp", Label: "Amazon", Credentials: incomplete}); err == nil {
		t.Fatal("expected incomplete credentials to be rejected")
	}
	input := map[string]string{
		"clientId": "client-1", "clientSecret": "client-secret", "refreshToken": "refresh-token",
		"accessKeyId": "AKIATEST", "secretAccessKey": "aws-secret",
	}
	created, err := svc.SaveConnection(ctx, ConnectionSaveInput{ProviderID: "amazon_sp", Label: "Amazon", Credentials: input})
	if err != nil || !created.HasAPIKey || created.Record.ID != "int_amz" {
		t.Fatalf("created = %+v err=%v", created, err)
	}
	raw, _ := json.Marshal(created)
	if strings.Contains(string(raw), "aws-secret") {
		t.Fatalf("connection view leaked credentials: %s", raw)
	}
	for _, key := range []string{"clientId", "clientSecret", "refreshToken", "accessKeyId", "secretAccessKey"} {
		if creds.values["int_amz:"+key] != input[key] {
			t.Fatalf("credential %s not stored: %q", key, creds.values["int_amz:"+key])
		}
	}
	if _, err := svc.TestConnection(ctx, TestConnectionInput{ProviderID: "amazon_sp", Credentials: incomplete}); err == nil {
		t.Fatal("expected incomplete draft test to fail validation")
	}
	draft, err := svc.TestConnection(ctx, TestConnectionInput{ProviderID: "amazon_sp", Credentials: input})
	if err != nil || !draft.OK || adapter.testCalls != 1 || adapter.lastCredentials["clientId"] != "client-1" {
		t.Fatalf("draft test = %+v err=%v creds=%v", draft, err, adapter.lastCredentials)
	}
	saved, err := svc.TestConnection(ctx, TestConnectionInput{ConnectionID: "int_amz"})
	if err != nil || !saved.OK || adapter.testCalls != 2 || adapter.lastCredentials["secretAccessKey"] != "aws-secret" {
		t.Fatalf("saved test = %+v err=%v calls=%d creds=%v", saved, err, adapter.testCalls, adapter.lastCredentials)
	}
	rotated, err := svc.SaveConnection(ctx, ConnectionSaveInput{ID: "int_amz", ProviderID: "amazon_sp", Label: "Amazon Renamed", Credentials: map[string]string{"clientSecret": "rotated", "region": "eu"}})
	if err != nil || rotated.Record.Label != "Amazon Renamed" || !rotated.HasAPIKey {
		t.Fatalf("rotated = %+v err=%v", rotated, err)
	}
	if creds.values["int_amz:clientSecret"] != "rotated" || creds.values["int_amz:region"] != "eu" || creds.values["int_amz:refreshToken"] != "refresh-token" {
		t.Fatalf("rotation did not preserve fields: %v", creds.values)
	}
	if ok, err := svc.DeleteConnection(ctx, "int_amz"); err != nil || !ok {
		t.Fatalf("delete = %v err=%v", ok, err)
	}
	for key := range creds.values {
		if strings.HasPrefix(key, "int_amz:") {
			t.Fatalf("credential leaked after delete: %s", key)
		}
	}
}
