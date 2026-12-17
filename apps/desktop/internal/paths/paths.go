package paths

import (
	"os"
	"path/filepath"
)

type Paths struct {
	UserData    string
	Database    string
	Files       string
	Images      string
	Exports     string
	Reports     string
	Attachments string
	Logs        string
	Cache       string
	Skills      string
}

func Resolve(goos string, env map[string]string, home string) Paths {
	var userData string
	switch goos {
	case "darwin":
		userData = filepath.Join(home, "Library", "Application Support", "OpenScout")
	case "windows":
		appData := env["APPDATA"]
		if appData == "" {
			appData = filepath.Join(home, "AppData", "Roaming")
		}
		userData = filepath.Join(appData, "OpenScout")
	default:
		xdg := env["XDG_DATA_HOME"]
		if xdg == "" {
			xdg = filepath.Join(home, ".local", "share")
		}
		userData = filepath.Join(xdg, "openscout")
	}
	files := filepath.Join(userData, "files")
	return Paths{
		UserData:    userData,
		Database:    filepath.Join(userData, "database"),
		Files:       files,
		Images:      filepath.Join(files, "product-images"),
		Exports:     filepath.Join(files, "exports"),
		Reports:     filepath.Join(files, "reports"),
		Attachments: filepath.Join(files, "attachments"),
		Logs:        filepath.Join(userData, "logs"),
		Cache:       filepath.Join(userData, "cache"),
		Skills:      filepath.Join(userData, "skills"),
	}
}

func Ensure(p Paths) error {
	for _, dir := range []string{
		p.UserData, p.Database, filepath.Join(p.Database, "backups"), p.Files, p.Images,
		p.Exports, p.Reports, p.Attachments, p.Logs, p.Cache, p.Skills,
	} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	return nil
}