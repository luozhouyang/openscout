package events

import "testing"

type captureSink struct {
	name    string
	payload any
}

func (c *captureSink) Emit(name string, payload any) {
	c.name = name
	c.payload = payload
}

func TestNopSink(t *testing.T) {
	NopSink{}.Emit("x", nil)
}

func TestCaptureSink(t *testing.T) {
	var s Sink = &captureSink{}
	s.Emit("research.task.updated", map[string]any{"id": "t1"})
	c := s.(*captureSink)
	if c.name != "research.task.updated" {
		t.Fatalf("unexpected event: %s", c.name)
	}
}