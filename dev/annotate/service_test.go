package annotate

import (
	"context"
	"testing"
	"time"

	"github.com/jrschumacher/wails-kit/events"
)

func TestServiceEmits(t *testing.T) {
	dir := t.TempDir()
	mem := events.NewMemoryEmitter()
	svc, err := NewService(WithDir(dir), WithEmitter(events.NewEmitter(mem)), WithPollInterval(10*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.OnStartup(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = svc.OnShutdown() }()

	b := svc.Bindings()
	th, err := b.Open(anchor(), "x")
	if err != nil {
		t.Fatal(err)
	}
	// The write is announced at once, not at the next poll.
	last := mem.Last()
	if last == nil || last.Name != EventChanged || len(last.Data.(Changed).Threads) != 1 {
		t.Fatalf("after Open: %+v", last)
	}

	// A write from elsewhere (the MCP server) is found by the poll.
	if _, err := NewStore(dir).Reply(th.ID, Agent, "done"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		last = mem.Last()
		if ts := last.Data.(Changed).Threads; len(ts) == 1 && ts[0].Turn == TurnUser {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("agent reply not emitted: %+v", last)
		}
		time.Sleep(10 * time.Millisecond)
	}

	if _, err := b.Resolve(th.ID); err != nil {
		t.Fatal(err)
	}
	list, err := b.Threads()
	if err != nil || len(list) != 1 || list[0].Turn != TurnResolved {
		t.Fatalf("Threads: %+v %v", list, err)
	}
}

func TestBindingsEmptyList(t *testing.T) {
	svc, err := NewService(WithDir(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	list, err := svc.Bindings().Threads()
	if err != nil || list == nil {
		t.Fatalf("want an empty, non-nil list: %v %v", list, err)
	}
}
