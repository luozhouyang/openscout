package files

import (
	"os"
	"path/filepath"

	"github.com/google/renameio/v2"
)

// WriteAtomic atomically writes data to path, creating parent directories when
// missing. Existing files are replaced atomically via renameio and receive the
// requested permissions.
func WriteAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	file, err := renameio.NewPendingFile(path, renameio.WithStaticPermissions(perm))
	if err != nil {
		return err
	}
	defer file.Cleanup()
	if _, err := file.Write(data); err != nil {
		return err
	}
	return file.CloseAtomicallyReplace()
}
