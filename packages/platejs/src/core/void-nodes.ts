import { facet, type FacetNode, provide } from './facet';
import {
  type DecorationEntry,
  decorationFacet,
  keyFacet,
  pressFacet,
  type ViewScope,
} from './facets';
import {
  childBeside,
  elementOf,
  ends,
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
    for (const [key, { pos: start }] of doc.nodes(span(at, at + 1, root))) {
      if (start === at) return key;
    }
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
    else {
      const near = voidBeside(state, edge, at.root, side);
      if (near && isSelectable(tx, near)) {
        select(tx, { kind: 'node', keys: [near] });
      } else caretInto(tx, edge, at.root, side);
    }
    return true;
  }
  const range = rangeOf(selection);
  if (isLine || !range || range.anchor.pos !== range.focus.pos) return false;
  const { from: pos, root } = ends(range);
  const key = voidBeside(state, pos, root, side);
  if (!key || !isSelectable(tx, key) || !elementOf(tx, key)) return false;
  select(tx, { kind: 'node', keys: [key] });
  return true;
}
const ARROWS: Readonly<Record<string, readonly [-1 | 1, boolean]>> = {
  arrowleft: [-1, false],
  arrowright: [1, false],
  arrowup: [-1, true],
  arrowdown: [1, true],
};
const SELECTED = { 'data-selected': 'true' };
type ScopeDecorator = DecorationEntry['decorate'];

const SCOPE_DECORATORS =
  /*#__PURE__*/
  new WeakMap<ViewScope, ScopeDecorator>();

/** Registers a view-scoped decoration generator for `scope` (inherited by nested scopes). */
export function registerScopeDecorator(
  scope: ViewScope,
  decorate: ScopeDecorator
): () => void {
  SCOPE_DECORATORS.set(scope, decorate);
  return () => {
    if (SCOPE_DECORATORS.get(scope) === decorate) {
      SCOPE_DECORATORS.delete(scope);
    }
  };
}

/** Selects elements without content as a whole, with a press or with the arrow keys, and marks what is selected. */
export const voidNodes: readonly FacetNode[] = [
  /*#__PURE__*/
  provide(decorationFacet, {
    pluginKey: 'scope-filter',
    *decorate(context) {
      for (
        let cur: ViewScope | undefined = context.scope;
        cur;
        cur = cur.parent
      ) {
        const run = SCOPE_DECORATORS.get(cur);
        if (run) yield* run(context);
      }
    },
  }),
  /*#__PURE__*/
  provide(pressFacet, (tx, key) => {
    if (!isSelectable(tx, key)) return false;
    select(tx, { kind: 'node', keys: [key] });
    return true;
  }),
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
  provide(decorationFacet, {
    pluginKey: 'void',
    *decorate({ state: { doc, schema, selection }, visible }) {
      if (selection?.kind === 'node') {
        for (const node of selection.keys) {
          yield { kind: 'node', node, attrs: SELECTED };
        }
      }
      const range = rangeOf(selection);
      if (!range || range.anchor.pos === range.focus.pos) return;
      const from = Math.min(range.anchor.pos, range.focus.pos);
      const to = Math.max(range.anchor.pos, range.focus.pos);
      for (const { anchor, focus } of visible) {
        if (anchor.root !== range.anchor.root) continue;
        const low = Math.max(from, anchor.pos);
        const high = Math.min(to, focus.pos);
        if (low >= high) continue;
        for (const [node, at, value] of doc.nodes(
          span(low, high, anchor.root)
        )) {
          const isVoid = isElementNode(value) && schema.nodes[value.type]?.void;
          if (isVoid && at.pos >= from && at.pos < to) {
            yield { kind: 'node', node, attrs: SELECTED };
          }
        }
      }
    },
  }),
];
