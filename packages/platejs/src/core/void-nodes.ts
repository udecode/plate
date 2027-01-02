import { facet, type FacetNode, provide } from './facet';
import { type DOMPart, keyFacet, partsFacet, pressFacet } from './facets';
import {
  childBeside,
  ends,
  entryAt,
  isCollapsed,
  isInline,
  isTextblock,
  point,
  rangeOf,
  span,
  widthOf,
} from './read';
import { schemaFacet } from './schema';
import {
  type EditorState,
  isElementNode,
  type NodeKey,
  type Transaction,
} from './types';
import { caretInto, select } from './verbs';

const isSelectable = (tx: Transaction, key: NodeKey): boolean => {
  const type = tx.state.doc.node(key)?.value.type ?? '';
  const spec = facet(tx, schemaFacet).nodes.get(type);
  return !!spec?.void && spec.selectable !== false;
};
/** Selects an element without content as a whole. Returns whether it can be selected. */
function choose(tx: Transaction, key: NodeKey | null): boolean {
  if (!key || !isSelectable(tx, key)) return false;
  select(tx, { kind: 'node', keys: [key] });
  return true;
}
/** The element without content next to a caret, over the edges of the blocks around it but not over other text. */
function voidBeside(
  state: EditorState,
  from: number,
  root: string | undefined,
  side: -1 | 1
): NodeKey | null {
  const { doc, schema } = state;
  const last = side < 0 ? 0 : doc.size(root);
  for (let pos = from; ; pos += side) {
    const near = childBeside(state, point(pos, root), side);
    if (!near) {
      if (pos === last) return null;
      continue;
    }
    const { at, node } = near;
    if (!isElementNode(node) || isTextblock(state, node.type)) return null;
    if (!schema.nodes[node.type]?.void) continue;
    return entryAt(doc, point(at, root))?.[0] ?? null;
  }
}
/** Moves the caret with the left and right arrows onto an element without content, and with any arrow away from it. */
function step(tx: Transaction, side: -1 | 1, isLine: boolean): boolean {
  const { state } = tx;
  const { selection } = state;
  if (selection?.kind === 'node') {
    const key = side < 0 ? selection.keys[0] : selection.keys.at(-1);
    const hit = key && state.doc.node(key);
    if (!hit) return false;
    const { at, value } = hit;
    const edge = side < 0 ? at.pos : at.pos + widthOf(state, value);
    if (isInline(state, value)) select(tx, point(edge, at.root));
    else if (!choose(tx, voidBeside(state, edge, at.root, side))) {
      caretInto(tx, edge, at.root, side);
    }
    return true;
  }
  const range = rangeOf(selection);
  if (isLine || !range || !isCollapsed(range)) return false;
  const { from, root } = ends(range);
  return choose(tx, voidBeside(state, from, root, side));
}
const ARROWS: Readonly<Record<string, readonly [-1 | 1, boolean]>> = {
  arrowleft: [-1, false],
  arrowright: [1, false],
  arrowup: [-1, true],
  arrowdown: [1, true],
};
const SELECTED: DOMPart = {
  kind: 'node',
  attrs: { 'data-selected': 'true' },
};
const CHOSEN: DOMPart = {
  kind: 'node',
  attrs: { ...SELECTED.attrs, 'data-editor-selection-mode': 'node' },
};
/** Selects elements without content as a whole, with a press or with the arrow keys, and marks what is selected. */
export const voidNodes: readonly FacetNode[] = [
  /*#__PURE__*/
  provide(pressFacet, choose),
  /*#__PURE__*/
  provide(
    keyFacet,
    ({ editor, combos }) => {
      const [side, isLine] = ARROWS[combos[0] ?? ''] ?? [];
      if (!side) return false;
      let isDone = false;
      editor.update((tx) => {
        isDone = step(tx, side, !!isLine);
      });
      return isDone;
    },
    { precedence: 'low' }
  ),
  /*#__PURE__*/
  provide(
    partsFacet,
    function* voidNodes({ doc, schema, selection }, { visible }) {
      if (selection?.kind === 'node') {
        for (const node of selection.keys) yield [node, CHOSEN];
      }
      const range = rangeOf(selection);
      if (!range || isCollapsed(range)) return;
      const { from, root, to } = ends(range);
      for (const { anchor, focus } of visible) {
        if (anchor.root !== root) continue;
        const low = Math.max(from, anchor.pos);
        const high = Math.min(to, focus.pos);
        if (low >= high) continue;
        for (const [node, at, value] of doc.nodes(span(low, high, root))) {
          const isVoid = isElementNode(value) && schema.nodes[value.type]?.void;
          if (isVoid && at.pos >= from && at.pos < to) {
            yield [node, SELECTED];
          }
        }
      }
    }
  ),
];
