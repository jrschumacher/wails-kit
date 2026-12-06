import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHotkey } from '../src/index.js';

test('mod is ⌘ on Apple platforms and Ctrl elsewhere', () => {
  assert.deepEqual(parseHotkey('mod+shift+a', true), { key: 'a', meta: true, ctrl: false, shift: true, alt: false });
  assert.deepEqual(parseHotkey('mod+shift+a', false), { key: 'a', meta: false, ctrl: true, shift: true, alt: false });
  assert.deepEqual(parseHotkey('Ctrl+Alt+K', true), { key: 'k', meta: false, ctrl: true, shift: false, alt: true });
});
