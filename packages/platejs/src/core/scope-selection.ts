import {
  getNodeAt,
  getOwn,
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  isSafeObjectKey,
} from './clone';
import { EMPTY_CHILDREN, unwrapProjectionOrigin } from './commit-pipeline';
import { findEdgeTextPointIn, walkNodeEntries } from './node-query';
import type { InternalSession } from './session';
import type { Range } from './tree-api';
import { readRootSafe } from './tx-utils';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type ReadView,
  type Selection,
  type TextNode,
} from './types';

export type KeySession = Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;

const clampOffset = (off: number, len: number): number =>
  Math.max(0, Math.min(off, len));

const rootBlocksOf = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  selRoot: string
): readonly Descendant[] | null =>
  selRoot === 'main'
    ? doc.children
    : isSafeObjectKey(selRoot)
      ? (readRootSafe(doc.roots, selRoot) ?? null)
      : null;

export const walkList = (
  list: readonly Descendant[],
  match?: (n: Descendant, p: Path) => boolean
) =>
  walkNodeEntries(
    (p) => getNodeAt(list, p),
    list.length,
    (i) => list[i],
    { match }
  );

export const matchesOriginOrKey = (
  node: Descendant,
  target: Descendant,
  origin: object,
  key: NodeKey | undefined,
  session?: KeySession
): boolean =>
  node === target ||
  node === origin ||
  unwrapProjectionOrigin(node) === origin ||
  (key !== undefined &&
    Boolean(session?.hasNodeKey(node)) &&
    session?.getNodeKey(node) === key);

export function findMatchingBlockIndex(
  target: Descendant | undefined,
  list: readonly Descendant[],
  session?: KeySession
): number {
  if (!target) return -1;
  const origin = unwrapProjectionOrigin(target);
  const key = session?.hasNodeKey(target)
    ? session.getNodeKey(target)
    : undefined;
  for (let i = 0; i < list.length; i += 1) {
    if (matchesOriginOrKey(list[i], target, origin, key, session)) return i;
  }
  return -1;
}

/** Projects a canonical raw selection into a lens-projected document view. */
export function projectSelectionForLens(
  rawSel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  session?: InternalSession,
  parent?: number
): Selection | null {
  if (!rawSel) return null;
  if (rawSel.kind === 'record') {
    const col = isSafeObjectKey(rawSel.collection)
      ? getOwn(projDoc.records, rawSel.collection)
      : undefined;
    const ids = col
      ? rawSel.ids.filter((id) => getOwn(col, id) !== undefined)
      : [];
    return !ids.length
      ? null
      : ids.length === rawSel.ids.length
        ? rawSel
        : { ...rawSel, ids };
  }
  const selRoot = rawSel.root ?? 'main';
  const rawBlocks = rootBlocksOf(rawView, selRoot) ?? EMPTY_CHILDREN;
  const projBlocks = rootBlocksOf(projDoc, selRoot);
  if (!projBlocks) return null;

  const mapPath = (path: Path): Path | null => {
    if (
      parent !== undefined &&
      (selRoot !== 'main' || path[0] !== parent || parent < 0)
    ) {
      return null;
    }
    const depth = parent === undefined ? 0 : 1;
    if (path.length <= depth) return null;
    const rawStart =
      parent === undefined
        ? rawBlocks
        : isElementNode(rawBlocks[parent])
          ? rawBlocks[parent].children
          : EMPTY_CHILDREN;
    let rawList = rawStart;
    let projList = projBlocks;
    const mapped: number[] = [];
    for (let d = depth; d < path.length; d += 1) {
      const seg = path[d];
      if (!Number.isInteger(seg) || seg < 0 || seg >= rawList.length) {
        return null;
      }
      const rawNode = rawList[seg];
      let pIdx = findMatchingBlockIndex(rawNode, projList, session);
      if (pIdx < 0 && isTextNode(rawNode)) {
        const rawOrig = unwrapProjectionOrigin(rawNode);
        const rawKey = session?.hasNodeKey(rawNode)
          ? session.getNodeKey(rawNode)
          : undefined;
        for (let j = 0; j < projList.length; j += 1) {
          const cand = projList[j];
          if (!isTextNode(cand)) continue;
          const srcs = getProjectedCoalescedLeaves(cand);
          if (
            srcs?.some((s) =>
              matchesOriginOrKey(s, rawNode, rawOrig, rawKey, session)
            )
          ) {
            pIdx = j;
            break;
          }
        }
      }
      if (pIdx < 0) {
        if (isTextNode(rawNode) && projList.length > 0) {
          pIdx = Math.min(seg, projList.length - 1);
        } else {
          return null;
        }
      }
      mapped.push(pIdx);
      if (d + 1 < path.length) {
        const projNode = projList[pIdx];
        if (!isElementNode(rawNode) || !isElementNode(projNode)) return null;
        rawList = rawNode.children;
        projList = projNode.children;
      }
    }
    return mapped;
  };
  const clampPt = (pt: Point, path: Path): Point => {
    const cur = getNodeAt(projBlocks, path);
    if (!isTextNode(cur)) return { ...pt, offset: cur ? pt.offset : 0, path };
    let off = pt.offset;
    const srcs = getProjectedCoalescedLeaves(cur);
    const maskLayers = getProjectedMaskLayers(cur);
    const rawLeaf =
      srcs?.length || maskLayers?.length ? getNodeAt(rawBlocks, pt.path) : null;
    const parentLayers = isTextNode(rawLeaf)
      ? getProjectedMaskLayers(rawLeaf)
      : undefined;
    if (parentLayers?.length) {
      for (const segs of parentLayers) {
        let delta = 0;
        for (const seg of segs) {
          if (off < seg.projStart) break;
          if (off < seg.projEnd) {
            off = seg.rawStart;
            delta = 0;
            break;
          }
          delta += seg.rawEnd - seg.rawStart - (seg.projEnd - seg.projStart);
        }
        off += delta;
      }
    }
    if (srcs?.length && isTextNode(rawLeaf)) {
      const rawOrig = unwrapProjectionOrigin(rawLeaf);
      const rawKey = session?.hasNodeKey(rawLeaf)
        ? session.getNodeKey(rawLeaf)
        : undefined;
      let cum = 0;
      for (const s of srcs) {
        if (matchesOriginOrKey(s, rawLeaf, rawOrig, rawKey, session)) {
          off += cum;
          break;
        }
        cum += s.text.length;
      }
    }
    if (maskLayers?.length) {
      for (let i = maskLayers.length - 1; i >= 0; i -= 1) {
        const segs = maskLayers[i];
        if (!segs) continue;
        let delta = 0;
        for (const seg of segs) {
          if (off < seg.rawStart) break;
          if (off < seg.rawEnd) {
            off = seg.projStart;
            delta = 0;
            break;
          }
          delta += seg.projEnd - seg.projStart - (seg.rawEnd - seg.rawStart);
        }
        off += delta;
      }
    }
    return { ...pt, offset: clampOffset(off, cur.text.length), path };
  };
  const mapRange = <T extends Range>(range: T): T | null => {
    const anchor = mapPath(range.anchor.path);
    const focus = mapPath(range.focus.path);
    return anchor && focus
      ? {
          ...range,
          anchor: clampPt(range.anchor, anchor),
          focus: clampPt(range.focus, focus),
        }
      : null;
  };
  if (rawSel.kind === 'node') {
    const paths = rawSel.paths
      .map(mapPath)
      .filter((p): p is Path => p !== null);
    return paths.length ? { ...rawSel, paths } : null;
  }
  if (rawSel.kind === 'grid') {
    const tablePath = mapPath(rawSel.tablePath);
    return tablePath ? { ...rawSel, tablePath } : null;
  }
  if (rawSel.kind !== 'multi-range') return mapRange(rawSel);
  const ranges = rawSel.ranges
    .map(mapRange)
    .filter((r): r is Range => r !== null);
  return ranges.length ? { ...rawSel, ranges } : null;
}

/** Maps a raw canonical text point into a projected tree (accounting for coalesced leaves). */
function mapRawPointToProjectedTree(
  rawBlocks: readonly Descendant[] | null,
  projBlocks: readonly Descendant[],
  pt: Point
): Point | null {
  const rawLeaf = rawBlocks?.length ? getNodeAt(rawBlocks, pt.path) : null;
  if (isTextNode(rawLeaf)) {
    const rawOrigin = unwrapProjectionOrigin(rawLeaf);
    const matches = (c: TextNode) =>
      c === rawLeaf ||
      c === rawOrigin ||
      unwrapProjectionOrigin(c) === rawOrigin;
    for (const [n, p] of walkList(projBlocks)) {
      if (!isTextNode(n)) continue;
      const sources = getProjectedCoalescedLeaves(n);
      if (sources?.length) {
        let cum = 0;
        for (const src of sources) {
          if (matches(src)) {
            return {
              ...pt,
              offset: clampOffset(cum + pt.offset, n.text.length),
              path: p,
            };
          }
          cum += src.text.length;
        }
      } else if (matches(n)) {
        return {
          ...pt,
          offset: clampOffset(pt.offset, n.text.length),
          path: p,
        };
      }
    }
  }
  if (!projBlocks.length) return null;
  const direct = getNodeAt(projBlocks, pt.path);
  if (isTextNode(direct)) {
    return { ...pt, offset: clampOffset(pt.offset, direct.text.length) };
  }
  const edge = findEdgeTextPointIn(
    (p) => getNodeAt(projBlocks, p),
    () => projBlocks,
    [clampOffset(pt.path[0] ?? 0, projBlocks.length - 1)],
    true
  );
  return edge
    ? { ...pt, offset: clampOffset(pt.offset, edge.offset), path: edge.path }
    : null;
}

/** Clamps a text selection so its anchor and focus stay valid inside a projected document. */
export function clampSelectionForDoc(
  sel: Selection | null,
  doc: DocumentValue,
  rawDoc?: DocumentValue
): Selection | null {
  if (!sel || sel.kind !== 'text') return sel;
  const selRoot = sel.root ?? 'main';
  const blocks = rootBlocksOf(doc, selRoot);
  if (!blocks?.length) return null;
  const rawBlocks = rawDoc ? rootBlocksOf(rawDoc, selRoot) : null;
  const anchor = mapRawPointToProjectedTree(rawBlocks, blocks, sel.anchor);
  const focus = mapRawPointToProjectedTree(rawBlocks, blocks, sel.focus);
  return anchor && focus ? { ...sel, anchor, focus } : null;
}
