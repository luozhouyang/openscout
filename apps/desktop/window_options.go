package main

import "github.com/wailsapp/wails/v3/pkg/application"

func mainWindowOptions(goos string) application.WebviewWindowOptions {
	options := application.WebviewWindowOptions{
		Title:            "OpenScout",
		Width:            1440,
		Height:           900,
		MinWidth:         1024,
		MinHeight:        680,
		BackgroundColour: application.NewRGB(15, 23, 42),
		URL:              "/",
	}

	switch goos {
	case "darwin":
		// Keep the native traffic lights while letting the web UI extend into
		// the title bar area.
		options.Mac.TitleBar = application.MacTitleBarHiddenInset
	case "windows":
		options.Frameless = true
		options.Windows.NonClientRegionSupport = true
	case "linux":
		options.Frameless = true
	}

	return options
}
