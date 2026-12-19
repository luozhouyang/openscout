package cache

import "time"

type TTLClass string

const (
	TTLReference TTLClass = "reference"
	TTLLong      TTLClass = "long"
	TTLMedium    TTLClass = "medium"
	TTLShort     TTLClass = "short"
	TTLRealtime  TTLClass = "realtime"
)

type Policy struct {
	Cacheable bool
	Class     TTLClass
	TTL       time.Duration
	NoExpire  bool
}

func (p Policy) ExpiresAt(storedAt time.Time) *time.Time {
	if !p.Cacheable || p.NoExpire {
		return nil
	}
	expires := storedAt.Add(p.TTL).UTC()
	return &expires
}

type PolicyRequest struct {
	ProviderID string
	CategoryID string
	Operation  string
	Target     string
}

type PolicyResolver interface {
	ResolvePolicy(req PolicyRequest) Policy
}
