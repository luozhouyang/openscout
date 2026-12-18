package connect

import (
	"context"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
)

// SecretStore is the encrypted secret storage used for connection credential
// bundles. *secrets.Store satisfies this interface.
type SecretStore interface {
	Get(ctx context.Context, id string) (string, error)
	Set(ctx context.Context, id, value string) error
	Delete(ctx context.Context, id string) error
}

// Config configures a connection flow Manager.
type Config struct {
	Registry    *integration.Registry
	Secrets     SecretStore
	Connections *store.Repository
	APIKeys     map[string]string
	Platforms   []string
	RedirectURI string
	ListenAddr  string
	FlowTTL     time.Duration
	Now         func() time.Time
}

// StartInput starts a new connection flow, optionally reconnecting an existing
// OAuth connection.
type StartInput struct {
	Platform              string
	AuthMethod            string
	Credentials           map[string]string
	ReconnectConnectionID string
}

// ContinueInput advances a pending connection flow.
type ContinueInput struct {
	FlowID         string
	Values         map[string]string
	SelectedOption string
}

// Step is the current state of a connection flow.
type Step struct {
	FlowID       string                  `json:"flowId,omitempty"`
	Platform     string                  `json:"platform,omitempty"`
	Status       string                  `json:"status"`   // awaiting_credentials | awaiting_oauth | awaiting_option | completed | failed | cancelled
	StepType     string                  `json:"stepType"` // credentials | oauth_authorize | select_option | completed | failed
	AuthorizeURL string                  `json:"authorizeUrl,omitempty"`
	Scopes       []string                `json:"scopes,omitempty"`
	Fields       []integration.AuthField `json:"fields,omitempty"`
	Options      []ShopOption            `json:"options,omitempty"`
	Connection   *store.Connection       `json:"connection,omitempty"`
	ErrorCode    string                  `json:"errorCode,omitempty"`
	ErrorMessage string                  `json:"errorMessage,omitempty"`
}

// ShopOption is one selectable shop discovered after OAuth authorization.
type ShopOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// StoredCredentialVerifier is optionally implemented by non-OAuth adapters to
// validate an already stored credential bundle during Verify.
type StoredCredentialVerifier interface {
	VerifyConnection(ctx context.Context, cred integration.ConnectionCredential) error
}

// ConnectionVerifier is an alias for StoredCredentialVerifier.
type ConnectionVerifier = StoredCredentialVerifier
