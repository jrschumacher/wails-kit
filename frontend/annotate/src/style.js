// The overlay's styles. It draws inside a shadow root so the app's stylesheet
// can't deform it, and it is adopted as a constructed stylesheet so a strict
// CSP (no 'unsafe-inline' styles) doesn't block it.
//
// The shadow boundary doesn't protect the host element itself: a page rule
// like `div { font-size: 41px !important }` reaches it and everything inside
// inherits the result. Only an important inline declaration beats that, so
// the host's box and inherited text properties are pinned inline (HOST_RESET),
// through the CSSOM, which CSP allows.
//
// Colours come from @wails-kit/ui's tokens when the page has them (custom
// properties inherit through the boundary), with fallbacks for an app that
// doesn't use the kit's UI.

export const HOST_RESET = [
  ['position', 'fixed'], ['inset', '0'], ['margin', '0'], ['padding', '0'], ['border', '0'],
  ['display', 'block'], ['overflow', 'visible'], ['z-index', '2147483647'], ['pointer-events', 'none'],
  ['opacity', '1'], ['transform', 'none'], ['filter', 'none'], ['clip-path', 'none'], ['visibility', 'visible'],
  ['width', 'auto'], ['height', 'auto'], ['background', 'none'],
  ['font', '13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif'],
  ['color', 'var(--wka-text)'], ['letter-spacing', 'normal'], ['word-spacing', 'normal'],
  ['text-transform', 'none'], ['text-align', 'left'], ['text-indent', '0'], ['text-shadow', 'none'],
  ['white-space', 'normal'], ['direction', 'ltr'], ['cursor', 'auto'],
];

export const STYLE = `
:host {
  --wka-accent: var(--wk-color-accent, #2f6fed);
  --wka-on-accent: var(--wk-color-on-accent, #fff);
  --wka-attention: var(--wk-color-attention, #d9480f);
  --wka-on-attention: var(--wk-color-on-attention, #fff);
  --wka-surface: var(--wk-color-surface, #fff);
  --wka-text: var(--wk-color-text, #1d1d1f);
  --wka-dim: var(--wk-color-text-secondary, #6b6b70);
  --wka-rule: var(--wk-color-hairline-strong, rgba(0,0,0,.16));
  --wka-fill: var(--wk-color-fill, rgba(0,0,0,.05));
  --wka-shadow: var(--wk-shadow-popover, 0 8px 28px rgba(0,0,0,.22), 0 0 0 .5px rgba(0,0,0,.12));
  --wka-mono: var(--wk-font-family-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  --wka-radius: 8px;
}
@media (prefers-color-scheme: dark) {
  :host {
    --wka-surface: var(--wk-color-surface, #2a2a2d);
    --wka-text: var(--wk-color-text, #f2f2f4);
    --wka-dim: var(--wk-color-text-secondary, #a1a1a8);
    --wka-rule: var(--wk-color-hairline-strong, rgba(255,255,255,.18));
    --wka-fill: var(--wk-color-fill, rgba(255,255,255,.07));
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.hi, .sel { position: absolute; pointer-events: none; border: 2px solid var(--wka-accent); border-radius: 3px;
  background: color-mix(in srgb, var(--wka-accent) 12%, transparent); }
.sel { border-style: dashed; background: color-mix(in srgb, var(--wka-accent) 8%, transparent); }
.hi .tag { position: absolute; left: -2px; bottom: 100%; margin-bottom: 3px; max-width: 420px; overflow: hidden; text-overflow: ellipsis;
  background: var(--wka-accent); color: var(--wka-on-accent); font: 11px/1 var(--wka-mono); padding: 4px 6px; border-radius: 3px; white-space: nowrap; }
.hi.below .tag { bottom: auto; top: 100%; margin: 3px 0 0; }

.pin { position: absolute; pointer-events: auto; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px 11px 11px 3px;
  border: 2px solid var(--wka-surface); background: var(--wka-accent); color: var(--wka-on-accent);
  font: 600 11px/18px system-ui, sans-serif; text-align: center; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.35); }
.pin.needs-you { background: var(--wka-attention); color: var(--wka-on-attention); }
.pin.resolved { background: var(--wka-dim); opacity: .75; }
.pin.lost { background: var(--wka-surface); color: var(--wka-dim); border: 2px dashed var(--wka-dim); }
.pin.active { outline: 2px solid var(--wka-text); outline-offset: 1px; }
.pin:focus-visible { outline: 2px solid var(--wka-accent); outline-offset: 2px; }

.bubble { position: absolute; pointer-events: auto; width: 320px; max-height: min(70vh, 520px); display: flex; flex-direction: column;
  background: var(--wka-surface); color: var(--wka-text); border-radius: var(--wka-radius); box-shadow: var(--wka-shadow); }
.bubble.ghost { opacity: .35; pointer-events: none; }
.bubble header { display: flex; align-items: center; gap: 8px; padding: 10px 12px 6px; }
.bubble header h2 { margin: 0; font-size: 13px; font-weight: 600; }
.bubble header .state { color: var(--wka-dim); font-size: 12px; }
.bubble header .x { margin-left: auto; }
.where { margin: 0 12px 6px; display: flex; flex-direction: column; gap: 2px; }
.where code, .row code { font: 11px/1.35 var(--wka-mono); color: var(--wka-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.where .target { display: flex; align-items: center; gap: 4px; }
.where .target code { flex: 1; }
.note { margin: 0 12px 6px; font-size: 12px; color: var(--wka-dim); }
.note.error { color: var(--wka-attention); }
.comments { list-style: none; margin: 0; padding: 0 12px; overflow: auto; flex: 1; min-height: 0; }
.comments li { padding: 8px 0; border-top: 1px solid var(--wka-rule); }
.comments .who { font-size: 12px; font-weight: 600; }
.comments .who.agent { color: var(--wka-accent); }
.comments time { margin-left: 6px; font-size: 11px; color: var(--wka-dim); font-weight: 400; }
.comments p { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.compose { padding: 8px 12px 12px; display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--wka-rule); }
textarea { width: 100%; min-height: 56px; max-height: 200px; resize: vertical; font: inherit; color: inherit; background: var(--wka-fill);
  border: 1px solid var(--wka-rule); border-radius: 6px; padding: 6px 8px; }
textarea:focus-visible { outline: 2px solid var(--wka-accent); outline-offset: 0; border-color: transparent; }
.actions { display: flex; align-items: center; gap: 6px; }
.actions .hint { color: var(--wka-dim); font-size: 11px; margin-right: auto; }

button { font: inherit; font-size: 12px; color: inherit; background: var(--wka-fill); border: 1px solid var(--wka-rule);
  border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:hover { background: color-mix(in srgb, var(--wka-text) 10%, transparent); }
button.primary { background: var(--wka-accent); border-color: var(--wka-accent); color: var(--wka-on-accent); font-weight: 600; }
button.primary:hover { background: color-mix(in srgb, var(--wka-accent) 88%, black); }
button.x { border: 0; background: none; color: var(--wka-dim); font-size: 16px; line-height: 1; padding: 2px 6px; }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible { outline: 2px solid var(--wka-accent); outline-offset: 1px; }

.dock { position: absolute; right: 16px; bottom: 16px; pointer-events: auto; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.bar { display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 18px; background: var(--wka-surface); box-shadow: var(--wka-shadow); }
.bar button { border: 0; background: none; border-radius: 15px; padding: 5px 10px; display: flex; align-items: center; gap: 6px; }
.bar button:hover { background: var(--wka-fill); }
.bar button.add { font-size: 15px; line-height: 1; padding: 5px 9px; }
.bar button.add[aria-pressed="true"] { background: var(--wka-accent); color: var(--wka-on-accent); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--wka-dim); flex: none; }
.dot.needs-you { background: var(--wka-attention); }
.dot.with-agent { background: var(--wka-accent); }
.bar.pulse .dot.needs-you { animation: pulse 1s ease-out 3; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--wka-attention) 70%, transparent); } 100% { box-shadow: 0 0 0 8px transparent; } }
@media (prefers-reduced-motion: reduce) { .bar.pulse .dot.needs-you { animation: none; } }
.help { padding: 6px 10px; border-radius: 6px; background: var(--wka-text); color: var(--wka-surface); font-size: 12px; box-shadow: var(--wka-shadow); }
.help kbd { font: 11px var(--wka-mono); padding: 0 3px; border-radius: 3px; background: color-mix(in srgb, var(--wka-surface) 20%, transparent); }

.inbox { width: 340px; max-height: min(60vh, 480px); overflow: auto; background: var(--wka-surface); border-radius: var(--wka-radius);
  box-shadow: var(--wka-shadow); padding: 6px; }
.inbox h3 { margin: 8px 6px 4px; font: 600 10px/1 system-ui, sans-serif; letter-spacing: .06em; text-transform: uppercase; color: var(--wka-dim); }
.inbox .empty { padding: 14px 8px; color: var(--wka-dim); text-align: center; }
.row { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; width: 100%; text-align: left; border: 0; background: none; padding: 6px; border-radius: 6px; }
.row:hover { background: var(--wka-fill); }
.row .n { grid-row: span 2; align-self: start; min-width: 20px; height: 20px; border-radius: 10px 10px 10px 3px; text-align: center;
  font: 600 11px/20px system-ui, sans-serif; background: var(--wka-accent); color: var(--wka-on-accent); padding: 0 5px; }
.row.needs-you .n { background: var(--wka-attention); color: var(--wka-on-attention); }
.row.resolved .n { background: var(--wka-dim); }
.row .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inbox .more { width: 100%; margin-top: 4px; border: 0; background: none; color: var(--wka-dim); }
`;
