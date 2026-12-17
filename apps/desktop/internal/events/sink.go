package events

type Sink interface {
	Emit(name string, payload any)
}

type NopSink struct{}

func (NopSink) Emit(string, any) {}