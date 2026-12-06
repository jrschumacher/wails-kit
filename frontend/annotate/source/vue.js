// A Vue template compiler transform that stamps every plain element in a
// template with data-src="path/to/File.vue:LINE", so a comment on it says
// where its code is. Components aren't stamped: the elements they render are.
//
// Dev builds only. With Vite:
//
//   import { annotateSourceVue } from '@wails-kit/annotate/source/vue';
//   export default defineConfig(({ command }) => ({
//     plugins: [vue({ template: { compilerOptions: { nodeTransforms: command === 'serve' ? [annotateSourceVue()] : [] } } })],
//   }));
import path from 'node:path';

// @vue/compiler-core's NodeTypes and ElementTypes, inlined to need no import.
const ELEMENT = 1;
const TEXT = 2;
const ATTRIBUTE = 6;
const PLAIN_ELEMENT = 0;

/**
 * @param {{ attribute?: string, root?: string }} [options]
 */
export function annotateSourceVue({ attribute = 'data-src', root = process.cwd() } = {}) {
  return function wailsKitAnnotateSource(node, context) {
    if (node.type !== ELEMENT || node.tagType !== PLAIN_ELEMENT || !node.loc) return;
    if (node.props.some(p => p.type === ATTRIBUTE && p.name === attribute)) return;
    const file = context.filename ? path.relative(root, context.filename).split(path.sep).join('/') : 'unknown';
    const content = `${file}:${node.loc.start.line}`;
    node.props.push({
      type: ATTRIBUTE,
      name: attribute,
      nameLoc: node.loc,
      value: { type: TEXT, content, loc: node.loc },
      loc: node.loc,
    });
  };
}

export default annotateSourceVue;
