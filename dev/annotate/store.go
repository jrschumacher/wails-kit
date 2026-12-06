package annotate

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"hash/fnv"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jrschumacher/wails-kit/errors"
)

// Store reads and writes threads in a directory. Two processes write to it at
// once (the app and the MCP server), so nothing is ever edited in place:
//
//	<dir>/threads/0007/thread.json     the anchor, written once with the thread
//	<dir>/threads/0007/001-user.json   one file per comment, never changed
//	<dir>/threads/0007/002-agent.json
//	<dir>/threads/0007/resolved.json   present while the thread is resolved
//
// A thread is built in a hidden directory and renamed into place, and a
// comment is written to a hidden file and hard-linked to its name, so a
// reader never sees half of either and two writers never take the same name.
// Names starting with "." are ignored by readers.
type Store struct {
	dir string
	now func() time.Time
}

// NewStore returns a store in dir. The directory is created on first write,
// with a .gitignore that keeps it out of the project's history.
func NewStore(dir string) *Store {
	return &Store{dir: dir, now: time.Now}
}

// Dir is the store's directory.
func (s *Store) Dir() string { return s.dir }

func (s *Store) threadsDir() string { return filepath.Join(s.dir, "threads") }

func (s *Store) ensure() error {
	if err := os.MkdirAll(s.threadsDir(), 0o755); err != nil {
		return errors.Wrap(ErrStorage, "create the threads directory", err)
	}
	ignore := filepath.Join(s.dir, ".gitignore")
	if _, err := os.Stat(ignore); stderrors.Is(err, fs.ErrNotExist) {
		content := "# Comment threads from wails-kit's dev/annotate. Delete this file to commit them.\n*\n"
		if err := os.WriteFile(ignore, []byte(content), 0o644); err != nil {
			return errors.Wrap(ErrStorage, "write .gitignore", err)
		}
	}
	return nil
}

// Open starts a thread with the developer's first comment.
func (s *Store) Open(anchor Anchor, body string) (Thread, error) {
	body, err := cleanBody(body)
	if err != nil {
		return Thread{}, err
	}
	if err := checkAnchor(anchor); err != nil {
		return Thread{}, err
	}
	if err := s.ensure(); err != nil {
		return Thread{}, err
	}
	now := s.now().UTC()
	tmp, err := os.MkdirTemp(s.threadsDir(), ".new-")
	if err != nil {
		return Thread{}, errors.Wrap(ErrStorage, "create a thread", err)
	}
	defer func() { _ = os.RemoveAll(tmp) }() // gone already when the rename worked

	if err := writeJSON(filepath.Join(tmp, "thread.json"), threadFile{Anchor: anchor, CreatedAt: now}); err != nil {
		return Thread{}, err
	}
	if err := writeJSON(filepath.Join(tmp, "001-user.json"), commentFile{Author: User, Body: body, At: now}); err != nil {
		return Thread{}, err
	}
	n, err := s.highest()
	if err != nil {
		return Thread{}, err
	}
	// Renaming a directory onto an existing, non-empty one fails on every
	// platform, so a number another writer took is skipped, not overwritten.
	for range 100 {
		n++
		id := fmt.Sprintf("%04d", n)
		if err := os.Rename(tmp, filepath.Join(s.threadsDir(), id)); err == nil {
			return s.Get(id)
		} else if !exists(filepath.Join(s.threadsDir(), id)) {
			return Thread{}, errors.Wrap(ErrStorage, "create a thread", err)
		}
	}
	return Thread{}, errors.New(ErrStorage, "couldn't find a free thread number", nil)
}

// Reply adds a comment to a thread. The agent can't reply to a resolved
// thread; the developer's reply reopens it.
func (s *Store) Reply(id string, author Author, body string) (Thread, error) {
	if author != User && author != Agent {
		return Thread{}, errors.New(ErrInvalid, fmt.Sprintf("unknown author %q", author), nil)
	}
	body, err := cleanBody(body)
	if err != nil {
		return Thread{}, err
	}
	t, err := s.Get(id)
	if err != nil {
		return Thread{}, err
	}
	if t.ResolvedAt != nil {
		if author == Agent {
			return Thread{}, errors.New(ErrResolved, fmt.Sprintf("thread %s is resolved", id), nil)
		}
		if err := s.removeResolved(id); err != nil {
			return Thread{}, err
		}
	}
	if len(t.Comments) >= maxComments {
		return Thread{}, errors.New(ErrInvalid, fmt.Sprintf("thread %s has %d comments; start a new one", id, maxComments), nil)
	}
	dir := filepath.Join(s.threadsDir(), id)
	tmp, err := os.CreateTemp(dir, ".new-")
	if err != nil {
		return Thread{}, errors.Wrap(ErrStorage, "write a comment", err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	data, err := json.MarshalIndent(commentFile{Author: author, Body: body, At: s.now().UTC()}, "", "  ")
	if err == nil {
		_, err = tmp.Write(append(data, '\n'))
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return Thread{}, errors.Wrap(ErrStorage, "write a comment", err)
	}
	next := lastSeq(t.Comments)
	// A hard link fails when the name is taken, so two writers that pick
	// the same number can't overwrite each other: the loser takes the next.
	for range 100 {
		next++
		name := filepath.Join(dir, fmt.Sprintf("%03d-%s.json", next, author))
		if err := os.Link(tmpName, name); err == nil {
			return s.Get(id)
		} else if !stderrors.Is(err, fs.ErrExist) {
			return Thread{}, errors.Wrap(ErrStorage, "write a comment", err)
		}
	}
	return Thread{}, errors.New(ErrStorage, "couldn't find a free comment number", nil)
}

// Resolve marks a thread resolved. Only the developer resolves; the MCP
// server offers no way to.
func (s *Store) Resolve(id string) (Thread, error) {
	t, err := s.Get(id)
	if err != nil {
		return Thread{}, err
	}
	if t.ResolvedAt != nil {
		return t, nil
	}
	if err := writeJSON(filepath.Join(s.threadsDir(), id, "resolved.json"), resolvedFile{At: s.now().UTC()}); err != nil {
		return Thread{}, err
	}
	return s.Get(id)
}

// Reopen takes a resolved thread back to whoever's turn it was.
func (s *Store) Reopen(id string) (Thread, error) {
	if _, err := s.Get(id); err != nil {
		return Thread{}, err
	}
	if err := s.removeResolved(id); err != nil {
		return Thread{}, err
	}
	return s.Get(id)
}

func (s *Store) removeResolved(id string) error {
	err := os.Remove(filepath.Join(s.threadsDir(), id, "resolved.json"))
	if err != nil && !stderrors.Is(err, fs.ErrNotExist) {
		return errors.Wrap(ErrStorage, "reopen the thread", err)
	}
	return nil
}

// Get reads one thread.
func (s *Store) Get(id string) (Thread, error) {
	if !validID(id) {
		return Thread{}, errors.New(ErrNotFound, fmt.Sprintf("no thread %q", id), nil)
	}
	dir := filepath.Join(s.threadsDir(), id)
	var tf threadFile
	if err := readJSON(filepath.Join(dir, "thread.json"), &tf); err != nil {
		if stderrors.Is(err, fs.ErrNotExist) {
			return Thread{}, errors.New(ErrNotFound, fmt.Sprintf("no thread %q", id), nil)
		}
		return Thread{}, errors.Wrap(ErrStorage, "read thread "+id, err)
	}
	n, _ := strconv.Atoi(id)
	t := Thread{ID: id, N: n, Anchor: tf.Anchor, CreatedAt: tf.CreatedAt, Comments: []Comment{}}
	if t.Anchor.Targets == nil {
		t.Anchor.Targets = []Target{}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return Thread{}, errors.Wrap(ErrStorage, "read thread "+id, err)
	}
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".json") {
			continue
		}
		stem := strings.TrimSuffix(name, ".json")
		switch {
		case name == "resolved.json":
			var rf resolvedFile
			if err := readJSON(filepath.Join(dir, name), &rf); err == nil {
				at := rf.At
				t.ResolvedAt = &at
			}
		case seqOf(stem) > 0:
			var cf commentFile
			if err := readJSON(filepath.Join(dir, name), &cf); err != nil {
				continue // a file another writer is still linking can't be half-read, but a hand-edited one can be broken
			}
			t.Comments = append(t.Comments, Comment{ID: stem, Author: cf.Author, Body: cf.Body, At: cf.At})
		}
	}
	sort.Slice(t.Comments, func(i, j int) bool { return seqOf(t.Comments[i].ID) < seqOf(t.Comments[j].ID) })
	t.Turn = turnOf(t)
	return t, nil
}

func turnOf(t Thread) Turn {
	if t.ResolvedAt != nil {
		return TurnResolved
	}
	if len(t.Comments) > 0 && t.Comments[len(t.Comments)-1].Author == Agent {
		return TurnUser
	}
	return TurnAgent
}

// List reads every thread, oldest first.
func (s *Store) List() ([]Thread, error) {
	ids, err := s.ids()
	if err != nil {
		return nil, err
	}
	out := make([]Thread, 0, len(ids))
	for _, id := range ids {
		t, err := s.Get(id)
		if errors.IsCode(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, nil
}

func (s *Store) ids() ([]string, error) {
	entries, err := os.ReadDir(s.threadsDir())
	if stderrors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, errors.Wrap(ErrStorage, "read the threads directory", err)
	}
	var ids []string
	for _, e := range entries {
		if e.IsDir() && validID(e.Name()) {
			ids = append(ids, e.Name())
		}
	}
	sort.Slice(ids, func(i, j int) bool {
		a, _ := strconv.Atoi(ids[i])
		b, _ := strconv.Atoi(ids[j])
		return a < b
	})
	return ids, nil
}

func (s *Store) highest() (int, error) {
	ids, err := s.ids()
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	return strconv.Atoi(ids[len(ids)-1])
}

// Fingerprint changes whenever a thread is added, commented on, resolved or
// reopened. It reads directory listings only, so it is cheap to poll.
func (s *Store) Fingerprint() (string, error) {
	ids, err := s.ids()
	if err != nil {
		return "", err
	}
	h := fnv.New64a()
	for _, id := range ids {
		entries, err := os.ReadDir(filepath.Join(s.threadsDir(), id))
		if err != nil {
			continue // removed between the listings
		}
		_, _ = h.Write([]byte(id + "/"))
		for _, e := range entries {
			if !strings.HasPrefix(e.Name(), ".") {
				_, _ = h.Write([]byte(e.Name() + ";"))
			}
		}
	}
	return strconv.FormatUint(h.Sum64(), 36), nil
}

type threadFile struct {
	Anchor    Anchor    `json:"anchor"`
	CreatedAt time.Time `json:"createdAt"`
}

type commentFile struct {
	Author Author    `json:"author"`
	Body   string    `json:"body"`
	At     time.Time `json:"at"`
}

type resolvedFile struct {
	At time.Time `json:"at"`
}

// writeJSON writes a file whole or not at all: to a hidden temporary file
// first, then renamed onto its name.
func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return errors.Wrap(ErrStorage, "encode "+filepath.Base(path), err)
	}
	var suffix [6]byte
	_, _ = rand.Read(suffix[:])
	tmp := filepath.Join(filepath.Dir(path), ".new-"+hex.EncodeToString(suffix[:]))
	if err := os.WriteFile(tmp, append(data, '\n'), 0o644); err != nil {
		return errors.Wrap(ErrStorage, "write "+filepath.Base(path), err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return errors.Wrap(ErrStorage, "write "+filepath.Base(path), err)
	}
	return nil
}

func readJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// validID accepts the directory names Open makes: digits only, so an ID from
// the frontend or the agent can't name a path outside the store.
func validID(id string) bool {
	if id == "" || len(id) > 9 {
		return false
	}
	for _, r := range id {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// seqOf reads the number in "002-agent"; 0 for any other name.
func seqOf(stem string) int {
	num, author, ok := strings.Cut(stem, "-")
	if !ok || (Author(author) != User && Author(author) != Agent) {
		return 0
	}
	n, err := strconv.Atoi(num)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

func lastSeq(comments []Comment) int {
	last := 0
	for _, c := range comments {
		last = max(last, seqOf(c.ID))
	}
	return last
}

func cleanBody(body string) (string, error) {
	body = strings.TrimSpace(body)
	if body == "" {
		return "", errors.New(ErrInvalid, "the comment is empty", nil)
	}
	if !utf8.ValidString(body) {
		return "", errors.New(ErrInvalid, "the comment isn't valid UTF-8", nil)
	}
	if len(body) > MaxBody {
		return "", errors.New(ErrInvalid, fmt.Sprintf("the comment is over %d bytes", MaxBody), nil)
	}
	return body, nil
}

func checkAnchor(a Anchor) error {
	if len(a.Targets) == 0 {
		return errors.New(ErrInvalid, "the comment points at no element", nil)
	}
	if len(a.Targets) > MaxTargets {
		return errors.New(ErrInvalid, fmt.Sprintf("the comment points at more than %d elements", MaxTargets), nil)
	}
	fields := []string{a.Page.URL, a.Page.Title, a.Window}
	for _, t := range a.Targets {
		if strings.TrimSpace(t.Selector) == "" {
			return errors.New(ErrInvalid, "an element has no selector", nil)
		}
		fields = append(fields, t.Selector, t.Source, t.Tag, t.Component, t.Text)
	}
	for _, f := range fields {
		if len(f) > maxField {
			return errors.New(ErrInvalid, fmt.Sprintf("a field is over %d bytes", maxField), nil)
		}
	}
	return nil
}
