package config

import (
	"flag"
	"io"
)

// Config holds CLI overrides. Empty DataDir means use paths.Resolve defaults.
type Config struct {
	DataDir string
}

// ParseFlags parses command-line flags such as --data-dir.
func ParseFlags(args []string) (Config, error) {
	fs := flag.NewFlagSet("openscout", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dataDir := fs.String("data-dir", "", "override data directory")
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	return Config{DataDir: *dataDir}, nil
}
