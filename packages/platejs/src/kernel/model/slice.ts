import {
  type EditorState,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Selection,
  type Slice,
  type Span,
  widths,
} from './types';

export { isLazyChildrenGetter } from './types';

/** Copies nodes without their ids, so that they get some of their own. */
export const withoutIds = (nodes: readonly NodeJSON[]): NodeJSON[] =>
  nodes.map((node) => {
    if (!node.children) return node;
    const { children, id: _, ...rest } = node;
    return { ...rest, children: withoutIds(children) };
  });
/** An element and where it is now. */
export interface Block {
  readonly key: NodeKey;
  /** The position before it. */
  readonly at: number;
  /** The first position inside it. */
  readonly start: number;
  /** The last position inside it. */
  readonly end: number;
  readonly root: string | undefined;
  readonly node: Extract<NodeJSON, { type: string }>;
}

/** Creates a document position point with optional named root and boundary association. */
export const point = (pos: number, root?: string, assoc: -1 | 1 = 1): Point =>
  root === undefined ? { pos, assoc } : { pos, assoc, root };
/** Wraps serialized nodes and open depths into a transferable `Slice`. */
export const sliceOf = (
  children: readonly NodeJSON[],
  openStart = 0,
  openEnd = openStart
): Slice => ({ value: { children }, openStart, openEnd });
/** The text range of a selection, or null for selected nodes, cells and records. */
export function rangeOf(selection: Selection | null): Span | null {
  if (selection?.kind === 'text') return selection.range;
  if (selection?.kind === 'multi-range') {
    return selection.ranges[selection.primary] ?? null;
  }
  return null;
}
/** How many positions a node takes up. A void element takes one. */
export function widthOf(state: EditorState, node: NodeJSON): number {
  if (node.type === undefined) return node.text.length;
  if (state.schema.nodes[node.type]?.void) return 1;
  return (
    widths.get(state.schema)?.get(node) ??
    node.children.reduce((sum, child) => sum + widthOf(state, child), 2)
  );
}
/** Whether elements of a type hold text. An inline element is none, though it may hold text. */
export function isTextblock({ schema }: EditorState, type: string): boolean {
  const spec = schema.nodes[type];
  return (
    !!spec &&
    !spec.inline &&
    !spec.void &&
    /\b(?:text|inline)\b/.test(spec.content ?? 'text')
  );
}
/** The element of a key with its place. */
export function elementAt(state: EditorState, key: NodeKey): Block | null {
  const { value: node, at: place } = state.doc.node(key) ?? {};
  if (!place || node?.type === undefined) return null;
  const { pos: at, root } = place;
  return {
    key,
    at,
    start: at + 1,
    end: at + widthOf(state, node) - 1,
    root,
    node,
  };
}
/** The innermost block of text around a point. */
export function textblockAt(state: EditorState, at: Point): Block | null {
  const { doc } = state;
  const hit = doc
    .resolve(at)
    .findLast(({ key }) => isTextblock(state, doc.node(key)?.value.type ?? ''));
  return hit ? elementAt(state, hit.key) : null;
}
/** The content between two offsets, in elements like those around it. */
function part(
  state: EditorState,
  nodes: readonly NodeJSON[],
  from: number,
  to: number
): NodeJSON[] {
  let at = 0;
  return nodes.flatMap((node): readonly NodeJSON[] => {
    const low = from - at;
    const high = to - at;
    const size = widthOf(state, node);
    at += size;
    if (low >= size || high <= 0) return [];
    if (low <= 0 && high >= size) return [node];
    if (node.type === undefined) {
      return [{ ...node, text: node.text.slice(Math.max(0, low), high) }];
    }
    const children = part(state, node.children, low - 1, high - 1);
    return children.length ? [{ ...node, children }] : [];
  });
}
/**
 * The content of a range, to put in somewhere else. A part of one block is text, in the inline elements around it. Over
 * several blocks, the first and the last one come along with what the range covers of them, as open edges.
 */
export function sliceRange(state: EditorState, { anchor, focus }: Span): Slice {
  const [from, to] =
    anchor.pos <= focus.pos ? [anchor, focus] : [focus, anchor];
  const a = textblockAt(state, from);
  const b = textblockAt(state, to);
  const cut = ({ node, start }: Block) => ({
    ...node,
    children: part(state, node.children, from.pos - start, to.pos - start),
  });
  if (a && a.key === b?.key) return { value: cut(a), openStart: 0, openEnd: 0 };
  const { children } = state.doc.slice({
    anchor: { ...from, pos: a ? a.end + 1 : from.pos },
    focus: { ...to, pos: b?.at ?? to.pos },
  }).value;
  return {
    value: {
      children: [...(a ? [cut(a)] : []), ...children, ...(b ? [cut(b)] : [])],
    },
    openStart: a ? 1 : 0,
    openEnd: b ? 1 : 0,
  };
}
