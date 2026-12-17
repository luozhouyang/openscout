package config

import "testing"

func TestParseFlagsEmpty(t *testing.T) {
	cfg, err := ParseFlags(nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != "" {
		t.Fatalf("DataDir = %q", cfg.DataDir)
	}
}

func TestParseFlagsDataDirSeparate(t *testing.T) {
	cfg, err := ParseFlags([]string{"--data-dir", "/custom/data"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != "/custom/data" {
		t.Fatalf("DataDir = %q", cfg.DataDir)
	}
}

func TestParseFlagsDataDirEquals(t *testing.T) {
	cfg, err := ParseFlags([]string{"--data-dir=/custom/data"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != "/custom/data" {
		t.Fatalf("DataDir = %q", cfg.DataDir)
	}
}

func TestParseFlagsSingleDash(t *testing.T) {
	cfg, err := ParseFlags([]string{"-data-dir", "/custom/data"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != "/custom/data" {
		t.Fatalf("DataDir = %q", cfg.DataDir)
	}
}

func TestParseFlagsUnknownFlag(t *testing.T) {
	if _, err := ParseFlags([]string{"--nope"}); err == nil {
		t.Fatal("expected error for unknown flag")
	}
}

func TestParseFlagsMissingValue(t *testing.T) {
	if _, err := ParseFlags([]string{"--data-dir"}); err == nil {
		t.Fatal("expected error for missing value")
	}
}
