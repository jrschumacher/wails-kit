// A Babel plugin that stamps every host JSX element (<div>, <button>,
// <wk-dialog>: lowercase names) with data-src="path/to/File.tsx:LINE", so a
// comment on it says where its code is. Components (<Card>) aren't stamped:
// the element they render is, at the line in the component's own file.
//
// Dev builds only. With Vite and React:
//
//   import { annotateSource } from '@wails-kit/annotate/source/babel';
//   export default defineConfig(({ command }) => ({
//     plugins: [react({ babel: { plugins: command === 'serve' ? [annotateSource()] : [] } })],
//   }));
import path from 'node:path';

/**
 * @param {{ attribute?: string, root?: string }} [options]
 *   attribute: the attribute to stamp (default data-src, the overlay's default).
 *   root: paths are written relative to it (default the working directory).
 */
export function annotateSource({ attribute = 'data-src', root = process.cwd() } = {}) {
  return function wailsKitAnnotateSource({ types: t }) {
    return {
      name: 'wails-kit-annotate-source',
      visitor: {
        JSXOpeningElement(p, state) {
          const node = p.node;
          if (node.name.type !== 'JSXIdentifier' || !/^[a-z]/.test(node.name.name) || !node.loc) return;
          if (node.attributes.some(a => a.type === 'JSXAttribute' && a.name && a.name.name === attribute)) return;
          const file = state.filename ? path.relative(root, state.filename).split(path.sep).join('/') : 'unknown';
          node.attributes.push(t.jsxAttribute(t.jsxIdentifier(attribute), t.stringLiteral(`${file}:${node.loc.start.line}`)));
        },
      },
    };
  };
}

export default annotateSource;
