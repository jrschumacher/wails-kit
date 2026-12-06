// The demo page mounts the overlay on an in-memory stand-in for the Go
// service, which behaves as dev/annotate's Store does. window.fake lets the
// browser tests (and you, from the console) play the agent.
import { mount } from '../src/index.js';

const threads = [];
const listeners = new Set();
const clone = v => JSON.parse(JSON.stringify(v));
const turnOf = t => (t.resolvedAt ? 'resolved' : t.comments.at(-1).author === 'agent' ? 'user' : 'agent');
const emit = () => { for (const fn of listeners) fn({ threads: clone(threads) }); };
const find = id => {
  const t = threads.find(x => x.id === id);
  if (!t) throw new Error(`no thread "${id}"`);
  return t;
};
const comment = (t, author, body) => {
  const n = t.comments.length + 1;
  t.comments.push({ id: `${String(n).padStart(3, '0')}-${author}`, author, body: body.trim(), at: new Date().toISOString() });
  t.turn = turnOf(t);
};
const write = fn => (...args) => {
  const t = fn(...args);
  t.turn = turnOf(t);
  emit();
  return Promise.resolve(clone(t));
};

const calls = [];
const bindings = {
  Threads: () => Promise.resolve(clone(threads)),
  Open: write((anchor, body) => {
    calls.push({ Open: clone({ anchor, body }) });
    const n = threads.length + 1;
    const t = { id: String(n).padStart(4, '0'), n, anchor, comments: [], createdAt: new Date().toISOString() };
    comment(t, 'user', body);
    threads.push(t);
    return t;
  }),
  Reply: write((id, body) => {
    const t = find(id);
    delete t.resolvedAt;
    comment(t, 'user', body);
    return t;
  }),
  Resolve: write(id => {
    const t = find(id);
    t.resolvedAt = new Date().toISOString();
    return t;
  }),
  Reopen: write(id => {
    const t = find(id);
    delete t.resolvedAt;
    return t;
  }),
};

window.fake = {
  calls,
  threads: () => clone(threads),
  agentReply(id, body) {
    const t = find(id);
    comment(t, 'agent', body);
    emit();
  },
};

const log = document.getElementById('log');
document.getElementById('form').addEventListener('submit', e => { e.preventDefault(); log.textContent = 'submitted'; });
document.getElementById('save').addEventListener('click', () => { log.textContent = 'save clicked'; });
document.getElementById('move').addEventListener('click', () => document.getElementById('save').classList.toggle('moved'));

window.overlay = mount({
  bindings,
  subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  window: 'main',
  redact: el => el.classList.contains('private'),
});
window.demoReady = true;
