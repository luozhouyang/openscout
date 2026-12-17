package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestMainWindowOptionsPerPlatform(t *testing.T) {
	tests := []struct {
		name                  string
		goos                  string
		wantFrameless         bool
		wantMacTitleBar       application.MacTitleBar
		wantNonClientRegion   bool
	}{
		{
			name:            "macOS keeps native traffic lights via hidden inset title bar",
			goos:            "darwin",
			wantFrameless:   false,
			wantMacTitleBar: application.MacTitleBarHiddenInset,
		},
		{
			name:                "windows uses frameless with native non-client regions",
			goos:                "windows",
			wantFrameless:       true,
			wantNonClientRegion: true,
		},
		{
			name:          "linux uses frameless",
			goos:          "linux",
			wantFrameless: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			opts := mainWindowOptions(tt.goos)
			if opts.Frameless != tt.wantFrameless {
				t.Fatalf("Frameless = %v, want %v", opts.Frameless, tt.wantFrameless)
			}
			if opts.Mac.TitleBar != tt.wantMacTitleBar {
				t.Fatalf("Mac.TitleBar = %+v, want %+v", opts.Mac.TitleBar, tt.wantMacTitleBar)
			}
			if opts.Windows.NonClientRegionSupport != tt.wantNonClientRegion {
				t.Fatalf("Windows.NonClientRegionSupport = %v, want %v", opts.Windows.NonClientRegionSupport, tt.wantNonClientRegion)
			}
			if opts.Title != "OpenScout" {
				t.Fatalf("Title = %q, want OpenScout", opts.Title)
			}
			if opts.Width != 1440 || opts.Height != 900 || opts.MinWidth != 1024 || opts.MinHeight != 680 {
				t.Fatalf("unexpected window dimensions: %dx%d min %dx%d", opts.Width, opts.Height, opts.MinWidth, opts.MinHeight)
			}
		})
	}
}
