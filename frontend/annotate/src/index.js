// @wails-kit/annotate: comment on elements of a running Wails app in dev, and
// read a coding agent's replies where the comment is. See README.md.
//
// The overlay holds no threads of its own: the Go side (dev/annotate) keeps
// them in files the agent's MCP server also reads and writes. The overlay
// calls the service's Bindings and redraws from its annotate:changed events.

import { describe, locate, pageKey, pageOf, sourceFor, componentFor } from './dom.js';
import { HOST_RESET, STYLE } from './style.js';

export { describe, locate, pageKey } from './dom.js';

const DEFAULTS = {
  hotkey: 'mod+shift+a',
  sourceAttribute: 'data-src',
  textLimit: 80,
  window: '',
  redact: null,
};

const BLOCKED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchend'];

/**
 * Mount the overlay on the page.
 *
 * @param {import('./index.js').MountOptions} options
 * @returns {import('./index.js').Overlay}
 */
export function mount(options) {
  if (!options || !options.bindings) throw new TypeError('@wails-kit/annotate: mount needs { bindings }');
  const opts = { ...DEFAULTS, ...options };
  const { bindings } = opts;
  const doc = document;
  const win = doc.defaultView;
  const isApple = /Mac|iPhone|iPad/.test(win.navigator.platform || win.navigator.userAgent);
  const hotkey = parseHotkey(opts.hotkey, isApple);

  // ---- the shell ------------------------------------------------------------
  const host = doc.createElement('div');
  host.setAttribute('data-wk-annotate', '');
  for (const [name, value] of HOST_RESET) host.style.setProperty(name, value, 'important');
  const root = host.attachShadow({ mode: 'open' });
  try {
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(STYLE);
    root.adoptedStyleSheets = [sheet];
  } catch {
    root.append(h('style', {}, STYLE));
  }
  const highlight = h('div', { class: 'hi', hidden: true }, h('span', { class: 'tag' }));
  const sels = h('div');
  const pins = h('div');
  const bubbleHost = h('div');
  const live = h('div', { class: 'sr', 'aria-live': 'polite' });
  const dock = h('div', { class: 'dock' });
  root.append(highlight, sels, pins, bubbleHost, dock, live);
  (doc.body || doc.documentElement).append(host);

  // ---- state ----------------------------------------------------------------
  /** @type {any[]} */
  let threads = [];
  let loaded = false;
  let picking = false;
  /** @type {Element|null} */ let hover = null;
  /** @type {Element|null} */ let hoverBase = null;
  /** @type {Element[]} */ let selection = [];
  /** @type {null | {kind:'compose'} | {kind:'thread', id:string}} */ let bubble = null;
  let bubbleParts = null;
  let inboxOpen = false;
  let showResolved = false;
  let destroyed = false;
  let frame = 0;

  const onThisPage = t => pageKey(t.anchor.page.url) === pageKey(win.location.href) && (!t.anchor.window || !opts.window || t.anchor.window === opts.window);
  const byId = id => threads.find(t => t.id === id);

  function setThreads(next) {
    const before = new Map(threads.map(t => [t.id, t.turn]));
    threads = Array.isArray(next) ? next : [];
    loaded = true;
    const replied = threads.filter(t => t.turn === 'user' && before.has(t.id) && before.get(t.id) !== 'user');
    if (replied.length) {
      say(replied.length === 1 ? `The agent replied on comment ${replied[0].n}.` : `The agent replied on ${replied.length} comments.`);
      pulse();
    }
    render();
  }

  function mergeThread(t) {
    if (!t || !t.id) return;
    const i = threads.findIndex(x => x.id === t.id);
    const next = threads.slice();
    if (i >= 0) next[i] = t;
    else next.push(t);
    setThreads(next);
  }

  // ---- data -----------------------------------------------------------------
  const unsubscribe = typeof opts.subscribe === 'function'
    ? opts.subscribe(payload => { if (!destroyed) setThreads(payload && payload.threads); })
    : null;
  Promise.resolve()
    .then(() => bindings.Threads())
    .then(list => { if (!destroyed && !loaded) setThreads(list); })
    .catch(err => { if (!destroyed) say(`Couldn't load comments: ${messageOf(err)}`); });

  // ---- picking --------------------------------------------------------------
  const ours = event => event.composedPath().includes(host);
  const pickable = el => el && el.nodeType === 1 && el !== doc.documentElement && el !== doc.body && el !== host;

  function startPicking() {
    if (picking) return;
    picking = true;
    if (bubble && bubble.kind === 'thread') closeBubble();
    inboxOpen = false;
    ghost();
    renderDock();
  }

  function stopPicking() {
    if (!picking) return;
    picking = false;
    hover = hoverBase = null;
    highlight.hidden = true;
    ghost();
    renderDock();
  }

  function onMove(event) {
    if (!picking) return;
    if (ours(event)) {
      highlight.hidden = true;
      return;
    }
    const el = event.target;
    if (!pickable(el)) return;
    if (el !== hoverBase) {
      hoverBase = el;
      hover = el;
      drawHighlight();
    }
  }

  function onBlocked(event) {
    if (!picking || ours(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    const el = hover && hover.contains(event.target) ? hover : event.target;
    if (pickable(el)) pick(el, event.shiftKey);
  }

  function pick(el, adding) {
    if (adding) {
      selection = selection.includes(el) ? selection.filter(x => x !== el) : [...selection, el];
      if (!selection.length) closeBubble();
      else openCompose();
      return;
    }
    // Clicking an element that already has an open thread goes to that
    // thread: clicking again is how people get back to something.
    if (!selection.length) {
      const existing = threads.find(t => t.turn !== 'resolved' && onThisPage(t) && t.anchor.targets.length && locate(doc, t.anchor.targets[0], opts.sourceAttribute) === el);
      if (existing) {
        stopPicking();
        openThread(existing.id);
        return;
      }
    }
    if (!selection.includes(el)) selection = [...selection, el];
    stopPicking();
    openCompose();
  }

  // While picking more elements for an open comment, the composer fades and
  // lets clicks through: it sits beside the element and would otherwise
  // cover the next one.
  function ghost() {
    if (bubbleParts) bubbleParts.el.classList.toggle('ghost', picking);
  }

  function walk(direction) {
    if (!hover) return;
    if (direction === 'up') {
      const parent = hover.parentElement;
      if (pickable(parent)) hover = parent;
    } else {
      // Back down the chain towards where the pointer is.
      let node = hoverBase;
      while (node && node.parentElement !== hover) node = node.parentElement;
      if (node && node !== hover) hover = node;
    }
    drawHighlight();
  }

  function drawHighlight() {
    if (!hover || !hover.isConnected) {
      highlight.hidden = true;
      return;
    }
    const r = hover.getBoundingClientRect();
    place(highlight, r);
    highlight.classList.toggle('below', r.top < 24);
    const source = sourceFor(hover, opts.sourceAttribute);
    const component = componentFor(hover);
    highlight.firstChild.textContent = [hover.localName + (component && component !== hover.localName ? ` · ${component}` : ''), source].filter(Boolean).join(' · ');
    highlight.hidden = false;
  }

  // ---- keys -----------------------------------------------------------------
  function onKey(event) {
    if (matches(event, hotkey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (picking) stopPicking();
      else startPicking();
      return;
    }
    if (!picking || ours(event)) return;
    const handled = { ArrowUp: () => walk('up'), ArrowDown: () => walk('down'), Escape: () => stopPicking(), Enter: () => hover && pick(hover, event.shiftKey) }[event.key];
    if (handled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      handled();
    }
  }

  // ---- the composer and the thread bubble -----------------------------------
  /** Open the composer, or redraw it for a changed selection, keeping what was typed. */
  function openCompose() {
    if (!bubble || bubble.kind !== 'compose') {
      bubble = { kind: 'compose' };
      bubbleParts = null;
    }
    inboxOpen = false;
    render();
    if (bubbleParts) bubbleParts.text.focus();
  }

  function openThread(id, { scroll = false } = {}) {
    stopPicking();
    selection = [];
    bubble = { kind: 'thread', id };
    bubbleParts = null;
    inboxOpen = false;
    const t = byId(id);
    if (scroll && t && onThisPage(t)) {
      const el = t.anchor.targets.length ? locate(doc, t.anchor.targets[0], opts.sourceAttribute) : null;
      if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    render();
    bubbleParts && bubbleParts.text.focus();
  }

  function closeBubble() {
    bubble = null;
    bubbleParts = null;
    selection = [];
    bubbleHost.replaceChildren();
    render();
  }

  function renderBubble() {
    if (!bubble) {
      bubbleHost.replaceChildren();
      return;
    }
    if (bubble.kind === 'thread' && !byId(bubble.id)) {
      if (loaded) closeBubble();
      return;
    }
    if (!bubbleParts || bubbleParts.kind !== bubble.kind || bubbleParts.id !== bubble.id) bubbleParts = buildBubble();
    if (bubble.kind === 'compose') fillCompose(bubbleParts);
    else fillThread(bubbleParts, byId(bubble.id));
    ghost();
    positionBubble();
  }

  function buildBubble() {
    const kind = bubble.kind;
    const id = kind === 'thread' ? bubble.id : '';
    const title = h('h2');
    const state = h('span', { class: 'state' });
    const close = h('button', { class: 'x', type: 'button', 'aria-label': 'Close' }, '×');
    const where = h('div', { class: 'where' });
    const note = h('p', { class: 'note', hidden: true });
    const comments = h('ul', { class: 'comments' });
    const text = h('textarea', { rows: '2', placeholder: kind === 'compose' ? 'What should change?' : 'Reply…', 'aria-label': kind === 'compose' ? 'Comment' : 'Reply' });
    const hint = h('span', { class: 'hint' }, '↩ send · ⇧↩ new line');
    const secondary = h('button', { type: 'button' });
    const primary = h('button', { type: 'button', class: 'primary' });
    const el = h('section', { class: 'bubble', role: 'dialog', 'aria-label': kind === 'compose' ? 'New comment' : 'Comment thread' },
      h('header', {}, title, state, close),
      where, note, comments,
      h('div', { class: 'compose' }, text, h('div', { class: 'actions' }, hint, secondary, primary)));
    let armed = false;
    const parts = { kind, id, el, title, state, where, note, comments, text, secondary, primary, busy: false };

    close.addEventListener('click', () => closeBubble());
    text.addEventListener('input', () => { armed = false; parts.note.hidden = true; });
    text.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit(parts);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (text.value.trim() && !armed) {
          armed = true;
          showNote(parts, 'Press Esc again to discard what you typed.');
          return;
        }
        closeBubble();
      }
    });
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape' && event.target !== text) {
        event.preventDefault();
        closeBubble();
      }
    });
    secondary.addEventListener('click', () => {
      if (kind === 'compose') {
        if (selection.length) startPicking(); // add another element
        return;
      }
      const t = byId(id);
      if (t) act(parts, () => (t.turn === 'resolved' ? bindings.Reopen(id) : bindings.Resolve(id)), t.turn === 'resolved' ? 'Reopened.' : 'Resolved.');
    });
    primary.addEventListener('click', () => submit(parts));
    bubbleHost.replaceChildren(el);
    return parts;
  }

  function fillCompose(parts) {
    parts.title.textContent = 'New comment';
    parts.state.textContent = selection.length > 1 ? `${selection.length} elements` : '';
    parts.where.replaceChildren(...selection.map(el => {
      const remove = h('button', { class: 'x', type: 'button', 'aria-label': 'Remove this element' }, '×');
      remove.addEventListener('click', () => {
        selection = selection.filter(x => x !== el);
        if (!selection.length) closeBubble();
        else render();
      });
      return h('div', { class: 'target' }, h('code', {}, [el.localName, sourceFor(el, opts.sourceAttribute)].filter(Boolean).join(' · ')), selection.length > 1 ? remove : null);
    }));
    parts.comments.hidden = true;
    parts.secondary.textContent = 'Add element';
    parts.secondary.title = 'Pick another element for this comment (or Shift-click while picking)';
    parts.primary.textContent = 'Comment';
    drawSelection();
  }

  function fillThread(parts, t) {
    parts.title.textContent = `#${t.n}`;
    parts.state.textContent = { agent: 'Waiting on the agent', user: 'The agent replied', resolved: 'Resolved' }[t.turn] || '';
    const here = onThisPage(t);
    const rows = t.anchor.targets.map(target => h('div', { class: 'target' }, h('code', { title: target.selector }, target.source || target.selector)));
    if (!here) {
      const go = h('button', { type: 'button' }, 'Go to page');
      go.addEventListener('click', () => {
        try {
          const url = new URL(t.anchor.page.url);
          if (url.origin === win.location.origin) win.location.assign(url.href);
        } catch { /* not a URL this page can go to */ }
      });
      const sameOrigin = (() => { try { return new URL(t.anchor.page.url).origin === win.location.origin; } catch { return false; } })();
      rows.push(h('div', { class: 'target' }, h('code', {}, `On ${pageKey(t.anchor.page.url)}${t.anchor.window && t.anchor.window !== opts.window ? ` in ${t.anchor.window}` : ''}`), sameOrigin ? go : null));
    } else if (t.anchor.targets.length && !locate(doc, t.anchor.targets[0], opts.sourceAttribute)) {
      rows.push(h('div', { class: 'target' }, h('code', {}, 'Not found on this page now')));
    }
    parts.where.replaceChildren(...rows);
    const atBottom = parts.comments.scrollHeight - parts.comments.scrollTop - parts.comments.clientHeight < 8;
    parts.comments.hidden = false;
    parts.comments.replaceChildren(...t.comments.map(c => h('li', {},
      h('div', { class: `who ${c.author}` }, c.author === 'agent' ? 'Agent' : 'You', h('time', { datetime: c.at, title: new Date(c.at).toLocaleString() }, ago(c.at))),
      h('p', {}, c.body))));
    if (atBottom) parts.comments.scrollTop = parts.comments.scrollHeight;
    parts.text.placeholder = t.turn === 'resolved' ? 'Reply to reopen…' : 'Reply…';
    parts.secondary.textContent = t.turn === 'resolved' ? 'Reopen' : 'Resolve';
    parts.secondary.className = t.turn === 'user' ? 'primary' : '';
    parts.primary.textContent = 'Reply';
    parts.primary.className = t.turn === 'user' ? '' : 'primary';
    sels.replaceChildren();
  }

  async function submit(parts) {
    const body = parts.text.value.trim();
    if (!body || parts.busy) return;
    if (parts.kind === 'compose') {
      const live = selection.filter(el => el.isConnected);
      if (!live.length) {
        showNote(parts, 'The element is gone from the page. Pick it again.', true);
        return;
      }
      const anchor = { page: pageOf(win), window: opts.window || '', targets: live.map(el => describe(el, opts)) };
      await act(parts, () => bindings.Open(anchor, body), 'Comment sent to the agent.', t => {
        closeBubble();
        flashPin(t && t.id);
      });
    } else {
      await act(parts, () => bindings.Reply(parts.id, body), 'Reply sent.', () => { parts.text.value = ''; });
    }
  }

  async function act(parts, call, done, after) {
    parts.busy = true;
    parts.primary.disabled = parts.secondary.disabled = true;
    try {
      const t = await call();
      mergeThread(t);
      say(done);
      if (after) after(t);
    } catch (err) {
      showNote(parts, `Couldn't save: ${messageOf(err)}`, true);
    } finally {
      parts.busy = false;
      parts.primary.disabled = parts.secondary.disabled = false;
    }
  }

  function showNote(parts, text, error = false) {
    parts.note.textContent = text;
    parts.note.classList.toggle('error', error);
    parts.note.hidden = false;
  }

  function anchorRect() {
    if (!bubble) return null;
    if (bubble.kind === 'compose') {
      const el = selection.find(x => x.isConnected);
      return el ? el.getBoundingClientRect() : null;
    }
    const t = byId(bubble.id);
    if (!t || !onThisPage(t)) return null;
    const pin = pins.querySelector(`[data-id="${t.id}"]`);
    if (pin) return pin.getBoundingClientRect();
    const el = t.anchor.targets.length ? locate(doc, t.anchor.targets[0], opts.sourceAttribute) : null;
    return el ? el.getBoundingClientRect() : null;
  }

  function positionBubble() {
    if (!bubbleParts) return;
    const el = bubbleParts.el;
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const w = el.offsetWidth || 320;
    const bh = el.offsetHeight || 200;
    const r = anchorRect();
    let left;
    let top;
    if (!r) {
      left = vw - w - 16;
      top = vh - bh - 64;
    } else if (r.right + 12 + w <= vw - 8) {
      left = r.right + 12;
      top = r.top;
    } else if (r.left - 12 - w >= 8) {
      left = r.left - 12 - w;
      top = r.top;
    } else {
      left = r.left;
      top = r.bottom + 12 + bh <= vh - 8 ? r.bottom + 12 : r.top - 12 - bh;
    }
    el.style.left = `${Math.round(clamp(left, 8, vw - w - 8))}px`;
    el.style.top = `${Math.round(clamp(top, 8, vh - bh - 8))}px`;
  }

  function drawSelection() {
    sels.replaceChildren(...selection.filter(el => el.isConnected).map(el => {
      const box = h('div', { class: 'sel' });
      place(box, el.getBoundingClientRect());
      return box;
    }));
  }

  // ---- pins -----------------------------------------------------------------
  /** @type {Map<string, HTMLButtonElement>} */
  const pinNodes = new Map();

  // Pins are kept by thread and updated in place: the page redraws them on
  // every mutation and scroll, and a pin replaced between pointerdown and
  // click would swallow the click (and drop focus).
  function renderPins() {
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const activeId = bubble && bubble.kind === 'thread' ? bubble.id : '';
    const seen = new Set();
    for (const t of threads) {
      if (!onThisPage(t) || !t.anchor.targets.length) continue;
      if (t.turn === 'resolved' && !showResolved && t.id !== activeId) continue;
      const target = t.anchor.targets[0];
      const el = locate(doc, target, opts.sourceAttribute);
      let x;
      let y;
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw || (r.width === 0 && r.height === 0)) continue;
        // Top-left: in a left-to-right layout that is where the content
        // starts, where a full-width block's right edge may be far from it.
        x = r.left - 10;
        y = r.top - 12;
      } else {
        x = target.box.x - 10 - win.scrollX;
        y = target.box.y - 12 - win.scrollY;
      }
      seen.add(t.id);
      let pin = pinNodes.get(t.id);
      if (!pin) {
        pin = h('button', { type: 'button', 'data-id': t.id });
        const id = t.id;
        pin.addEventListener('click', () => (bubble && bubble.kind === 'thread' && bubble.id === id ? closeBubble() : openThread(id)));
        pinNodes.set(t.id, pin);
        pins.append(pin);
      }
      pin.className = ['pin', el ? '' : 'lost', t.turn === 'user' ? 'needs-you' : '', t.turn === 'resolved' ? 'resolved' : '', t.id === activeId ? 'active' : ''].filter(Boolean).join(' ');
      pin.textContent = String(t.n);
      pin.setAttribute('aria-label', `Comment ${t.n}: ${turnWords(t)}${el ? '' : ', element not found'}`);
      pin.style.left = `${Math.round(clamp(x, 4, vw - 30))}px`;
      pin.style.top = `${Math.round(clamp(y, 4, vh - 26))}px`;
    }
    for (const [id, pin] of pinNodes) {
      if (!seen.has(id)) {
        pin.remove();
        pinNodes.delete(id);
      }
    }
  }

  function flashPin(id) {
    const pin = id && pins.querySelector(`[data-id="${id}"]`);
    if (pin && pin.animate && !win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      pin.animate([{ transform: 'scale(1.5)' }, { transform: 'scale(1)' }], { duration: 300, easing: 'ease-out' });
    }
  }

  // ---- the dock: the chip, the inbox, the picking help ----------------------
  let pulseUntil = 0;
  function pulse() {
    pulseUntil = Date.now() + 3000;
    win.setTimeout(() => { if (!destroyed) renderDock(); }, 3100);
  }

  function renderDock() {
    const open = threads.filter(t => t.turn !== 'resolved');
    const needYou = open.filter(t => t.turn === 'user');
    const withAgent = open.filter(t => t.turn === 'agent');
    const resolved = threads.filter(t => t.turn === 'resolved');

    const summary = [];
    if (needYou.length) summary.push(h('span', { class: 'dot needs-you' }), `${needYou.length} need${needYou.length === 1 ? 's' : ''} you`);
    if (withAgent.length) summary.push(h('span', { class: 'dot with-agent' }), `${withAgent.length} with agent`);
    if (!summary.length) summary.push(h('span', { class: 'dot' }), 'Comments');
    const chip = h('button', { type: 'button', class: 'chip', 'aria-expanded': String(inboxOpen), 'aria-label': `Comments: ${needYou.length} need you, ${withAgent.length} with the agent` }, ...summary);
    chip.addEventListener('click', () => { inboxOpen = !inboxOpen; if (inboxOpen) stopPicking(); renderDock(); });
    const add = h('button', { type: 'button', class: 'add', 'aria-pressed': String(picking), 'aria-label': 'Comment on an element', title: `Comment on an element (${hotkeyLabel(hotkey, isApple)})` }, '+');
    add.addEventListener('click', () => (picking ? stopPicking() : startPicking()));
    const bar = h('div', { class: `bar${Date.now() < pulseUntil ? ' pulse' : ''}` }, chip, add);

    const parts = [];
    if (inboxOpen) {
      const list = h('div', { class: 'inbox', role: 'region', 'aria-label': 'Comments' });
      const section = (title, items) => {
        if (!items.length) return;
        list.append(h('h3', {}, title), ...items.map(row));
      };
      section('Needs you', needYou);
      section('With the agent', withAgent);
      if (showResolved) section('Resolved', resolved);
      if (!open.length && !(showResolved && resolved.length)) list.append(h('p', { class: 'empty' }, `No open comments. Press ${hotkeyLabel(hotkey, isApple)} to comment on an element.`));
      if (resolved.length) {
        const more = h('button', { type: 'button', class: 'more' }, showResolved ? 'Hide resolved' : `Show resolved (${resolved.length})`);
        more.addEventListener('click', () => { showResolved = !showResolved; render(); });
        list.append(more);
      }
      parts.push(list);
    }
    if (picking) {
      parts.push(h('div', { class: 'help', role: 'status' },
        'Click an element to comment · ', h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' parent/child · ', h('kbd', {}, '⇧'), '-click for several · ', h('kbd', {}, 'Esc'), ' stop'));
    }
    parts.push(bar);
    dock.replaceChildren(...parts);
  }

  function row(t) {
    const last = t.comments[t.comments.length - 1];
    const where = t.anchor.targets.length ? (t.anchor.targets[0].source || t.anchor.targets[0].tag) : '';
    const page = onThisPage(t) ? '' : ` · ${pageKey(t.anchor.page.url)}`;
    const btn = h('button', { type: 'button', class: `row ${t.turn === 'user' ? 'needs-you' : t.turn}` },
      h('span', { class: 'n' }, String(t.n)),
      h('span', { class: 'text' }, last ? `${last.author === 'agent' ? 'Agent: ' : ''}${last.body}` : ''),
      h('code', {}, `${where}${page}`));
    btn.addEventListener('click', () => openThread(t.id, { scroll: true }));
    return btn;
  }

  // ---- redrawing ------------------------------------------------------------
  function render() {
    if (destroyed) return;
    renderPins();
    renderDock();
    renderBubble();
    if (bubble && bubble.kind === 'compose') drawSelection();
    else sels.replaceChildren();
    if (picking) drawHighlight();
  }

  function schedule() {
    if (frame || destroyed) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      renderPins();
      if (bubble) positionBubble();
      if (bubble && bubble.kind === 'compose') drawSelection();
      if (picking) drawHighlight();
    });
  }

  const observer = new win.MutationObserver(records => {
    if (records.every(r => host.contains(r.target) || r.target === host)) return;
    schedule();
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const timer = win.setInterval(schedule, 1000);

  const listeners = [
    [doc, 'pointermove', onMove, true],
    [win, 'keydown', onKey, true],
    [win, 'scroll', schedule, true],
    [win, 'resize', schedule, false],
    [win, 'hashchange', render, false],
    [win, 'popstate', render, false],
    ...BLOCKED.map(type => [doc, type, onBlocked, true]),
  ];
  for (const [target, type, fn, capture] of listeners) target.addEventListener(type, fn, { capture, passive: false });

  function say(text) {
    live.textContent = '';
    win.setTimeout(() => { live.textContent = text; }, 30);
  }

  render();

  return {
    open: startPicking,
    close() {
      stopPicking();
      closeBubble();
      inboxOpen = false;
      renderDock();
    },
    toggle() {
      if (picking) stopPicking();
      else startPicking();
    },
    isPicking: () => picking,
    showThread: id => openThread(String(id), { scroll: true }),
    refresh() {
      return Promise.resolve(bindings.Threads()).then(list => setThreads(list));
    },
    destroy() {
      destroyed = true;
      for (const [target, type, fn, capture] of listeners) target.removeEventListener(type, fn, { capture });
      observer.disconnect();
      win.clearInterval(timer);
      if (frame) win.cancelAnimationFrame(frame);
      if (typeof unsubscribe === 'function') unsubscribe();
      host.remove();
    },
  };
}

// ---- helpers ----------------------------------------------------------------

/** createElement with attributes and children; text is set as text, never parsed. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (name === 'hidden') el.hidden = true;
    else el.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child != null) el.append(child);
  return el;
}

function place(el, r) {
  el.style.left = `${Math.round(r.left)}px`;
  el.style.top = `${Math.round(r.top)}px`;
  el.style.width = `${Math.round(r.width)}px`;
  el.style.height = `${Math.round(r.height)}px`;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function turnWords(t) {
  return { agent: 'waiting on the agent', user: 'the agent replied', resolved: 'resolved' }[t.turn] || '';
}

function ago(at) {
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

function messageOf(err) {
  if (!err) return 'unknown error';
  const text = err.message || String(err);
  try {
    const parsed = JSON.parse(text);
    return parsed.message || parsed.userMsg || text;
  } catch {
    return text;
  }
}

/** "mod+shift+a" → { key: 'a', meta, ctrl, shift, alt }; mod is ⌘ on Apple platforms, Ctrl elsewhere. */
export function parseHotkey(spec, isApple) {
  const parts = String(spec).toLowerCase().split('+').map(p => p.trim()).filter(Boolean);
  const out = { key: '', meta: false, ctrl: false, shift: false, alt: false };
  for (const p of parts) {
    if (p === 'mod') out[isApple ? 'meta' : 'ctrl'] = true;
    else if (p === 'cmd' || p === 'meta') out.meta = true;
    else if (p === 'ctrl' || p === 'control') out.ctrl = true;
    else if (p === 'shift') out.shift = true;
    else if (p === 'alt' || p === 'option') out.alt = true;
    else out.key = p;
  }
  return out;
}

function matches(event, hk) {
  if (!hk.key) return false;
  const key = event.code && event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : String(event.key).toLowerCase();
  return key === hk.key && event.metaKey === hk.meta && event.ctrlKey === hk.ctrl && event.shiftKey === hk.shift && event.altKey === hk.alt;
}

function hotkeyLabel(hk, isApple) {
  const mods = isApple
    ? [hk.ctrl && '⌃', hk.alt && '⌥', hk.shift && '⇧', hk.meta && '⌘']
    : [hk.ctrl && 'Ctrl+', hk.alt && 'Alt+', hk.shift && 'Shift+', hk.meta && 'Win+'];
  return mods.filter(Boolean).join('') + hk.key.toUpperCase();
}
