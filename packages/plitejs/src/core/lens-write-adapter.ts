import type {
  AnyEditor as Editor,
  EditorCoreUpdateTransaction,
  EditorSelectionTarget,
  EditorTransactionBlocksApi,
  EditorTransactionBreakApi,
  EditorTransactionMarksApi,
  EditorTransactionNodesApi,
  EditorTransactionRecordsApi,
  EditorTransactionRootsApi,
  EditorTransactionSelectionApi,
  EditorTransactionSliceApi,
  EditorTransactionTextApi,
  NodeTarget,
  RootKey,
  Selection,
  SnapshotInput,
  Value,
} from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import { EditorLensError, type EditorLensErrorCode } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { withActiveScopeFrame } from './active-scope';
import type { DocumentChange } from './change/document-change';
import type { V4PropDelta } from './change/v4/types';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  withEditorUpdateRootChildren,
} from './draft-selection';
import { getEditorSchema } from './editor-runtime';
import type {
  LensProjectionSnapshot,
  LensRootMapping,
  LensSession,
} from './lens-runtime';
import {
  getActiveDocumentChangeBuilder,
  getTransactionSpecContext,
  withEditorUpdateRoot,
} from './owner-store';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';
import { checkpointDraft, rollbackDraft } from './transaction-draft';

type AnyFn = (...args: never[]) => unknown;
type Splice = {
  at: Path;
  children: readonly Descendant[];
  count?: number;
  index?: number;
};
type TargetOpts = {
  allowGap?: boolean;
  clamp?: boolean;
  mode?: 'existing' | 'insert';
  removing?: boolean;
};
type Edge = 'anchor' | 'both' | 'end' | 'focus' | 'start';

export type LensWriteAdapter<V extends Value = Value> = Readonly<{
  applyChange: (rawChange: DocumentChange) => void;
  assertSetFieldAllowed: () => void;
  blocks: EditorTransactionBlocksApi<V>;
  break: EditorTransactionBreakApi;
  denyPluginsReconfigure: () => never;
  marks: Omit<EditorTransactionMarksApi<V>, keyof (() => unknown)>;
  nodes: Pick<
    EditorTransactionNodesApi<V>,
    | 'insert'
    | 'lift'
    | 'merge'
    | 'move'
    | 'remove'
    | 'replace'
    | 'replaceChildren'
    | 'set'
    | 'split'
    | 'unset'
    | 'unwrap'
    | 'wrap'
  >;
  records: Pick<EditorTransactionRecordsApi, 'drop' | 'patch' | 'put'>;
  replaceValue: (
    input: SnapshotInput<V>,
    applyPrepared: (prepared: SnapshotInput<V>) => void
  ) => void;
  roots: Pick<
    EditorTransactionRootsApi<V>,
    'create' | 'delete' | 'fork' | 'replace'
  >;
  selection: Pick<
    EditorTransactionSelectionApi<EditorSelection, V>,
    'collapse' | 'move' | 'set' | 'setNodes' | 'setPoint'
  >;
  slice: Pick<EditorTransactionSliceApi<V>, 'delete' | 'replace'>;
  text: Pick<
    EditorTransactionTextApi,
    'delete' | 'deleteBackward' | 'deleteForward' | 'insert'
  >;
}>;

const call = (fn: AnyFn, ...args: unknown[]): unknown =>
  Reflect.apply(fn, undefined, args);
const deny = (code: EditorLensErrorCode, msg: string): never => {
  throw new EditorLensError(code, msg);
};
const asArr = <T extends Descendant>(v: T | readonly T[]): T[] =>
  Array.isArray(v) ? (v as T[]) : [v as T];
const rootKids = (snap: LensProjectionSnapshot, root: RootKey) =>
  root === MAIN_ROOT_KEY
    ? snap.baseDoc.children
    : (readNamedRootChildren(snap.baseDoc.roots, root) ?? []);
const topIdx = (p: Path, base: Path) =>
  p.length > base.length ? getDefined(p[base.length]) : -1;

const nodeAtPath = (nodes: readonly Descendant[], path: Path) => {
  let cur: Descendant | undefined = path.length
    ? nodes[getDefined(path[0])]
    : undefined;
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !ElementApi.isElement(cur)) return undefined;
    cur = cur.children[getDefined(path[i])];
  }
  return cur;
};

const edgePoint = (block: Descendant, base: Path, edge: 'end' | 'start') => {
  const path = [...base];
  let cur: Descendant = block;
  while (ElementApi.isElement(cur) && cur.children.length > 0) {
    const idx = edge === 'end' ? cur.children.length - 1 : 0;
    path.push(idx);
    cur = getDefined(cur.children[idx]);
  }
  return TextApi.isText(cur)
    ? { offset: edge === 'end' ? cur.text.length : 0, path }
    : null;
};

const isAtEdge = (
  path: Path,
  offset: number,
  base: Path,
  nodes: readonly Descendant[],
  edge: 'end' | 'start'
) => {
  if (path.length <= base.length || (edge === 'start' && offset !== 0)) {
    return false;
  }
  let cur: Descendant | undefined = nodes[getDefined(path[0])];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !ElementApi.isElement(cur)) return false;
    const idx = getDefined(path[i]);
    if (
      i > base.length &&
      idx !== (edge === 'start' ? 0 : cur.children.length - 1)
    ) {
      return false;
    }
    cur = cur.children[idx];
  }
  return (
    cur !== undefined &&
    TextApi.isText(cur) &&
    (edge === 'start' || offset === cur.text.length)
  );
};

const pathOf = (v: unknown): Path | undefined => {
  if (PathApi.isPath(v)) return v;
  if (PointApi.isPoint(v)) return v.path;
  if (RangeApi.isRange(v)) return v.focus.path;
  if (SelectionApi.isNode(v)) return v.anchorPath;
  if (SelectionApi.isGrid(v)) return v.anchorCellPath;
  return SelectionApi.isMultiRange(v)
    ? v.ranges[v.primaryIndex]?.anchor.path
    : undefined;
};

const resolveEdge = (
  sel: Range,
  options: unknown
): 'anchor' | 'both' | 'focus' => {
  const raw: Edge =
    typeof options === 'object' &&
    options !== null &&
    'edge' in options &&
    typeof (options as { edge?: unknown }).edge === 'string'
      ? (options as { edge: Edge }).edge
      : 'both';
  const back = RangeApi.isBackward(sel);
  return raw === 'start'
    ? back
      ? 'focus'
      : 'anchor'
    : raw === 'end'
      ? back
        ? 'anchor'
        : 'focus'
      : raw;
};

const liftSplices = (
  raw: readonly Splice[],
  m: LensRootMapping,
  root: RootKey,
  snap: LensProjectionSnapshot,
  session: LensSession
): Splice[] => {
  const out: Splice[] = [];
  for (const s of raw) {
    const isRoot = s.at.length === 0;
    const kids = isRoot
      ? session.prepareInsertedBlocks(s.children, root, snap)
      : s.children;
    const at = session.liftViewPath(
      s.at,
      isRoot ? 'insert' : 'existing',
      root,
      snap
    );
    if (!isRoot) {
      session.assertBlocksWritable([topIdx(at, m.basePath)], root, snap);
      out.push({ ...s, at, children: kids });
      continue;
    }
    session.assertEnclosingContainersWritable(root, snap);
    if (s.index === undefined) {
      if (m.hiddenIndices.length > 0) {
        deny(
          'non-interference',
          'Cannot replace the entire root of a lens with hidden blocks.'
        );
      }
      if (m.viewToCanonical.length > 0) {
        session.assertBlocksRemovable(m.viewToCanonical, root, snap);
        session.assertBlocksWritable(m.viewToCanonical, root, snap);
      }
      out.push({ ...s, at, children: kids });
      continue;
    }
    const vis = m.viewToCanonical.length;
    const start = Math.max(0, Math.min(s.index, vis));
    const rem = Math.max(0, Math.min(s.count ?? vis - start, vis - start));
    const removed = Array.from({ length: rem }, (_, i) =>
      getDefined(m.viewToCanonical[start + i])
    );
    if (removed.length === 0) {
      const ins = session.liftViewPath([start], 'insert', root, snap);
      out.push({
        at,
        children: kids,
        count: 0,
        index: getDefined(ins[m.basePath.length]),
      });
      continue;
    }
    session.assertBlocksRemovable(removed, root, snap);
    session.assertBlocksWritable(removed, root, snap);
    for (let i = 0, first = true; i < removed.length; first = false) {
      const rStart = getDefined(removed[i]);
      let rLen = 1;
      while (i + rLen < removed.length && removed[i + rLen] === rStart + rLen) {
        rLen += 1;
      }
      out.push({ at, children: first ? kids : [], count: rLen, index: rStart });
      i += rLen;
    }
  }
  return out;
};

const checkMerge = (
  p: Path | undefined,
  m: LensRootMapping,
  root: RootKey,
  snap: LensProjectionSnapshot,
  session: LensSession
) => {
  if (!p || p.length === 0) return;
  const v = getDefined(p[0]);
  const top =
    p.length === 1 ||
    (v >= 0 &&
      v < m.viewToCanonical.length &&
      p.slice(1).every((x) => x === 0));
  if (!top) return;
  if (p.length === 1 && (v <= 0 || v >= m.viewToCanonical.length)) {
    deny('gap-spanning-write', 'Cannot merge at the boundary of a lens view.');
  }
  if (v === 0) {
    if (getDefined(m.viewToCanonical[0]) > 0) {
      deny(
        'gap-spanning-write',
        'Cannot merge across a hidden block boundary.'
      );
    }
    return;
  }
  const prev = getDefined(m.viewToCanonical[v - 1]);
  const cur = getDefined(m.viewToCanonical[v]);
  if (cur !== prev + 1) {
    deny(
      'gap-spanning-write',
      'Cannot merge blocks across a hidden block gap.'
    );
  }
  session.assertBlocksWritable([prev, cur], root, snap);
};

const toggleGaps = <V extends Value>(
  owner: Editor<V>,
  tx: EditorCoreUpdateTransaction<V>,
  ranges: readonly Range[],
  props: unknown,
  options: { at?: unknown; voids?: boolean; wrap?: boolean } | undefined
): boolean => {
  const { voids, wrap } = options ?? {};
  const match = (n: unknown) =>
    ElementApi.isElement(n) && ElementApi.matches(n, props as Partial<Element>);
  const segs = ranges.map((r) => ({
    active: wrap
      ? tx.nodes.some({ at: r, match, voids })
      : tx.nodes.blocks({ at: r, voids }).some(([n]) => match(n)),
    range: r,
  }));
  const isActive = segs.some((s) => s.active);
  const draft = getTransactionSpecContext(owner);
  const cp = draft ? checkpointDraft(owner, draft) : undefined;
  const before = getActiveDocumentChangeBuilder(owner).changeRevision;
  const abort = () => {
    if (draft && cp) rollbackDraft(owner, draft, cp);
    return false;
  };
  try {
    if (!wrap) {
      const unset = Object.keys(props as Readonly<Record<string, unknown>>);
      for (const { range } of segs) {
        const ok = isActive
          ? Boolean(call(tx.blocks.reset, { ...options, at: range, unset }))
          : Boolean(call(tx.blocks.toggle, props, { ...options, at: range }));
        if (!ok) return abort();
      }
    } else {
      for (const seg of segs.toReversed()) {
        if (isActive && !seg.active) continue;
        if (
          !call(tx.blocks.toggle, props, { ...options, at: seg.range }) &&
          !isActive
        ) {
          return abort();
        }
      }
    }
  } catch (error) {
    abort();
    throw error;
  }
  return getActiveDocumentChangeBuilder(owner).changeRevision !== before;
};

export const createLensWriteAdapter = <V extends Value>(
  owner: Editor<V>,
  session: LensSession,
  viewRoot: RootKey,
  getOwnerTx: () => EditorCoreUpdateTransaction<V>,
  assertActive: () => void,
  runWrite: <T>(fn: () => T) => T = (fn) => {
    assertActive();

    return fn();
  }
): LensWriteAdapter<V> => {
  const liveSnap = (): LensProjectionSnapshot => {
    assertActive();
    return session.projectCurrent('stored');
  };
  const inCanon = <T>(fn: () => T): T =>
    withActiveScopeFrame(owner, { lensProjection: undefined }, fn);
  const canonSel = () => inCanon(() => getCurrentSelection(owner));
  const canonRoot = () => inCanon(() => getCurrentSelectionRoot(owner));
  const liftP = (
    p: Path,
    s: LensProjectionSnapshot,
    m: 'existing' | 'insert' = 'existing',
    r = viewRoot
  ) => session.liftViewPath(p, m, r, s);
  const liftPt = (p: Point, s: LensProjectionSnapshot, r = viewRoot) =>
    session.liftViewPoint(p, r, s);
  const liftRng = (rng: Range, s: LensProjectionSnapshot, r = viewRoot) =>
    session.liftViewRange(rng, r, s);
  const liftSel = (
    sel: EditorSelectionTarget,
    s: LensProjectionSnapshot,
    r = viewRoot
  ) => session.liftSelectionTarget(sel, r, s);
  const visPath = (t: NodeTarget, s: LensProjectionSnapshot) =>
    session.resolveVisibleNodePath(t, viewRoot, s);
  const assertWritableBlocks = () => {
    if (session.isBlocksReadOnly()) {
      deny('write-denied', 'Lens blocks are read-only.');
    }
  };
  const prepWritable = <T extends Descendant>(
    n: T | readonly T[],
    s: LensProjectionSnapshot,
    r = viewRoot
  ) => {
    assertWritableBlocks();
    return session.prepareInsertedBlocks(asArr(n), r, s);
  };
  const viewSel = (snap: LensProjectionSnapshot) => {
    const sel = canonSel();
    const r = canonRoot();
    return sel && r === viewRoot
      ? session.mapSelectionToView(sel, r, snap)
      : null;
  };
  const viewRange = (snap: LensProjectionSnapshot): Range | null => {
    const s = viewSel(snap);
    return s && SelectionApi.isText(s)
      ? { anchor: s.anchor, focus: s.focus }
      : null;
  };
  const requireMap = (snap: LensProjectionSnapshot, root = viewRoot) => {
    const m = snap.rootMappings.get(root);
    return !m || m.missingSubtree
      ? deny(
          'subtree-missing',
          m?.hoistAnchorId
            ? `Focused hoist target "${m.hoistAnchorId}" is missing.`
            : 'Focused subtree container is missing.'
        )
      : m;
  };
  const assertRootVisible = (r: RootKey, s: LensProjectionSnapshot) => {
    if (!session.isRootAllowedInSnapshot(r, s)) {
      deny('hidden-target', `Root "${r}" is hidden by this lens.`);
    }
  };
  const assertWholeRoot = (
    r: RootKey,
    s: LensProjectionSnapshot,
    msg: string,
    pruned = false,
    allowSubtree = false
  ) => {
    const m = s.rootMappings.get(r);
    if (
      m &&
      (m.hiddenIndices.length > 0 ||
        (!allowSubtree && m.basePath.length > 0) ||
        (pruned && m.prunedCanonicalIndices.size > 0))
    ) {
      deny('non-interference', msg);
    }
    if (m && allowSubtree && m.basePath.length > 0) {
      session.assertEnclosingContainersWritable(r, s);
    }
    if (m && m.viewToCanonical.length > 0) {
      session.assertBlocksRemovable(m.viewToCanonical, r, s);
    }
  };
  const clampSelection = () => {
    const post = liveSnap();
    const sel = canonSel();
    const r = canonRoot();
    if (!sel || r !== viewRoot || session.mapSelectionToView(sel, r, post)) {
      return;
    }
    const pt = SelectionApi.isText(sel)
      ? sel.focus
      : SelectionApi.isNode(sel)
        ? { offset: 0, path: sel.focusPath }
        : null;
    const clamped = pt
      ? session.clampCanonicalPointToVisible(pt, viewRoot, post)
      : null;
    getOwnerTx().selection.set(
      clamped ? { anchor: clamped, focus: clamped } : null
    );
  };
  const liftAt = (
    at: unknown,
    mode: 'existing' | 'insert',
    snap: LensProjectionSnapshot
  ): unknown => {
    if (PathApi.isPath(at)) return liftP(at, snap, mode);
    if (PointApi.isPoint(at)) return liftPt(at, snap);
    if (RangeApi.isRange(at)) return liftRng(at, snap).range;
    if (
      SelectionApi.isSelection(at) &&
      (SelectionApi.isNode(at) ||
        SelectionApi.isGrid(at) ||
        SelectionApi.isMultiRange(at))
    ) {
      return (
        liftSel(at, snap) ??
        deny(
          'hidden-target',
          'Target selection falls outside the visible blocks of this lens.'
        )
      );
    }
    return liftP(visPath(at as NodeTarget, snap), snap, mode);
  };
  const assertWritable = (
    target: unknown,
    snap: LensProjectionSnapshot,
    opts: TargetOpts = {}
  ) => {
    assertWritableBlocks();
    const check = (idx: readonly number[], r: RootKey) =>
      opts.removing
        ? session.assertBlocksRemovable(idx, r, snap)
        : session.assertBlocksWritable(idx, r, snap);
    if (SelectionApi.isNode(target)) {
      for (const p of target.paths) assertWritable(p, snap, opts);
    } else if (SelectionApi.isGrid(target)) {
      assertWritable(target.anchorCellPath, snap, opts);
      assertWritable(target.focusCellPath, snap, opts);
    } else if (SelectionApi.isMultiRange(target)) {
      for (const r of target.ranges) assertWritable(r, snap, opts);
    } else if (RangeApi.isRange(target)) {
      const r = toInternalRoot(target.anchor.root) || viewRoot;
      const m = requireMap(snap, r);
      const lifted = liftRng(target, snap, r);
      if (!lifted.contiguous && !opts.allowGap) {
        deny('gap-spanning-write', 'Cannot write across a hidden block gap.');
      }
      const idx: number[] = [];
      for (const sub of lifted.visibleRanges) {
        const [a, b] = RangeApi.edges(sub);
        for (
          let c = topIdx(a.path, m.basePath);
          c <= topIdx(b.path, m.basePath);
          c += 1
        ) {
          if (c >= 0 && !idx.includes(c)) idx.push(c);
        }
      }
      check(idx, r);
    } else if (PointApi.isPoint(target)) {
      const r = toInternalRoot(target.root) || viewRoot;
      const c = topIdx(
        liftPt(target, snap, r).path,
        requireMap(snap, r).basePath
      );
      if (c >= 0) check([c], r);
    } else if (PathApi.isPath(target) && target.length > 0) {
      const c = topIdx(liftP(target, snap), requireMap(snap).basePath);
      if (c >= 0) check([c], viewRoot);
    }
  };
  const runTarget = (
    options: { at?: unknown } | undefined,
    opts: TargetOpts,
    run: (lifted: Record<string, unknown> | undefined) => unknown
  ): unknown => {
    const snap = liveSnap();
    const mode = opts.mode ?? 'existing';
    const decompose = (ranges: readonly Range[]) => {
      let res: unknown;
      for (const r of ranges) {
        const next = run({ ...options, at: r });
        res =
          typeof res === 'boolean' && typeof next === 'boolean'
            ? res || next
            : next;
      }
      return res;
    };
    let result: unknown;
    if (options?.at !== undefined) {
      if (RangeApi.isRange(options.at)) {
        const lifted = liftRng(options.at, snap);
        assertWritable(options.at, snap, opts);
        result =
          !lifted.contiguous && opts.allowGap
            ? decompose(lifted.visibleRanges)
            : run({ ...options, at: lifted.range });
      } else {
        const liftedAt = liftAt(options.at, mode, snap);
        if (mode === 'insert') assertWritableBlocks();
        else {
          const vt =
            SelectionApi.isSelection(options.at) ||
            PathApi.isPath(options.at) ||
            PointApi.isPoint(options.at)
              ? options.at
              : visPath(options.at as NodeTarget, snap);
          assertWritable(vt, snap, opts);
        }
        result = run({ ...options, at: liftedAt });
      }
    } else {
      const sel = viewSel(snap);
      if (sel && SelectionApi.isText(sel)) {
        const range: Range = { anchor: sel.anchor, focus: sel.focus };
        assertWritable(range, snap, opts);
        const lifted = liftRng(range, snap);
        result =
          !lifted.contiguous && opts.allowGap
            ? decompose(lifted.visibleRanges)
            : run(options);
      } else if (sel && !SelectionApi.isRecord(sel)) {
        assertWritable(sel, snap, opts);
        result = run(options);
      }
    }
    if (opts.clamp) clampSelection();
    return result;
  };
  const runBool = (
    options: { at?: unknown } | undefined,
    opts: TargetOpts,
    run: (lifted: Record<string, unknown> | undefined) => unknown
  ) => Boolean(runTarget(options, opts, (l) => Boolean(run(l))));
  const isBlockedDelete = (
    dir: 'backward' | 'forward',
    snap: LensProjectionSnapshot,
    pt?: Point
  ) => {
    const r0 = pt ? undefined : viewRange(snap);
    const p = pt ?? (r0 && RangeApi.isCollapsed(r0) ? r0.anchor : undefined);
    if (!p) return false;
    const r = toInternalRoot(p.root) || viewRoot;
    const m = snap.rootMappings.get(r);
    const v0 = p.path[0];
    if (
      !m ||
      m.missingSubtree ||
      v0 === undefined ||
      v0 < 0 ||
      v0 >= m.viewToCanonical.length
    ) {
      return false;
    }
    const lifted = liftPt(p, snap, r);
    const edge = dir === 'backward' ? 'start' : 'end';
    if (
      !isAtEdge(lifted.path, lifted.offset, m.basePath, rootKids(snap, r), edge)
    ) {
      return false;
    }
    const c = getDefined(m.viewToCanonical[v0]);
    if (dir === 'backward') {
      return v0 === 0
        ? c > 0 || m.basePath.length > 0
        : c !== getDefined(m.viewToCanonical[v0 - 1]) + 1;
    }
    return v0 === m.viewToCanonical.length - 1
      ? c < m.canonicalChildren.length - 1 || m.basePath.length > 0
      : getDefined(m.viewToCanonical[v0 + 1]) !== c + 1;
  };
  const prepareTail = (beforeCount: number, explicitIdx?: number) => {
    if (!session.hasInsertPrepare()) return;
    const post = liveSnap();
    const m = post.rootMappings.get(viewRoot);
    if (!m || m.canonicalChildren.length <= beforeCount) return;
    const sel = canonSel();
    const raw =
      explicitIdx ??
      (sel && SelectionApi.isText(sel)
        ? topIdx(sel.focus.path, m.basePath)
        : undefined);
    const idx =
      raw !== undefined && raw >= 0 && raw < m.canonicalChildren.length
        ? raw
        : m.canonicalChildren.length - 1;
    const blk = m.canonicalChildren[idx];
    if (!blk || !ElementApi.isElement(blk)) return;
    const [next] = session.prepareInsertedBlocks([blk], viewRoot, post);
    if (!next || !ElementApi.isElement(next)) return;
    const diff: Record<string, unknown> = {};
    const unsetKeys: string[] = [];
    for (const k of Object.keys(blk)) {
      if (k !== 'children' && !Object.hasOwn(next, k)) {
        unsetKeys.push(k);
      }
    }
    for (const [k, v] of Object.entries(next)) {
      if (k !== 'children' && (blk as Record<string, unknown>)[k] !== v) {
        diff[k] = v;
      }
    }
    const targetPath = [...m.basePath, idx];
    if (unsetKeys.length > 0) {
      call(getOwnerTx().nodes.unset, unsetKeys, { at: targetPath });
    }
    if (Object.keys(diff).length > 0) {
      call(getOwnerTx().nodes.set, diff, { at: targetPath });
    }
  };
  const setSelection = (
    target: EditorSelectionTarget | null,
    root: RootKey = viewRoot
  ) => {
    if (target == null) {
      getOwnerTx().selection.set(null);
      return;
    }
    const snap = liveSnap();
    if (root !== viewRoot) assertRootVisible(root, snap);
    const lifted =
      liftSel(target, snap, root) ??
      deny(
        'hidden-target',
        'Cannot set selection to a target outside this lens.'
      );
    if (root !== viewRoot) {
      withEditorUpdateRoot(owner, root, () =>
        withEditorUpdateRootChildren(owner, root, () => {
          getOwnerTx().selection.set(lifted);
        })
      );
    } else {
      getOwnerTx().selection.set(lifted);
    }
  };
  const runMark = (op: (tx: EditorCoreUpdateTransaction<V>) => void) => {
    assertWritableBlocks();
    const snap = liveSnap();
    const range = viewRange(snap);
    if (!range) return;
    assertWritable(range, snap, { allowGap: true });
    const lifted = liftRng(range, snap);
    const tx = getOwnerTx();
    if (lifted.contiguous) {
      op(tx);
      return;
    }
    const saved = canonSel();
    try {
      for (const sub of lifted.visibleRanges) {
        tx.selection.set(sub);
        op(tx);
      }
    } finally {
      tx.selection.set(saved);
    }
  };
  const delTextDir = (dir: 'backward' | 'forward', opts?: unknown) => {
    assertWritableBlocks();
    if (isBlockedDelete(dir, liveSnap())) return;
    runTarget(undefined, { clamp: true }, () => {
      const t = getOwnerTx().text;
      call(dir === 'backward' ? t.deleteBackward : t.deleteForward, opts);
    });
  };
  const writableRange = () => {
    assertWritableBlocks();
    const snap = liveSnap();
    const range = viewRange(snap);
    if (!range) return null;
    assertWritable(range, snap);
    return { m: snap.rootMappings.get(viewRoot), range };
  };

  const wrapWrite = <T extends Record<string, unknown>>(obj: T): T => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] =
        typeof v === 'function'
          ? (...args: unknown[]) =>
              runWrite(() => Reflect.apply(v as AnyFn, undefined, args))
          : typeof v === 'object' && v !== null
            ? wrapWrite(v as Record<string, unknown>)
            : v;
    }
    return Object.freeze(out) as T;
  };

  return wrapWrite({
    applyChange: (rawChange: DocumentChange) => {
      const lifted = session.liftProjectedChange(
        rawChange,
        liveSnap(),
        session.requireDraftScope()
      );
      if (!lifted.empty) getOwnerTx().changes.apply(lifted);
    },
    assertSetFieldAllowed: () => {
      assertActive();
      if (session.getStateFieldsPolicy() !== 'passthrough') {
        deny('write-denied', 'Lens forbids mutating editor stateFields.');
      }
    },
    blocks: Object.freeze({
      duplicate: (options?: { at?: unknown }) => {
        assertWritableBlocks();
        const snap = liveSnap();
        const m = snap.rootMappings.get(viewRoot);
        let nextIdx: number | undefined;
        runTarget(options, {}, (lifted) => {
          const p =
            m && lifted?.at !== undefined ? pathOf(lifted.at) : undefined;
          if (m && p && p.length > m.basePath.length) {
            const c = getDefined(p[m.basePath.length]);
            const src = m.canonicalChildren[c];
            if (src) {
              const owned = new Set<string>();
              session.collectOwnedRoots([src], owned);
              for (const r of owned) {
                const om = snap.rootMappings.get(r);
                if (
                  snap.hiddenOwnedRoots.has(r) ||
                  !om ||
                  om.hiddenIndices.length > 0 ||
                  om.basePath.length > 0
                ) {
                  deny(
                    'non-interference',
                    `Cannot duplicate a block whose owned content root "${r}" contains hidden blocks.`
                  );
                }
              }
            }
            nextIdx = c + 1;
          }
          call(getOwnerTx().blocks.duplicate, lifted);
        });
        prepareTail(m?.canonicalChildren.length ?? 0, nextIdx);
      },
      insert: (
        nodesIn: Element | readonly Element[],
        options?: Readonly<{
          after?: NodeTarget;
          at?: Path;
          before?: NodeTarget;
          replaceEmpty?: boolean;
        }>
      ) => {
        const snap = liveSnap();
        const items = prepWritable(nodesIn, snap);
        const m = requireMap(snap);
        let opts: Record<string, unknown>;
        if (options?.at !== undefined) {
          opts = { ...options, at: liftP(options.at, snap, 'insert') };
        } else if (options?.after !== undefined) {
          opts = {
            ...options,
            after: liftP(visPath(options.after, snap), snap),
          };
        } else if (options?.before !== undefined) {
          const vp = visPath(options.before, snap);
          if (vp.length === 1) {
            const { before: _b, ...rest } = options;
            opts = { ...rest, at: liftP(vp, snap, 'insert') };
          } else {
            opts = { ...options, before: liftP(vp, snap) };
          }
        } else {
          const range = viewRange(snap);
          opts = !range
            ? { at: liftP([m.viewToCanonical.length], snap, 'insert') }
            : {
                ...(options?.replaceEmpty ? { replaceEmpty: true } : {}),
                after: [
                  ...m.basePath,
                  getDefined(
                    m.viewToCanonical[
                      getDefined(RangeApi.edges(range)[1].path[0])
                    ]
                  ),
                ],
              };
        }
        return call(getOwnerTx().blocks.insert, items, opts);
      },
      reset: (o?: { at?: unknown; unset?: readonly string[] }) =>
        runBool(o, { allowGap: true }, (l) =>
          call(getOwnerTx().blocks.reset, l)
        ),
      set: (props: unknown, o?: { at?: unknown }) =>
        runBool(o, { allowGap: true }, (l) =>
          call(getOwnerTx().blocks.set, props, l)
        ),
      toggle: (
        props: unknown,
        o?: { at?: unknown; voids?: boolean; wrap?: boolean }
      ) => {
        const snap = liveSnap();
        const rt =
          o?.at !== undefined
            ? RangeApi.isRange(o.at)
              ? o.at
              : null
            : viewRange(snap);
        const lifted = rt ? liftRng(rt, snap) : null;
        if (rt && lifted && !lifted.contiguous) {
          assertWritable(rt, snap, { allowGap: true });
          return toggleGaps(
            owner,
            getOwnerTx(),
            lifted.visibleRanges,
            props,
            o
          );
        }
        return runBool(o, { allowGap: true }, (l) =>
          call(getOwnerTx().blocks.toggle, props, l)
        );
      },
    }),
    break: Object.freeze({
      exit: (options?: unknown) => {
        const hit = writableRange();
        if (!hit?.m) return false;
        if (hit.m.basePath.length > 0 && hit.range.anchor.path.length <= 2) {
          deny(
            'write-denied',
            'Cannot exit outside the focused subtree container.'
          );
        }
        const res = Boolean(call(getOwnerTx().break.exit, options));
        prepareTail(hit.m.canonicalChildren.length);
        return res;
      },
      insert: () => {
        const hit = writableRange();
        if (!hit) return;
        getOwnerTx().break.insert();
        prepareTail(hit.m?.canonicalChildren.length ?? 0);
      },
      insertSoft: () => {
        if (writableRange()) getOwnerTx().break.insertSoft();
      },
    }),
    denyPluginsReconfigure: (): never => {
      assertActive();
      return deny(
        'write-denied',
        'Cannot reconfigure plugins through a lens view.'
      );
    },
    marks: {
      add: (k: string, v: unknown) =>
        runMark((tx) => {
          call(tx.marks.add, k, v);
        }),
      remove: (k: string) =>
        runMark((tx) => {
          call(tx.marks.remove, k);
        }),
      set: (next: Record<string, unknown> | null) =>
        runMark((tx) => {
          call(tx.marks.set, next);
        }),
      toggle: (k: string, v?: unknown) =>
        runMark((tx) => {
          call(tx.marks.toggle, k, v);
        }),
    },
    nodes: {
      insert: (
        nodesIn: Descendant | readonly Descendant[],
        o?: { at?: unknown }
      ) => {
        const snap = liveSnap();
        const items = prepWritable(nodesIn, snap);
        if (o?.at !== undefined) {
          if (RangeApi.isRange(o.at) || PointApi.isPoint(o.at)) {
            assertWritable(o.at, snap);
          } else if (PathApi.isPath(o.at) && o.at.length > 1) {
            assertWritable(o.at.slice(0, 1), snap);
          }
          call(getOwnerTx().nodes.insert, items, {
            ...o,
            at: liftAt(o.at, 'insert', snap),
          });
          return;
        }
        runTarget(o, {}, (l) => call(getOwnerTx().nodes.insert, items, l));
      },
      lift: (o?: { at?: unknown }) => {
        const snap = liveSnap();
        const m = snap.rootMappings.get(viewRoot);
        if (m && m.basePath.length > 0) {
          const p = pathOf(o?.at ?? viewRange(snap)?.anchor.path);
          if (!p || p.length <= 1) {
            deny(
              'write-denied',
              'Cannot lift a block outside the focused subtree container.'
            );
          }
        }
        runTarget(o, {}, (l) => call(getOwnerTx().nodes.lift, l));
      },
      merge: (o?: { at?: unknown }) => {
        const snap = liveSnap();
        const m = snap.rootMappings.get(viewRoot);
        if (m) {
          const p =
            o?.at === undefined
              ? viewRange(snap)?.anchor.path
              : (pathOf(o.at) ?? visPath(o.at as NodeTarget, snap));
          checkMerge(p, m, viewRoot, snap, session);
        }
        runTarget(o, {}, (l) => call(getOwnerTx().nodes.merge, l));
      },
      move: (o?: { at?: unknown; to: Path }) => {
        assertWritableBlocks();
        if (!o) return;
        const snap = liveSnap();
        const m = requireMap(snap);
        if (o.at === undefined && !viewRange(snap)) {
          deny(
            'hidden-target',
            'Cannot move when selection is outside the visible blocks of this lens.'
          );
        }
        if (o.to.length > 1) assertWritable(o.to.slice(0, 1), snap);
        runTarget(o, {}, (l) => {
          const at = l?.at ?? liftRng(getDefined(viewRange(snap)), snap).range;
          let to: Path;
          if (
            o.to.length === 1 &&
            PathApi.isPath(at) &&
            at.length === m.basePath.length + 1
          ) {
            const tv = getDefined(o.to[0]);
            if (tv < 0 || tv >= m.viewToCanonical.length) {
              throw new RangeError(
                `Move target index ${tv} is out of bounds for view length ${m.viewToCanonical.length}.`
              );
            }
            to = [...m.basePath, getDefined(m.viewToCanonical[tv])];
          } else {
            to = liftP(o.to, snap, 'insert');
          }
          call(getOwnerTx().nodes.move, { ...o, at, to });
        });
      },
      remove: (o?: { at?: unknown }) => {
        runTarget(o, { clamp: true, removing: true }, (l) =>
          call(getOwnerTx().nodes.remove, l)
        );
      },
      replace: (
        nodesIn: Descendant | readonly Descendant[],
        o: { at: unknown }
      ) => {
        const items = prepWritable(nodesIn, liveSnap());
        return runBool(o, { removing: true }, (l) =>
          call(getOwnerTx().nodes.replace, items, l)
        );
      },
      replaceChildren: (
        arg: readonly unknown[],
        o?: {
          at?: Path;
          count?: number;
          index?: number;
          newSelection?: unknown;
          root?: unknown;
        }
      ) => {
        assertWritableBlocks();
        const isBatch = !o || !('at' in o);
        if (!isBatch && (o.at === undefined || !PathApi.isPath(o.at))) return;
        const snap = liveSnap();
        const root =
          o?.root !== undefined ? toInternalRoot(o.root as RootKey) : viewRoot;
        if (o?.root !== undefined) assertRootVisible(root, snap);
        const raw: readonly Splice[] = isBatch
          ? (arg as readonly Splice[])
          : [
              {
                at: o.at as Path,
                children: arg as readonly Descendant[],
                ...(o.count !== undefined ? { count: o.count } : {}),
                ...(o.index !== undefined ? { index: o.index } : {}),
              },
            ];
        const lifted = liftSplices(
          raw,
          requireMap(snap, root),
          root,
          snap,
          session
        );
        const tx = getOwnerTx();
        if (isBatch || lifted.length > 1) {
          if (lifted.length > 0) {
            call(
              tx.nodes.replaceChildren,
              lifted,
              o?.root !== undefined ? { root: o.root } : undefined
            );
          }
        } else {
          const first = getDefined(lifted[0]);
          const { newSelection: _ns, ...rest } = o;
          call(tx.nodes.replaceChildren, first.children, {
            ...rest,
            at: first.at,
            ...(first.count !== undefined ? { count: first.count } : {}),
            ...(first.index !== undefined ? { index: first.index } : {}),
          });
        }
        if (o?.newSelection === undefined) clampSelection();
        else if (o.newSelection === null) setSelection(null);
        else {
          const selRoot = SelectionApi.root(
            o.newSelection as NonNullable<Selection>
          );
          setSelection(
            o.newSelection as EditorSelectionTarget,
            selRoot !== undefined ? toInternalRoot(selRoot) : root
          );
        }
      },
      set: (props: unknown, o?: { at?: unknown }) => {
        runTarget(o, { allowGap: true }, (l) =>
          call(getOwnerTx().nodes.set, props, l)
        );
      },
      split: (o?: { at?: unknown }) => {
        const m = liveSnap().rootMappings.get(viewRoot);
        let nextIdx: number | undefined;
        runTarget(o, {}, (l) => {
          const p = m && l?.at !== undefined ? pathOf(l.at) : undefined;
          if (m && p && p.length > m.basePath.length) {
            nextIdx = getDefined(p[m.basePath.length]) + 1;
          }
          call(getOwnerTx().nodes.split, l);
        });
        prepareTail(m?.canonicalChildren.length ?? 0, nextIdx);
      },
      unset: (props: unknown, o?: { at?: unknown }) => {
        runTarget(o, { allowGap: true }, (l) =>
          call(getOwnerTx().nodes.unset, props, l)
        );
      },
      unwrap: (o?: { at?: unknown }) => {
        const m = liveSnap().rootMappings.get(viewRoot);
        if (
          m &&
          m.basePath.length > 0 &&
          PathApi.isPath(o?.at) &&
          o.at.length === 0
        ) {
          deny('write-denied', 'Cannot unwrap the focused subtree container.');
        }
        return runBool(o, {}, (l) => call(getOwnerTx().nodes.unwrap, l));
      },
      wrap: (element: Element, o?: { at?: unknown }) => {
        const [item] = prepWritable([element], liveSnap());
        return runBool(o, {}, (l) => call(getOwnerTx().nodes.wrap, item, l));
      },
    },
    records: {
      drop: (set: string, id: string) =>
        session.liftRecordDrop(
          set,
          id,
          getOwnerTx(),
          liveSnap(),
          session.requireDraftScope()
        ),
      patch: (set: string, id: string, delta: V4PropDelta) =>
        session.liftRecordPatch(set, id, delta, getOwnerTx(), liveSnap()),
      put: (set: string, id: string, rec: Readonly<Record<string, unknown>>) =>
        session.liftRecordPut(
          set,
          id,
          rec,
          getOwnerTx(),
          liveSnap(),
          session.requireDraftScope()
        ),
    },
    replaceValue: (
      input: SnapshotInput<V>,
      applyPrepared: (prepared: SnapshotInput<V>) => void
    ) => {
      const snap = liveSnap();
      const m = requireMap(snap);
      assertWholeRoot(
        viewRoot,
        snap,
        'Cannot replace the entire root of a lens with hidden blocks.',
        false,
        true
      );
      const rawKids = Array.isArray(input)
        ? (input as readonly Descendant[])
        : typeof input === 'object' &&
            input !== null &&
            'children' in input &&
            Array.isArray((input as { children?: unknown }).children)
          ? (input as { children: readonly Descendant[] }).children
          : [];
      const items = prepWritable(rawKids, snap);
      if (m.basePath.length > 0) {
        call(getOwnerTx().nodes.replaceChildren, items, { at: m.basePath });
        return;
      }
      applyPrepared(
        (Array.isArray(input)
          ? items
          : {
              ...(input as Record<string, unknown>),
              children: items,
            }) as SnapshotInput<V>
      );
    },
    roots: Object.freeze({
      create: (root: RootKey, children?: readonly Descendant[]) => {
        const snap = liveSnap();
        if (!session.canCreateRoot(root, snap)) {
          deny('create-denied', `Lens forbids creating root "${root}".`);
        }
        assertWritableBlocks();
        call(
          getOwnerTx().roots.create,
          root,
          children !== undefined
            ? prepWritable(children, snap, root)
            : undefined
        );
      },
      delete: (root: RootKey) => {
        const snap = liveSnap();
        if (!session.canDeleteRoot(root, snap)) {
          deny('delete-denied', `Lens forbids deleting root "${root}".`);
        }
        assertRootVisible(root, snap);
        assertWholeRoot(
          root,
          snap,
          `Cannot delete root "${root}" while it contains hidden blocks.`,
          true
        );
        call(getOwnerTx().roots.delete, root);
      },
      fork: (
        root: RootKey,
        options?: Readonly<{ at?: NodeTarget; slot?: string }>
      ) => {
        const snap = liveSnap();
        if (!session.canCreateRoot(root, snap)) {
          deny('create-denied', `Lens forbids forking root "${root}".`);
        }
        let liftedOpts = options;
        let targetPath: Path | undefined;
        if (options?.at !== undefined) {
          const at = liftAt(options.at, 'existing', snap);
          liftedOpts = { ...options, at: at as NodeTarget };
          targetPath = pathOf(at);
        } else {
          const sel =
            viewSel(snap) ??
            deny(
              'hidden-target',
              'Cannot fork a root without a visible selection target in this lens.'
            );
          targetPath = pathOf(liftSel(sel, snap));
        }
        if (targetPath && options?.slot) {
          const node = nodeAtPath(rootKids(snap, viewRoot), targetPath);
          if (node && ElementApi.isElement(node)) {
            const owned = getEditorSchema(owner)
              .getElementOwnedRoots(node)
              .find((i) => i.slot === options.slot);
            if (owned && !session.isRootAllowedInSnapshot(owned.root, snap)) {
              deny(
                'hidden-target',
                `Source content root "${owned.root}" is hidden by this lens.`
              );
            }
          }
        }
        withActiveScopeFrame(
          owner,
          {
            activeChildrenRoot: viewRoot,
            activeUpdateRoot: viewRoot,
            lensProjection: undefined,
          },
          () => {
            call(getOwnerTx().roots.fork, root, liftedOpts);
          }
        );
      },
      replace: (root: RootKey, children: readonly Descendant[]) => {
        const snap = liveSnap();
        assertRootVisible(root, snap);
        assertWholeRoot(
          root,
          snap,
          `Cannot replace filtered or subtree root "${root}" whole.`
        );
        call(
          getOwnerTx().roots.replace,
          root,
          prepWritable(children, snap, root)
        );
      },
    }),
    selection: {
      collapse: (o?: unknown) => {
        call(getOwnerTx().selection.collapse, o);
        clampSelection();
      },
      move: (o?: { reverse?: boolean }) => {
        const before = liveSnap();
        const prev = viewSel(before);
        if (!prev) return;
        const tx = getOwnerTx();
        call(tx.selection.move, o);
        const after = liveSnap();
        const live = canonSel();
        const r = canonRoot();
        if (
          !live ||
          r !== viewRoot ||
          session.mapSelectionToView(live, r, after)
        ) {
          return;
        }
        const m = after.rootMappings.get(viewRoot);
        if (!m || !SelectionApi.isText(prev)) {
          tx.selection.set(null);
          return;
        }
        const rev = Boolean(o?.reverse);
        const next = getDefined(prev.focus.path[0]) + (rev ? -1 : 1);
        if (next < 0 || next >= m.viewToCanonical.length) {
          tx.selection.set(liftSel(prev, before));
          return;
        }
        const tc = getDefined(m.viewToCanonical[next]);
        const landed = edgePoint(
          getDefined(m.canonicalChildren[tc]),
          [...m.basePath, tc],
          rev ? 'end' : 'start'
        );
        if (landed) {
          const pt: Point =
            viewRoot === MAIN_ROOT_KEY ? landed : { ...landed, root: viewRoot };
          tx.selection.set({ anchor: pt, focus: pt });
        }
      },
      set: (target: EditorSelectionTarget | null) => setSelection(target),
      setNodes: (targets: readonly NodeTarget[], o?: unknown) => {
        const snap = liveSnap();
        call(
          getOwnerTx().selection.setNodes,
          targets.map((t) => liftP(visPath(t, snap), snap)),
          o
        );
      },
      setPoint: (props: unknown, o?: unknown) => {
        const snap = liveSnap();
        const p =
          typeof props === 'object' && props !== null
            ? (props as Partial<Point>)
            : undefined;
        if (p?.root !== undefined) {
          assertRootVisible(toInternalRoot(p.root), snap);
        }
        const sel = viewSel(snap);
        if (!sel || !SelectionApi.isText(sel)) return;
        const edge = resolveEdge(sel, o);
        const live = canonSel();
        const ct = live && SelectionApi.isText(live) ? live : null;
        const lift = (k: 'anchor' | 'focus') =>
          edge === 'both' || edge === k
            ? liftPt({ ...sel[k], ...p }, snap)
            : (ct?.[k] ?? liftPt(sel[k], snap));
        getOwnerTx().selection.set({
          anchor: lift('anchor'),
          focus: lift('focus'),
        });
      },
    },
    slice: {
      delete: (o?: { at?: unknown }) => {
        runTarget(o, { clamp: true }, (l) =>
          call(getOwnerTx().slice.delete, l)
        );
      },
      replace: (raw: unknown, o?: { at?: unknown }) => {
        assertWritableBlocks();
        const snap = liveSnap();
        const item =
          typeof raw === 'object' &&
          raw !== null &&
          'content' in raw &&
          Array.isArray((raw as { content?: unknown }).content)
            ? {
                ...(raw as Record<string, unknown>),
                content: session.prepareInsertedBlocks(
                  (raw as { content: readonly Descendant[] }).content,
                  viewRoot,
                  snap
                ),
              }
            : raw;
        return runBool(o, {}, (l) => call(getOwnerTx().slice.replace, item, l));
      },
    },
    text: {
      delete: (o?: { at?: unknown; reverse?: boolean }) => {
        assertWritableBlocks();
        const snap = liveSnap();
        const dir = o?.reverse ? 'backward' : 'forward';
        if (
          (o?.at === undefined && isBlockedDelete(dir, snap)) ||
          (PointApi.isPoint(o?.at) && isBlockedDelete(dir, snap, o.at))
        ) {
          deny(
            'gap-spanning-write',
            `Cannot delete ${dir} across a hidden block boundary.`
          );
        }
        runTarget(o, { clamp: true }, (l) => call(getOwnerTx().text.delete, l));
      },
      deleteBackward: (o?: unknown) => delTextDir('backward', o),
      deleteForward: (o?: unknown) => delTextDir('forward', o),
      insert: (str: string, o?: { at?: unknown }) => {
        runTarget(o, {}, (l) => call(getOwnerTx().text.insert, str, l));
      },
    },
  }) as unknown as LensWriteAdapter<V>;
};
