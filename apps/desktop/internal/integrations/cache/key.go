package cache

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
)

const KeyVersion = "ck1"

type KeyDescriptor struct {
	ProviderID      string
	AdapterVersion  string
	ConnectionID    string
	CredentialScope string
	Operation       string
	Target          string
	SchemaVersion   string
	Input           any
}

func BuildKey(desc KeyDescriptor) (string, error) {
	required := map[string]string{
		"providerId": desc.ProviderID, "adapterVersion": desc.AdapterVersion,
		"connectionId": desc.ConnectionID, "credentialScope": desc.CredentialScope,
		"operation": desc.Operation, "target": desc.Target,
	}
	for name, value := range required {
		if strings.TrimSpace(value) == "" {
			return "", fmt.Errorf("cache key: %s is required", name)
		}
	}
	envelope := map[string]any{
		"keyVersion": KeyVersion, "providerId": desc.ProviderID,
		"adapterVersion": desc.AdapterVersion, "connectionId": desc.ConnectionID,
		"credentialScope": desc.CredentialScope, "operation": desc.Operation,
		"target": desc.Target, "schemaVersion": desc.SchemaVersion, "input": desc.Input,
	}
	canonical, err := CanonicalJSON(envelope)
	if err != nil {
		return "", fmt.Errorf("cache key canonicalize: %w", err)
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:]), nil
}

func CanonicalJSON(value any) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	if err := writeCanonical(&buf, decoded); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writeCanonical(buf *bytes.Buffer, value any) error {
	switch typed := value.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		if typed {
			buf.WriteString("true")
		} else {
			buf.WriteString("false")
		}
	case string:
		encoded, err := json.Marshal(typed)
		if err != nil {
			return err
		}
		buf.Write(encoded)
	case json.Number:
		normalized, err := canonicalNumber(string(typed))
		if err != nil {
			return err
		}
		buf.WriteString(normalized)
	case []any:
		buf.WriteByte('[')
		for i, item := range typed {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeCanonical(buf, item); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		buf.WriteByte('{')
		for i, key := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			encodedKey, _ := json.Marshal(key)
			buf.Write(encodedKey)
			buf.WriteByte(':')
			if err := writeCanonical(buf, typed[key]); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	default:
		return fmt.Errorf("cache key: unsupported canonical value %T", value)
	}
	return nil
}

func canonicalNumber(raw string) (string, error) {
	if !strings.ContainsAny(raw, ".eE") {
		n := new(big.Int)
		if _, ok := n.SetString(raw, 10); !ok {
			return "", fmt.Errorf("cache key: invalid number %q", raw)
		}
		return n.String(), nil
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return "", fmt.Errorf("cache key: invalid number %q", raw)
	}
	return strconv.FormatFloat(f, 'g', -1, 64), nil
}
