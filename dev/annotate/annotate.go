// Package annotate keeps the comment threads a developer leaves on elements of
// a running Wails app in dev, so a coding agent can read and answer them.
//
// The threads live as files in a directory in the project (.feedback by
// default). The app writes the developer's comments there through the
// Service's Bindings; the annotate-mcp command, which the agent's MCP client
// starts, writes the agent's replies. The files are the record and neither
// side needs the other to be running. See README.md.
package annotate

import (
	"time"

	"github.com/jrschumacher/wails-kit/errors"
)

// Error codes.
const (
	ErrNotFound errors.Code = "annotate_not_found"
	ErrInvalid  errors.Code = "annotate_invalid"
	ErrResolved errors.Code = "annotate_resolved"
	ErrStorage  errors.Code = "annotate_storage"
)

func init() {
	errors.RegisterMessages(map[errors.Code]string{
		ErrNotFound: "That comment thread is no longer there",
		ErrInvalid:  "The comment couldn't be saved",
		ErrResolved: "That comment thread is resolved",
		ErrStorage:  "Couldn't read or write the comment threads",
	})
}

// EventChanged is emitted with a Changed payload whenever the threads on disk
// change, whoever changed them.
const EventChanged = "annotate:changed"

// Changed is the payload of EventChanged: every thread, as Threads returns them.
type Changed struct {
	Threads []Thread `json:"threads"`
}

// Author says who wrote a comment.
type Author string

const (
	// User is the developer, commenting in the running app.
	User Author = "user"
	// Agent is the coding agent, replying through the MCP server.
	Agent Author = "agent"
)

// Turn says whose move a thread is waiting on.
type Turn string

const (
	// TurnAgent: the developer wrote last and the agent hasn't answered.
	TurnAgent Turn = "agent"
	// TurnUser: the agent wrote last; the developer resolves or replies.
	TurnUser Turn = "user"
	// TurnResolved: the developer resolved the thread.
	TurnResolved Turn = "resolved"
)

// Thread is one comment thread on one or more elements.
type Thread struct {
	// ID is the thread's directory name ("0007"); N is the same number.
	ID        string    `json:"id"`
	N         int       `json:"n"`
	Anchor    Anchor    `json:"anchor"`
	Comments  []Comment `json:"comments"`
	Turn      Turn      `json:"turn"`
	CreatedAt time.Time `json:"createdAt"`
	// ResolvedAt is set while the thread is resolved.
	ResolvedAt *time.Time `json:"resolvedAt,omitempty"`
}

// Comment is one message in a thread.
type Comment struct {
	// ID is the comment's file name without .json ("002-agent").
	ID     string    `json:"id"`
	Author Author    `json:"author"`
	Body   string    `json:"body"`
	At     time.Time `json:"at"`
}

// Anchor is what the thread is about: where it was taken and which elements.
type Anchor struct {
	Page Page `json:"page"`
	// Window is the app's name for the window, when the app gave one.
	Window  string   `json:"window,omitempty"`
	Targets []Target `json:"targets"`
}

// Page is the page the thread was taken on.
type Page struct {
	URL      string `json:"url"`
	Title    string `json:"title,omitempty"`
	Viewport Size   `json:"viewport"`
}

// Size is a width and height in CSS pixels.
type Size struct {
	W int `json:"w"`
	H int `json:"h"`
}

// Box is an element's box in page coordinates, CSS pixels.
type Box struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

// Target is one element a thread points at.
type Target struct {
	// Selector finds the instance; Source ("src/Card.tsx:40", from the dev
	// build's source stamp) finds the code. Source is empty when nothing on
	// the element or its ancestors is stamped.
	Selector string `json:"selector"`
	Source   string `json:"source,omitempty"`
	Tag      string `json:"tag"`
	// Component is the kit component the element is, or is inside
	// ("wk-button"), when there is one.
	Component string `json:"component,omitempty"`
	// Text is the element's text, clipped. Empty and Redacted when the app's
	// redact rule withheld it.
	Text     string `json:"text,omitempty"`
	Redacted bool   `json:"redacted,omitempty"`
	Box      Box    `json:"box"`
}

// Limits on what a thread holds, so a stuck key or a pasted log can't fill the
// disk or an agent's context.
const (
	MaxBody     = 20000
	MaxTargets  = 20
	maxField    = 2000
	maxComments = 500
)
