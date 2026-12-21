import { hasSameLeafMarks, pathCompare } from '../clone';
import { isString } from '../plugin-utils';
import { isInline } from '../repair';
import { selectedCells } from '../selected-cells';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { clampLeafOffset, orderRangePoints } from '../tx-delete';
import { getNode, removeNodes } from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { extractLeafMarks, optRoot, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type TextNode,
} from '../types';
import { nodesEntries, nodesSet } from './nodes';
import { acceptsMarks } from './slice';

export function findFirstRangeLeaf(
  entries: Iterable<readonly [Descendant, Path]>,
  start: Point,
  end: Point,
  accept?: (node: TextNode, path: Path) => boolean
): TextNode | null {
  for (const [node, path] of entries) {
    if (!isTextNode(node)) continue;
    const cmpS = pathCompare(path, start.path);
    const cmpE = pathCompare(path, end.path);
    if (
      cmpS < 0 ||
      cmpE > 0 ||
      (cmpS === 0 && node.text.length && start.offset >= node.text.length) ||
      (cmpE === 0 && !end.offset) ||
      (accept && !accept(node, path))
    ) {
      continue;
    }
    return node;
  }
  return null;
}

export const mergeAdjacentEqualMarkLeaves = (
  draft: TxDraft,
  parentPath: Path,
  root?: string,
  from = 1,
  to = Infinity
): void => {
  if (!parentPath.length) return;
  const normRoot = normalizeRoot(root);
  const parent = getNode(draft, parentPath, normRoot);
  if (!isElementNode(parent) || parent.children.length <= 1) return;
  for (let i = Math.min(parent.children.length - 1, to); i >= from; i -= 1) {
    const live = getNode(draft, parentPath, normRoot);
    if (!isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarks(left, right)
    ) {
      draft.txHandle.joinNodes([...parentPath, i], normRoot);
    }
  }
};

const markLeafRange = (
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
  _draft: TxDraft,
  parents: Map<string, Path>,
  path: Path
) => {
  if (path.length > 1) {
    const parent = path.slice(0, -1);
    parents.set(parent.join(','), parent);
  }
};

export const mergeTouchedLeafParents = (
  draft: TxDraft,
  parents: ReadonlyMap<string, Path>,
  root?: string
) => {
  for (const p of parents.values()) {
    mergeAdjacentEqualMarkLeaves(draft, p, root);
  }
};

export const pruneRedundantEmptyLeaves = (
  draft: TxDraft,
  blockPath: Path,
  root?: string
): void => {
  const normRoot = normalizeRoot(root);
  const initial = getNode(draft, blockPath, normRoot);
  if (!isElementNode(initial) || initial.children.length <= 1) return;
  for (
    let i = initial.children.length - 1, len = initial.children.length;
    i >= 0 && len > 1;
    i -= 1
  ) {
    const block = getNode(draft, blockPath, normRoot);
    if (!isElementNode(block) || block.children.length <= 1) break;
    const child = block.children[i];
    if (!isTextNode(child) || child.text.length > 0) continue;
    const prev = block.children[i - 1];
    const next = block.children[i + 1];
    if (
      (!isInline(draft, prev) || isTextNode(next)) &&
      (!isInline(draft, next) || isTextNode(prev))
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
      } else out.push(node);
    } else {
      out.push({ ...node, children: coalesceAdjacentLeaves(node.children) });
    }
  }
  return out;
};

export const applyRangeMarkPatch = (
  tx: Transaction,
  draft: TxDraft,
  start: Point,
  end: Point,
  patch: Readonly<Record<string, unknown>>,
  root: string | undefined,
  opts?: {
    readonly backward?: boolean;
    readonly match?: (node: TextNode, path: Path) => boolean;
    readonly reselect?: boolean;
    readonly respectAcceptsMarks?: boolean;
  }
): void => {
  const selectRange = (first: Point, last: Point) => {
    if (opts?.reselect) {
      tx.setSelection({
        anchor: opts.backward ? last : first,
        focus: opts.backward ? first : last,
        kind: 'text',
        ...optRoot(root),
      });
    }
  };
  if (pathCompare(start.path, end.path) === 0) {
    const leaf = getNode(draft, start.path, root);
    if (!isTextNode(leaf) || (opts?.match && !opts.match(leaf, start.path))) {
      return;
    }
    const from = clampLeafOffset(start.offset, leaf);
    const to = Math.max(from, clampLeafOffset(end.offset, leaf));
    if (!opts?.reselect && to <= from) return;
    const target = markLeafRange(
      draft,
      start.path,
      leaf.text.length,
      from,
      to,
      patch,
      root
    );
    selectRange(
      { offset: 0, path: target },
      { offset: to - from, path: target }
    );
    mergeAdjacentEqualMarkLeaves(draft, target.slice(0, -1), root);
    return;
  }
  const leaves: Path[] = [];
  for (const [n, p] of nodesEntries(tx, { root })) {
    if (!isTextNode(n) || pathCompare(p, start.path) < 0) continue;
    if (pathCompare(p, end.path) > 0) break;
    if (opts?.match && !opts.match(n, p)) continue;
    if (
      opts?.respectAcceptsMarks &&
      !acceptsMarks(draft, p, root) &&
      !Object.hasOwn(patch, 'authored')
    ) {
      continue;
    }
    leaves.push(p);
  }
  let nextStartPt = start;
  let nextEndPt = end;
  let didSplit = false;
  const touched = new Map<string, Path>();
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const p = leaves[i];
    const leaf = getNode(draft, p, root);
    if (!isTextNode(leaf)) continue;
    const atStart = pathCompare(p, start.path) === 0;
    const atEnd = pathCompare(p, end.path) === 0;
    const from = atStart ? Math.max(0, start.offset) : 0;
    const to = atEnd
      ? Math.min(end.offset, leaf.text.length)
      : leaf.text.length;
    if (
      (atEnd && end.offset <= 0) ||
      (atStart && leaf.text.length > 0 && start.offset >= leaf.text.length) ||
      (to <= from && leaf.text.length > 0)
    ) {
      continue;
    }
    if (to < leaf.text.length || from > 0) didSplit = true;
    const marked = markLeafRange(
      draft,
      p,
      leaf.text.length,
      from,
      to,
      patch,
      root
    );
    if (atStart && from > 0) {
      nextStartPt = { offset: 0, path: marked };
      if (atEnd) {
        nextEndPt = { offset: Math.max(0, to - from), path: marked };
      } else {
        const splitDepth = start.path.length - 1;
        if (
          nextEndPt.path.length > splitDepth &&
          start.path
            .slice(0, splitDepth)
            .every((v, idx) => v === nextEndPt.path[idx]) &&
          nextEndPt.path[splitDepth] >= start.path[splitDepth]
        ) {
          const shifted = nextEndPt.path.slice();
          shifted[splitDepth] += 1;
          nextEndPt = { offset: nextEndPt.offset, path: shifted };
        }
      }
    }
    trackLeafParent(draft, touched, marked);
  }
  if (didSplit) selectRange(nextStartPt, nextEndPt);
  mergeTouchedLeafParents(draft, touched, root);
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
  const patchStored = (next: Record<string, unknown>, keepEmpty = false) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    tx.setStoredMarks(Object.keys(next).length || keepEmpty ? next : null);
  };
  if (draft.curSel?.kind !== 'text') {
    patchStored({ ...draft.curStoredMarks });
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
    const parent =
      start.path.length >= 2
        ? getNode(draft, start.path.slice(0, -1), sel.root)
        : null;
    if (
      isElementNode(parent) &&
      draft.activeSchema.nodes.get(parent.type)?.markableVoid
    ) {
      tx.setLeafMarks(start.path, patch, sel.root);
      return;
    }
    const leaf = getNode(draft, start.path, sel.root);
    const marks = isTextNode(leaf) ? extractLeafMarks(leaf) : {};
    patchStored(
      draft.curStoredMarks === null ? marks : { ...draft.curStoredMarks },
      Object.keys(marks).length > 0
    );
    return;
  }
  applyRangeMarkPatch(tx, draft, start, end, patch, sel.root, {
    backward,
    reselect: true,
    respectAcceptsMarks: true,
  });
};

export const marksRemove = (tx: Transaction, key: string) => {
  const draft = getTxDraft(tx);
  if (
    draft.curSel?.kind !== 'text' &&
    !selectedCells(draft.curSel, getNode.bind(null, draft)) &&
    !draft.curStoredMarks
  ) {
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
  const sel = draft.curSel;
  if (sel?.kind !== 'text') {
    if (draft.curStoredMarks?.[key] === value) marksRemove(tx, key);
    else marksAdd(tx, key, value);
    return;
  }
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  if (cmp === 0 && sel.anchor.offset === sel.focus.offset) {
    if (key !== 'authored' && !acceptsMarks(draft, sel.anchor.path, sel.root)) {
      return;
    }
    const leaf =
      draft.curStoredMarks === null
        ? getNode(draft, sel.anchor.path, sel.root)
        : null;
    const base: Record<string, unknown> = isTextNode(leaf)
      ? extractLeafMarks(leaf)
      : { ...draft.curStoredMarks };
    if (base[key] === value) delete base[key];
    else base[key] = value;
    tx.setStoredMarks(base);
    return;
  }
  const [start, end] = orderRangePoints(sel.anchor, sel.focus);
  let activeLeaf: Descendant | null = getNode(draft, start.path, sel.root);
  if (
    cmp !== 0 &&
    isTextNode(activeLeaf) &&
    activeLeaf.text.length &&
    (start.offset >= activeLeaf.text.length ||
      !acceptsMarks(draft, start.path, sel.root))
  ) {
    activeLeaf =
      findFirstRangeLeaf(
        nodesEntries(tx, { at: sel, root: sel.root }),
        start,
        end,
        (_n, p) =>
          pathCompare(p, start.path) > 0 && acceptsMarks(draft, p, sel.root)
      ) ?? activeLeaf;
  }
  if (isTextNode(activeLeaf) && activeLeaf[key] === value) marksRemove(tx, key);
  else marksAdd(tx, key, value);
};
