// The source stamps: a Babel plugin for JSX and a Vue template transform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transformSync } from '@babel/core';
import { compile } from '@vue/compiler-dom';
import { annotateSource } from '../source/babel.js';
import { annotateSourceVue } from '../source/vue.js';

const jsx = (code, options) => transformSync(code, {
  filename: '/app/frontend/src/Card.jsx',
  babelrc: false,
  configFile: false,
  parserOpts: { plugins: ['jsx'] },
  plugins: [annotateSource({ root: '/app/frontend', ...options })],
}).code;

test('JSX host elements get file:line', () => {
  const out = jsx('const Card = () => (\n  <div className="card">\n    <button>Save</button>\n    <Inner />\n    <wk-dialog />\n  </div>\n);');
  assert.match(out, /<div className="card" data-src="src\/Card\.jsx:2">/);
  assert.match(out, /<button data-src="src\/Card\.jsx:3">/);
  assert.match(out, /<wk-dialog data-src="src\/Card\.jsx:5" \/>/);
  assert.match(out, /<Inner \/>/, 'components are not stamped');
});

test('JSX: an existing stamp is kept, member expressions are skipped, the attribute is configurable', () => {
  assert.match(jsx('<div data-src="elsewhere:1" />'), /<div data-src="elsewhere:1" \/>/);
  assert.match(jsx('<motion.div />'), /<motion\.div \/>/);
  assert.match(jsx('<p />', { attribute: 'data-where' }), /<p data-where="src\/Card\.jsx:1" \/>/);
});

test('Vue template elements get file:line', () => {
  const { code } = compile('<div class="card">\n  <button>Save</button>\n  <MyThing />\n</div>', {
    filename: '/app/frontend/src/Card.vue',
    nodeTransforms: [annotateSourceVue({ root: '/app/frontend' })],
  });
  assert.match(code, /"data-src": "src\/Card\.vue:1"/);
  assert.match(code, /"data-src": "src\/Card\.vue:2"/);
  assert.doesNotMatch(code, /MyThing[^\n]*data-src/);
});
