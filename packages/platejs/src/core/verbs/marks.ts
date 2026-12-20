import { hasSameLeafMarks, pathCompare } from '../clone';
import { isString } from '../plugin-utils';
import { isInline } from '../repair';
import { selectedCells } from '../selected-cells';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { orderRangePoints } from '../tx-delete';
import { getNode, removeNodes } from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { extractLeafMarks, optRoot, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
} from '../types';
import { nodesEntries, nodesSet } from './nodes';
import { acceptsMarks } from './slice';

export const mergeAdjacentEqualMarkLeaves = (
  draft: TxDraft,
  parentPath: Path,
  root?: string,
  from = 1,
  to = Infinity
): void => {
  if (parentPath.length === 0) return;
  const normRoot = normalizeRoot(root);
  const parent = getNode(draft, parentPath, normRoot);
  if (!isElementNode(parent) || parent.children.length <= 1) {
    return;
  }
  for (let i = Math.min(parent.children.length - 1, to); i >= from; i -= 1) {
    const liveParent = getNode(draft, parentPath, normRoot);
    if (
      !liveParent ||
      !isElementNode(liveParent) ||
      i >= liveParent.children.length
    ) {
      continue;
    }
    const left = liveParent.children[i - 1];
    const right = liveParent.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarks(left, right)
    ) {
      draft.txHandle.joinNodes([...parentPath, i], normRoot);
    }
  }
};

export const markLeafRange = (
  draft: TxDraft,
  path: Path,
  length: number,
  from: number,
  to: number,
  patch: Readonly<Record<string, unknown>>,
  root?: string
) => {
  let target = path;
  if (to < length) draft.txHandle.splitLeaf(path, to, root);
  if (from > 0) {
    draft.txHandle.splitLeaf(path, from, root);
    const [parent, index] = parentAndIndex(path);
    target = [...parent, index + 1];
  }
  draft.txHandle.setLeafMarks(target, patch, root);
  return target;
};

export const trackLeafParent = (
  draft: TxDraft,
  parents: Map<string, Path>,
  path: Path
) => {
  if (path.length > 1) {
    const parent = path.slice(0, -1);
    parents.set(parent.join(','), parent);
  }
};

export const pruneRedundantEmptyLeaves = (
  draft: TxDraft,
  blockPath: Path,
  root?: string
): void => {
  const normRoot = normalizeRoot(root);
  const initial = getNode(draft, blockPath, normRoot);
  if (!isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  let len = initial.children.length;
  for (let i = len - 1; i >= 0 && len > 1; i -= 1) {
    const block = getNode(draft, blockPath, normRoot);
    if (!isElementNode(block) || block.children.length <= 1) break;
    const child = block.children[i];
    if (!isTextNode(child) || child.text.length > 0) continue;
    const prev = i > 0 ? block.children[i - 1] : undefined;
    const next =
      i + 1 < block.children.length ? block.children[i + 1] : undefined;
    const prevIsInline = isInline(draft, prev);
    const nextIsInline = isInline(draft, next);
    if (
      (!prevIsInline || (next !== undefined && isTextNode(next))) &&
      (!nextIsInline || (prev !== undefined && isTextNode(prev)))
    ) {
      removeNodes(draft, blockPath, i, 1, normRoot);
      len -= 1;
    }
  }
};

export const coalesceAdjacentLeaves = (
  list: readonly Descendant[]
): Descendant[] => {
  const out: Descendant[] = [];
  for (const node of list) {
    if (isTextNode(node)) {
      const prev = out.at(-1);
      if (isTextNode(prev) && hasSameLeafMarks(prev, node)) {
        out[out.length - 1] = { ...prev, text: prev.text + node.text };
      } else {
        out.push(node);
      }
    } else {
      out.push({
        ...node,
        children: coalesceAdjacentLeaves(node.children),
      });
    }
  }
  return out;
};

export const marksAdd = (
  tx: Transaction,
  keyOrMap: string | Readonly<Record<string, unknown>>,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  const patch: Record<string, unknown> = isString(keyOrMap)
    ? { [keyOrMap]: value }
    : { ...keyOrMap };
  const cells = selectedCells(draft.curSel, getNode.bind(null, draft));
  if (cells) {
    for (const at of cells.paths) {
      nodesSet(tx, patch, {
        at,
        match: (node: Descendant, path: Path) =>
          isTextNode(node) && acceptsMarks(draft, path, cells.root),
        root: cells.root,
      });
    }
    return;
  }
  const patchStoredMarks = (
    next: Record<string, unknown>,
    hadLeafMarks = false
  ) => {
    for (const [key, mark] of Object.entries(patch)) {
      if (mark === undefined) delete next[key];
      else next[key] = mark;
    }
    tx.setStoredMarks(Object.keys(next).length || hadLeafMarks ? next : null);
  };
  if (draft.curSel?.kind !== 'text') {
    patchStoredMarks({ ...draft.curStoredMarks });
    return;
  }
  const sel = draft.curSel;
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  const backward =
    cmp > 0 || (cmp === 0 && sel.anchor.offset > sel.focus.offset);
  const start = backward ? sel.focus : sel.anchor;
  const end = backward ? sel.anchor : sel.focus;
  if (
    cmp === 0 &&
    !acceptsMarks(draft, start.path, sel.root) &&
    !Object.hasOwn(patch, 'authored')
  ) {
    return;
  }
  if (cmp === 0 && start.offset === end.offset) {
    if (start.path.length >= 2) {
      const parent = getNode(draft, start.path.slice(0, -1), sel.root);
      if (
        parent &&
        isElementNode(parent) &&
        draft.activeSchema.nodes.get(parent.type)?.markableVoid
      ) {
        tx.setLeafMarks(start.path, patch, sel.root);
        return;
      }
    }
    const leaf = getNode(draft, start.path, sel.root);
    const marks = isTextNode(leaf) ? extractLeafMarks(leaf) : {};
    patchStoredMarks(
      draft.curStoredMarks === null
        ? marks
        : Object.assign({}, draft.curStoredMarks),
      Object.keys(marks).length > 0
    );
    return;
  }
  const selectMarkedRange = (first: Point, last: Point) => {
    tx.setSelection({
      anchor: backward ? last : first,
      focus: backward ? first : last,
      kind: 'text',
      ...optRoot(sel.root),
    });
  };
  if (cmp === 0) {
    const leaf = getNode(draft, start.path, sel.root);
    if (!isTextNode(leaf)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
    const targetPath = markLeafRange(
      draft,
      start.path,
      leaf.text.length,
      from,
      to,
      patch,
      sel.root
    );
    const nextStart: Point = { offset: 0, path: targetPath };
    const nextEnd: Point = { offset: to - from, path: targetPath };
    selectMarkedRange(nextStart, nextEnd);
    mergeAdjacentEqualMarkLeaves(draft, targetPath.slice(0, -1), sel.root);
    return;
  }
  const startLeaf = getNode(draft, start.path, sel.root);
  const endLeaf = getNode(draft, end.path, sel.root);
  const shouldSplit = (point: Point, leaf: Descendant | null) =>
    acceptsMarks(draft, point.path, sel.root) &&
    isTextNode(leaf) &&
    point.offset > 0 &&
    point.offset < leaf.text.length;
  const splitEnd = shouldSplit(end, endLeaf);
  const splitStart = shouldSplit(start, startLeaf);
  const startAtEnd = Boolean(
    !splitStart &&
    acceptsMarks(draft, start.path, sel.root) &&
    startLeaf &&
    isTextNode(startLeaf) &&
    startLeaf.text.length > 0 &&
    start.offset >= startLeaf.text.length
  );
  if (splitEnd) {
    tx.splitLeaf(end.path, end.offset, sel.root);
  }
  if (splitStart) {
    tx.splitLeaf(start.path, start.offset, sel.root);
  }
  const nextStartPath: Path = splitStart
    ? [...start.path.slice(0, -1), (start.path.at(-1) ?? 0) + 1]
    : start.path;
  const nextEndPath: Path =
    splitStart &&
    start.path.length === end.path.length &&
    start.path.slice(0, -1).every((v, i) => v === end.path[i])
      ? [...end.path.slice(0, -1), (end.path.at(-1) ?? 0) + 1]
      : end.path;
  const leavesToMark: Path[] = [];
  for (const [n, p] of nodesEntries(tx, { root: sel.root })) {
    if (!isTextNode(n)) continue;
    const cmpS = pathCompare(p, nextStartPath);
    const cmpE = pathCompare(p, nextEndPath);
    if (cmpS < 0 || cmpE > 0) continue;
    if (cmpS === 0 && startAtEnd) continue;
    if (cmpE === 0 && end.offset === 0) continue;
    if (acceptsMarks(draft, p, sel.root) || Object.hasOwn(patch, 'authored')) {
      leavesToMark.push(p);
    }
  }
  const touchedParents = new Map<string, Path>();
  for (const lp of leavesToMark) {
    tx.setLeafMarks(lp, patch, sel.root);
    trackLeafParent(draft, touchedParents, lp);
  }
  if (splitStart || splitEnd) {
    const nextStartPt: Point = splitStart
      ? { offset: 0, path: nextStartPath }
      : start;
    const nextEndPt: Point = { offset: end.offset, path: nextEndPath };
    selectMarkedRange(nextStartPt, nextEndPt);
  }
  for (const parentPath of touchedParents.values()) {
    mergeAdjacentEqualMarkLeaves(draft, parentPath, sel.root);
  }
};

export const marksRemove = (tx: Transaction, key: string) => {
  const draft = getTxDraft(tx);
  if (
    draft.curSel?.kind !== 'text' &&
    !selectedCells(draft.curSel, getNode.bind(null, draft))
  ) {
    if (draft.curStoredMarks) {
      const next = { ...draft.curStoredMarks };
      delete next[key];
      tx.setStoredMarks(Object.keys(next).length > 0 ? next : null);
    }
    return;
  }
  marksAdd(tx, { [key]: undefined });
};

export const marksSet = (
  tx: Transaction,
  path: Path,
  marks: Readonly<Record<string, unknown>>,
  root?: string
) => tx.setLeafMarks(path, marks, root);

export const marksSetStored = (
  tx: Transaction,
  marks: Readonly<Record<string, unknown>> | null
) => tx.setStoredMarks(marks);

export const marksToggle = (
  tx: Transaction,
  key: string,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  if (!draft.curSel || draft.curSel.kind !== 'text') {
    const isActive = draft.curStoredMarks?.[key] === value;
    if (isActive) {
      marksRemove(tx, key);
    } else {
      marksAdd(tx, key, value);
    }
    return;
  }
  const cmp = pathCompare(draft.curSel.anchor.path, draft.curSel.focus.path);
  if (cmp === 0 && draft.curSel.anchor.offset === draft.curSel.focus.offset) {
    if (
      key !== 'authored' &&
      !acceptsMarks(draft, draft.curSel.anchor.path, draft.curSel.root)
    ) {
      return;
    }
    const leaf =
      draft.curStoredMarks === null
        ? getNode(draft, draft.curSel.anchor.path, draft.curSel.root)
        : null;
    const baseMarks: Record<string, unknown> = isTextNode(leaf)
      ? extractLeafMarks(leaf)
      : Object.assign({}, draft.curStoredMarks);
    if (baseMarks[key] === value) {
      delete baseMarks[key];
    } else {
      baseMarks[key] = value;
    }
    tx.setStoredMarks(baseMarks);
    return;
  }
  const [start, end] = orderRangePoints(
    draft.curSel.anchor,
    draft.curSel.focus
  );
  let activeLeaf: Descendant | null = getNode(
    draft,
    start.path,
    draft.curSel.root
  );
  if (
    cmp !== 0 &&
    activeLeaf &&
    isTextNode(activeLeaf) &&
    activeLeaf.text.length > 0 &&
    (start.offset >= activeLeaf.text.length ||
      !acceptsMarks(draft, start.path, draft.curSel.root))
  ) {
    for (const [n, p] of nodesEntries(tx, {
      at: draft.curSel,
      root: draft.curSel.root,
    })) {
      if (!isTextNode(n)) continue;
      const cmpS = pathCompare(p, start.path);
      const cmpE = pathCompare(p, end.path);
      if (cmpS <= 0 || cmpE > 0 || !acceptsMarks(draft, p, draft.curSel.root)) {
        continue;
      }
      if (cmpE === 0 && end.offset === 0) continue;
      activeLeaf = n;
      break;
    }
  }
  const isActive = Boolean(isTextNode(activeLeaf) && activeLeaf[key] === value);
  if (isActive) {
    marksRemove(tx, key);
  } else {
    marksAdd(tx, key, value);
  }
};
