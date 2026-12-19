package integrations

import "sort"

type Registry struct {
	adapters map[string]ProviderAdapter
}

func NewRegistry(adapters ...ProviderAdapter) *Registry {
	registry := &Registry{adapters: make(map[string]ProviderAdapter, len(adapters))}
	for _, adapter := range adapters {
		if adapter != nil {
			registry.adapters[adapter.ProviderID()] = adapter
		}
	}
	return registry
}

func (r *Registry) Adapter(providerID string) (ProviderAdapter, bool) {
	if r == nil {
		return nil, false
	}
	adapter, ok := r.adapters[providerID]
	return adapter, ok
}

func (r *Registry) ProviderIDs() []string {
	if r == nil {
		return nil
	}
	ids := make([]string, 0, len(r.adapters))
	for id := range r.adapters {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}
