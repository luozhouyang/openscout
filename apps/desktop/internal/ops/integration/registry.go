package integration

import "strings"

// Registry maps platform names to channel adapters.
type Registry struct {
	adapters map[string]ChannelAdapter
}

// NewRegistry creates a registry from the supplied adapters. Nil adapters are
// ignored.
func NewRegistry(adapters ...ChannelAdapter) *Registry {
	r := &Registry{adapters: make(map[string]ChannelAdapter, len(adapters))}
	for _, adapter := range adapters {
		if adapter == nil {
			continue
		}
		key := normalizePlatform(adapter.Platform())
		if key == "" {
			continue
		}
		r.adapters[key] = adapter
	}
	return r
}

// Get returns the adapter registered for a platform.
func (r *Registry) Get(platform string) (ChannelAdapter, bool) {
	if r == nil {
		return nil, false
	}
	adapter, ok := r.adapters[normalizePlatform(platform)]
	return adapter, ok
}

// Capabilities returns the capability matrix for a platform.
func (r *Registry) Capabilities(platform string) (Capabilities, bool) {
	adapter, ok := r.Get(platform)
	if !ok {
		return Capabilities{}, false
	}
	return adapter.Capabilities(), true
}

func normalizePlatform(platform string) string {
	return strings.ToLower(strings.TrimSpace(platform))
}
