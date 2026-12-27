import * as C from '../../core';
import { isString } from '../../core/plugin-utils';
import { parentAndIndex } from '../../core/tx-utils';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import * as IH from '../input-helpers';
import { removeInlineAndMergeSiblings } from '../motion';
import * as H from './host-accessors';
import { txSync } from './host-selection';

const isJoinable = (h: H.Host, p: C.Path, tx: C.Transaction): boolean => {
  const schema = H.sc(h);
  const n = H.txNode(h, tx, p);
  if (!C.isElementNode(n) || schema.isVoid(n) || schema.isObject(n)) {
    return false;
  }
  const spec = schema.element(n.type);
  return (
    !spec?.isolating &&
    !spec?.behavior?.isolating &&
    !H.isRoNode(h, n) &&
    n.children.every(
      (c) =>
        C.isTextNode(c) ||
        (C.isElementNode(c) && IH.isInlineTypeName(c.type, schema.isInline))
    )
  );
};

const canJoin = (h: H.Host, a: C.Path, b: C.Path, tx: C.Transaction) =>
  a.length === b.length &&
  C.pathEquals(H.parentOf(a), H.parentOf(b)) &&
  isJoinable(h, a, tx) &&
  isJoinable(h, b, tx);

export const joinBoundary = (
  h: H.Host,
  left: C.Point,
  right: C.Point,
  leaf: C.TextNode,
  fwd: boolean,
  origin: string
) => {
  const schema = H.sc(h);
  const lp = H.bp(h, left.path);
  const rp = H.bp(h, right.path);
  const tail = H.at(h, lp);
  const after = H.at(h, rp);
  const nested = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
  if (!nested && !C.pathEquals(H.parentOf(lp), H.parentOf(rp))) return;
  const cell =
    nested &&
    C.isElementNode(tail) &&
    schema.element(tail.type)?.structure?.role === 'cell';
  const rl = !nested && fwd ? H.at(h, right.path) : null;
  const nl =
    C.isTextNode(rl) &&
    !right.offset &&
    C.isElementNode(tail) &&
    C.isElementNode(after) &&
    !schema.element(tail.type)?.isolating &&
    !schema.element(after.type)?.isolating
      ? rl.text.indexOf('\n')
      : -1;
  txSync(
    h,
    (tx) => {
      if (cell) {
        if (
          !fwd &&
          C.isElementNode(after) &&
          after.children.length === 1 &&
          !leaf.text
        ) {
          H.dropAt(h, tx, [rp[0]]);
        }
      } else if (nl >= 0 && C.isTextNode(rl)) {
        if (nl) C.textInsertAt(tx, left, rl.text.slice(0, nl), h.r);
        C.textDeleteAt(tx, { offset: 0, path: right.path }, nl + 1, h.r);
      } else if (nested) {
        if (!isJoinable(h, lp, tx) || !isJoinable(h, rp, tx)) return;
        const dest = IH.nextSiblingPath(lp);
        tx.moveNode(rp, dest, h.r);
        tx.joinNodes(dest, h.r);
      } else if (canJoin(h, lp, rp, tx)) {
        tx.joinNodes(rp, h.r);
      } else return;
      H.setPt(h, tx, left);
    },
    origin,
    cell
  );
};

export const applyInputRules = (
  h: H.Host,
  point: C.Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
): boolean => {
  const rules = C.facet(h.u, C.inputRuleFacet);
  if (!rules.length) return false;
  const leaf = H.at(h, point.path);
  if (!C.isTextNode(leaf)) return false;
  const src =
    trigger === 'insert' || trigger === 'break'
      ? leaf.text.slice(0, point.offset)
      : text;
  for (const r of rules) {
    if (r.match && r.run && (r.on ?? 'insert') === trigger) {
      const m = src.match(r.match);
      if (m && r.run(h.u, m, point)) return true;
    }
  }
  return false;
};

export const splitBlockAt = (
  h: H.Host,
  tx: C.Transaction,
  pt: C.Point,
  resetSplit = true
): C.Point => {
  const target = H.bp(h, pt.path, tx);
  const before = resetSplit ? H.txNode(h, tx, target) : null;
  tx.splitNode(pt.path, pt.offset, undefined, h.r);
  for (let d = pt.path.length - 1; d > target.length; d -= 1) {
    tx.splitNode(pt.path.slice(0, d - 1), pt.path[d - 1] + 1, undefined, h.r);
  }
  const nextPath = IH.nextSiblingPath(target);
  const nextBlock = H.txNode(h, tx, nextPath);
  const sr =
    C.isElementNode(before) && C.isElementNode(nextBlock)
      ? H.sc(h).element(before.type)?.splitReset
      : undefined;
  if (sr && C.isElementNode(nextBlock)) {
    const nextType = isString(sr) ? sr : H.paraType(h);
    if (nextBlock.type !== nextType) {
      const clear: Record<string, unknown> = { type: nextType };
      for (const k in nextBlock) {
        if (k !== 'type' && k !== 'children' && k !== 'id') {
          clear[k] = undefined;
        }
      }
      tx.setNodeProps(nextPath, clear, h.r);
    }
  }
  return (
    H.firstBlockLeaf(H.txNode(h, tx, nextPath), nextPath) ?? {
      offset: 0,
      path: [...nextPath, 0],
    }
  );
};

export const insertParaAt = (
  h: H.Host,
  tx: C.Transaction,
  path: C.Path,
  text = ''
) => {
  const [par, idx] = parentAndIndex(path);
  tx.insertNodes(par, idx, [H.makePara(h, text)], h.r);
  H.setPt(h, tx, { offset: text.length, path: [...path, 0] });
};

export const removeNodeSelInTx = (
  h: H.Host,
  tx: C.Transaction,
  paths: readonly C.Path[],
  text?: string
) => {
  const sorted = paths
    .filter((p) => p.length)
    .sort((a, b) => C.pathCompare(b, a));
  const first = sorted.at(-1);
  if (!first) return;
  for (const p of sorted) H.dropAt(h, tx, p);
  if (text !== undefined) {
    insertParaAt(h, tx, first, text);
    return;
  }
  const rem = tx.children(h.r);
  if (rem.length) {
    const idx = Math.min(first[0], rem.length - 1);
    const pt = H.firstBlockLeaf(rem[idx], [idx]);
    if (pt) H.setPt(h, tx, pt);
  } else if (H.sc(h).rootMin !== 0) {
    insertParaAt(h, tx, [0]);
  }
};

export const eraseRange = (
  h: H.Host,
  tx: C.Transaction,
  sel: C.TextSelection,
  mode: 'delete' | 'replace'
): C.Point => {
  const schema = H.sc(h);
  const [a, b] = IH.orderedSelectionPoints(sel);
  const samePath = C.pathEquals(a.path, b.path);
  const read = (p: C.Path) => H.txNode(h, tx, p);
  const rem = (p: C.Path, i: number, n: number) => tx.removeNodes(p, i, n, h.r);
  const del = (p: C.Point, n: number) => C.textDeleteAt(tx, p, n, h.r);
  if (!samePath) {
    const tablePt = H.feats(h).table?.deleteSelectedTableRange(tx, a, b, mode, {
      comparePoints: IH.comparePoints,
      editor: h.u,
      erase: (t, s, m = 'delete') => eraseRange(h, t, s, m),
      findFirstLeafPath: IH.findFirstLeafPath,
      findLastLeafPoint: IH.findLastLeafPoint,
      getBlockElement: h.v.getBlockElement,
      isInlineTypeName: IH.isInlineTypeName,
      root: h.r,
    });
    if (tablePt) {
      H.clearEditableSel(h);
      return tablePt;
    }
  }
  const kids = tx.children(h.r);
  const last = kids.length - 1;
  const atStart =
    !schema.rootConstraint?.prefix.length &&
    !a.offset &&
    a.path.slice(1).every((i) => !i);
  if (atStart) {
    const first = kids[0];
    if (
      !a.path[0] &&
      (mode === 'delete' || !samePath) &&
      first &&
      kids[last] &&
      (last > 0 ||
        !samePath ||
        !C.isElementNode(first) ||
        !/^p(?:aragraph)?$/.test(first.type)) &&
      !IH.comparePoints(b, IH.findLastLeafPoint(kids[last], [last]))
    ) {
      rem([], 0, kids.length);
      const id =
        C.isElementNode(first) &&
        first.type === H.paraType(h) &&
        isString(first.id)
          ? first.id
          : undefined;
      tx.insertNodes([], 0, [H.makePara(h, '', id)], h.r);
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      kids.length > 1 &&
      !IH.comparePoints(b, IH.findLastLeafPoint(kids[a.path[0]], [a.path[0]]))
    ) {
      H.dropAt(h, tx, [a.path[0]]);
      const idx = Math.min(a.path[0], last - 1);
      const pt = H.firstBlockLeaf(tx.children(h.r)[idx], [idx]);
      if (pt) return pt;
    }
  }
  if (samePath) {
    const [parent, i] = parentAndIndex(a.path);
    const leaf = read(a.path);
    if (!C.isTextNode(leaf)) return a;
    const container = read(parent);
    const full = !a.offset && b.offset === leaf.text.length;
    if (
      mode === 'delete' &&
      full &&
      C.isElementNode(container) &&
      (C.isTextNode(container.children[i - 1]) ||
        C.isTextNode(container.children[i + 1]))
    ) {
      return removeInlineAndMergeSiblings(
        { root: h.r },
        tx,
        parent,
        i,
        a,
        true
      );
    }
    if (b.offset > a.offset) del(a, b.offset - a.offset);
    if (
      mode === 'delete' &&
      !full &&
      C.isElementNode(container) &&
      IH.isInlineTypeName(container.type, schema.isInline) &&
      !IH.isCollapsedSelection(H.selOf(h) ?? H.rng(h, a))
    ) {
      if (!a.offset && !i) return H.adj(h, a, false) ?? a;
      if (
        b.offset === leaf.text.length &&
        i === container.children.length - 1
      ) {
        return H.adj(h, b, true) ?? a;
      }
    }
    return a;
  }
  const start = read(a.path);
  const startBlock = a.path.length === 2 ? read([a.path[0]]) : null;
  if (
    atStart &&
    b.path[0] > a.path[0] &&
    !b.offset &&
    b.path.slice(1).every((i) => !i) &&
    !a.path[1] &&
    C.isTextNode(start) &&
    C.isElementNode(startBlock)
  ) {
    if (start.text.length) del(a, start.text.length);
    if (startBlock.children.length > 1) {
      rem([a.path[0]], 1, startBlock.children.length - 1);
    }
    if (b.path[0] > a.path[0] + 1) {
      rem([], a.path[0] + 1, b.path[0] - a.path[0] - 1);
    }
    return a;
  }
  if (!C.isTextNode(start)) return a;
  if (b.offset) del({ offset: 0, path: b.path }, b.offset);
  if (start.text.length > a.offset) del(a, start.text.length - a.offset);
  let common = 0;
  while (
    common < a.path.length &&
    common < b.path.length &&
    a.path[common] === b.path[common]
  ) {
    common += 1;
  }
  for (let i = b.path.length - 1; i > common; i -= 1) {
    if (b.path[i]) rem(b.path.slice(0, i), 0, b.path[i]);
  }
  for (let i = a.path.length - 1; i > common; i -= 1) {
    const p = a.path.slice(0, i);
    const n = read(p);
    const cnt = C.isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
    if (cnt > 0) rem(p, a.path[i] + 1, cnt);
  }
  const gap = b.path[common] - a.path[common] - 1;
  if (gap > 0) rem(a.path.slice(0, common), a.path[common] + 1, gap);
  const left = H.bp(h, a.path, tx);
  const nextRight = IH.nextSiblingPath(left);
  if (left.length === common + 1) {
    if (canJoin(h, left, nextRight, tx)) tx.joinNodes(nextRight, h.r);
    else if (H.isVoid(h, read(nextRight))) H.dropAt(h, tx, nextRight);
    else if (H.isVoid(h, read(left))) {
      H.dropAt(h, tx, left);
      return H.firstBlockLeaf(read(left), left) ?? a;
    }
  }
  const sib = IH.nextSiblingPath(a.path);
  const before = read(a.path);
  const after = read(sib);
  if (
    C.isTextNode(before) &&
    C.isTextNode(after) &&
    IH.sameTextLeafMarks(before, after) &&
    !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
  ) {
    tx.joinNodes(sib, h.r);
  }
  return a;
};
