# @wails-kit/annotate

The dev-only overlay for [`dev/annotate`](../../dev/annotate/README.md): comment
on elements of the running app, and read the coding agent's replies on the
element's pin. The Go side keeps the threads; the agent reads and answers them
through `annotate-mcp`. Setup for all three parts is in the
[Go README](../../dev/annotate/README.md#set-it-up).

No runtime dependencies, no build step: plain ES modules and a `.d.ts`. It
draws in a shadow root with a constructed stylesheet, so it works under a
strict CSP (no `'unsafe-inline'`) and the app's styles can't deform it. It takes
its colours from [`@wails-kit/ui`](../ui/README.md)'s tokens when the page has
them, with neutral fallbacks when it doesn't.

## Mount it

```js
if (import.meta.env.DEV) {
  const [{ mount }, Annotate, { Events, Window }] = await Promise.all([
    import('@wails-kit/annotate'),
    import('../bindings/github.com/jrschumacher/wails-kit/dev/annotate/bindings.js'),
    import('@wailsio/runtime'),
  ]);
  mount({
    bindings: Annotate,
    subscribe: listener => Events.On('annotate:changed', e => listener(e.data)),
    window: await Window.Name(),                     // optional: keeps other windows' pins off this one
    redact: el => el.matches('.secret, [data-private]'), // optional: never send this text
  });
}
```

| Option | Default | |
|---|---|---|
| `bindings` | (required) | The Go service's `Bindings()`, as Wails generates them. |
| `subscribe` | none | Called with a listener for `annotate:changed` payloads; may return an unsubscribe function. Without it the overlay only sees its own writes. |
| `hotkey` | `mod+shift+a` | Starts and stops picking. `mod` is ⌘ on Apple platforms, Ctrl elsewhere. |
| `sourceAttribute` | `data-src` | The attribute the dev build stamps with `file:line` (see [Source stamps](#source-stamps)). |
| `window` | `''` | The app's name for this window. Threads from another window are listed, not pinned. |
| `redact(el)` | none | True withholds the element's text, checked on the element **and every ancestor**; a rule that throws counts as true. The selector, tag and box are still sent. |
| `textLimit` | `80` | Characters of an element's text kept. |

`mount` returns `{ open, close, toggle, isPicking, showThread(id), refresh, destroy }`.

## Using it

**Comment.** Press the hotkey or the dock's **+**. Hover shows the element and
its source (`button · wk-button · src/Settings.tsx:40`). Click to pick it; the
page never sees that click.

| While picking | |
|---|---|
| ↑ / ↓ | The parent / back down towards the pointer. You usually land on the `span` when you meant the card. |
| ⇧-click | Add (or remove) an element; the comment can point at several ("these should line up"). |
| ↩ | Pick the highlighted element. |
| Esc | Stop picking. |

A bubble opens beside the element. ↩ sends, ⇧↩ is a new line, Esc closes
(asking once if you've typed something). **Add element** picks another while
the bubble fades out of the way.

**Pins.** Each open thread has a numbered pin at its element's top-left corner:

| Pin | Means |
|---|---|
| accent | Waiting on the agent |
| attention | The agent replied: your turn |
| dashed | The element isn't on the page now (the pin sits where it was) |
| grey | Resolved (only with **Show resolved**) |

Click a pin to open its thread: the comments, a reply box, and **Resolve** (or
**Reopen**). A reply hands the thread back to the agent and reopens a resolved
one. Clicking an element that already has an open thread opens that thread
rather than starting a second.

**The dock** (bottom right) counts threads by whose turn it is ("1 needs you ·
2 with agent"). Click it for the inbox: **Needs you**, **With the agent**, and
**Show resolved**. A row opens its thread, scrolling to the element, or says
which page it's on with **Go to page**. When the agent replies, the dock's dot
pulses and a screen reader hears "The agent replied on comment 7".

Pins find their element again after a hot reload: by selector, then by source
stamp and text when the selector matches several or none.

## What a comment sends

`Open(anchor, body)` with the page and, for each element:

```json
{
  "selector": "main > form > button.wk-button",
  "source": "src/Settings.tsx:40",
  "tag": "button",
  "component": "wk-button",
  "text": "Save",
  "redacted": false,
  "box": { "x": 246, "y": 287, "w": 56, "h": 28 }
}
```

The selector finds this instance, the source finds the code, and the text tells
candidates apart when a component renders in twelve places. `component` is the
kit element or `wk-` class the element is or sits in, so the agent can tell an
app's use of a kit button from the kit button itself.

## Source stamps

Without a stamp a comment still carries its selector, tag and text, and the
agent searches. With one it carries `file:line`. Both stamps are dev-only and
need no runtime code.

**JSX** (React, Preact, Solid with Babel): a Babel plugin stamps every host
element (`<div>`, `<button>`, `<wk-dialog>`) with the line it is written on.

```js
// vite.config.js
import react from '@vitejs/plugin-react';
import { annotateSource } from '@wails-kit/annotate/source/babel';

export default defineConfig(({ command }) => ({
  plugins: [react({ babel: { plugins: command === 'serve' ? [annotateSource()] : [] } })],
}));
```

**Vue**: a template compiler transform.

```js
import vue from '@vitejs/plugin-vue';
import { annotateSourceVue } from '@wails-kit/annotate/source/vue';

export default defineConfig(({ command }) => ({
  plugins: [vue({ template: { compilerOptions: { nodeTransforms: command === 'serve' ? [annotateSourceVue()] : [] } } })],
}));
```

Both take `{ attribute, root }`: the attribute (default `data-src`) and the
directory paths are relative to (default the working directory, the frontend
folder under Vite). Components aren't stamped; the elements they render are, at
their line in the component's file. Svelte and plain HTML aren't covered yet;
a hand-written `data-src="file:line"` works anywhere.

## Checks

```sh
npm test               # source stamps, hotkeys
npm run test:browser   # the overlay in Chrome, on demo/index.html
```

The browser checks run against `demo/index.html`, which mounts the overlay on
an in-memory stand-in for the Go service (`window.fake.agentReply(id, text)`
plays the agent from the console). The page has a strict CSP and a stylesheet
aimed at the overlay's host (`body > div { display: none !important;
font-size: 41px !important }`); any console error, CSP violation or request off
the page's server fails the check.
