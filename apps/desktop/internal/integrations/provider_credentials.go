package integrations

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
)

func hasCredentialField(provider catalog.Provider, key string) bool {
	for _, field := range provider.Auth.Fields {
		if field.Key == key {
			return true
		}
	}
	return false
}

func credentialFieldKeys(provider catalog.Provider) []string {
	if len(provider.Auth.Fields) == 0 {
		return []string{"apiKey"}
	}
	keys := make([]string, 0, len(provider.Auth.Fields))
	for _, field := range provider.Auth.Fields {
		keys = append(keys, field.Key)
	}
	return keys
}

func normalizeCredentialInput(provider catalog.Provider, apiKey *string, input map[string]string) (map[string]string, error) {
	values := make(map[string]string, len(input)+1)
	for rawKey, rawValue := range input {
		key := strings.TrimSpace(rawKey)
		value := strings.TrimSpace(rawValue)
		if key == "" {
			if value != "" {
				return nil, invalidInput("credential field key is required")
			}
			continue
		}
		if !hasCredentialField(provider, key) {
			return nil, invalidInput(fmt.Sprintf("unknown credential field %q", key))
		}
		if value == "" {
			continue
		}
		values[key] = value
	}
	if apiKey != nil {
		value := strings.TrimSpace(*apiKey)
		if value != "" {
			key := "apiKey"
			if !hasCredentialField(provider, key) && len(provider.Auth.Fields) == 1 {
				key = provider.Auth.Fields[0].Key
			}
			if !hasCredentialField(provider, key) {
				return nil, invalidInput("unknown credential field apiKey")
			}
			values[key] = value
		}
	}
	return values, nil
}

func loadProviderCredentials(ctx context.Context, credentials CredentialService, connectionID string, provider catalog.Provider) (map[string]string, error) {
	values := make(map[string]string)
	for _, key := range credentialFieldKeys(provider) {
		value, err := credentials.Get(ctx, connectionID, key)
		if err != nil {
			return nil, err
		}
		value = strings.TrimSpace(value)
		if value != "" {
			values[key] = value
		}
	}
	return values, nil
}

func missingRequiredCredentialFields(provider catalog.Provider, values map[string]string) []string {
	if len(provider.Auth.Fields) == 0 {
		if strings.TrimSpace(values["apiKey"]) == "" {
			return []string{"apiKey"}
		}
		return nil
	}
	var missing []string
	for _, field := range provider.Auth.Fields {
		if field.Required && strings.TrimSpace(values[field.Key]) == "" {
			missing = append(missing, field.Key)
		}
	}
	return missing
}

func credentialsConfigured(provider catalog.Provider, values map[string]string) bool {
	if len(values) == 0 {
		return false
	}
	return len(missingRequiredCredentialFields(provider, values)) == 0
}

func missingCredentialsError(provider catalog.Provider, missing []string) error {
	if len(missing) == 1 && missing[0] == "apiKey" {
		return apperr.New(CodeCredentialMissing, "integration API key is missing")
	}
	return apperr.New(CodeCredentialMissing, "integration credentials are missing: "+strings.Join(missing, ", "))
}

func missingCredentialsInputError(provider catalog.Provider, missing []string) error {
	if len(provider.Auth.Fields) == 1 && provider.Auth.Fields[0].Key == "apiKey" {
		return invalidInput("API key is required for a new connection")
	}
	return invalidInput("credentials are required for a new connection: missing " + strings.Join(missing, ", "))
}

func primaryCredential(values map[string]string) string {
	return strings.TrimSpace(values["apiKey"])
}

func credentialsFingerprint(provider catalog.Provider, values map[string]string) string {
	fingerprint := make(map[string]string, len(provider.Auth.Fields)+1)
	for _, key := range credentialFieldKeys(provider) {
		fingerprint[key] = values[key]
	}
	for key, value := range values {
		fingerprint[key] = value
	}
	encoded, err := json.Marshal(fingerprint)
	if err != nil {
		return strings.Join(credentialFieldKeys(provider), ",")
	}
	return string(encoded)
}
