package integrations

import "sync"

type callResult struct {
	result InvocationResult
	err    error
}

type callState struct {
	done chan struct{}
	res  callResult
}

type callGroup struct {
	mu    sync.Mutex
	calls map[string]*callState
}

func (g *callGroup) Do(key string, fn func() (InvocationResult, error)) (InvocationResult, error) {
	g.mu.Lock()
	if g.calls == nil {
		g.calls = make(map[string]*callState)
	}
	if state, ok := g.calls[key]; ok {
		g.mu.Unlock()
		<-state.done
		return state.res.result, state.res.err
	}
	state := &callState{done: make(chan struct{})}
	g.calls[key] = state
	g.mu.Unlock()

	state.res.result, state.res.err = fn()
	g.mu.Lock()
	delete(g.calls, key)
	g.mu.Unlock()
	close(state.done)
	return state.res.result, state.res.err
}
