package annotate

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/jrschumacher/wails-kit/errors"
	"github.com/jrschumacher/wails-kit/events"
)

// DirName is the store's directory in the project when no other is given.
const DirName = ".feedback"

// FindDir returns the .feedback directory for the project that start is in:
// beside the nearest go.mod at or above start, or in start when there is none.
// The app and the MCP server both call it, so both find the same directory as
// long as they run somewhere inside the project.
func FindDir(start string) string {
	abs, err := filepath.Abs(start)
	if err != nil {
		abs = start
	}
	for dir := abs; ; {
		if exists(filepath.Join(dir, "go.mod")) {
			return filepath.Join(dir, DirName)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return filepath.Join(abs, DirName)
		}
		dir = parent
	}
}

// Service watches the store and tells the app's windows when the threads
// change, whoever changed them. Its Bindings are what the overlay calls.
type Service struct {
	store    *Store
	emitter  *events.Emitter
	interval time.Duration

	mu     sync.Mutex
	last   string
	cancel context.CancelFunc
	done   chan struct{}
}

// ServiceOption configures a Service.
type ServiceOption func(*Service)

// WithDir sets the store's directory. The default is FindDir from the
// working directory.
func WithDir(dir string) ServiceOption {
	return func(s *Service) { s.store = NewStore(dir) }
}

// WithEmitter sets the emitter for annotate:changed.
func WithEmitter(e *events.Emitter) ServiceOption {
	return func(s *Service) { s.emitter = e }
}

// WithPollInterval sets how often the store is checked for changes the app
// didn't make (the agent's replies). Default 500 ms.
func WithPollInterval(d time.Duration) ServiceOption {
	return func(s *Service) {
		if d > 0 {
			s.interval = d
		}
	}
}

// NewService returns a service. Nothing is read or written until it starts
// or the overlay calls it.
func NewService(opts ...ServiceOption) (*Service, error) {
	s := &Service{interval: 500 * time.Millisecond}
	for _, opt := range opts {
		opt(s)
	}
	if s.store == nil {
		wd, err := os.Getwd()
		if err != nil {
			return nil, errors.Wrap(ErrStorage, "find the working directory", err)
		}
		s.store = NewStore(FindDir(wd))
	}
	return s, nil
}

// Store is the service's store.
func (s *Service) Store() *Store { return s.store }

// OnStartup starts watching the store. It satisfies lifecycle.Service.
func (s *Service) OnStartup(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancel != nil {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.done = make(chan struct{})
	s.last, _ = s.store.Fingerprint()
	go s.watch(ctx, s.done)
	return nil
}

// OnShutdown stops watching. It satisfies lifecycle.Service.
func (s *Service) OnShutdown() error {
	s.mu.Lock()
	cancel, done := s.cancel, s.done
	s.cancel, s.done = nil, nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
	return nil
}

func (s *Service) watch(ctx context.Context, done chan struct{}) {
	defer close(done)
	tick := time.NewTicker(s.interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.check()
		}
	}
}

// check emits annotate:changed when the store's fingerprint moved.
func (s *Service) check() {
	fp, err := s.store.Fingerprint()
	if err != nil {
		return
	}
	s.mu.Lock()
	changed := fp != s.last
	s.last = fp
	s.mu.Unlock()
	if !changed || s.emitter == nil {
		return
	}
	threads, err := s.store.List()
	if err != nil {
		return
	}
	s.emitter.Emit(EventChanged, Changed{Threads: threads})
}

// Bindings is the part of the service the overlay calls. Register it, not
// the Service:
//
//	application.NewService(svc.Bindings())
type Bindings struct {
	svc *Service
}

// Bindings returns the overlay's view of the service.
func (s *Service) Bindings() *Bindings { return &Bindings{svc: s} }

// Threads returns every thread, oldest first.
func (b *Bindings) Threads() ([]Thread, error) {
	threads, err := b.svc.store.List()
	if threads == nil {
		threads = []Thread{}
	}
	return threads, err
}

// Open starts a thread with the developer's comment.
func (b *Bindings) Open(anchor Anchor, body string) (Thread, error) {
	return after(b.svc, func() (Thread, error) { return b.svc.store.Open(anchor, body) })
}

// Reply adds the developer's comment to a thread, reopening it if resolved.
func (b *Bindings) Reply(id, body string) (Thread, error) {
	return after(b.svc, func() (Thread, error) { return b.svc.store.Reply(id, User, body) })
}

// Resolve marks a thread resolved.
func (b *Bindings) Resolve(id string) (Thread, error) {
	return after(b.svc, func() (Thread, error) { return b.svc.store.Resolve(id) })
}

// Reopen takes a resolved thread back.
func (b *Bindings) Reopen(id string) (Thread, error) {
	return after(b.svc, func() (Thread, error) { return b.svc.store.Reopen(id) })
}

// after runs a write and tells every window at once, rather than at the next
// poll, so the other windows don't lag the one that wrote.
func after(s *Service, write func() (Thread, error)) (Thread, error) {
	t, err := write()
	if err == nil {
		s.check()
	}
	return t, err
}
