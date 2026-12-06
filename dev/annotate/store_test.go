package annotate

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/jrschumacher/wails-kit/errors"
)

func anchor() Anchor {
	return Anchor{
		Page:    Page{URL: "wails://localhost/settings", Title: "Settings", Viewport: Size{W: 1000, H: 700}},
		Targets: []Target{{Selector: "main > button.save", Source: "src/Settings.tsx:40", Tag: "button", Text: "Save", Box: Box{X: 10, Y: 20, W: 80, H: 28}}},
	}
}

func TestOpenReplyResolve(t *testing.T) {
	s := NewStore(t.TempDir())
	th, err := s.Open(anchor(), "  too much padding  ")
	if err != nil {
		t.Fatal(err)
	}
	if th.ID != "0001" || th.N != 1 || th.Turn != TurnAgent || len(th.Comments) != 1 {
		t.Fatalf("opened %+v", th)
	}
	if th.Comments[0].Body != "too much padding" || th.Comments[0].Author != User {
		t.Fatalf("comment %+v", th.Comments[0])
	}
	if th.Anchor.Targets[0].Source != "src/Settings.tsx:40" {
		t.Fatalf("anchor %+v", th.Anchor)
	}

	th, err = s.Reply(th.ID, Agent, "Halved it in Settings.tsx:40")
	if err != nil {
		t.Fatal(err)
	}
	if th.Turn != TurnUser || len(th.Comments) != 2 || th.Comments[1].ID != "002-agent" {
		t.Fatalf("after agent reply %+v", th)
	}

	th, err = s.Resolve(th.ID)
	if err != nil || th.Turn != TurnResolved || th.ResolvedAt == nil {
		t.Fatalf("resolve: %+v %v", th, err)
	}
	if _, err := s.Reply(th.ID, Agent, "one more thing"); !errors.IsCode(err, ErrResolved) {
		t.Fatalf("agent reply to resolved: %v", err)
	}

	// The developer's reply reopens it and hands it back to the agent.
	th, err = s.Reply(th.ID, User, "actually, not quite")
	if err != nil || th.Turn != TurnAgent || th.ResolvedAt != nil {
		t.Fatalf("user reply to resolved: %+v %v", th, err)
	}

	th, _ = s.Resolve(th.ID)
	th, err = s.Reopen(th.ID)
	if err != nil || th.Turn != TurnAgent {
		t.Fatalf("reopen: %+v %v", th, err)
	}
}

func TestNumbersAndList(t *testing.T) {
	s := NewStore(t.TempDir())
	for i := range 3 {
		if _, err := s.Open(anchor(), "note"); err != nil {
			t.Fatal(i, err)
		}
	}
	list, err := s.List()
	if err != nil || len(list) != 3 || list[2].ID != "0003" {
		t.Fatalf("list %v %v", list, err)
	}
}

func TestGitignore(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".feedback")
	s := NewStore(dir)
	if _, err := s.Open(anchor(), "x"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if err != nil || !strings.Contains(string(data), "*") {
		t.Fatalf(".gitignore: %q %v", data, err)
	}
}

func TestEmptyStore(t *testing.T) {
	s := NewStore(filepath.Join(t.TempDir(), "missing"))
	list, err := s.List()
	if err != nil || len(list) != 0 {
		t.Fatalf("%v %v", list, err)
	}
	if _, err := s.Fingerprint(); err != nil {
		t.Fatal(err)
	}
}

func TestValidation(t *testing.T) {
	s := NewStore(t.TempDir())
	if _, err := s.Open(anchor(), "   "); !errors.IsCode(err, ErrInvalid) {
		t.Errorf("empty body: %v", err)
	}
	if _, err := s.Open(Anchor{}, "x"); !errors.IsCode(err, ErrInvalid) {
		t.Errorf("no targets: %v", err)
	}
	a := anchor()
	a.Targets[0].Selector = ""
	if _, err := s.Open(a, "x"); !errors.IsCode(err, ErrInvalid) {
		t.Errorf("no selector: %v", err)
	}
	if _, err := s.Open(anchor(), strings.Repeat("x", MaxBody+1)); !errors.IsCode(err, ErrInvalid) {
		t.Errorf("long body: %v", err)
	}
	for _, id := range []string{"", "../x", "0001/..", "abc", "1234567890"} {
		if _, err := s.Get(id); !errors.IsCode(err, ErrNotFound) {
			t.Errorf("Get(%q): %v", id, err)
		}
	}
	if _, err := s.Reply("0042", Agent, "x"); !errors.IsCode(err, ErrNotFound) {
		t.Errorf("missing thread: %v", err)
	}
	th, _ := s.Open(anchor(), "x")
	if _, err := s.Reply(th.ID, Author("bot"), "x"); !errors.IsCode(err, ErrInvalid) {
		t.Errorf("unknown author: %v", err)
	}
}

// Two stores on one directory stand for the app and the MCP server.
func TestTwoWriters(t *testing.T) {
	dir := t.TempDir()
	app, agent := NewStore(dir), NewStore(dir)
	th, err := app.Open(anchor(), "first")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(2)
		go func() { defer wg.Done(); _, _ = app.Reply(th.ID, User, "user") }()
		go func() { defer wg.Done(); _, _ = agent.Reply(th.ID, Agent, "agent") }()
	}
	var opened sync.WaitGroup
	for range 10 {
		opened.Add(2)
		go func() { defer opened.Done(); _, _ = app.Open(anchor(), "a") }()
		go func() { defer opened.Done(); _, _ = agent.Open(anchor(), "b") }()
	}
	wg.Wait()
	opened.Wait()
	got, err := app.Get(th.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Comments) != 41 {
		t.Fatalf("comments: got %d, want 41", len(got.Comments))
	}
	list, _ := app.List()
	if len(list) != 21 {
		t.Fatalf("threads: got %d, want 21", len(list))
	}
	entries, _ := os.ReadDir(filepath.Join(dir, "threads"))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			t.Errorf("left behind %s", e.Name())
		}
	}
}

func TestFingerprint(t *testing.T) {
	s := NewStore(t.TempDir())
	a, _ := s.Fingerprint()
	th, _ := s.Open(anchor(), "x")
	b, _ := s.Fingerprint()
	_, _ = s.Reply(th.ID, Agent, "y")
	c, _ := s.Fingerprint()
	_, _ = s.Resolve(th.ID)
	d, _ := s.Fingerprint()
	if a == b || b == c || c == d {
		t.Fatalf("fingerprints didn't move: %s %s %s %s", a, b, c, d)
	}
	e, _ := s.Fingerprint()
	if d != e {
		t.Fatal("fingerprint moved without a change")
	}
}

func TestFindDir(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte("module x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	deep := filepath.Join(root, "build", "bin")
	if err := os.MkdirAll(deep, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := FindDir(deep); got != filepath.Join(root, DirName) {
		t.Fatalf("FindDir = %s", got)
	}
}
