package app

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"sync"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/collection"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// Stoppable is implemented by components that need an ordered shutdown.
type Stoppable interface {
	Shutdown(context.Context) error
}

// Config holds the application configuration. Runtime wiring is opt-in so
// unit tests can construct an App without opening a database or binding ports.
type Config struct {
	Version         string
	Paths           paths.Paths
	EnableRuntime   bool
	ChannelPort     int
	ChannelDisabled bool
}

// SetDesktopFocusHandler registers the callback invoked when the extension
// asks the desktop app to reveal itself (the "switch to desktop app" action).
func (a *App) SetDesktopFocusHandler(handler func()) {
	a.mu.Lock()
	a.desktopFocusHandler = handler
	a.mu.Unlock()
}

func (a *App) handleDesktopFocus(_ context.Context, _ channel.MessageEnvelope) error {
	a.mu.Lock()
	handler := a.desktopFocusHandler
	a.mu.Unlock()
	if handler != nil {
		handler()
	}
	return nil
}

// App owns the application lifecycle and fan-out event sink.
type App struct {
	cfg Config

	mu       sync.Mutex
	stoppers []Stoppable
	sinks    []events.Sink

	db                  *sql.DB
	engine              *taskengine.Engine
	scheduler           *taskengine.Scheduler
	channel             *channel.Server
	collector           *collection.Runner
	desktopFocusHandler func()

	shutdownOnce sync.Once
	shutdownErr  error
}

// New creates an App and prepares its data directories when paths are
// configured.
func New(cfg Config) (*App, error) {
	if cfg.Paths.UserData != "" {
		if err := paths.Ensure(cfg.Paths); err != nil {
			return nil, fmt.Errorf("app: ensure data paths: %w", err)
		}
	}
	a := &App{cfg: cfg}
	if !cfg.EnableRuntime || cfg.Paths.UserData == "" {
		return a, nil
	}
	if err := a.initRuntime(); err != nil {
		_ = a.Shutdown(context.Background())
		return nil, err
	}
	return a, nil
}

func (a *App) initRuntime() error {
	db, err := database.Open(filepath.Join(a.cfg.Paths.Database, "openscout.db"))
	if err != nil {
		return fmt.Errorf("app: open database: %w", err)
	}
	a.db = db
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		a.db = nil
		return fmt.Errorf("app: migrate database: %w", err)
	}

	engine, err := taskengine.New(context.Background(), db, a)
	if err != nil {
		_ = db.Close()
		a.db = nil
		return fmt.Errorf("app: init task engine: %w", err)
	}
	a.engine = engine

	port := a.cfg.ChannelPort
	if port <= 0 {
		port = 47831
	}
	if !a.cfg.ChannelDisabled {
		statePath := channel.DefaultStatePath(a.cfg.Paths.UserData)
		state := channel.NewStateStore(statePath)
		collector := collection.NewRunner(collection.Options{DB: db, Engine: engine})
		a.collector = collector
		features := channel.DefaultFeatures()
		router := channel.NewRouter(channel.RouterDeps{
			DesktopFocus: channel.MessageHandlerFunc(a.handleDesktopFocus),
			Collect:      channel.MessageHandlerFunc(collector.HandleCollectResult),
			Quick:        channel.MessageHandlerFunc(collector.HandleQuick),
			Session:      channel.MessageHandlerFunc(collector.HandleSession),
			Social:       channel.MessageHandlerFunc(collector.HandleSocial),
			TaskEvents:   channel.MessageHandlerFunc(collector.HandleTaskEvent),
			CommandAck:   channel.MessageHandlerFunc(collector.HandleCommandAck),
			Business:     channel.BusinessHandlerFunc(collector.HandleBusinessMessage),
			Events:       a,
			Features:     features,
		})
		server := channel.NewServer(channel.Options{
			Host:     "127.0.0.1",
			Port:     port,
			Version:  a.cfg.Version,
			Events:   a,
			Router:   router,
			State:    state,
			Features: features,
		})
		collector.SetTransport(server)
		engine.SetCommandTransport(server)
		engine.SetHandlers(taskengine.HandlerFuncs{
			Collection:       collector.RunCollection,
			CollectionIngest: collector.HandleCollectionIngest,
		})
		a.channel = server
	}
	a.scheduler = taskengine.NewSchedulerWithOptions(engine, taskengine.SchedulerOptions{
		Connected: func() bool {
			return a.channel == nil || a.channel.Status().Connected
		},
	})
	a.AddStopper(stoppableFunc(func(ctx context.Context) error {
		if a.scheduler != nil {
			return a.scheduler.Stop(ctx)
		}
		return nil
	}))
	if a.channel != nil {
		server := a.channel
		a.AddStopper(stoppableFunc(func(ctx context.Context) error { return server.Stop(ctx) }))
	}
	a.AddStopper(stoppableFunc(func(ctx context.Context) error { return engine.Stop(ctx) }))
	a.AddStopper(stoppableFunc(func(context.Context) error { return db.Close() }))
	return nil
}

type stoppableFunc func(context.Context) error

func (f stoppableFunc) Shutdown(ctx context.Context) error { return f(ctx) }

// DB returns the opened database, if runtime wiring is enabled.
func (a *App) DB() *sql.DB { return a.db }

// TaskEngine returns the task engine, if runtime wiring is enabled.
func (a *App) TaskEngine() *taskengine.Engine { return a.engine }

// Channel returns the extension channel server, if enabled.
func (a *App) Channel() *channel.Server { return a.channel }

// Collector returns the collection runner used for extension dispatch.
func (a *App) Collector() *collection.Runner { return a.collector }

// Scheduler returns the tracking refresh scheduler, if runtime wiring is enabled.
func (a *App) Scheduler() *taskengine.Scheduler { return a.scheduler }

// Config returns the configuration the app was created with.
func (a *App) Config() Config {
	return a.cfg
}

// AddStopper registers a component to stop during Shutdown. Stoppers run in
// the order they were added.
func (a *App) AddStopper(s Stoppable) {
	if s == nil {
		return
	}
	a.mu.Lock()
	a.stoppers = append(a.stoppers, s)
	a.mu.Unlock()
}

// AddSink registers an event sink that receives events emitted by the app.
func (a *App) AddSink(s events.Sink) {
	if s == nil {
		return
	}
	a.mu.Lock()
	a.sinks = append(a.sinks, s)
	a.mu.Unlock()
}

// Emit fans an event out to all registered sinks.
func (a *App) Emit(name string, payload any) {
	a.mu.Lock()
	sinks := append([]events.Sink(nil), a.sinks...)
	a.mu.Unlock()
	for _, sink := range sinks {
		sink.Emit(name, payload)
	}
}

// Start starts the application lifecycle and runtime components.
func (a *App) Start(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if a.engine != nil {
		if err := a.engine.Start(ctx); err != nil {
			return fmt.Errorf("app: start task engine: %w", err)
		}
	}
	if a.channel != nil {
		if err := a.channel.Start(ctx); err != nil {
			if a.engine != nil {
				_ = a.engine.Stop(context.Background())
			}
			return fmt.Errorf("app: start channel server: %w", err)
		}
	}
	if a.scheduler != nil {
		a.scheduler.Start()
	}
	return nil
}

// Shutdown stops all registered components in registration order. It is safe
// to call more than once; only the first call runs the stoppers. If several
// stoppers fail, the first error is returned while the remaining stoppers
// still run.
func (a *App) Shutdown(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	a.shutdownOnce.Do(func() {
		a.mu.Lock()
		stoppers := append([]Stoppable(nil), a.stoppers...)
		a.mu.Unlock()
		var firstErr error
		for _, s := range stoppers {
			if err := s.Shutdown(ctx); err != nil && firstErr == nil {
				firstErr = err
			}
		}
		a.shutdownErr = firstErr
	})
	return a.shutdownErr
}
