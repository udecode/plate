import {
  getNodeAt,
  getOwn,
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  isSafeObjectKey,
  type ProjectedMaskSegment,
} from '../core/clone';
import {
  EMPTY_CHILDREN,
  unwrapProjectionOrigin,
} from '../core/commit-pipeline';
import { findEdgeTextPointIn, walkNodeEntries } from '../core/node-query';
import type { InternalSession } from '../core/session';
import type { Range } from '../core/tree';
import { readRootSafe } from '../core/tx-utils';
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
} from '../core/types';

export type KeySession = Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;

const clamp = (off: number, len: number) => Math.max(0, Math.min(off, len));
const rootBlocks = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  r: string
) =>
  r === 'main'
    ? doc.children
    : isSafeObjectKey(r)
      ? (readRootSafe(doc.roots, r) ?? null)
      : null;

export const nodeKeyOf = (s: KeySession | undefined, n: object) =>
  s?.hasNodeKey(n) ? s.getNodeKey(n) : undefined;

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

const matchesOriginOrKey = (
  n: Descendant,
  t: Descendant,
  o: object,
  k: NodeKey | undefined,
  s?: KeySession
) =>
  n === t ||
  n === o ||
  unwrapProjectionOrigin(n) === o ||
  (k !== undefined && nodeKeyOf(s, n) === k);

export const makeNodeMatcher = (target: Descendant, s?: KeySession) => {
  const o = unwrapProjectionOrigin(target);
  const k = nodeKeyOf(s, target) ?? nodeKeyOf(s, o);
  return (cand: Descendant) => matchesOriginOrKey(cand, target, o, k, s);
};

export function mapMaskLayers(
  layers: ReadonlyArray<readonly ProjectedMaskSegment[]>,
  offset: number,
  toRaw: boolean,
  opts?: {
    readonly biasEnd?: boolean;
    readonly del?: number;
    readonly onMask?: () => never;
  }
): number {
  let cur = offset;
  const del = opts?.del ?? 0;
  const onMask = opts?.onMask;
  for (const segs of toRaw ? layers : [...layers].reverse()) {
    let delta = 0;
    let hit: number | undefined;
    for (const s of segs) {
      const [a, b, c, d] = toRaw
        ? [s.projStart, s.projEnd, s.rawStart, s.rawEnd]
        : [s.rawStart, s.rawEnd, s.projStart, s.projEnd];
      const zero = a === b;
      const blocked =
        del > 0
          ? zero
            ? cur <= a && cur + del > a
            : cur < b && cur + del > a
          : !zero && cur > a && cur < b;
      if (onMask && blocked) onMask();
      if (!onMask) {
        if (cur < a && !opts) break;
        if (!zero && (opts ? cur > a && cur < b : cur < b)) {
          hit = opts?.biasEnd ? d : c;
          break;
        }
      }
      if (cur >= b) delta += d - c - (b - a);
    }
    cur = hit ?? (opts ? Math.max(0, cur + delta) : cur + delta);
  }
  return cur;
}

export function findMatchingBlockIndex(
  target: Descendant | undefined,
  list: readonly Descendant[],
  session?: KeySession
): number {
  return target ? list.findIndex(makeNodeMatcher(target, session)) : -1;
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
  const sr = rawSel.root ?? 'main';
  const rb = rootBlocks(rawView, sr) ?? EMPTY_CHILDREN;
  const pb = rootBlocks(projDoc, sr);
  if (!pb) return null;
  const mapPath = (path: Path): Path | null => {
    const depth = parent === undefined ? 0 : 1;
    if (
      path.length <= depth ||
      (parent !== undefined &&
        (sr !== 'main' || path[0] !== parent || parent < 0))
    ) {
      return null;
    }
    let rl =
      parent === undefined
        ? rb
        : isElementNode(rb[parent])
          ? rb[parent].children
          : EMPTY_CHILDREN;
    let pl = pb;
    const out: number[] = [];
    for (let d = depth; d < path.length; d += 1) {
      const seg = path[d];
      const rn = Number.isInteger(seg) ? rl[seg] : undefined;
      if (!rn) return null;
      let idx = findMatchingBlockIndex(rn, pl, session);
      if (idx < 0 && isTextNode(rn)) {
        const m = makeNodeMatcher(rn, session);
        idx = pl.findIndex(
          (c) =>
            isTextNode(c) && Boolean(getProjectedCoalescedLeaves(c)?.some(m))
        );
        if (idx < 0 && pl.length) idx = Math.min(seg, pl.length - 1);
      }
      if (idx < 0) return null;
      out.push(idx);
      if (d + 1 < path.length) {
        const pn = pl[idx];
        if (!isElementNode(rn) || !isElementNode(pn)) return null;
        rl = rn.children;
        pl = pn.children;
      }
    }
    return out;
  };
  const clampPt = (pt: Point, path: Path): Point => {
    const cur = getNodeAt(pb, path);
    if (!isTextNode(cur)) return { ...pt, offset: cur ? pt.offset : 0, path };
    let off = pt.offset;
    const [srcs, masks] = [
      getProjectedCoalescedLeaves(cur),
      getProjectedMaskLayers(cur),
    ];
    const rl = srcs?.length || masks?.length ? getNodeAt(rb, pt.path) : null;
    const pm = isTextNode(rl) ? getProjectedMaskLayers(rl) : undefined;
    if (pm?.length) off = mapMaskLayers(pm, off, true);
    if (srcs?.length && isTextNode(rl)) {
      const m = makeNodeMatcher(rl, session);
      for (let cum = 0, i = 0; i < srcs.length; i += 1) {
        if (m(srcs[i])) {
          off += cum;
          break;
        }
        cum += srcs[i].text.length;
      }
    }
    if (masks?.length) off = mapMaskLayers(masks, off, false);
    return { ...pt, offset: clamp(off, cur.text.length), path };
  };
  const mapRange = <T extends Range>(r: T): T | null => {
    const [a, f] = [mapPath(r.anchor.path), mapPath(r.focus.path)];
    return a && f
      ? { ...r, anchor: clampPt(r.anchor, a), focus: clampPt(r.focus, f) }
      : null;
  };
  const keep = <T, R>(list: readonly T[], fn: (x: T) => R | null) =>
    list.map(fn).filter((x): x is R => Boolean(x));
  if (rawSel.kind === 'node') {
    const paths = keep(rawSel.paths, mapPath);
    return paths.length ? { ...rawSel, paths } : null;
  }
  if (rawSel.kind === 'grid') {
    const tablePath = mapPath(rawSel.tablePath);
    return tablePath ? { ...rawSel, tablePath } : null;
  }
  if (rawSel.kind !== 'multi-range') return mapRange(rawSel);
  const ranges = keep(rawSel.ranges, mapRange);
  return ranges.length ? { ...rawSel, ranges } : null;
}

/** Clamps a text selection so its anchor and focus stay valid inside a projected document. */
export function clampSelectionForDoc(
  sel: Selection | null,
  doc: DocumentValue,
  rawDoc?: DocumentValue
): Selection | null {
  if (!sel || sel.kind !== 'text') return sel;
  const sr = sel.root ?? 'main';
  const blocks = rootBlocks(doc, sr);
  if (!blocks?.length) return null;
  const rb = rawDoc ? rootBlocks(rawDoc, sr) : null;
  const mapPt = (pt: Point): Point | null => {
    const rl = rb?.length ? getNodeAt(rb, pt.path) : null;
    if (isTextNode(rl)) {
      const m = makeNodeMatcher(rl);
      for (const [n, p] of walkList(blocks)) {
        if (!isTextNode(n)) continue;
        const srcs = getProjectedCoalescedLeaves(n);
        let cum = 0;
        for (const src of srcs?.length ? srcs : [n]) {
          if (m(src)) {
            return {
              ...pt,
              offset: clamp(cum + pt.offset, n.text.length),
              path: p,
            };
          }
          cum += src.text.length;
        }
      }
    }
    const direct = getNodeAt(blocks, pt.path);
    if (isTextNode(direct)) {
      return { ...pt, offset: clamp(pt.offset, direct.text.length) };
    }
    const edge = findEdgeTextPointIn(
      (p) => getNodeAt(blocks, p),
      () => blocks,
      [clamp(pt.path[0] ?? 0, blocks.length - 1)],
      true
    );
    return edge
      ? { ...pt, offset: clamp(pt.offset, edge.offset), path: edge.path }
      : null;
  };
  const [anchor, focus] = [mapPt(sel.anchor), mapPt(sel.focus)];
  return anchor && focus ? { ...sel, anchor, focus } : null;
}
