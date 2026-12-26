import { words } from './render-values';
import type { Descendant, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const projectedOrigins =
  /*#__PURE__*/
  new WeakMap<object, object>();
const projectedMasks =
  /*#__PURE__*/
  new WeakMap<object, ReadonlyArray<readonly ProjectedMaskSegment[]>>();
const projectedLeaves =
  /*#__PURE__*/
  new WeakMap<TextNode, readonly TextNode[]>();

/** Maps a single masked span inside a projected TextNode back to its raw TextNode offsets. */
export interface ProjectedMaskSegment {
  readonly projEnd: number;
  readonly projStart: number;
  readonly rawEnd: number;
  readonly rawStart: number;
}

/** Records that a projected node clone originated from `rawNode` so NodeKeys stay stable. */
export function recordProjectedNodeOrigin(
  projected: object,
  raw: object
): void {
  if (projected === raw) return;
  projectedOrigins.set(projected, projectedOrigins.get(raw) ?? raw);
  const prev = projectedMasks.get(raw);
  if (prev && !projectedMasks.has(projected)) {
    projectedMasks.set(projected, prev);
  }
}

/** Returns the original raw node recorded for a projected node clone, if any. */
export const getProjectedNodeOrigin = (node: object): object | undefined =>
  projectedOrigins.get(node);

export function walkProjectedOriginChain<T>(
  node: unknown,
  visit: (cur: object) => T | undefined
): T | undefined {
  const seen = new WeakSet<object>();
  for (
    let cur: unknown = node;
    cur && typeof cur === 'object' && !seen.has(cur);
  ) {
    seen.add(cur);
    const hit = visit(cur);
    if (hit !== undefined) return hit;
    const o = projectedOrigins.get(cur);
    if (!o || o === cur) break;
    cur = o;
  }
  return undefined;
}

export const getProjectedLeafSources = (leaf: TextNode): readonly TextNode[] =>
  projectedLeaves.get(leaf) ?? [
    (projectedOrigins.get(leaf) ?? leaf) as TextNode,
  ];

/** Records ordered, disjoint mask offset mappings on a lens-masked TextNode (stacking across composed lenses). */
export function recordProjectedMaskSegments(
  projected: TextNode,
  segments: readonly ProjectedMaskSegment[],
  source?: object
): void {
  if (!segments.length) return;
  const prev =
    (source !== undefined && source !== projected
      ? projectedMasks.get(source)
      : undefined) ?? projectedMasks.get(projected);
  projectedMasks.set(projected, prev ? [segments, ...prev] : [segments]);
}

/** Returns the outermost recorded mask offset mappings on a lens-masked TextNode, if any. */
export const getProjectedMaskSegments = (p: TextNode) =>
  projectedMasks.get(p)?.[0];
/** Returns stacked mask offset layers (outermost to innermost) on a lens-masked TextNode, if any. */
export const getProjectedMaskLayers = (p: TextNode) => projectedMasks.get(p);

/** Records the ordered raw TextNode sources coalesced into a projected TextNode. */
export function recordProjectedCoalescedLeaves(
  p: TextNode,
  sources: readonly TextNode[]
): void {
  if (sources.length) projectedLeaves.set(p, sources);
}
/** Returns the ordered raw TextNode sources coalesced into a projected TextNode, if any. */
export const getProjectedCoalescedLeaves = (p: TextNode) =>
  projectedLeaves.get(p);

const INLINE_TYPES =
  /*#__PURE__*/
  words(
    'a abbr badge cite code comment comment_anchor date em footnote inline_equation kbd link mark mention span strong sub sup tag'
  );

function plainText(
  nodes: readonly Descendant[],
  seen: WeakSet<object>
): string {
  const hasInl = nodes.some(isTextNode);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (isTextNode(n)) out += n.text;
    else if (isElementNode(n) && !seen.has(n)) {
      seen.add(n);
      if (
        !(hasInl || INLINE_TYPES.has(n.type)) &&
        i > 0 &&
        out.length &&
        !out.endsWith('\n')
      ) {
        out += '\n';
      }
      out += plainText(n.children, seen);
      seen.delete(n);
    }
  }
  return out;
}

/** Extracts newline-delimited plain text from a list of descendant nodes. */
export const getPlainText = (nodes: readonly Descendant[]): string =>
  plainText(nodes, new WeakSet());
