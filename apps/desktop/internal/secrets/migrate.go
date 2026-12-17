package secrets

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

// MigrateLegacyDataDir re-encrypts <dataDir>/secrets.json from the legacy file
// master key to the OS keyring master key. It is idempotent and never
// overwrites files it cannot decrypt.
func MigrateLegacyDataDir(dataDir string) error {
	return MigrateLegacyDataDirWithKeyring(dataDir, SystemKeyring{})
}

// MigrateLegacyDataDirWithKeyring is MigrateLegacyDataDir with an injectable
// keyring (used by tests to avoid touching the real OS keyring).
func MigrateLegacyDataDirWithKeyring(dataDir string, kr Keyring) error {
	if kr == nil {
		return errKeyringUnavailable()
	}
	return migrateLegacyDataDir(dataDir, NewKeyringProvider(kr))
}

func migrateLegacyDataDir(dataDir string, provider MasterKeyProvider) error {
	secretsPath := filepath.Join(dataDir, "secrets.json")
	if _, err := os.Stat(secretsPath); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return errUnreadable()
	}

	doc, err := loadDocument(secretsPath)
	if err != nil {
		return err
	}
	if len(doc.Secrets) == 0 {
		return nil
	}

	if provider == nil || !provider.IsAvailable() {
		return errKeyringUnavailable()
	}
	newKey, err := provider.Key(context.Background())
	if err != nil || len(newKey) != KeyBytes {
		return errKeyringUnavailable()
	}

	// Idempotency: if every value already decrypts with the keyring key the
	// migration has run before.
	if allDecrypt(doc, newKey) {
		return nil
	}

	keyPath := SecretKeyFilePath(dataDir)
	keyRaw, err := os.ReadFile(keyPath)
	if err != nil {
		return errInvalidKey()
	}
	oldKey, err := decodeKey(string(keyRaw))
	if err != nil {
		return err
	}

	migrated := &document{Version: fileVersion, Secrets: make(map[string]string, len(doc.Secrets))}
	for id, encoded := range doc.Secrets {
		plain, err := decrypt(oldKey, encoded)
		if err != nil {
			return errUnreadable()
		}
		reencrypted, err := encrypt(newKey, []byte(plain))
		if err != nil {
			return errUnwritable()
		}
		migrated.Secrets[id] = reencrypted
	}
	return writeDocument(secretsPath, migrated)
}

func allDecrypt(doc *document, key []byte) bool {
	for _, encoded := range doc.Secrets {
		if _, err := decrypt(key, encoded); err != nil {
			return false
		}
	}
	return true
}
