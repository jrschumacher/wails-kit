# dev/annotate

Comment on elements of your running Wails app in dev, and have a coding agent
read and answer the comments where they are. Dev builds only.

You press ⌘⇧A (Ctrl+Shift+A elsewhere), click an element, and type what should
change. That opens a **thread**. The agent picks it up through an MCP server,
changes the code, and replies in the thread: what it changed and where, or a
question. The reply shows on the element's pin. You **resolve** the thread, or
reply and it goes back to the agent. Only you resolve.

```
 Wails app (dev build)                    Coding agent (Claude Code)
 ┌───────────────────────────┐            ┌──────────────────────────┐
 │ @wails-kit/annotate       │            │ starts annotate-mcp      │
 │ (pins, comments, inbox)   │            │ (stdio, from .mcp.json)  │
 │        ▲ Bindings, events │            └────────────┬─────────────┘
 │ dev/annotate Service      │                         │
 └────────┬──────────────────┘                         │
          │ writes your comments        writes replies │
          ▼                                            ▼
                 .feedback/threads/  ← the record for both
```

The files are the record. The app and the MCP server each read and write them,
and neither needs the other running: `wails3 dev` restarting the app on every
Go change doesn't drop the agent's connection, and the agent can work through
threads with the app closed.

Three parts:

| Part | What it is |
|---|---|
| `dev/annotate` | The thread store on disk and the `Service` whose `Bindings()` the overlay calls. It emits `annotate:changed` when the threads change, whoever changed them. |
| `dev/annotate/cmd/annotate-mcp` | The MCP server the agent starts, over stdio. Stdlib only. |
| [`@wails-kit/annotate`](../../frontend/annotate/README.md) | The overlay in the page: picking, pins, the comment bubble, the inbox. Plus source stamps for JSX and Vue, so a comment carries `file:line`. |

## Set it up

### 1. The Go side, in dev builds only

Wails v3's build tasks pass `-tags production` to release builds and not to
`wails3 dev`, so a file built without that tag is dev-only:

```go
// dev.go
//go:build !production

package main

import (
	"context"
	"log"

	"github.com/jrschumacher/wails-kit/dev/annotate"
	"github.com/jrschumacher/wails-kit/events"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func setupDev(app *application.App, emitter *events.Emitter) {
	svc, err := annotate.NewService(annotate.WithEmitter(emitter))
	if err != nil {
		log.Printf("annotate: %v", err)
		return
	}
	app.RegisterService(application.NewService(svc.Bindings()))
	_ = svc.OnStartup(context.Background())
}
```

```go
// release.go
//go:build production

package main

import (
	"github.com/jrschumacher/wails-kit/events"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func setupDev(*application.App, *events.Emitter) {}
```

and call `setupDev(app, emitter)` in `main` after `application.New`. A release
build compiles in nothing of annotate. (`Service` also satisfies
`lifecycle.Service`, if the app starts it with the lifecycle manager instead.)

Run `wails3 generate bindings` so the frontend can import
`bindings/github.com/jrschumacher/wails-kit/dev/annotate/bindings.js`.

### 2. The overlay, in the dev server only

```js
if (import.meta.env.DEV) {
  const [{ mount }, Annotate, { Events }] = await Promise.all([
    import('@wails-kit/annotate'),
    import('../bindings/github.com/jrschumacher/wails-kit/dev/annotate/bindings.js'),
    import('@wailsio/runtime'),
  ]);
  mount({
    bindings: Annotate,
    subscribe: listener => Events.On('annotate:changed', e => listener(e.data)),
  });
}
```

Options, the source stamps and the keys are in the
[frontend README](../../frontend/annotate/README.md).

### 3. The agent

Add the server as a Go tool of the app's module, so its version moves with the
kit's:

```sh
go get -tool github.com/jrschumacher/wails-kit/dev/annotate/cmd/annotate-mcp
```

and list it in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "annotate": { "type": "stdio", "command": "go", "args": ["tool", "annotate-mcp"] }
  }
}
```

The first start compiles it; after that Go's build cache makes it instant. Then
ask the agent to work the annotations: its instructions (sent when it connects)
tell it to loop on `wait_for_activity`.

## Where threads live

`.feedback/` beside the project's `go.mod`, found by walking up from the
working directory (`FindDir`), so the app (run from `bin/` or the project root)
and the MCP server (run from wherever the agent was started in the project)
find the same directory. `WithDir` and `annotate-mcp -dir` override it.

```
.feedback/
  .gitignore              "*": written on first use. Delete it to commit the threads.
  threads/
    0007/
      thread.json         the anchor: page, window, elements. Written once.
      001-user.json       one file per comment, never edited
      002-agent.json
      resolved.json       present while the thread is resolved
```

Two processes write here at once, so nothing is edited in place. A thread is
built in a hidden directory and renamed into place; a comment is written to a
hidden file and hard-linked to its name, which fails if the name is taken, so
two writers never overwrite each other and a reader never sees half a file.
Whose turn it is follows from the newest comment's author.

Resolved threads stay. They are a record of what changed and why; the overlay
shows them behind "Show resolved".

## The MCP server

Stdio, newline-delimited JSON-RPC, MCP versions 2024-11-05 to 2025-11-25. It
offers four tools and no way to resolve:

| Tool | Does |
|---|---|
| `wait_for_activity` | Returns the threads waiting on the agent, at once if there are any, else when one arrives; times out after 45 s with `timedOut: true`. |
| `list_threads` | Threads with their latest comment. `waiting_on`: `agent` (default), `user`, `all`; `include_resolved`. |
| `get_thread` | One thread: every comment, and each element's selector, source (`file:line`), tag, kit component, text and box, and the page. |
| `reply` | Adds the agent's reply. Refused on a resolved thread. |

`wait_for_activity` returns within 45 s rather than blocking for minutes: an
MCP client aborts a call that is silent for 5 minutes, and a short call costs
nothing to repeat.

Thread ids are accepted as `"0007"`, `"7"` or `"#7"`.

## Go API

```go
svc, err := annotate.NewService(
    annotate.WithEmitter(emitter),          // annotate:changed
    annotate.WithDir(dir),                  // default: FindDir(working directory)
    annotate.WithPollInterval(time.Second), // how often to look for the agent's writes (default 500 ms)
)
svc.OnStartup(ctx)  // start watching; OnShutdown stops
svc.Bindings()      // register this with Wails, not the Service
svc.Store()         // the Store, for tools and tests
```

`Bindings`: `Threads()`, `Open(anchor, body)`, `Reply(id, body)` (reopens a
resolved thread), `Resolve(id)`, `Reopen(id)`. Each write emits
`annotate:changed` at once, so every window updates together.

`Store` is usable on its own: `NewStore(dir)`, `Open`, `Reply(id, author, body)`,
`Resolve`, `Reopen`, `Get`, `List`, `Fingerprint`.

### Events

| Event | Payload |
|---|---|
| `annotate:changed` | `Changed{Threads []Thread}`: every thread, oldest first |

### Error codes

| Code | When |
|---|---|
| `annotate_not_found` | No thread with that id |
| `annotate_invalid` | Empty or oversized comment, no elements, bad author |
| `annotate_resolved` | The agent replied to a resolved thread |
| `annotate_storage` | Reading or writing `.feedback/` failed |

## Not in this version

- Snapshots of the element (a before/after crop on the thread) need a native
  webview capture per platform (WKWebView `takeSnapshot`, WebView2
  `CapturePreview`).
- Live tools for the agent (`highlight`, `inspect` computed styles) need the
  app to listen on a local port the MCP server can reach.
- Push: the agent polls with `wait_for_activity`. Claude Code's channels could
  announce new comments instead, once they leave research preview; the server
  is already the stdio process a channel has to be.
- A system notification when the agent replies while the app is in the
  background (the [`desktop`](../../desktop/README.md) package).
