package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jrschumacher/wails-kit/dev/annotate"
	"github.com/jrschumacher/wails-kit/errors"
)

func schema(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

var idProp = map[string]any{"type": "string", "description": `The thread's id or number: "0007", "7" or "#7".`}

var tools = []map[string]any{
	{
		"name":        "wait_for_activity",
		"title":       "Wait for comments",
		"description": "Wait until at least one thread is waiting on you, then return those threads. Returns at once if any already are. Times out after about 45 s with timedOut true; call it again to keep waiting.",
		"inputSchema": schema(map[string]any{
			"timeout_seconds": map[string]any{"type": "integer", "minimum": 1, "maximum": 45, "description": "How long to wait. Default and maximum 45."},
		}),
		"annotations": map[string]any{"readOnlyHint": true},
	},
	{
		"name":        "list_threads",
		"title":       "List comment threads",
		"description": "List comment threads with their latest comment. By default only those waiting on you (the developer wrote last).",
		"inputSchema": schema(map[string]any{
			"waiting_on": map[string]any{"type": "string", "enum": []string{"agent", "user", "all"}, "description": `"agent" (default): waiting on you. "user": you answered and the developer hasn't. "all": every open thread.`},
			"include_resolved": map[string]any{"type": "boolean", "description": `With waiting_on "all", include resolved threads too.`},
		}),
		"annotations": map[string]any{"readOnlyHint": true},
	},
	{
		"name":        "get_thread",
		"title":       "Read a comment thread",
		"description": "Read one thread: every comment, and the elements it points at (selector, source file:line when the dev build stamps it, tag, kit component, text, box) and the page.",
		"inputSchema": schema(map[string]any{"id": idProp}, "id"),
		"annotations": map[string]any{"readOnlyHint": true},
	},
	{
		"name":        "reply",
		"title":       "Reply to a comment thread",
		"description": "Reply to a thread: one or two sentences on what you changed and where, or a question for the developer. The thread then waits on the developer, who resolves it or replies. You can't reply to a resolved thread.",
		"inputSchema": schema(map[string]any{
			"id":   idProp,
			"body": map[string]any{"type": "string", "description": "Your reply, in plain text."},
		}, "id", "body"),
	},
}

func (s *Server) call(ctx context.Context, name string, args json.RawMessage) (any, *rpcError) {
	switch name {
	case "wait_for_activity":
		var a struct {
			Timeout int `json:"timeout_seconds"`
		}
		if err := strictArgs(args, &a); err != nil {
			return toolResult(nil, err), nil
		}
		return toolResult(s.waitForActivity(ctx, a.Timeout)), nil
	case "list_threads":
		var a struct {
			WaitingOn       string `json:"waiting_on"`
			IncludeResolved bool   `json:"include_resolved"`
		}
		if err := strictArgs(args, &a); err != nil {
			return toolResult(nil, err), nil
		}
		return toolResult(s.listThreads(a.WaitingOn, a.IncludeResolved)), nil
	case "get_thread":
		var a struct {
			ID string `json:"id"`
		}
		if err := strictArgs(args, &a); err != nil {
			return toolResult(nil, err), nil
		}
		id, err := normalizeID(a.ID)
		if err != nil {
			return toolResult(nil, err), nil
		}
		t, err := s.store.Get(id)
		if err != nil {
			return toolResult(nil, err), nil
		}
		return toolResult(detail(t), nil), nil
	case "reply":
		var a struct {
			ID   string `json:"id"`
			Body string `json:"body"`
		}
		if err := strictArgs(args, &a); err != nil {
			return toolResult(nil, err), nil
		}
		id, err := normalizeID(a.ID)
		if err != nil {
			return toolResult(nil, err), nil
		}
		t, err := s.store.Reply(id, annotate.Agent, a.Body)
		if err != nil {
			return toolResult(nil, err), nil
		}
		return toolResult(map[string]any{"id": t.ID, "turn": t.Turn, "comments": len(t.Comments)}, nil), nil
	default:
		return nil, &rpcError{codeInvalidParams, "unknown tool: " + name}
	}
}

func strictArgs(args json.RawMessage, v any) error {
	dec := json.NewDecoder(strings.NewReader(string(args)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errors.New(annotate.ErrInvalid, "invalid arguments: "+err.Error(), nil)
	}
	return nil
}

func normalizeID(id string) (string, error) {
	n, err := strconv.Atoi(strings.TrimPrefix(strings.TrimSpace(id), "#"))
	if err != nil || n <= 0 {
		return "", errors.New(annotate.ErrNotFound, fmt.Sprintf("no thread %q", id), nil)
	}
	return fmt.Sprintf("%04d", n), nil
}

func (s *Server) waitForActivity(ctx context.Context, seconds int) (any, error) {
	limit := s.wait
	if seconds > 0 && time.Duration(seconds)*time.Second < limit {
		limit = time.Duration(seconds) * time.Second
	}
	timer := time.NewTimer(limit)
	defer timer.Stop()
	tick := time.NewTicker(s.poll)
	defer tick.Stop()
	for {
		threads, err := s.store.List()
		if err != nil {
			return nil, err
		}
		waiting := filter(threads, "agent", false)
		if len(waiting) > 0 {
			return map[string]any{"timedOut": false, "threads": waiting}, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-timer.C:
			return map[string]any{
				"timedOut":        true,
				"threads":         []summary{},
				"waitingOnDeveloper": len(filter(threads, "user", false)),
			}, nil
		case <-tick.C:
		}
	}
}

func (s *Server) listThreads(waitingOn string, includeResolved bool) (any, error) {
	if waitingOn == "" {
		waitingOn = "agent"
	}
	if waitingOn != "agent" && waitingOn != "user" && waitingOn != "all" {
		return nil, errors.New(annotate.ErrInvalid, fmt.Sprintf("waiting_on is %q; use agent, user or all", waitingOn), nil)
	}
	threads, err := s.store.List()
	if err != nil {
		return nil, err
	}
	return map[string]any{"threads": filter(threads, waitingOn, includeResolved)}, nil
}

// summary is a thread as the list tools give it: enough to pick one up.
type summary struct {
	ID       string        `json:"id"`
	N        int           `json:"n"`
	Turn     annotate.Turn `json:"turn"`
	Page     string        `json:"page"`
	Where    string        `json:"where"`
	Elements int           `json:"elements"`
	Comments int           `json:"comments"`
	Latest   latest        `json:"latest"`
}

type latest struct {
	Author annotate.Author `json:"author"`
	Body   string          `json:"body"`
	At     time.Time       `json:"at"`
}

func filter(threads []annotate.Thread, waitingOn string, includeResolved bool) []summary {
	out := []summary{}
	for _, t := range threads {
		switch {
		case t.Turn == annotate.TurnResolved && (waitingOn != "all" || !includeResolved):
			continue
		case waitingOn == "agent" && t.Turn != annotate.TurnAgent:
			continue
		case waitingOn == "user" && t.Turn != annotate.TurnUser:
			continue
		}
		out = append(out, summarize(t))
	}
	return out
}

func summarize(t annotate.Thread) summary {
	s := summary{ID: t.ID, N: t.N, Turn: t.Turn, Page: pagePath(t.Anchor.Page.URL), Elements: len(t.Anchor.Targets), Comments: len(t.Comments)}
	if len(t.Anchor.Targets) > 0 {
		first := t.Anchor.Targets[0]
		s.Where = first.Source
		if s.Where == "" {
			s.Where = first.Selector
		}
	}
	if n := len(t.Comments); n > 0 {
		c := t.Comments[n-1]
		s.Latest = latest{Author: c.Author, Body: clip(c.Body, 280), At: c.At}
	}
	return s
}

// detail is a thread as get_thread gives it.
func detail(t annotate.Thread) map[string]any {
	return map[string]any{
		"id":         t.ID,
		"n":          t.N,
		"turn":       t.Turn,
		"page":       map[string]any{"path": pagePath(t.Anchor.Page.URL), "url": t.Anchor.Page.URL, "title": t.Anchor.Page.Title, "viewport": t.Anchor.Page.Viewport},
		"window":     t.Anchor.Window,
		"targets":    t.Anchor.Targets,
		"comments":   t.Comments,
		"createdAt":  t.CreatedAt,
		"resolvedAt": t.ResolvedAt,
	}
}

// pagePath is the part of a page's URL that names the route.
func pagePath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Path == "" && u.Fragment == "" && u.RawQuery == "" {
		return raw
	}
	out := u.Path
	if out == "" {
		out = "/"
	}
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		out += "#" + u.Fragment
	}
	return out
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
