// Package mcp serves a dev/annotate store to a coding agent as an MCP server
// over stdio: newline-delimited JSON-RPC 2.0 on stdin and stdout. It offers
// the agent four tools (list_threads, get_thread, reply, wait_for_activity)
// and nothing that resolves a thread: only the developer resolves.
//
// It implements the part of MCP these tools need (initialize, ping,
// tools/list, tools/call, cancellation) on the standard library.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/jrschumacher/wails-kit/dev/annotate"
	"github.com/jrschumacher/wails-kit/errors"
)

// ProtocolVersions are the MCP versions the server speaks, newest first. It
// answers initialize with the client's version when it is one of these, and
// with the newest otherwise.
var ProtocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

// Instructions are sent to the client on initialize, for the agent.
const Instructions = `The developer comments on elements of their running Wails app in dev; each comment opens a thread here. Work the threads that are waiting on you:

1. Call wait_for_activity. It returns the threads waiting on you, or times out after about 45 s; call it again to keep waiting.
2. For each thread, call get_thread. A target's "source" is file:line from the dev build; without one, find the code from the selector, tag, text and component.
3. Make the change, then call reply with one or two sentences on what you changed and where. If you need the developer to decide something, reply with the question instead.

Never say a thread is resolved: the developer resolves it, or replies and it comes back to you.`

// Server is an MCP server for one store.
type Server struct {
	store   *annotate.Store
	poll    time.Duration
	wait    time.Duration
	name    string
	version string

	out sync.Mutex
	w   io.Writer

	mu       sync.Mutex
	inflight map[string]context.CancelFunc
}

// Option configures a Server.
type Option func(*Server)

// WithPollInterval sets how often wait_for_activity checks the store.
// Default 500 ms.
func WithPollInterval(d time.Duration) Option {
	return func(s *Server) {
		if d > 0 {
			s.poll = d
		}
	}
}

// WithMaxWait caps how long one wait_for_activity call waits. Default 45 s,
// well inside an MCP client's idle timeout, so a restart or a slow client
// costs one short call, not a stuck one.
func WithMaxWait(d time.Duration) Option {
	return func(s *Server) {
		if d > 0 {
			s.wait = d
		}
	}
}

// WithVersion sets the version the server reports.
func WithVersion(v string) Option { return func(s *Server) { s.version = v } }

// NewServer returns a server for store.
func NewServer(store *annotate.Store, opts ...Option) *Server {
	s := &Server{
		store:    store,
		poll:     500 * time.Millisecond,
		wait:     45 * time.Second,
		name:     "wails-kit-annotate",
		version:  "dev",
		inflight: map[string]context.CancelFunc{},
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

const (
	codeParse          = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
)

// Serve reads requests from r and writes responses to w until r ends or ctx
// is done. Each request runs on its own goroutine, so a waiting
// wait_for_activity doesn't hold up a ping or a cancellation.
func (s *Server) Serve(ctx context.Context, r io.Reader, w io.Writer) error {
	s.w = w
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	defer wg.Wait()

	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.send(map[string]any{"jsonrpc": "2.0", "id": nil, "error": rpcError{codeParse, "parse error"}})
			continue
		}
		if req.Method == "" {
			if len(req.ID) > 0 {
				s.send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": rpcError{codeInvalidRequest, "no method"}})
			}
			continue // a response to something we never sent
		}
		if len(req.ID) == 0 {
			s.notification(req)
			continue
		}
		reqCtx, reqCancel := context.WithCancel(ctx)
		key := string(req.ID)
		s.mu.Lock()
		s.inflight[key] = reqCancel
		s.mu.Unlock()
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				s.mu.Lock()
				delete(s.inflight, key)
				s.mu.Unlock()
				reqCancel()
			}()
			result, rerr := s.handle(reqCtx, req)
			if reqCtx.Err() != nil && ctx.Err() == nil {
				return // cancelled by the client, which expects no response
			}
			if rerr != nil {
				s.send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": rerr})
				return
			}
			s.send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
		}()
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return nil
}

func (s *Server) send(msg any) {
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	s.out.Lock()
	defer s.out.Unlock()
	_, _ = s.w.Write(append(data, '\n'))
}

func (s *Server) notification(req request) {
	if req.Method != "notifications/cancelled" {
		return // notifications/initialized and anything else need nothing
	}
	var p struct {
		RequestID json.RawMessage `json:"requestId"`
	}
	if json.Unmarshal(req.Params, &p) != nil {
		return
	}
	s.mu.Lock()
	cancel := s.inflight[string(p.RequestID)]
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *Server) handle(ctx context.Context, req request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := ProtocolVersions[0]
		for _, v := range ProtocolVersions {
			if v == p.ProtocolVersion {
				version = v
			}
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": s.name, "version": s.version},
			"instructions":    Instructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": tools}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			return nil, &rpcError{codeInvalidParams, "invalid params"}
		}
		if len(p.Arguments) == 0 || string(p.Arguments) == "null" {
			p.Arguments = json.RawMessage("{}")
		}
		return s.call(ctx, p.Name, p.Arguments)
	default:
		return nil, &rpcError{codeMethodNotFound, "method not found: " + req.Method}
	}
}

// toolResult is a tools/call result: the value as JSON text, or an error the
// agent can read and act on.
func toolResult(v any, err error) map[string]any {
	if err != nil {
		msg := err.Error()
		if code := errors.GetCode(err); code != "" {
			msg = fmt.Sprintf("%s (%s)", msg, code)
		}
		return map[string]any{"content": []map[string]any{{"type": "text", "text": msg}}, "isError": true}
	}
	data, merr := json.MarshalIndent(v, "", "  ")
	if merr != nil {
		return toolResult(nil, merr)
	}
	return map[string]any{"content": []map[string]any{{"type": "text", "text": string(data)}}}
}
