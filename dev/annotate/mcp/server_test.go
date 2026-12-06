package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/jrschumacher/wails-kit/dev/annotate"
)

// client drives a Server over pipes, as an MCP client would.
type client struct {
	t     *testing.T
	in    *io.PipeWriter
	lines chan map[string]any
	next  int
}

func start(t *testing.T, store *annotate.Store) *client {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	srv := NewServer(store, WithPollInterval(5*time.Millisecond), WithMaxWait(300*time.Millisecond))
	done := make(chan struct{})
	go func() {
		_ = srv.Serve(context.Background(), inR, outW)
		_ = outW.Close()
		close(done)
	}()
	c := &client{t: t, in: inW, lines: make(chan map[string]any, 16)}
	go func() {
		sc := bufio.NewScanner(outR)
		sc.Buffer(make([]byte, 1<<20), 1<<22)
		for sc.Scan() {
			var m map[string]any
			if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
				t.Errorf("server wrote non-JSON: %q", sc.Text())
				continue
			}
			c.lines <- m
		}
		close(c.lines)
	}()
	t.Cleanup(func() { _ = inW.Close(); <-done })
	return c
}

func (c *client) write(msg map[string]any) {
	msg["jsonrpc"] = "2.0"
	data, _ := json.Marshal(msg)
	if _, err := c.in.Write(append(data, '\n')); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) request(method string, params any) map[string]any {
	c.t.Helper()
	c.next++
	id := c.next
	c.write(map[string]any{"id": id, "method": method, "params": params})
	return c.response(id)
}

func (c *client) response(id int) map[string]any {
	c.t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case m, ok := <-c.lines:
			if !ok {
				c.t.Fatal("server closed")
			}
			if v, _ := m["id"].(float64); int(v) == id {
				return m
			}
		case <-timeout:
			c.t.Fatalf("no response to %d", id)
		}
	}
}

// tool calls a tool and returns its text and whether it is an error.
func (c *client) tool(name string, args map[string]any) (string, bool) {
	c.t.Helper()
	resp := c.request("tools/call", map[string]any{"name": name, "arguments": args})
	result, ok := resp["result"].(map[string]any)
	if !ok {
		c.t.Fatalf("%s: no result: %v", name, resp)
	}
	content := result["content"].([]any)[0].(map[string]any)
	isErr, _ := result["isError"].(bool)
	return content["text"].(string), isErr
}

func anchor() annotate.Anchor {
	return annotate.Anchor{
		Page:    annotate.Page{URL: "wails://localhost/settings#general"},
		Targets: []annotate.Target{{Selector: "button.save", Source: "src/Settings.tsx:40", Tag: "button"}},
	}
}

func TestInitializeAndList(t *testing.T) {
	c := start(t, annotate.NewStore(t.TempDir()))
	init := c.request("initialize", map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test"}})
	result := init["result"].(map[string]any)
	if result["protocolVersion"] != "2025-06-18" {
		t.Errorf("protocol version %v", result["protocolVersion"])
	}
	if !strings.Contains(result["instructions"].(string), "wait_for_activity") {
		t.Error("instructions don't mention the loop")
	}
	c.write(map[string]any{"method": "notifications/initialized"})

	unknown := c.request("initialize", map[string]any{"protocolVersion": "1999-01-01"})
	if v := unknown["result"].(map[string]any)["protocolVersion"]; v != ProtocolVersions[0] {
		t.Errorf("unknown version answered with %v", v)
	}

	tl := c.request("tools/list", map[string]any{})
	var names []string
	for _, tool := range tl["result"].(map[string]any)["tools"].([]any) {
		names = append(names, tool.(map[string]any)["name"].(string))
	}
	if got := strings.Join(names, ","); got != "wait_for_activity,list_threads,get_thread,reply" {
		t.Errorf("tools: %s", got)
	}
	if strings.Contains(fmt.Sprint(names), "resolve") {
		t.Error("the agent must not be able to resolve")
	}

	if ping := c.request("ping", nil); ping["error"] != nil {
		t.Errorf("ping: %v", ping)
	}
	if missing := c.request("nope", nil); missing["error"] == nil {
		t.Error("unknown method answered without an error")
	}
}

func TestThreadLoop(t *testing.T) {
	store := annotate.NewStore(t.TempDir())
	c := start(t, store)

	text, isErr := c.tool("wait_for_activity", map[string]any{})
	if isErr || !strings.Contains(text, `"timedOut": true`) {
		t.Fatalf("empty wait: %s", text)
	}

	// A comment made while the agent waits wakes it.
	c.next++
	waitID := c.next
	c.write(map[string]any{"id": waitID, "method": "tools/call", "params": map[string]any{"name": "wait_for_activity", "arguments": map[string]any{}}})
	time.Sleep(30 * time.Millisecond)
	th, err := store.Open(anchor(), "the save button is too far from the form")
	if err != nil {
		t.Fatal(err)
	}
	resp := c.response(waitID)
	text = resp["result"].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, `"timedOut": false`) || !strings.Contains(text, `"id": "0001"`) || !strings.Contains(text, "src/Settings.tsx:40") || !strings.Contains(text, `"page": "/settings#general"`) {
		t.Fatalf("wait result: %s", text)
	}

	text, isErr = c.tool("get_thread", map[string]any{"id": "#1"})
	if isErr || !strings.Contains(text, "too far from the form") || !strings.Contains(text, `"selector": "button.save"`) {
		t.Fatalf("get_thread: %s", text)
	}

	text, isErr = c.tool("reply", map[string]any{"id": "1", "body": "Moved it into the form's footer in Settings.tsx:52."})
	if isErr || !strings.Contains(text, `"turn": "user"`) {
		t.Fatalf("reply: %s", text)
	}
	got, _ := store.Get(th.ID)
	if got.Turn != annotate.TurnUser || got.Comments[1].Author != annotate.Agent {
		t.Fatalf("store after reply: %+v", got)
	}

	text, _ = c.tool("list_threads", map[string]any{})
	if !strings.Contains(text, `"threads": []`) {
		t.Fatalf("nothing should wait on the agent: %s", text)
	}
	text, _ = c.tool("list_threads", map[string]any{"waiting_on": "user"})
	if !strings.Contains(text, `"id": "0001"`) {
		t.Fatalf("waiting on user: %s", text)
	}

	if _, err := store.Resolve(th.ID); err != nil {
		t.Fatal(err)
	}
	if text, isErr = c.tool("reply", map[string]any{"id": "1", "body": "x"}); !isErr || !strings.Contains(text, "annotate_resolved") {
		t.Fatalf("reply to resolved: %s", text)
	}
	text, _ = c.tool("list_threads", map[string]any{"waiting_on": "all"})
	if strings.Contains(text, `"id": "0001"`) {
		t.Fatalf("resolved listed without include_resolved: %s", text)
	}
	text, _ = c.tool("list_threads", map[string]any{"waiting_on": "all", "include_resolved": true})
	if !strings.Contains(text, `"turn": "resolved"`) {
		t.Fatalf("include_resolved: %s", text)
	}
}

func TestToolErrors(t *testing.T) {
	c := start(t, annotate.NewStore(t.TempDir()))
	for _, tc := range []struct {
		name string
		args map[string]any
		want string
	}{
		{"get_thread", map[string]any{"id": "9"}, "annotate_not_found"},
		{"get_thread", map[string]any{"id": "../etc"}, "annotate_not_found"},
		{"reply", map[string]any{"id": "1", "body": "x", "resolve": true}, "invalid arguments"},
		{"list_threads", map[string]any{"waiting_on": "everyone"}, "annotate_invalid"},
	} {
		text, isErr := c.tool(tc.name, tc.args)
		if !isErr || !strings.Contains(text, tc.want) {
			t.Errorf("%s %v: %s", tc.name, tc.args, text)
		}
	}
	resp := c.request("tools/call", map[string]any{"name": "resolve", "arguments": map[string]any{"id": "1"}})
	if resp["error"] == nil {
		t.Error("an unknown tool should be a protocol error")
	}
}

func TestCancelledWaitSendsNothing(t *testing.T) {
	c := start(t, annotate.NewStore(t.TempDir()))
	c.next++
	waitID := c.next
	c.write(map[string]any{"id": waitID, "method": "tools/call", "params": map[string]any{"name": "wait_for_activity", "arguments": map[string]any{}}})
	time.Sleep(20 * time.Millisecond)
	c.write(map[string]any{"method": "notifications/cancelled", "params": map[string]any{"requestId": waitID}})
	// The next request is answered, and the cancelled one never is.
	ping := c.request("ping", nil)
	if ping["error"] != nil {
		t.Fatal(ping)
	}
	select {
	case m := <-c.lines:
		t.Fatalf("got a response after cancelling: %v", m)
	case <-time.After(400 * time.Millisecond):
	}
}
