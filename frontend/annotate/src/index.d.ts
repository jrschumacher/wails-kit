// Types for @wails-kit/annotate. The thread shapes mirror the Go side's
// dev/annotate types (annotate.Thread and friends) as Wails sends them.

export type Author = 'user' | 'agent';
/** Whose move the thread waits on: the agent's, the developer's ('user'), or nobody's. */
export type Turn = 'agent' | 'user' | 'resolved';

export interface Box { x: number; y: number; w: number; h: number }

export interface Target {
  selector: string;
  /** "src/Card.tsx:40" from the dev build's source stamp; empty when nothing is stamped. */
  source?: string;
  tag: string;
  /** The kit component ("wk-button") the element is or is inside. */
  component?: string;
  text?: string;
  redacted?: boolean;
  box: Box;
}

export interface Page {
  url: string;
  title?: string;
  viewport: { w: number; h: number };
}

export interface Anchor {
  page: Page;
  window?: string;
  targets: Target[];
}

export interface Comment {
  id: string;
  author: Author;
  body: string;
  /** RFC 3339. */
  at: string;
}

export interface Thread {
  id: string;
  n: number;
  anchor: Anchor;
  comments: Comment[];
  turn: Turn;
  createdAt: string;
  resolvedAt?: string;
}

/** The payload of annotate:changed. */
export interface Changed { threads: Thread[] }

/** The Go service's Bindings(), as Wails generates them. */
export interface AnnotateBindings {
  Threads(): Promise<Thread[]>;
  Open(anchor: Anchor, body: string): Promise<Thread>;
  Reply(id: string, body: string): Promise<Thread>;
  Resolve(id: string): Promise<Thread>;
  Reopen(id: string): Promise<Thread>;
}

export interface MountOptions {
  bindings: AnnotateBindings;
  /** Calls the listener with every annotate:changed payload; returns a function that stops. */
  subscribe?: (listener: (changed: Changed) => void) => (() => void) | void;
  /** Starts and stops picking. "mod" is ⌘ on Apple platforms, Ctrl elsewhere. Default "mod+shift+a". */
  hotkey?: string;
  /** The attribute the dev build stamps with file:line. Default "data-src". */
  sourceAttribute?: string;
  /** Characters of an element's text kept with a comment. Default 80. */
  textLimit?: number;
  /** The app's name for this window, so another window's comments aren't pinned here. */
  window?: string;
  /** True withholds the element's text (checked on the element and every ancestor). */
  redact?: ((el: Element) => boolean) | null;
}

export interface Overlay {
  /** Start picking an element to comment on. */
  open(): void;
  /** Stop picking and close any open comment. */
  close(): void;
  toggle(): void;
  isPicking(): boolean;
  /** Open a thread by id, scrolling its element into view when it's on this page. */
  showThread(id: string | number): void;
  /** Read the threads again. */
  refresh(): Promise<void>;
  /** Remove the overlay and every listener it added. */
  destroy(): void;
}

export function mount(options: MountOptions): Overlay;

export function describe(el: Element, options: { sourceAttribute?: string; redact?: MountOptions['redact']; textLimit: number }): Target;
export function locate(doc: Document, target: Target, sourceAttribute?: string): Element | null;
export function pageKey(url: string): string;
export function parseHotkey(spec: string, isApple: boolean): { key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean };
