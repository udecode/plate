import { getNodeAt, hasSameLeafMarks, pathCompare } from '../clone';
import { queryBounds, walkNodeEntries } from '../node-query';
import { isString } from '../plugin-utils';
import { LockPolicyPort } from '../ports';
import {
  getTxScope,
  resolveScopeLeafPath,
  resolveScopeRoot,
} from '../scope-coords';
import { selectedCells } from '../selected-cells';
import { normalizeRoot } from '../step-validate';
import {
  getRawChildren,
  getTxDraft,
  isTxIntercepted,
  setRawLeafMarks,
} from '../tx-internal';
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

const draftNode = (
  draft: TxDraft,
  path: Path,
  root?: string
): Descendant | null => getNodeAt(getRawChildren(draft, root), path);

const orderPts = (a: Point, b: Point): readonly [Point, Point] => {
  const cmp = pathCompare(a.path, b.path);
  return cmp < 0 || (cmp === 0 && a.offset <= b.offset) ? [a, b] : [b, a];
};

const canMarkLeaf = (
  draft: TxDraft,
  path: Path,
  root: string | undefined,
  skipLocked = false
): boolean => {
  const lockPolicy = (
    draft.params.editor as
      | { readonly getPort?: <T>(port: unknown) => T | undefined }
      | undefined
  )?.getPort?.<{ readonly isPathLocked: (p: Path, r?: string) => boolean }>(
    LockPolicyPort
  );
  if (skipLocked && lockPolicy?.isPathLocked(path, root)) return false;
  for (let i = path.length - 1; i > 0; i -= 1) {
    const el = draftNode(draft, path.slice(0, i), root);
    if (!el || !isElementNode(el)) continue;
    const def = draft.activeSchema.nodes.get(el.type);
    if (i === path.length - 1 && def?.marks?.length === 0) return false;
    if (def?.readOnly || (def?.void && !def.markableVoid)) return false;
    if ((skipLocked || !lockPolicy) && el.locked) return false;
  }
  return true;
};

const collectTargetLeaves = (
  draft: TxDraft,
  sel: TxDraft['curSel'],
  exemptAuthored: boolean
): {
  readonly leaves: Array<readonly [TextNode, Path]>;
  readonly root?: string;
} | null => {
  const cells = selectedCells(sel, (p, r) => draftNode(draft, p, r));
  const nodeSel = !cells && sel?.kind === 'node' ? sel : null;
  const paths = cells ? cells.paths : nodeSel?.paths;
  if (!paths) return null;
  const root = (cells ? cells.root : nodeSel?.root) ?? undefined;
  const seen = new Set<string>();
  const leaves: Array<readonly [TextNode, Path]> = [];
  for (const at of paths) {
    for (const [node, path] of walkDraftEntries(draft, null, root, at)) {
      if (!isTextNode(node)) continue;
      const key = path.join(',');
      if (seen.has(key)) continue;
      if (!exemptAuthored && !canMarkLeaf(draft, path, root, !cells)) continue;
      seen.add(key);
      leaves.push([node, path]);
    }
  }
  return { leaves, root };
};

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
  const parent = draftNode(draft, parentPath, normRoot);
  if (!isElementNode(parent) || parent.children.length <= 1) return;
  for (let i = Math.min(parent.children.length - 1, to); i >= from; i -= 1) {
    const curParent = draftNode(draft, parentPath, normRoot);
    if (!isElementNode(curParent) || i >= curParent.children.length) continue;
    const left = curParent.children[i - 1];
    const right = curParent.children[i];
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
  const sorted = [...parents.values()].sort(
    (a, b) => b.length - a.length || pathCompare(b, a)
  );
  for (const p of sorted) {
    mergeAdjacentEqualMarkLeaves(draft, p, root);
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

const walkDraftEntries = (
  draft: TxDraft,
  range: { readonly anchor: Point; readonly focus: Point } | null,
  root?: string,
  scopePath: Path | null = null
) => {
  const kids = getRawChildren(draft, root);
  return walkNodeEntries(
    (p) => getNodeAt(kids, p),
    kids.length,
    (i) => kids[i],
    { bounds: scopePath || !range ? null : queryBounds(range), scopePath }
  );
};

export const applyRangeMarkPatch = (
  tx: Transaction,
  draft: TxDraft,
  start: Point,
  end: Point,
  patch: Readonly<Record<string, unknown>>,
  root?: string,
  opts?: {
    readonly backward?: boolean;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly reselect?: boolean;
    readonly respectAcceptsMarks?: boolean;
  }
) => {
  const rawTx = draft.txHandle;
  const samePath = pathCompare(start.path, end.path) === 0;
  const selectRange = (s: Point, e: Point) => {
    if (!opts?.reselect) return;
    rawTx.setSelection({
      anchor: opts.backward ? e : s,
      focus: opts.backward ? s : e,
      kind: 'text',
      ...optRoot(root),
    });
  };
  const allow = (n: TextNode, p: Path) =>
    (!opts?.match || opts.match(n, p)) &&
    (!opts?.respectAcceptsMarks ||
      Object.hasOwn(patch, 'authored') ||
      canMarkLeaf(draft, p, root));

  if (samePath) {
    const leaf = draftNode(draft, start.path, root);
    if (!isTextNode(leaf) || !allow(leaf, start.path)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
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
  for (const [node, path] of walkDraftEntries(
    draft,
    { anchor: start, focus: end },
    root
  )) {
    if (!isTextNode(node)) continue;
    const cmpS = pathCompare(path, start.path);
    if (cmpS < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    if (!allow(node, path)) continue;
    leaves.push(path);
  }
  const touched = new Map<string, Path>();
  let nextStartPt = start;
  let nextEndPt = end;
  let didSplit = false;
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const path = leaves[i];
    const leaf = draftNode(draft, path, root);
    if (!isTextNode(leaf)) continue;
    const atStart = pathCompare(path, start.path) === 0;
    const atEnd = pathCompare(path, end.path) === 0;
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
      path,
      leaf.text.length,
      from,
      to,
      patch,
      root
    );
    if (atStart && from > 0) {
      nextStartPt = { offset: 0, path: marked };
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
    trackLeafParent(draft, touched, marked);
  }
  if (didSplit) selectRange(nextStartPt, nextEndPt);
  mergeTouchedLeafParents(draft, touched, root);
  void tx;
};

const isHiddenProjectedSelection = (
  tx: Transaction,
  draft: TxDraft
): boolean => {
  const scope = getTxScope(tx);
  return Boolean(
    scope?.isProjected && draft.curSel !== null && !scope.getViewSelection()
  );
};

export const marksAdd = (
  tx: Transaction,
  keyOrMap: string | Readonly<Record<string, unknown>>,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  if (isHiddenProjectedSelection(tx, draft)) return;
  if (isTxIntercepted(draft, marksAdd)) {
    draft.txHandle.marks.add(keyOrMap, value);
    return;
  }
  const rawTx = draft.txHandle;
  const patch: Record<string, unknown> = isString(keyOrMap)
    ? { [keyOrMap]: value }
    : { ...keyOrMap };
  const exemptAuthored = Object.hasOwn(patch, 'authored');
  const targeted = collectTargetLeaves(draft, draft.curSel, exemptAuthored);
  if (targeted) {
    const touched = new Map<string, Path>();
    for (let i = targeted.leaves.length - 1; i >= 0; i -= 1) {
      const [, path] = targeted.leaves[i];
      rawTx.setLeafMarks(path, patch, targeted.root);
      trackLeafParent(draft, touched, path);
    }
    mergeTouchedLeafParents(draft, touched, targeted.root);
    return;
  }
  const patchStored = (next: Record<string, unknown>, keepEmpty = false) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    rawTx.setStoredMarks(Object.keys(next).length || keepEmpty ? next : null);
  };
  if (draft.curSel?.kind !== 'text') {
    patchStored({ ...draft.curStoredMarks });
    return;
  }
  const sel = draft.curSel;
  const [start, end] = orderPts(sel.anchor, sel.focus);
  const backward = start !== sel.anchor;
  const samePath = pathCompare(start.path, end.path) === 0;
  if (
    samePath &&
    !exemptAuthored &&
    !canMarkLeaf(draft, start.path, sel.root)
  ) {
    return;
  }
  if (samePath && start.offset === end.offset) {
    const parent =
      start.path.length >= 2
        ? draftNode(draft, start.path.slice(0, -1), sel.root)
        : null;
    if (
      isElementNode(parent) &&
      draft.activeSchema.nodes.get(parent.type)?.markableVoid
    ) {
      rawTx.setLeafMarks(start.path, patch, sel.root);
      return;
    }
    const leaf = draftNode(draft, start.path, sel.root);
    const marks = isTextNode(leaf) ? extractLeafMarks(leaf) : {};
    patchStored(
      draft.curStoredMarks === null ? marks : { ...draft.curStoredMarks },
      Object.keys(marks).length > 0
    );
    return;
  }
  applyRangeMarkPatch(rawTx, draft, start, end, patch, sel.root, {
    backward,
    reselect: true,
    respectAcceptsMarks: true,
  });
};

export const marksRemove = (tx: Transaction, key: string) => {
  const draft = getTxDraft(tx);
  if (isHiddenProjectedSelection(tx, draft)) return;
  if (isTxIntercepted(draft, marksRemove)) {
    draft.txHandle.marks.remove(key);
    return;
  }
  if (!draft.curSel && !draft.curStoredMarks) {
    return;
  }
  draft.txHandle.marks.add({ [key]: undefined });
};

export const marksSet = (
  tx: Transaction,
  path: Path,
  marks: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const draft = getTxDraft(tx);
  const normRoot = resolveScopeRoot(tx, root);
  const rawPath = resolveScopeLeafPath(tx, path, normRoot);
  setRawLeafMarks(draft, rawPath, marks, normRoot);
};

export const marksSetStored = (
  tx: Transaction,
  marks: Readonly<Record<string, unknown>> | null
) => {
  getTxDraft(tx).txHandle.setStoredMarks(marks);
};

/** Toggles a mark on the active selection or stored marks. */
export const toggleMark = (
  tx: Transaction,
  key: string,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  if (isHiddenProjectedSelection(tx, draft)) return;
  if (isTxIntercepted(draft, toggleMark)) {
    draft.txHandle.marks.toggle(key, value);
    return;
  }
  const rawTx = draft.txHandle;
  const sel = draft.curSel;
  const exemptAuthored = key === 'authored';
  const matchesValue = (node: Record<string, unknown>) =>
    value === true ? Boolean(node[key]) : node[key] === value;

  const targeted = collectTargetLeaves(draft, sel, exemptAuthored);
  if (targeted) {
    const nonEmpty = targeted.leaves.filter(([leaf]) => leaf.text.length > 0);
    const leaves = nonEmpty.length > 0 ? nonEmpty : targeted.leaves;
    if (!leaves.length) return;
    if (leaves.every(([leaf]) => matchesValue(leaf))) rawTx.marks.remove(key);
    else rawTx.marks.add(key, value);
    return;
  }

  if (sel?.kind !== 'text') {
    if (draft.curStoredMarks?.[key] === value) rawTx.marks.remove(key);
    else rawTx.marks.add(key, value);
    return;
  }
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  if (cmp === 0 && sel.anchor.offset === sel.focus.offset) {
    const leaf = draftNode(draft, sel.anchor.path, sel.root);
    const parent =
      sel.anchor.path.length >= 2
        ? draftNode(draft, sel.anchor.path.slice(0, -1), sel.root)
        : null;
    const base =
      isElementNode(parent) &&
      draft.activeSchema.nodes.get(parent.type)?.markableVoid
        ? leaf
        : (draft.curStoredMarks ?? leaf);
    if (base && matchesValue(base)) {
      rawTx.marks.remove(key);
    } else rawTx.marks.add(key, value);
    return;
  }
  const [start, end] = orderPts(sel.anchor, sel.focus);
  let activeLeaf: Descendant | null = draftNode(draft, start.path, sel.root);
  if (
    cmp !== 0 &&
    isTextNode(activeLeaf) &&
    activeLeaf.text.length &&
    (start.offset >= activeLeaf.text.length ||
      (!exemptAuthored && !canMarkLeaf(draft, start.path, sel.root)))
  ) {
    activeLeaf =
      findFirstRangeLeaf(
        walkDraftEntries(draft, sel, sel.root),
        start,
        end,
        (_n, p) =>
          pathCompare(p, start.path) > 0 &&
          (exemptAuthored || canMarkLeaf(draft, p, sel.root))
      ) ?? activeLeaf;
  }
  if (isTextNode(activeLeaf) && matchesValue(activeLeaf)) {
    rawTx.marks.remove(key);
  } else rawTx.marks.add(key, value);
};
