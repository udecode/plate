import type { AnchorHandle, RangeAnchorHandle } from '../core/anchors';
import {
  getNodeAt,
  getProjectedCoalescedLeaves,
  isSafeObjectKey,
  pathCompare,
} from '../core/clone';
import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  isMeaningfulDocStep,
  preserveDocProjectedNodeKeys,
  runReadProjectionCaps,
  type TxProjectorContext,
  unwrapProjectionOrigin,
  viewToDocumentValue,
} from '../core/commit-pipeline';
import {
  runNormalizedCommandMiddleware,
  withEditorReadOnlyGuard,
} from '../core/editor';
import {
  buildEmptyPluginInstance,
  EDITOR_PLUGIN_RUNTIMES,
  makePluginViewStoreAdapter,
  type PluginReadMeta,
} from '../core/editor-plugins';
import { createMountedRead } from '../core/editor-read';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
  ExtractPluginApi,
  ExtractPluginCommands,
  ExtractPluginOptions,
  ExtractPluginState,
  PluginInstanceAccess,
} from '../core/editor-types';
import { refreshPluginProperties } from '../core/plugin-properties';
import {
  type AnyPluginHandle,
  type CompiledKit,
  createStateStore,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from '../core/plugins';
import {
  AuthoredPolicyPort,
  DOMHostPort,
  type DOMHostPortApi,
  HistoryReplayPort,
  HOOK_PROJECT_READ,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
} from '../core/ports';
import type { DocumentSession, InternalSession } from '../core/session';
import type { Range } from '../core/tree-api';
import type { Transaction } from '../core/tx';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
  TextNode,
} from '../core/types';
import { isElementNode, isTextNode } from '../core/types';
import {
  aliasViewCaret,
  unregisterMountedView,
  withViewCaretActor,
} from '../core/view-carets';
import {
  EDITOR_VIEW_PROXY_TARGET,
  reviveEditorView,
  unwrapViewProxyTarget,
  VIEW_LOCAL_PORTS,
  VIEW_REVIVERS,
} from '../core/view-local-ports';
import {
  createMountedApi,
  createEditorUpdate,
  createRootScope,
} from '../framework/editor-api';

export { reviveEditorView };

function findMatchingBlockIndex(
  target: Descendant | undefined,
  list: readonly Descendant[],
  session?: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>
): number {
  if (!target) return -1;
  const origin = unwrapProjectionOrigin(target);
  const key = session?.hasNodeKey(target)
    ? session.getNodeKey(target)
    : undefined;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (
      item === target ||
      item === origin ||
      unwrapProjectionOrigin(item) === origin ||
      (key !== undefined &&
        session?.hasNodeKey(item) &&
        session.getNodeKey(item) === key)
    ) {
      return i;
    }
  }
  return -1;
}

const getDocChildren = (
  doc: DocumentValue,
  root?: string
): readonly Descendant[] => {
  if (root === undefined || root === 'main') return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : EMPTY_CHILDREN;
};

const overlayProxy = <T extends object>(
  getTarget: () => T,
  overrides: Record<PropertyKey, unknown>
): T =>
  new Proxy(getTarget(), {
    get: (_t, p) => {
      if (Object.hasOwn(overrides, p)) return overrides[p];
      const live = getTarget();
      return Reflect.get(live, p, live);
    },
  });

const PATH_ROOT_ARG: Readonly<Record<string, number>> = {
  deleteText: 3,
  insertText: 3,
  joinNodes: 1,
  setLeafMarks: 2,
  setNodeProps: 2,
  splitLeaf: 2,
  splitNode: 3,
};

const NODE_OPTS_ARG: Readonly<Record<string, number>> = {
  insert: 1,
  merge: 0,
  move: 0,
  remove: 0,
  replace: 1,
  replaceChildren: 1,
  set: 1,
  split: 0,
  unset: 1,
  unwrap: 0,
  wrap: 1,
};

const VIEW_LENS_ERROR_FACTORIES = new WeakMap<
  object,
  (message: string, code?: string) => Error
>();

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<Record<string, unknown>> | null,
  projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<Record<string, unknown>> | null
  ) => ReadView,
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  txEditor?: Editor
): Transaction {
  const createLensError = txEditor
    ? VIEW_LENS_ERROR_FACTORIES.get(txEditor)
    : undefined;
  const rawViewRoot = txEditor
    ? EDITOR_INTERNALS.get(txEditor)?.getViewFlags().root
    : undefined;
  const defaultRoot =
    typeof rawViewRoot === 'string' &&
    rawViewRoot.length > 0 &&
    rawViewRoot !== 'main'
      ? rawViewRoot
      : undefined;
  const resolveRoot = (root?: string): string | undefined =>
    root === 'main' ? undefined : (root ?? defaultRoot);
  let cachedRaw: DocumentValue | null = null;
  let cachedSel: Selection | null | undefined;
  let cachedMarks: Readonly<Record<string, unknown>> | null | undefined;
  let cachedView: ReadView | null = null;
  let cachedDoc: DocumentValue | null = null;

  const getProjectedView = (): ReadView => {
    const raw = getRawValue();
    const sel = getRawSel();
    const marks = getRawStoredMarks();
    if (
      raw === cachedRaw &&
      sel === cachedSel &&
      marks === cachedMarks &&
      cachedView !== null
    ) {
      return cachedView;
    }
    const nextView = projectView(raw, sel, marks);
    cachedRaw = raw;
    cachedSel = sel;
    cachedMarks = marks;
    cachedView = nextView;
    cachedDoc = null;
    return nextView;
  };
  const getProjectedDoc = (): DocumentValue => {
    const view = getProjectedView();
    return (cachedDoc ??= viewToDocumentValue(view));
  };
  const getProjChildren = (root?: string): readonly Descendant[] =>
    getDocChildren(getProjectedDoc(), root);
  const getRawChildren = (root?: string): readonly Descendant[] =>
    getDocChildren(getRawValue(), root);

  const scopes = txEditor
    ? EDITOR_INTERNALS.get(txEditor)?.getViewScopeChain?.()
    : undefined;
  const blockParent = scopes?.find((scope) => scope.lens?.blockParent)?.lens
    ?.blockParent;
  const parentPath = (root?: string): Path => {
    if (!blockParent || root) return [];
    const index = blockParent(getRawChildren());
    if (index < 0) {
      throw (
        createLensError?.('Missing or ambiguous lens parent.') ??
        new Error('Missing or ambiguous lens parent.')
      );
    }
    return [index];
  };
  const hasInsertProjection =
    blockParent || scopes?.some((scope) => scope.lens?.prepareInsert);
  const prepareBlock = (node: Descendant) => {
    let next = node;
    if (scopes) {
      for (const { lens } of scopes) {
        if (lens?.prepareInsert) next = lens.prepareInsert(next);
      }
    }
    return next;
  };
  const mapProjBlockIdxToRaw = (projIdx: number, root?: string): number => {
    const raw = getRawChildren(root);
    const index = parentPath(root)[0];
    const parent = index === undefined ? undefined : raw[index];
    return findMatchingBlockIndex(
      getProjChildren(root)[projIdx],
      parent && isElementNode(parent) ? parent.children : raw,
      session
    );
  };

  const mapPathToRaw = (path: Path, root?: string): Path => {
    if (path.length === 0) return path;
    const rawIdx = mapProjBlockIdxToRaw(path[0], root);
    if (blockParent && rawIdx < 0) {
      throw (
        createLensError?.('Unknown projected block.') ??
        new Error('Unknown projected block.')
      );
    }
    return [
      ...parentPath(root),
      rawIdx === -1 ? path[0] : rawIdx,
      ...path.slice(1),
    ];
  };

  const mapInsertIdx = (index: number, root?: string): number => {
    // A gap can contain hidden blocks or an unrelated slide before the next visible footnote.
    if (index > 0) {
      const prev = mapProjBlockIdxToRaw(index - 1, root);
      if (prev !== -1) return prev + 1;
    }
    const ri = mapProjBlockIdxToRaw(index, root);
    if (ri !== -1) return ri;
    return index;
  };

  const liftOffsetToRaw = (
    projPath: Path,
    rawPath: Path,
    offset: number,
    root?: string,
    deleteLen = 0
  ): number => {
    const projLeaf = getNodeAt(getProjChildren(root), projPath);
    const rawLeaf = getNodeAt(getRawChildren(root), rawPath);
    if (
      !projLeaf ||
      !rawLeaf ||
      !isTextNode(projLeaf) ||
      !isTextNode(rawLeaf) ||
      projLeaf.text === rawLeaf.text ||
      getProjectedCoalescedLeaves(projLeaf) !== undefined
    ) {
      return offset;
    }
    const cText = rawLeaf.text;
    const pText = projLeaf.text;
    let pref = 0;
    const minLen = Math.min(cText.length, pText.length);
    while (pref < minLen && cText.charCodeAt(pref) === pText.charCodeAt(pref)) {
      pref += 1;
    }
    let suff = 0;
    const maxSuff = minLen - pref;
    while (
      suff < maxSuff &&
      cText.charCodeAt(cText.length - 1 - suff) ===
        pText.charCodeAt(pText.length - 1 - suff)
    ) {
      suff += 1;
    }
    const cEnd = cText.length - suff;
    const pEnd = pText.length - suff;
    if (deleteLen > 0) {
      if (offset < pEnd && offset + deleteLen > pref) {
        const err =
          createLensError?.(
            'Cannot edit inside a masked text span through this lens.',
            'LENS_MASKED_TEXT_WRITE'
          ) ??
          new Error('Cannot edit inside a masked text span through this lens.');
        throw err;
      }
    } else if (offset > pref && offset < pEnd) {
      const err =
        createLensError?.(
          'Cannot edit inside a masked text span through this lens.',
          'LENS_MASKED_TEXT_WRITE'
        ) ??
        new Error('Cannot edit inside a masked text span through this lens.');
      throw err;
    }
    if (offset <= pref) return offset;
    const delta = cEnd - pref - (pEnd - pref);
    return Math.max(0, offset + delta);
  };

  const findRawLeafPath = (
    target: TextNode,
    projBlockIdx: number,
    root?: string
  ): Path | null => {
    const targetOrigin = unwrapProjectionOrigin(target);
    const targetKey = session.hasNodeKey(target)
      ? session.getNodeKey(target)
      : session.hasNodeKey(targetOrigin)
        ? session.getNodeKey(targetOrigin)
        : undefined;
    const matchesLeaf = (node: TextNode): boolean =>
      node === target ||
      node === targetOrigin ||
      unwrapProjectionOrigin(node) === targetOrigin ||
      (targetKey !== undefined &&
        session.hasNodeKey(node) &&
        session.getNodeKey(node) === targetKey);
    const walk = (list: readonly Descendant[], prefix: Path): Path | null => {
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        const p = [...prefix, i];
        if (isTextNode(n)) {
          if (matchesLeaf(n)) return p;
        } else if (isElementNode(n)) {
          const hit = walk(n.children, p);
          if (hit) return hit;
        }
      }
      return null;
    };
    const rawChildren = getRawChildren(root);
    const rawBlockIdx = blockParent
      ? parentPath(root)[0]
      : mapProjBlockIdxToRaw(projBlockIdx, root);
    if (rawBlockIdx >= 0 && rawBlockIdx < rawChildren.length) {
      const block = rawChildren[rawBlockIdx];
      if (isElementNode(block)) {
        const hit = walk(block.children, [rawBlockIdx]);
        if (hit) return hit;
      } else if (isTextNode(block) && matchesLeaf(block)) {
        return [rawBlockIdx];
      }
    }
    return walk(rawChildren, []);
  };

  const mapLeafOrNodePathToRaw = (path: Path, root?: string): Path => {
    const projNode = getNodeAt(getProjChildren(root), path);
    if (projNode && isTextNode(projNode)) {
      const leafPath = findRawLeafPath(projNode, path[0] ?? 0, root);
      if (leafPath) return leafPath;
    }
    return mapPathToRaw(path, root);
  };

  const mapPt = (pt: Point, root?: string): Point => {
    const projLeaf = getNodeAt(getProjChildren(root), pt.path);
    if (projLeaf && isTextNode(projLeaf)) {
      const coalescedSources = getProjectedCoalescedLeaves(projLeaf);
      if (coalescedSources && coalescedSources.length > 0) {
        const lastSrc = coalescedSources.at(-1);
        if (lastSrc) {
          let remaining = Math.max(0, pt.offset);
          let targetSrc = lastSrc;
          let targetOffset = targetSrc.text.length;
          for (const src of coalescedSources) {
            if (remaining <= src.text.length) {
              targetSrc = src;
              targetOffset = remaining;
              break;
            }
            remaining -= src.text.length;
          }
          const rawLeafPath = findRawLeafPath(targetSrc, pt.path[0] ?? 0, root);
          if (rawLeafPath) {
            return {
              ...pt,
              offset: targetOffset,
              path: rawLeafPath,
            };
          }
        }
      }
    }
    const rawPath = mapLeafOrNodePathToRaw(pt.path, root);
    return {
      ...pt,
      offset: liftOffsetToRaw(pt.path, rawPath, pt.offset, root),
      path: rawPath,
    };
  };

  const mapSelectionToRaw = (sel: Selection | null): Selection | null => {
    if (!sel || sel.kind === 'record') return sel;
    const rawRec = sel as unknown as Record<string, unknown>;
    const rawRoot =
      typeof rawRec.root === 'string'
        ? rawRec.root
        : rawRec.anchor &&
            typeof (rawRec.anchor as { readonly root?: unknown }).root ===
              'string'
          ? (rawRec.anchor as { readonly root: string }).root
          : undefined;
    const r = rawRoot && rawRoot !== 'main' ? rawRoot : undefined;
    if (sel.kind === 'text' || ('anchor' in rawRec && 'focus' in rawRec)) {
      const rangeSel = sel as unknown as {
        readonly anchor: Point;
        readonly focus: Point;
      };
      if (
        rangeSel.anchor.path.length === rangeSel.focus.path.length &&
        rangeSel.anchor.path.every((v, i) => v === rangeSel.focus.path[i]) &&
        rangeSel.anchor.offset !== rangeSel.focus.offset
      ) {
        const startOff = Math.min(
          rangeSel.anchor.offset,
          rangeSel.focus.offset
        );
        const endOff = Math.max(rangeSel.anchor.offset, rangeSel.focus.offset);
        const rawPath = mapLeafOrNodePathToRaw(rangeSel.anchor.path, r);
        liftOffsetToRaw(
          rangeSel.anchor.path,
          rawPath,
          startOff,
          r,
          endOff - startOff
        );
      }
      return {
        ...rawRec,
        anchor: mapPt(rangeSel.anchor, r),
        focus: mapPt(rangeSel.focus, r),
      };
    }
    if (Array.isArray(rawRec.path) && typeof rawRec.offset === 'number') {
      return mapPt(sel as unknown as Point, r) as unknown as Selection;
    }
    if (sel.kind === 'multi-range') {
      return {
        ...sel,
        ranges: sel.ranges.map((rng) => ({
          anchor: mapPt(rng.anchor, r),
          focus: mapPt(rng.focus, r),
        })),
      };
    }
    if (sel.kind === 'node') {
      return { ...sel, paths: sel.paths.map((p) => mapPathToRaw(p, r)) };
    }
    if (sel.kind === 'grid') {
      return { ...sel, tablePath: mapPathToRaw(sel.tablePath, r) };
    }
    return sel;
  };

  const entries = function* (opts?: {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }): IterableIterator<readonly [Descendant, Path]> {
    const out: Array<readonly [Descendant, Path]> = [];
    const walk = (list: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(n, p)) out.push([n, p] as const);
        if (isElementNode(n)) walk(n.children, p);
      }
    };
    walk(getProjChildren(opts?.root), []);
    if (opts?.reverse) out.reverse();
    yield* out;
  };

  const mapAtToRaw = (at: unknown, root?: string): unknown => {
    if (Array.isArray(at)) return mapPathToRaw(at as Path, root);
    if (!at || typeof at !== 'object') return at;
    const rec = at as Record<string, unknown>;
    const r =
      typeof rec.root === 'string' && rec.root !== 'main' ? rec.root : root;
    if ('anchor' in rec && 'focus' in rec) {
      return {
        ...rec,
        anchor: mapPt(rec.anchor as Point, r),
        focus: mapPt(rec.focus as Point, r),
      };
    }
    if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
      return mapPt(rec as unknown as Point, r);
    }
    for (const [n, p] of entries({ root })) {
      if (n === at) return mapPathToRaw(p, root);
    }
    return at;
  };

  const mapOpts = (
    opts?: Record<string, unknown>,
    insertRoot?: boolean
  ): Record<string, unknown> | undefined => {
    if (!opts) {
      return defaultRoot ? { root: defaultRoot } : opts;
    }
    const r = resolveRoot(
      typeof opts.root === 'string' ? opts.root : undefined
    );
    let next = opts;
    if (opts.root === undefined && r !== undefined) {
      next = { ...next, root: r };
    }
    if (opts.at !== undefined) {
      const fromR = resolveRoot(
        typeof opts.fromRoot === 'string' ? opts.fromRoot : r
      );
      next = {
        ...next,
        at:
          insertRoot && Array.isArray(opts.at) && opts.at.length === 1
            ? [...parentPath(fromR), mapInsertIdx(opts.at[0], fromR)]
            : mapAtToRaw(opts.at, fromR),
      };
    }
    if (Array.isArray(opts.after)) {
      next = { ...next, after: mapPathToRaw(opts.after as Path, r) };
    }
    if (Array.isArray(opts.before)) {
      next = { ...next, before: mapPathToRaw(opts.before as Path, r) };
    }
    if (Array.isArray(opts.to)) {
      next = {
        ...next,
        to: mapPathToRaw(
          opts.to as Path,
          resolveRoot(typeof opts.toRoot === 'string' ? opts.toRoot : r)
        ),
      };
    }
    return next;
  };

  const resolveCol = (
    col: string | { readonly key?: string; readonly name?: string }
  ): Readonly<Record<string, unknown>> | undefined => {
    const key =
      typeof col === 'string' ? col : String(col?.key ?? col?.name ?? '');
    const recs = isSafeObjectKey(key) ? getProjectedDoc().records : undefined;
    return recs && Object.hasOwn(recs, key) ? recs[key] : undefined;
  };

  const blocks = (opts?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
  }): Array<readonly [ElementNode, Path]> => {
    const match = opts?.match;
    const mode = opts?.mode ?? 'all';
    const curSel = getProjectedView().selection;
    const rawAt = opts?.at;
    const selRoot = resolveRoot(
      opts?.root ??
        (rawAt &&
        typeof rawAt === 'object' &&
        typeof (rawAt as { readonly root?: unknown }).root === 'string'
          ? (rawAt as { readonly root: string }).root
          : curSel && 'root' in curSel && typeof curSel.root === 'string'
            ? curSel.root
            : undefined)
    );
    const scopeCandidate = rawAt !== undefined ? rawAt : curSel;
    const schema = txEditor?.kit.schema;
    const isInlineBlock = (n: ElementNode): boolean =>
      schema ? schema.isInline(n.type) : false;

    const resolveScopedPaths = (
      target: unknown
    ):
      | { readonly kind: 'cells'; readonly paths: readonly Path[] }
      | { readonly kind: 'nodes'; readonly paths: readonly Path[] }
      | null => {
      if (!target || typeof target !== 'object' || Array.isArray(target)) {
        return null;
      }
      const rec = target as Record<string, unknown>;
      if (rec.kind === 'grid') {
        if (Array.isArray(rec.paths) && rec.paths.length > 0) {
          const validPaths = rec.paths.filter(
            (p): p is Path =>
              Array.isArray(p) && p.every((n) => typeof n === 'number')
          );
          if (validPaths.length > 0) {
            return { kind: 'cells', paths: validPaths };
          }
        }
        const { anchorCell, focusCell, tablePath } = rec;
        if (
          Array.isArray(tablePath) &&
          Array.isArray(anchorCell) &&
          Array.isArray(focusCell) &&
          typeof anchorCell[0] === 'number' &&
          typeof anchorCell[1] === 'number' &&
          typeof focusCell[0] === 'number' &&
          typeof focusCell[1] === 'number'
        ) {
          const minR = Math.min(anchorCell[0], focusCell[0]);
          const maxR = Math.max(anchorCell[0], focusCell[0]);
          const minC = Math.min(anchorCell[1], focusCell[1]);
          const maxC = Math.max(anchorCell[1], focusCell[1]);
          const derived: Path[] = [];
          for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
              derived.push([...(tablePath as Path), r, c]);
            }
          }
          if (derived.length > 0) {
            return { kind: 'cells', paths: derived };
          }
        }
        return { kind: 'cells', paths: [] };
      }
      if (
        rec.kind === 'node' &&
        Array.isArray(rec.paths) &&
        rec.paths.length > 0
      ) {
        const validPaths = rec.paths.filter(
          (p): p is Path =>
            Array.isArray(p) && p.every((n) => typeof n === 'number')
        );
        if (validPaths.length > 0) {
          return { kind: 'nodes', paths: validPaths };
        }
      }
      return null;
    };

    const scopedTarget = resolveScopedPaths(scopeCandidate);
    let rangeStart: Path | null = null;
    let rangeEnd: Path | null = null;
    let scopePath: Path | null = null;
    let scopeIsBlock = true;
    const kids = getProjChildren(selRoot);
    if (scopedTarget === null) {
      if (Array.isArray(rawAt)) {
        scopePath = rawAt as Path;
        if (scopePath.length > 0) {
          const sn = getNodeAt(kids, scopePath);
          scopeIsBlock = Boolean(sn && isElementNode(sn) && !isInlineBlock(sn));
        }
      } else if (rawAt && typeof rawAt === 'object') {
        if (
          'anchor' in rawAt &&
          'focus' in rawAt &&
          rawAt.anchor &&
          rawAt.focus
        ) {
          const cmp = pathCompare(rawAt.anchor.path, rawAt.focus.path);
          rangeStart = cmp <= 0 ? rawAt.anchor.path : rawAt.focus.path;
          rangeEnd = cmp <= 0 ? rawAt.focus.path : rawAt.anchor.path;
        } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
          rangeStart = rawAt.path as Path;
          rangeEnd = rawAt.path as Path;
        }
      } else if (rawAt === undefined && curSel?.kind === 'text') {
        const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
        rangeStart = cmp <= 0 ? curSel.anchor.path : curSel.focus.path;
        rangeEnd = cmp <= 0 ? curSel.focus.path : curSel.anchor.path;
      }
    }

    const pathIntersectsScope = (p: Path): boolean => {
      if (scopedTarget?.kind === 'nodes') {
        return scopedTarget.paths.some(
          (np) =>
            (p.length <= np.length && p.every((v, i) => np[i] === v)) ||
            (p.length >= np.length && np.every((v, i) => p[i] === v))
        );
      }
      if (scopePath !== null) {
        if (scopePath.length === 0) return true;
        if (
          !scopeIsBlock &&
          p.length <= scopePath.length &&
          p.every((v, i) => scopePath[i] === v)
        ) {
          return true;
        }
        return (
          p.length >= scopePath.length && scopePath.every((v, i) => p[i] === v)
        );
      }
      if (rangeStart !== null && rangeEnd !== null) {
        const isPrefixOfStart =
          p.length <= rangeStart.length &&
          p.every((v, i) => rangeStart[i] === v);
        const isPrefixOfEnd =
          p.length <= rangeEnd.length && p.every((v, i) => rangeEnd[i] === v);
        if (isPrefixOfStart || isPrefixOfEnd) return true;
        return pathCompare(rangeStart, p) <= 0 && pathCompare(p, rangeEnd) <= 0;
      }
      return true;
    };

    const out: Array<readonly [ElementNode, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
      let anyMatchedDescendant = false;
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (!isElementNode(n) || isInlineBlock(n)) continue;
        if (
          scopePath !== null &&
          scopePath.length > 0 &&
          scopeIsBlock &&
          p.length < scopePath.length &&
          p.every((v, idx) => scopePath[idx] === v)
        ) {
          if (walk(n.children, p)) {
            anyMatchedDescendant = true;
          }
          continue;
        }
        if (!pathIntersectsScope(p)) continue;
        const selfMatches = !match || match(n, p);
        if (mode === 'highest') {
          if (selfMatches) {
            out.push([n, p] as const);
            anyMatchedDescendant = true;
          } else if (walk(n.children, p)) {
            anyMatchedDescendant = true;
          }
        } else if (mode === 'lowest') {
          const childMatched = walk(n.children, p);
          if (!childMatched && selfMatches) {
            out.push([n, p] as const);
            anyMatchedDescendant = true;
          } else if (childMatched) {
            anyMatchedDescendant = true;
          }
        } else {
          if (selfMatches) {
            out.push([n, p] as const);
            anyMatchedDescendant = true;
          }
          if (walk(n.children, p)) {
            anyMatchedDescendant = true;
          }
        }
      }
      return anyMatchedDescendant;
    };

    if (scopedTarget?.kind === 'cells') {
      const seenCells = new Set<string>();
      const sortedCells = [...scopedTarget.paths].sort(pathCompare);
      for (const cellPath of sortedCells) {
        const key = cellPath.join(',');
        if (seenCells.has(key)) continue;
        seenCells.add(key);
        const cellNode = getNodeAt(kids, cellPath);
        if (cellNode && isElementNode(cellNode)) {
          walk(cellNode.children, cellPath);
        }
      }
      return out;
    }

    walk(kids, []);
    return out;
  };

  const findProjTarget = (
    target: Path | Descendant | NodeKey | string | undefined,
    root?: string
  ): { readonly path: Path; readonly root?: string } | null => {
    const normRoot = root === 'main' ? undefined : root;
    if (target === undefined) {
      return { path: [], ...(normRoot ? { root: normRoot } : {}) };
    }
    if (Array.isArray(target)) {
      return { path: target, ...(normRoot ? { root: normRoot } : {}) };
    }
    const isKeyTarget =
      typeof target === 'string' || typeof target === 'number';
    const targetKeyStr = isKeyTarget ? String(target) : null;
    const targetOrigin = isKeyTarget ? null : unwrapProjectionOrigin(target);
    const matchNode = (n: Descendant): boolean => {
      if (isKeyTarget) {
        if (
          session.hasNodeKey(n) &&
          String(session.getNodeKey(n)) === targetKeyStr
        ) {
          return true;
        }
        const orig = unwrapProjectionOrigin(n);
        return (
          orig !== n &&
          session.hasNodeKey(orig) &&
          String(session.getNodeKey(orig)) === targetKeyStr
        );
      }
      return n === target || unwrapProjectionOrigin(n) === targetOrigin;
    };
    const scanRoot = (
      r: string | undefined
    ): { readonly path: Path; readonly root?: string } | null => {
      for (const [n, p] of entries({ root: r })) {
        if (matchNode(n)) {
          return { path: p, ...(r ? { root: r } : {}) };
        }
      }
      return null;
    };
    const direct = scanRoot(normRoot);
    if (direct) return direct;
    if (normRoot === undefined) {
      const { roots } = getProjectedDoc();
      if (roots) {
        for (const rootName of Object.keys(roots)) {
          if (!Object.hasOwn(roots, rootName)) continue;
          const hit = scanRoot(rootName);
          if (hit) return hit;
        }
      }
    }
    return null;
  };

  const findTextEdge = (
    target: Path | Descendant | NodeKey | string | undefined,
    root: string | undefined,
    first: boolean
  ): Point | null => {
    const resolved = findProjTarget(target, root);
    if (!resolved) return null;
    const { path: tp, root: resolvedRoot } = resolved;
    const list = getProjChildren(resolvedRoot);
    const startNode = tp.length === 0 ? null : getNodeAt(list, tp);
    if (tp.length > 0 && !startNode) return null;
    const walk = (ns: readonly Descendant[], pre: Path): Point | null => {
      for (
        let i = first ? 0 : ns.length - 1;
        first ? i < ns.length : i >= 0;
        i += first ? 1 : -1
      ) {
        const n = ns[i];
        const p = [...pre, i];
        if (isTextNode(n)) {
          return {
            offset: first ? 0 : n.text.length,
            path: p,
            ...(resolvedRoot ? { root: resolvedRoot } : {}),
          };
        }
        const hit = walk(n.children, p);
        if (hit) return hit;
      }
      return null;
    };
    return startNode
      ? isTextNode(startNode)
        ? {
            offset: first ? 0 : startNode.text.length,
            path: tp,
            ...(resolvedRoot ? { root: resolvedRoot } : {}),
          }
        : walk(startNode.children, tp)
      : walk(list, []);
  };

  const setSelection = (sel: Selection | null): void => {
    rawTx.setSelection(mapSelectionToRaw(sel));
  };

  const nodeOverrides: Record<string, unknown> = {
    above: (opts?: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
      readonly type?: string | { readonly key?: string };
    }) => {
      const tType =
        typeof opts?.type === 'string' ? opts.type : opts?.type?.key;
      const at: Path = Array.isArray(opts?.at)
        ? opts.at
        : Array.isArray(opts?.at?.path)
          ? opts.at.path
          : [];
      const kids = getProjChildren(opts?.root);
      for (let len = at.length; len >= 1; len -= 1) {
        const p = at.slice(0, len);
        const n = getNodeAt(kids, p);
        if (
          n &&
          isElementNode(n) &&
          (!tType || n.type === tType) &&
          (!opts?.match || opts.match(n, p))
        ) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    block: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => blocks({ mode: opts?.mode ?? 'lowest', ...opts })[0],
    blocks,
    byId: (id: string, root?: string) => {
      for (const [node, path] of blocks({ at: [], root })) {
        if (node.id === id) {
          return { key: session.getNodeKey(node), node, path, root };
        }
      }
      return null;
    },
    entries,
    get: (
      at?: Path | Descendant | NodeKey | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      if (Array.isArray(at)) {
        const n = getNodeAt(getProjChildren(root), at);
        return n ? ([n, at] as const) : undefined;
      }
      const isKey = typeof at === 'number' || typeof at === 'string';
      const keyStr = isKey ? String(at) : '';
      const scanRoot = (
        targetRoot?: string
      ): readonly [Descendant, Path] | undefined => {
        for (const [n, p] of entries({ root: targetRoot })) {
          if (
            isKey
              ? String(session.getNodeKey(n)) === keyStr ||
                (isElementNode(n) && n.id === keyStr)
              : n === at
          ) {
            return [n, p] as const;
          }
        }
        return undefined;
      };
      const direct = scanRoot(root);
      if (direct) return direct;
      if (root === undefined) {
        const projRoots = getProjectedDoc().roots;
        if (projRoots) {
          for (const rootName of Object.keys(projRoots)) {
            if (!Object.hasOwn(projRoots, rootName)) continue;
            const hit = scanRoot(rootName);
            if (hit) return hit;
          }
        }
      }
      return undefined;
    },
    some: (opts?: {
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
    }) => !entries(opts).next().done,
    toArray: (opts?: {
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly reverse?: boolean;
      readonly root?: string;
    }) => Array.from(entries(opts)),
  };

  const nodes = new Proxy(rawTx.nodes, {
    get: (_t, p) => {
      const live = rawTx.nodes;
      if (typeof p === 'string') {
        if (Object.hasOwn(nodeOverrides, p)) return nodeOverrides[p];
        if (Object.hasOwn(NODE_OPTS_ARG, p)) {
          const optIdx = NODE_OPTS_ARG[p];
          if (optIdx !== undefined) {
            const fn = Reflect.get(live, p, live) as (
              ...a: unknown[]
            ) => unknown;
            return (...args: unknown[]) => {
              if (p === 'insert' && hasInsertProjection) {
                const opts = args[optIdx] as
                  | { at?: Path; root?: string }
                  | undefined;
                if (opts?.at === undefined && !getProjectedView().selection) {
                  args[optIdx] = {
                    ...opts,
                    at: [getProjChildren(resolveRoot(opts?.root)).length],
                  };
                }
                if (!Array.isArray(opts?.at) || opts.at.length === 1) {
                  args[0] = Array.isArray(args[0])
                    ? args[0].map(prepareBlock)
                    : prepareBlock(args[0] as Descendant);
                }
              }
              if (args[optIdx] && typeof args[optIdx] === 'object') {
                args[optIdx] = mapOpts(
                  args[optIdx] as Record<string, unknown>,
                  p === 'insert'
                );
              }
              return fn.apply(live, args);
            };
          }
        }
      }
      return Reflect.get(live, p, live);
    },
  });

  const records = overlayProxy(() => rawTx.records, {
    entries: (
      col: string | { readonly key?: string; readonly name?: string }
    ) => {
      const c = resolveCol(col);
      return c ? Object.entries(c) : [];
    },
    get: (
      col: string | { readonly key?: string; readonly name?: string },
      id?: string
    ) => {
      const c = resolveCol(col);
      return id === undefined
        ? c
        : c && Object.hasOwn(c, id)
          ? c[id]
          : undefined;
    },
    has: (
      col: string | { readonly key?: string; readonly name?: string },
      id: string
    ) => {
      const c = resolveCol(col);
      return Boolean(c && Object.hasOwn(c, id) && c[id] !== undefined);
    },
  });

  const selectionOverrides: Record<PropertyKey, unknown> = {
    collapse: (opts?: Record<string, unknown>) => {
      if (getProjectedView().selection) rawTx.selection.collapse(opts);
    },
    move: (opts?: Record<string, unknown>) => {
      if (getProjectedView().selection) rawTx.selection.move(opts);
    },
    nodeMode: () => {
      const sel = getProjectedView().selection;
      return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
    },
    select: setSelection,
    set: setSelection,
    setNodes: (
      targets: readonly unknown[],
      opts?: Readonly<Record<string, unknown>>
    ) => {
      const root = typeof opts?.root === 'string' ? opts.root : undefined;
      const mapped = (targets ?? []).map((item) => {
        if (Array.isArray(item)) return mapPathToRaw(item as Path, root);
        if (item && typeof item === 'object') {
          for (const [n, p] of entries({ root })) {
            if (n === item) return mapPathToRaw(p, root);
          }
          if (session.hasNodeKey(item)) {
            return String(session.getNodeKey(item));
          }
        }
        return item;
      });
      rawTx.selection.setNodes(mapped, opts);
    },
  };

  const blocksHelper = rawTx.blocks
    ? new Proxy(rawTx.blocks, {
        get: (_t, p) => {
          const live = rawTx.blocks;
          if (!live) return undefined;
          const val = Reflect.get(live, p, live);
          if (typeof val !== 'function') return val;
          return (...args: unknown[]) => {
            if (p === 'insert') {
              const opts =
                args[1] && typeof args[1] === 'object'
                  ? (args[1] as Record<string, unknown>)
                  : undefined;
              args[1] = mapOpts(opts, true);
            } else if (
              p === 'duplicate' ||
              p === 'move' ||
              p === 'remove' ||
              p === 'replace' ||
              p === 'set' ||
              p === 'toggle'
            ) {
              const optIdx = p === 'replace' || p === 'set' ? 1 : 0;
              if (args[optIdx] && typeof args[optIdx] === 'object') {
                args[optIdx] = mapOpts(args[optIdx] as Record<string, unknown>);
              } else if (defaultRoot) {
                args[optIdx] = { root: defaultRoot };
              }
            }
            return (val as (...a: unknown[]) => unknown).apply(live, args);
          };
        },
      })
    : rawTx.blocks;

  const overrides: Record<PropertyKey, unknown> = {
    blocks: blocksHelper,
    break: overlayProxy(() => rawTx.break, {
      exit: (opts?: Record<string, unknown>) => rawTx.break.exit(mapOpts(opts)),
      insert: (opts?: Record<string, unknown>) =>
        rawTx.break.insert(mapOpts(opts)),
    }),
    children: (root?: string) => getProjChildren(resolveRoot(root)),
    getValue: getProjectedDoc,
    insertNode: (path: Path, node: Descendant, root?: string) => {
      const r = resolveRoot(root);
      if (path.length === 1) {
        rawTx.insertNodes(
          parentPath(r),
          mapInsertIdx(path[0], r),
          [prepareBlock(node)],
          r
        );
      } else {
        rawTx.insertNode(mapPathToRaw(path, r), node, r);
      }
    },
    insertNodes: (
      path: Path,
      index: number,
      list: readonly Descendant[],
      root?: string
    ) => {
      const r = resolveRoot(root);
      if (path.length === 0) {
        rawTx.insertNodes(
          parentPath(r),
          mapInsertIdx(index, r),
          list.map(prepareBlock),
          r
        );
      } else {
        rawTx.insertNodes(mapPathToRaw(path, r), index, list, r);
      }
    },
    marks: overlayProxy(() => rawTx.marks, {
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => rawTx.marks.set(mapPathToRaw(path, root), marks, root),
    }),
    moveNode: (from: Path, to: Path, fromRoot?: string, toRoot?: string) =>
      rawTx.moveNode(
        mapPathToRaw(from, fromRoot),
        to.length === 1
          ? [...parentPath(toRoot), mapInsertIdx(to[0], toRoot)]
          : mapPathToRaw(to, toRoot),
        fromRoot,
        toRoot
      ),
    nodes,
    plugin: <THandle extends { readonly key: string }>(handle: THandle) => {
      if (!txEditor) return rawTx.plugin(handle);
      const inst = txEditor.plugin(handle);
      return {
        ...inst.api,
        ...inst.commands,
        api: inst.api,
        commands: inst.commands,
        do: inst.do,
        update: inst.update,
      };
    },
    points: overlayProxy(() => rawTx.points, {
      after: (
        target: Path | Descendant | NodeKey | string,
        root?: string
      ): Point | null => {
        const resolved = findProjTarget(target, root);
        if (!resolved || resolved.path.length === 0) return null;
        const { path: p, root: resolvedRoot } = resolved;
        const nextSib = [...p.slice(0, -1), (p.at(-1) ?? 0) + 1];
        const nextNode = getNodeAt(getProjChildren(resolvedRoot), nextSib);
        return nextNode && isTextNode(nextNode)
          ? {
              offset: 0,
              path: nextSib,
              ...(resolvedRoot ? { root: resolvedRoot } : {}),
            }
          : null;
      },
      end: (target?: Path | Descendant | NodeKey | string, root?: string) =>
        findTextEdge(target, root, false),
      start: (target?: Path | Descendant | NodeKey | string, root?: string) =>
        findTextEdge(target, root, true),
    }),
    records,
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (path.length === 0 && count > 0) {
        const rawIndices: number[] = [];
        for (let k = 0; k < count; k += 1) {
          const ri = mapProjBlockIdxToRaw(index + k, root);
          if (ri !== -1) rawIndices.push(ri);
        }
        if (rawIndices.length > 0) {
          for (const ri of Array.from(new Set(rawIndices)).sort(
            (a, b) => b - a
          )) {
            rawTx.removeNodes(parentPath(root), ri, 1, root);
          }
          return;
        }
        if (getProjChildren(root).length > 0) return;
      }
      rawTx.removeNodes(mapPathToRaw(path, root), index, count, root);
    },
    selection: new Proxy(rawTx.selection, {
      apply: () => getProjectedView().selection,
      get: (_t, p) => {
        if (Object.hasOwn(selectionOverrides, p)) return selectionOverrides[p];
        const live = rawTx.selection;
        return Reflect.get(live, p, live);
      },
    }),
    setSelection,
    slice: overlayProxy(() => rawTx.slice, {
      delete: (opts?: Record<string, unknown>) =>
        rawTx.slice.delete(opts ? mapOpts(opts) : opts),
      replace: (slice: unknown, opts?: Record<string, unknown>) =>
        rawTx.slice.replace(slice, mapOpts(opts)),
    }),
    steps: EMPTY_STEPS,
    text: overlayProxy(() => rawTx.text, {
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          rawTx.text.delete(
            mapPathToRaw(pathOrOpts, root),
            offset,
            length,
            root
          );
        } else if (
          pathOrOpts &&
          typeof pathOrOpts === 'object' &&
          'at' in pathOrOpts &&
          pathOrOpts.at !== undefined
        ) {
          rawTx.text.delete(
            mapOpts(pathOrOpts as Record<string, unknown>),
            offset,
            length,
            root
          );
        } else if (getProjectedView().selection) {
          rawTx.text.delete(pathOrOpts, offset, length, root);
        }
      },
      deleteBackward: (opts?: Record<string, unknown>) => {
        if (getProjectedView().selection) {
          rawTx.text.deleteBackward(opts);
        }
      },
      deleteForward: (opts?: Record<string, unknown>) => {
        if (getProjectedView().selection) {
          rawTx.text.deleteForward(opts);
        }
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        value?: string,
        root?: string
      ) => {
        if (typeof pathOrText === 'string') {
          if (
            offsetOrOpts &&
            typeof offsetOrOpts === 'object' &&
            'at' in offsetOrOpts &&
            offsetOrOpts.at !== undefined
          ) {
            rawTx.text.insert(pathOrText, mapOpts(offsetOrOpts), value, root);
          } else if (getProjectedView().selection || getRawSel() === null) {
            rawTx.text.insert(pathOrText, offsetOrOpts, value, root);
          }
        } else {
          rawTx.text.insert(
            mapPathToRaw(pathOrText, root),
            offsetOrOpts,
            value,
            root
          );
        }
      },
    }),
    value: new Proxy(rawTx.value, {
      apply: () => getProjectedDoc(),
      get: (_t, p) => {
        if (p === 'get') return () => getProjectedDoc();
        const live = rawTx.value;
        return Reflect.get(live, p, live);
      },
    }),
  };

  return new Proxy(rawTx, {
    get: (t, p) => {
      if (Object.hasOwn(overrides, p)) return overrides[p];
      if (typeof p === 'string' && Object.hasOwn(PATH_ROOT_ARG, p)) {
        const rootIdx = PATH_ROOT_ARG[p];
        const fn = Reflect.get(t, p, t) as (...a: unknown[]) => unknown;
        return (...args: unknown[]) => {
          if (Array.isArray(args[0])) {
            args[0] = mapPathToRaw(
              args[0] as Path,
              args[rootIdx] as string | undefined
            );
          }
          return fn.apply(t, args);
        };
      }
      return Reflect.get(t, p, t);
    },
  });
}

const ROOT_SCOPED_NODE_OPTS_ARG: Readonly<Record<string, number>> = {
  above: 0,
  block: 0,
  blocks: 0,
  entries: 0,
  find: 0,
  insert: 1,
  merge: 0,
  remove: 0,
  replace: 1,
  replaceChildren: 1,
  set: 1,
  some: 0,
  split: 0,
  toArray: 0,
  unset: 1,
  unwrap: 0,
  wrap: 1,
};

const ROOT_SCOPED_BLOCK_OPTS_ARG: Readonly<Record<string, number>> = {
  duplicate: 0,
  insert: 1,
  move: 0,
  remove: 0,
  replace: 1,
  reset: 0,
  set: 1,
  toggle: 0,
};

export function wrapRootScopedTransaction(
  rawTx: Transaction,
  scopedRoot: string
): Transaction {
  const resolveRoot = (root?: string): string | undefined =>
    root === 'main' ? undefined : (root ?? scopedRoot);

  const getLocationRoot = (at: unknown): string | undefined => {
    if (!at || typeof at !== 'object' || Array.isArray(at)) return undefined;
    const rec = at as Record<string, unknown>;
    if (typeof rec.root === 'string') return rec.root;
    if (
      rec.anchor &&
      typeof rec.anchor === 'object' &&
      typeof (rec.anchor as Record<string, unknown>).root === 'string'
    ) {
      return (rec.anchor as Record<string, unknown>).root as string;
    }
    return undefined;
  };

  const withRootOpts = (
    opts?: Record<string, unknown>
  ): Record<string, unknown> => {
    if (!opts) return { root: scopedRoot };
    if (opts.root === undefined) {
      if (getLocationRoot(opts.at) !== undefined) return opts;
      return { ...opts, root: scopedRoot };
    }
    if (opts.root === 'main') return { ...opts, root: undefined };
    return opts;
  };

  const withMoveOpts = (
    opts?: Record<string, unknown>
  ): Record<string, unknown> | undefined => {
    if (!opts) return opts;
    const baseRoot = resolveRoot(
      typeof opts.root === 'string' ? opts.root : undefined
    );
    const fromRoot =
      typeof opts.fromRoot === 'string' ? resolveRoot(opts.fromRoot) : baseRoot;
    const toRoot =
      typeof opts.toRoot === 'string' ? resolveRoot(opts.toRoot) : baseRoot;
    return { ...opts, fromRoot, root: baseRoot, toRoot };
  };

  const scopeSelection = (sel: Selection | null): Selection | null => {
    if (
      !sel ||
      typeof sel !== 'object' ||
      Array.isArray(sel) ||
      sel.kind === 'record'
    ) {
      return sel;
    }
    if (getLocationRoot(sel) !== undefined) return sel;
    return {
      ...(sel as unknown as Record<string, unknown>),
      root: scopedRoot,
    } as unknown as Selection;
  };

  const setSelection = (sel: Selection | null): void => {
    rawTx.setSelection(scopeSelection(sel));
  };

  const nodes = new Proxy(rawTx.nodes, {
    get: (_t, p) => {
      const live = rawTx.nodes;
      if (p === 'byId') {
        return (id: string, root?: string) => live.byId(id, resolveRoot(root));
      }
      if (p === 'get') {
        return (at?: any, opts?: string | Record<string, unknown>) =>
          typeof opts === 'string'
            ? live.get(at, resolveRoot(opts))
            : live.get(at, withRootOpts(opts));
      }
      if (p === 'move') {
        return (opts?: Record<string, unknown>) =>
          live.move(withMoveOpts(opts));
      }
      if (
        typeof p === 'string' &&
        Object.hasOwn(ROOT_SCOPED_NODE_OPTS_ARG, p)
      ) {
        const optIdx = ROOT_SCOPED_NODE_OPTS_ARG[p];
        const fn = Reflect.get(live, p, live) as (...a: unknown[]) => unknown;
        return (...args: unknown[]) => {
          const nextArgs = args.slice();
          nextArgs[optIdx] = withRootOpts(
            nextArgs[optIdx] && typeof nextArgs[optIdx] === 'object'
              ? (nextArgs[optIdx] as Record<string, unknown>)
              : undefined
          );
          return fn.apply(live, nextArgs);
        };
      }
      return Reflect.get(live, p, live);
    },
  });

  const blocks = rawTx.blocks
    ? new Proxy(rawTx.blocks, {
        get: (_t, p) => {
          const live = rawTx.blocks;
          if (!live) return undefined;
          const val = Reflect.get(live, p, live);
          if (
            typeof p === 'string' &&
            typeof val === 'function' &&
            Object.hasOwn(ROOT_SCOPED_BLOCK_OPTS_ARG, p)
          ) {
            const optIdx = ROOT_SCOPED_BLOCK_OPTS_ARG[p];
            return (...args: unknown[]) => {
              const nextArgs = args.slice();
              nextArgs[optIdx] = withRootOpts(
                nextArgs[optIdx] && typeof nextArgs[optIdx] === 'object'
                  ? (nextArgs[optIdx] as Record<string, unknown>)
                  : undefined
              );
              return (val as (...a: unknown[]) => unknown).apply(
                live,
                nextArgs
              );
            };
          }
          return val;
        },
      })
    : rawTx.blocks;

  const overrides: Record<PropertyKey, unknown> = {
    blocks,
    break: rawTx.break
      ? overlayProxy(() => rawTx.break, {
          exit: (opts?: Record<string, unknown>) =>
            rawTx.break.exit(withRootOpts(opts)),
          insert: (opts?: Record<string, unknown>) =>
            rawTx.break.insert(withRootOpts(opts)),
        })
      : rawTx.break,
    children: (root?: string) => rawTx.children(resolveRoot(root)),
    deleteText: (path: Path, offset: number, length: number, root?: string) =>
      rawTx.deleteText(path, offset, length, resolveRoot(root)),
    insertNode: (path: Path, node: Descendant, root?: string) =>
      rawTx.insertNode(path, node, resolveRoot(root)),
    insertNodes: (
      path: Path,
      index: number,
      list: readonly Descendant[],
      root?: string
    ) => rawTx.insertNodes(path, index, list, resolveRoot(root)),
    insertText: (
      pathOrText: Path | string,
      offsetOrOpts?: number | Record<string, unknown>,
      text?: string,
      root?: string
    ) => {
      if (typeof pathOrText === 'string') {
        (rawTx.insertText as (...args: unknown[]) => unknown)(
          pathOrText,
          withRootOpts(
            offsetOrOpts && typeof offsetOrOpts === 'object'
              ? offsetOrOpts
              : undefined
          )
        );
        return;
      }
      rawTx.insertText(
        pathOrText,
        offsetOrOpts as number,
        text as string,
        resolveRoot(root)
      );
    },
    joinNodes: (path: Path, root?: string) =>
      rawTx.joinNodes(path, resolveRoot(root)),
    marks: overlayProxy(() => rawTx.marks, {
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => rawTx.marks.set(path, marks, resolveRoot(root)),
    }),
    moveNode: (from: Path, to: Path, fromRoot?: string, toRoot?: string) =>
      rawTx.moveNode(from, to, resolveRoot(fromRoot), resolveRoot(toRoot)),
    nodes,
    points: overlayProxy(() => rawTx.points, {
      after: (target: unknown, root?: string) =>
        rawTx.points.after(target, resolveRoot(root)),
      before: (target: unknown, root?: string) =>
        rawTx.points.before(target, resolveRoot(root)),
      end: (target?: unknown, root?: string) =>
        rawTx.points.end(target, resolveRoot(root)),
      start: (target?: unknown, root?: string) =>
        rawTx.points.start(target, resolveRoot(root)),
    }),
    ranges: overlayProxy(() => rawTx.ranges, {
      get: (at?: unknown, toOrRoot?: unknown, rootArg?: string) =>
        typeof toOrRoot === 'string'
          ? rawTx.ranges.get(at, resolveRoot(toOrRoot))
          : rawTx.ranges.get(at, toOrRoot, resolveRoot(rootArg)),
    }),
    removeNodes: (path: Path, index: number, count: number, root?: string) =>
      rawTx.removeNodes(path, index, count, resolveRoot(root)),
    roots: overlayProxy(() => rawTx.roots, {
      fork: (
        root: string,
        opts: {
          readonly at: any;
          readonly root?: string;
          readonly slot: string;
        }
      ) => rawTx.roots.fork(root, withRootOpts(opts) as typeof opts),
    }),
    selection: new Proxy(rawTx.selection, {
      apply: () => {
        const selection = rawTx.selection();
        return (selection?.root ?? 'main') === scopedRoot ? selection : null;
      },
      get: (_t, p) => {
        if (p === 'select' || p === 'set') return setSelection;
        if (p === 'setNodes') {
          return (
            targets: readonly unknown[],
            opts?: Readonly<Record<string, unknown>>
          ) => rawTx.selection.setNodes(targets, withRootOpts(opts));
        }
        const live = rawTx.selection;
        return Reflect.get(live, p, live);
      },
    }),
    setLeafMarks: (
      path: Path,
      marks: Readonly<Record<string, unknown>>,
      root?: string
    ) => rawTx.setLeafMarks(path, marks, resolveRoot(root)),
    setNodeProps: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => rawTx.setNodeProps(path, props, resolveRoot(root)),
    setSelection,
    slice: overlayProxy(() => rawTx.slice, {
      delete: (opts?: Record<string, unknown>) =>
        rawTx.slice.delete(withRootOpts(opts)),
      replace: (slice: unknown, opts?: Record<string, unknown>) =>
        rawTx.slice.replace(slice, withRootOpts(opts)),
    }),
    splitLeaf: (path: Path, position: number, root?: string) =>
      rawTx.splitLeaf(path, position, resolveRoot(root)),
    splitNode: (
      path: Path,
      position: number,
      props?: Readonly<Record<string, unknown>>,
      root?: string
    ) => rawTx.splitNode(path, position, props, resolveRoot(root)),
    text: overlayProxy(() => rawTx.text, {
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          rawTx.text.delete(pathOrOpts, offset, length, resolveRoot(root));
        } else {
          rawTx.text.delete(
            withRootOpts(pathOrOpts as Record<string, unknown> | undefined),
            offset,
            length,
            root
          );
        }
      },
      deleteBackward: (opts?: Record<string, unknown>) =>
        rawTx.text.deleteBackward(withRootOpts(opts)),
      deleteForward: (opts?: Record<string, unknown>) =>
        rawTx.text.deleteForward(withRootOpts(opts)),
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        value?: string,
        root?: string
      ) => {
        if (typeof pathOrText === 'string') {
          rawTx.text.insert(
            pathOrText,
            withRootOpts(
              offsetOrOpts && typeof offsetOrOpts === 'object'
                ? offsetOrOpts
                : undefined
            ),
            value,
            root
          );
        } else {
          rawTx.text.insert(pathOrText, offsetOrOpts, value, resolveRoot(root));
        }
      },
      string: (at?: unknown, root?: string) =>
        rawTx.text.string(at, resolveRoot(root)),
    }),
  };

  return new Proxy(rawTx, {
    get: (t, p) => {
      if (Object.hasOwn(overrides, p)) return overrides[p];
      return Reflect.get(t, p, t);
    },
  });
}

const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle = Object.freeze({
  destroy: () => {},
  id: 0,
  read: () => null,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clampPointOffsetInTree(
  blocks: readonly Descendant[],
  path: Path,
  offset: number
): Point {
  let cur: Descendant | undefined = blocks[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return { offset: 0, path };
    cur = cur.children[path[i]];
  }
  return cur && isTextNode(cur)
    ? { offset: Math.max(0, Math.min(offset, cur.text.length)), path }
    : { offset, path };
}

export function projectSelectionForLens(
  rawSel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  session?: InternalSession,
  parent?: number
): Selection | null {
  if (!rawSel) return null;
  if (rawSel.kind === 'record') {
    const col =
      projDoc.records && Object.hasOwn(projDoc.records, rawSel.collection)
        ? projDoc.records[rawSel.collection]
        : undefined;
    const visibleIds = col
      ? rawSel.ids.filter(
          (id) => Object.hasOwn(col, id) && col[id] !== undefined
        )
      : [];
    if (visibleIds.length === 0) return null;
    return visibleIds.length === rawSel.ids.length
      ? rawSel
      : { ...rawSel, ids: visibleIds };
  }
  const selRoot = rawSel.root ?? 'main';
  const rawBlocks =
    selRoot === 'main'
      ? rawView.children
      : isSafeObjectKey(selRoot) && Object.hasOwn(rawView.roots, selRoot)
        ? rawView.roots[selRoot]
        : [];
  const projBlocks =
    selRoot === 'main'
      ? projDoc.children
      : projDoc.roots &&
          isSafeObjectKey(selRoot) &&
          Object.hasOwn(projDoc.roots, selRoot)
        ? projDoc.roots[selRoot]
        : null;
  if (!projBlocks) return null;

  const mapPath = (path: Path): Path | null => {
    if (
      parent !== undefined &&
      (selRoot !== 'main' || path[0] !== parent || parent < 0)
    ) {
      return null;
    }
    const depth = parent === undefined ? 0 : 1;
    const index = findMatchingBlockIndex(
      getNodeAt(rawBlocks, path.slice(0, depth + 1)) ?? undefined,
      projBlocks,
      session
    );
    return index < 0 ? null : [index, ...path.slice(depth + 1)];
  };
  const mapRange = <T extends Range>(range: T): T | null => {
    const anchor = mapPath(range.anchor.path);
    const focus = mapPath(range.focus.path);
    if (!anchor || !focus) return null;
    return {
      ...range,
      anchor: {
        ...range.anchor,
        ...clampPointOffsetInTree(projBlocks, anchor, range.anchor.offset),
      },
      focus: {
        ...range.focus,
        ...clampPointOffsetInTree(projBlocks, focus, range.focus.offset),
      },
    };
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
    .filter((range): range is Range => range !== null);
  return ranges.length ? { ...rawSel, ranges } : null;
}

function collectLensCapabilityIds(
  lens: CoreEditorViewScope['lens']
): Set<symbol> {
  const ids = new Set<symbol>();
  if (!lens) return ids;
  if (lens.capabilityId) ids.add(lens.capabilityId);
  const caps = lens.plugin?.spec?.capabilities;
  if (Array.isArray(caps)) {
    for (const c of caps) ids.add(c.id);
  } else if (typeof caps === 'function') {
    for (const c of caps(lens.plugin?.defaultOptions ?? {})) ids.add(c.id);
  }
  return ids;
}

function toDocInput(v: ReadView): DocumentValue {
  return {
    children: v.children,
    ...(Object.keys(v.meta).length > 0 ? { meta: v.meta } : {}),
    ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
    ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
  };
}

function applyLensToView(
  cur: ReadView,
  lens: NonNullable<CoreEditorViewScope['lens']>,
  session: InternalSession
): ReadView {
  // Fail-closed: NEVER swallow lens.projectValue errors.
  const lensDoc = lens.projectValue(toDocInput(cur));
  return {
    children: lensDoc.children,
    meta: lensDoc.meta ?? EMPTY_META,
    records: lensDoc.records ?? EMPTY_RECORDS,
    roots: lensDoc.roots ?? EMPTY_ROOTS,
    selection: projectSelectionForLens(
      cur.selection,
      cur,
      lensDoc,
      session,
      lens.blockParent?.(cur.children)
    ),
    storedMarks: cur.storedMarks,
  };
}

export type ViewAuthoredState =
  | Readonly<{ readonly intent: 'edit' | 'propose'; readonly preview?: never }>
  | Readonly<{
      readonly intent?: never;
      readonly preview: 'accepted' | 'proposed';
    }>;

interface ViewAuthoredController {
  readonly getView: () => ViewAuthoredState | undefined;
  readonly isProposeOnly: () => boolean;
  readonly setView: (next: ViewAuthoredState | undefined) => void;
}

const VIEW_AUTHORED_CONTROLLERS = new WeakMap<object, ViewAuthoredController>();
const LAST_EXPLICIT_VIEW_AUTHORED = new WeakMap<
  Editor,
  Map<string, ViewAuthoredState>
>();
const EMPTY_VIEW_ROOT_SET: ReadonlySet<string> = Object.freeze(
  new Set<string>()
);
const EMPTY_VIEW_STRINGS: readonly string[] = Object.freeze([]);
const EMPTY_VIEW_NODE_KEYS: readonly NodeKey[] = Object.freeze([]);

export function getEditorViewAuthored(
  editor: Editor
): ViewAuthoredState | undefined {
  return VIEW_AUTHORED_CONTROLLERS.get(editor)?.getView();
}

export function isEditorViewProposeOnly(editor: Editor): boolean {
  return VIEW_AUTHORED_CONTROLLERS.get(editor)?.isProposeOnly() ?? false;
}

export function setEditorViewAuthored(
  editor: Editor,
  next: ViewAuthoredState | undefined
): boolean {
  const ctrl = VIEW_AUTHORED_CONTROLLERS.get(editor);
  if (!ctrl) return false;
  ctrl.setView(next);
  return true;
}

function aliasEditorViewInternals(proxy: object, baseView: object): void {
  const proxyEd = proxy as Editor;
  const baseEd = baseView as Editor;
  EDITOR_VIEW_PROXY_TARGET.set(proxyEd, baseEd);
  aliasViewCaret(proxyEd, baseEd);
  const internals = EDITOR_INTERNALS.get(baseEd);
  if (internals) {
    EDITOR_INTERNALS.set(proxyEd, internals);
  }
  const pluginRt =
    EDITOR_PLUGIN_RUNTIMES.get(baseEd) ??
    (internals?.parentEditor
      ? EDITOR_PLUGIN_RUNTIMES.get(internals.parentEditor)
      : undefined);
  if (pluginRt) {
    EDITOR_PLUGIN_RUNTIMES.set(proxyEd, pluginRt);
  }
}

export function aliasEditorViewAuthored(proxy: object, baseView: object): void {
  const ctrl = VIEW_AUTHORED_CONTROLLERS.get(baseView);
  if (ctrl) {
    VIEW_AUTHORED_CONTROLLERS.set(proxy, ctrl);
  }
  aliasEditorViewInternals(proxy, baseView);
}

function parseInitialViewAuthored(scope: CoreEditorViewScope): {
  readonly initial: ViewAuthoredState | undefined;
  readonly key: string;
  readonly proposeOnly: boolean;
} {
  const rawAuthored = scope.rawOptions?.authored as
    | {
        readonly intent?: unknown;
        readonly mode?: unknown;
        readonly preview?: unknown;
        readonly proposeOnly?: unknown;
      }
    | undefined;
  const proposeOnly = Boolean(
    scope.rawOptions?.writePolicy === 'propose-only' ||
    scope.rawOptions?.proposeOnly ||
    rawAuthored?.proposeOnly ||
    rawAuthored?.mode === 'propose-only'
  );
  const preview =
    scope.projectionMode === 'accepted' || scope.projectionMode === 'proposed'
      ? scope.projectionMode
      : rawAuthored?.preview === 'accepted' ||
          rawAuthored?.preview === 'proposed'
        ? rawAuthored.preview
        : undefined;
  if (preview) {
    return { initial: { preview }, key: `preview:${preview}`, proposeOnly };
  }
  if (
    rawAuthored?.intent === 'propose' ||
    rawAuthored?.intent === 'suggest' ||
    proposeOnly
  ) {
    return {
      initial: { intent: 'propose' },
      key: proposeOnly ? 'intent:propose-only' : 'intent:propose',
      proposeOnly,
    };
  }
  if (rawAuthored?.intent === 'edit') {
    return { initial: { intent: 'edit' }, key: 'intent:edit', proposeOnly };
  }
  return { initial: undefined, key: 'none', proposeOnly };
}

function sameViewAuthored(
  a: ViewAuthoredState | undefined,
  b: ViewAuthoredState | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.intent === b.intent && a.preview === b.preview;
}

function clampPointForDocTree(
  blocks: readonly Descendant[],
  pt: Point
): Point | null {
  if (blocks.length === 0) return null;
  const direct = getNodeAt(blocks, pt.path);
  if (direct && isTextNode(direct)) {
    return {
      ...pt,
      offset: Math.max(0, Math.min(pt.offset, direct.text.length)),
    };
  }
  const blockIdx = Math.max(0, Math.min(pt.path[0] ?? 0, blocks.length - 1));
  const block = blocks[blockIdx];
  if (!block) return null;
  const findLastLeaf = (
    node: Descendant,
    path: Path
  ): {
    readonly leaf: { readonly text: string };
    readonly path: Path;
  } | null => {
    if (isTextNode(node)) return { leaf: node, path };
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = findLastLeaf(node.children[i], [...path, i]);
      if (hit) return hit;
    }
    return null;
  };
  const fallback = findLastLeaf(block, [blockIdx]);
  if (!fallback) return null;
  return {
    ...pt,
    offset: Math.max(0, Math.min(pt.offset, fallback.leaf.text.length)),
    path: fallback.path,
  };
}

function mapRawPointToProjectedTree(
  rawBlocks: readonly Descendant[] | null,
  projBlocks: readonly Descendant[],
  pt: Point
): Point | null {
  if (rawBlocks && rawBlocks.length > 0) {
    const rawLeaf = getNodeAt(rawBlocks, pt.path);
    if (rawLeaf && isTextNode(rawLeaf)) {
      const rawOrigin = unwrapProjectionOrigin(rawLeaf);
      const matchesRaw = (candidate: TextNode): boolean =>
        candidate === rawLeaf ||
        candidate === rawOrigin ||
        unwrapProjectionOrigin(candidate) === rawOrigin;
      const walk = (
        list: readonly Descendant[],
        prefix: Path
      ): Point | null => {
        for (let i = 0; i < list.length; i += 1) {
          const n = list[i];
          const p = [...prefix, i];
          if (isTextNode(n)) {
            const sources = getProjectedCoalescedLeaves(n);
            if (sources && sources.length > 0) {
              let cumulative = 0;
              for (const src of sources) {
                if (matchesRaw(src)) {
                  const clamped = Math.max(
                    0,
                    Math.min(cumulative + pt.offset, n.text.length)
                  );
                  return { ...pt, offset: clamped, path: p };
                }
                cumulative += src.text.length;
              }
            } else if (matchesRaw(n)) {
              const clamped = Math.max(0, Math.min(pt.offset, n.text.length));
              return { ...pt, offset: clamped, path: p };
            }
          } else if (isElementNode(n)) {
            const hit = walk(n.children, p);
            if (hit) return hit;
          }
        }
        return null;
      };
      const mapped = walk(projBlocks, []);
      if (mapped) return mapped;
    }
  }
  return clampPointForDocTree(projBlocks, pt);
}

function clampSelectionForDoc(
  sel: Selection | null,
  doc: DocumentValue,
  rawDoc?: DocumentValue
): Selection | null {
  if (!sel || sel.kind !== 'text') return sel;
  const selRoot = sel.root ?? 'main';
  const blocks =
    selRoot === 'main'
      ? doc.children
      : doc.roots &&
          isSafeObjectKey(selRoot) &&
          Object.hasOwn(doc.roots, selRoot)
        ? doc.roots[selRoot]
        : null;
  if (!blocks || blocks.length === 0) return null;
  const rawBlocks = rawDoc
    ? selRoot === 'main'
      ? rawDoc.children
      : rawDoc.roots &&
          isSafeObjectKey(selRoot) &&
          Object.hasOwn(rawDoc.roots, selRoot)
        ? rawDoc.roots[selRoot]
        : null
    : null;
  const anchor = mapRawPointToProjectedTree(rawBlocks, blocks, sel.anchor);
  const focus = mapRawPointToProjectedTree(rawBlocks, blocks, sel.focus);
  if (!anchor || !focus) return null;
  return { ...sel, anchor, focus };
}

/** Creates a scoped Editor view backed by the parent editor's core runtime and unified EDITOR_INTERNALS. */
export function createCoreEditorView(
  parentEditor: Editor,
  scope: CoreEditorViewScope
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: Record<string, unknown>;
} {
  const unwrappedParent =
    EDITOR_VIEW_PROXY_TARGET.get(parentEditor) ?? parentEditor;
  const parentControls =
    EDITOR_INTERNALS.get(parentEditor) ?? EDITOR_INTERNALS.get(unwrappedParent);
  let rootEditor = parentControls?.parentEditor ?? unwrappedParent;
  for (let depth = 0; depth < 16; depth += 1) {
    const unwrapped = EDITOR_VIEW_PROXY_TARGET.get(rootEditor);
    if (unwrapped && unwrapped !== rootEditor) {
      rootEditor = unwrapped;
      continue;
    }
    const nextParent = EDITOR_INTERNALS.get(rootEditor)?.parentEditor;
    if (nextParent && nextParent !== rootEditor) {
      rootEditor = nextParent;
      continue;
    }
    break;
  }
  const rootControls = EDITOR_INTERNALS.get(rootEditor) ?? parentControls;
  const parentPluginRuntime =
    EDITOR_PLUGIN_RUNTIMES.get(rootEditor) ??
    EDITOR_PLUGIN_RUNTIMES.get(unwrappedParent) ??
    EDITOR_PLUGIN_RUNTIMES.get(parentEditor);
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentControls?.getViewScopeChain?.() ?? []),
    scope,
  ];

  let destroyed = false;
  let retired = false;
  let localReadOnly: boolean | undefined = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  let hasExplicitRoot = false;
  let explicitScopedUserId: string | undefined;
  for (const s of scopeChain) {
    if (typeof s.root === 'string' && s.root.length > 0) {
      hasExplicitRoot = true;
      scopedRoot = s.root === 'main' ? undefined : s.root;
    }
    if (typeof s.userId === 'string' && s.userId.length > 0) {
      explicitScopedUserId = s.userId;
    }
  }
  const getRootName = (): string | undefined =>
    scopedRoot ?? (hasExplicitRoot ? undefined : rootEditor.read.view.root());
  const ancestorLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const parsedAuthored = parseInitialViewAuthored(scope);
  const isProposeOnlyView = parsedAuthored.proposeOnly;
  const authoredSlotKey = `${scopedRoot ?? ''}|${parsedAuthored.key}`;
  const inheritedExplicit =
    localReadOnly === true && parsedAuthored.initial !== undefined
      ? LAST_EXPLICIT_VIEW_AUTHORED.get(rootEditor)?.get(authoredSlotKey)
      : undefined;
  let localAuthoredView: ViewAuthoredState | undefined =
    inheritedExplicit ?? parsedAuthored.initial;
  const getActiveAuthoredView = (): ViewAuthoredState | undefined =>
    localAuthoredView ?? VIEW_AUTHORED_CONTROLLERS.get(parentEditor)?.getView();
  const getActiveProjectionMode = (): 'accepted' | 'proposed' | undefined => {
    const active = getActiveAuthoredView();
    if (active !== undefined) {
      return active.preview;
    }
    for (let i = scopeChain.length - 1; i >= 0; i -= 1) {
      const m = scopeChain[i].projectionMode;
      if (m === 'accepted' || m === 'proposed') return m;
    }
    return undefined;
  };
  let rawStaticDocument: DocumentValue | undefined;
  for (let i = scopeChain.length - 1; i >= 0; i -= 1) {
    const candidate = scopeChain[i].rawOptions?.document;
    if (
      candidate &&
      typeof candidate === 'object' &&
      !Array.isArray(candidate) &&
      Array.isArray((candidate as DocumentValue).children)
    ) {
      rawStaticDocument = candidate as DocumentValue;
      break;
    }
  }
  const isExplicitStoredAuthored = (): boolean => {
    const active = getActiveAuthoredView();
    return active?.intent !== undefined && active.preview === undefined;
  };
  const hasActiveProjection = (): boolean =>
    Boolean(
      rawStaticDocument ||
      getActiveProjectionMode() ||
      (localReadOnly === true && isExplicitStoredAuthored()) ||
      ancestorLenses.length > 0
    );
  // An explicit editing view reads stored properties even when a parent
  // previews suggestions. It still writes and replays history on the live model.
  const hasReadProjection = () =>
    hasActiveProjection() || isExplicitStoredAuthored();
  const scopedUserId = explicitScopedUserId ?? parentEditor.userId;

  const viewAdmissionChecks = new Set<EditorAdmissionCheck>();
  const viewCleanups = new Set<() => void>();
  const viewStateListeners = new Set<() => void>();
  const viewCommitListeners = new Set<(commit: Commit) => void>();
  let cachedPluginKit: CompiledKit | null = null;
  type ViewPluginEntry = {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<Record<string, unknown>>;
  };
  const viewPluginCache = new Map<AnyPluginHandle, ViewPluginEntry>();
  const resolvingViewPlugins = new Map<AnyPluginHandle, ViewPluginEntry>();
  const viewPluginInstanceCache = new Map<string, PluginInstanceAccess<any>>();

  const lensSkipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    for (const id of collectLensCapabilityIds(lens)) lensSkipCapIds.add(id);
  }
  const getSkipCapIds = (): ReadonlySet<symbol> => {
    if (!getActiveProjectionMode() && !isExplicitStoredAuthored()) {
      return lensSkipCapIds;
    }
    const next = new Set<symbol>(lensSkipCapIds);
    next.add(AUTHORED_CAPABILITY_ID);
    return next;
  };

  const isParentDestroyed = (): boolean =>
    Boolean(
      parentControls?.isDestroyed() ||
      rootControls?.isDestroyed() ||
      rootControls?.getRawSession().destroyed
    );
  const isViewReadOnly = (ignoreHost?: unknown): boolean => {
    if (
      destroyed ||
      retired ||
      anyReadOnlyLens ||
      rawStaticDocument !== undefined ||
      localReadOnly === true ||
      localViewing === true
    ) {
      return true;
    }
    const localHost = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
      | DOMHostPortApi
      | undefined;
    if (localHost && localHost !== ignoreHost && localHost.isReadOnly()) {
      return true;
    }
    return parentControls?.isReadOnly
      ? parentControls.isReadOnly(ignoreHost)
      : Boolean(
          parentEditor.read.readOnly() || parentEditor.read.view.isReadOnly()
        );
  };
  const isNonLensWriteBlocked = (): boolean => {
    if (
      destroyed ||
      retired ||
      isParentDestroyed() ||
      rawStaticDocument !== undefined ||
      localReadOnly === true ||
      localViewing === true
    ) {
      return true;
    }
    const parentRo = parentControls?.isReadOnly
      ? parentControls.isReadOnly()
      : Boolean(
          parentEditor.read.readOnly() || parentEditor.read.view.isReadOnly()
        );
    return parentRo || Boolean(rootControls?.isReadOnlyGuarded());
  };
  const isWriteBlocked = (): boolean =>
    destroyed ||
    isParentDestroyed() ||
    isViewReadOnly() ||
    Boolean(rootControls?.isReadOnlyGuarded());

  const viewGateCheck: EditorAdmissionCheck | undefined = (
    draft: CommitDraft
  ) => {
    for (const lens of ancestorLenses) {
      const res = lens.checkWrite(draft);
      if (res && !res.allow) {
        if (!rootControls?.isDryRun()) {
          const err = lens.createLensError?.(
            res.reason ?? `Lens "${lens.name}" denied write.`,
            res.reason ?? 'LENS_WRITE_DENIED'
          );
          if (err) throw err;
        }
        return res;
      }
    }
    for (const check of [...viewAdmissionChecks]) {
      const res = check(draft);
      if (
        res === false ||
        (Boolean(res) &&
          typeof res === 'object' &&
          (('allow' in (res as object) &&
            (res as { allow?: unknown }).allow === false) ||
            ('ok' in (res as object) &&
              (res as { ok?: unknown }).ok === false)))
      ) {
        return res;
      }
    }
    return { allow: true };
  };

  let cachedSess: InternalSession | null = null;
  let cachedVer = -1;
  let cachedEpoch = -1;
  let cachedKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  let staticProjectAuthored: CoreEditorViewScope['projectAuthored'];
  for (const s of scopeChain) {
    if (s.projectAuthored) staticProjectAuthored = s.projectAuthored;
  }
  const getProjectAuthoredFn = ():
    | ((value: DocumentValue, mode: 'accepted' | 'proposed') => DocumentValue)
    | undefined => {
    if (staticProjectAuthored) return staticProjectAuthored;
    const port = rootEditor.getPort(AuthoredPolicyPort) as
      | {
          readonly project?: (
            value: DocumentValue,
            mode: 'accepted' | 'proposed'
          ) => DocumentValue;
        }
      | undefined;
    return port?.project;
  };

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<Record<string, unknown>> | null,
    session: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const { kit } = parentEditor;
    const activeProjectionMode = getActiveProjectionMode();
    const projectAuthoredFn = activeProjectionMode
      ? getProjectAuthoredFn()
      : undefined;
    const skipCapIds = getSkipCapIds();
    const combinedSkip =
      extraSkip && extraSkip.size > 0
        ? new Set<symbol>([...skipCapIds, ...extraSkip])
        : skipCapIds;
    const rawView: ReadView = {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: rawSelection,
      storedMarks: rawStoredMarks,
    };

    let curView: ReadView;
    const deferAuthoredForLenses =
      !(activeProjectionMode && projectAuthoredFn) &&
      ancestorLenses.length > 0 &&
      !extraSkip?.has(AUTHORED_CAPABILITY_ID) &&
      typeof session.capabilityInstances.get(AUTHORED_CAPABILITY_ID)
        ?.projectRead === 'function';
    const baseSkip = deferAuthoredForLenses
      ? new Set<symbol>([...combinedSkip, AUTHORED_CAPABILITY_ID])
      : combinedSkip;

    if (
      activeProjectionMode &&
      projectAuthoredFn &&
      !extraSkip?.has(AUTHORED_CAPABILITY_ID)
    ) {
      let filteredRecords = rawValue.records;
      for (const lens of ancestorLenses) {
        if (!filteredRecords || Object.keys(filteredRecords).length === 0) {
          break;
        }
        filteredRecords = lens.projectValue(
          toDocInput({ ...rawView, records: filteredRecords })
        ).records;
      }
      const authoredDoc = projectAuthoredFn(
        toDocInput({ ...rawView, records: filteredRecords ?? EMPTY_RECORDS }),
        activeProjectionMode
      );
      curView = runReadProjectionCaps(
        session,
        {
          children: authoredDoc.children,
          meta: authoredDoc.meta ?? EMPTY_META,
          records: authoredDoc.records ?? EMPTY_RECORDS,
          roots: authoredDoc.roots ?? EMPTY_ROOTS,
          selection: clampSelectionForDoc(rawSelection, authoredDoc, rawValue),
          storedMarks: rawStoredMarks,
        },
        kit.capabilities,
        combinedSkip
      );
    } else if (rootControls && rawValue === session.valueRef) {
      curView = rootControls.projectRawReadView(
        baseSkip.size > 0 ? baseSkip : undefined
      );
    } else {
      curView = runReadProjectionCaps(
        session,
        rawView,
        kit.capabilities,
        baseSkip
      );
    }

    for (const lens of ancestorLenses) {
      curView = applyLensToView(curView, lens, session);
    }
    if (deferAuthoredForLenses) {
      const authoredInst = session.capabilityInstances.get(
        AUTHORED_CAPABILITY_ID
      );
      if (authoredInst?.projectRead) {
        curView = authoredInst.projectRead(curView);
      }
    }

    preserveDocProjectedNodeKeys(rawValue, curView, session.copyNodeKey);
    return curView;
  };

  const runInWriteGate = <T>(fn: () => T): T => {
    const activeAuthored = getActiveAuthoredView();
    const authoredPort =
      activeAuthored || explicitScopedUserId
        ? (rootEditor.getPort(AuthoredPolicyPort) as
            | {
                readonly withAuthor?: <R>(authorId: string, run: () => R) => R;
                readonly withViewAuthored?: <R>(
                  viewState: ViewAuthoredState,
                  run: () => R
                ) => R;
              }
            | undefined)
        : undefined;
    const withViewAuthored = authoredPort?.withViewAuthored;
    const withAuthor = authoredPort?.withAuthor;
    const withAuthorScope =
      explicitScopedUserId && withAuthor
        ? () => withAuthor(explicitScopedUserId, fn)
        : fn;
    const withAuthored =
      activeAuthored && withViewAuthored
        ? () => withViewAuthored(activeAuthored, withAuthorScope)
        : withAuthorScope;
    const withProjection =
      hasActiveProjection() && rootControls
        ? () => {
            const lensErrFactory = ancestorLenses.find(
              (l) => typeof l.createLensError === 'function'
            )?.createLensError;
            if (lensErrFactory) {
              VIEW_LENS_ERROR_FACTORIES.set(view, lensErrFactory);
            }
            return rootControls.runWithTxProjector(
              {
                wrap: wrapProjectedTransaction,
                projectView: (rawDoc, rawSel, rawMarks) =>
                  projectDocFromRaw(
                    rawDoc,
                    rawSel,
                    rawMarks,
                    rootControls.getRawSession()
                  ),
                txEditor: view,
              },
              withAuthored
            );
          }
        : withAuthored;
    return (ancestorLenses.length > 0 || viewAdmissionChecks.size > 0) &&
      rootControls
      ? rootControls.runWithAdmissionCheck(viewGateCheck, withProjection)
      : withProjection();
  };

  const getProjectedRead = (): ReadView => {
    if (destroyed || isParentDestroyed()) return DESTROYED_READ_VIEW;
    const rawSession = rootControls?.getRawSession();
    if (!rawSession || rawSession.destroyed) return DESTROYED_READ_VIEW;
    if (rawStaticDocument) {
      if (cachedReadView !== null && cachedKit === parentEditor.kit) {
        return cachedReadView;
      }
      const projected = projectDocFromRaw(
        rawStaticDocument,
        null,
        null,
        rawSession
      );
      cachedSess = rawSession;
      cachedVer = rawSession.version;
      cachedEpoch = rawSession.readEpoch;
      cachedKit = parentEditor.kit;
      cachedReadView = projected;
      cachedDocValue = viewToDocumentValue(projected);
      return projected;
    }
    if (!hasReadProjection() && rootControls) {
      return rootControls.projectRawReadView();
    }
    if (
      cachedReadView !== null &&
      cachedSess === rawSession &&
      cachedVer === rawSession.version &&
      cachedEpoch === rawSession.readEpoch &&
      cachedKit === parentEditor.kit
    ) {
      return cachedReadView;
    }
    const projected = projectDocFromRaw(
      rawSession.valueRef,
      rawSession.selection,
      rawSession.storedMarks,
      rawSession
    );
    cachedSess = rawSession;
    cachedVer = rawSession.version;
    cachedEpoch = rawSession.readEpoch;
    cachedKit = parentEditor.kit;
    cachedReadView = projected;
    cachedDocValue = viewToDocumentValue(projected);
    return projected;
  };

  const sanitizeCommit = (commit: Commit | null): Commit | null => {
    if (!commit || !hasActiveProjection()) return commit;
    const rawSession = rootControls?.getRawSession();
    if (!rawSession) return commit;
    const beforeView = projectDocFromRaw(
      commit.before,
      commit.selectionBefore,
      null,
      rawSession
    );
    const afterView = projectDocFromRaw(
      commit.after,
      commit.selectionAfter,
      null,
      rawSession
    );
    return {
      ...commit,
      after: viewToDocumentValue(afterView),
      before: viewToDocumentValue(beforeView),
      selectionAfter: afterView.selection,
      selectionBefore: beforeView.selection,
      steps: Object.freeze([]),
    };
  };

  const getGuardedHistoryPort = () => {
    if (destroyed || isParentDestroyed()) return undefined;
    const raw:
      | (import('../core/ports').HistoryReplayPortApi & HistoryReplayExtensions)
      | undefined = rootControls?.getRawSession().getPort(HistoryReplayPort);
    if (!raw) return undefined;
    const { restore, subscribe, toJSON } = raw;
    const blockHistoryAdmin = () => isWriteBlocked() || hasActiveProjection();
    const allowed = (
      direction: 'undo' | 'redo',
      options?: Readonly<Record<string, unknown>>
    ) =>
      !isWriteBlocked() &&
      (raw.allowsReplay?.(view, direction, options) ?? true);
    const blocked = { reason: 'read-only', status: 'blocked' } as const;
    const replay = (
      direction: 'undo' | 'redo',
      opts?: Readonly<Record<string, unknown>>
    ) => {
      const access = allowed(direction, opts);
      if (access === 'unavailable') {
        return {
          status: 'pending',
          settled: Promise.resolve(blocked),
        } as const;
      }
      if (!access) return blocked;
      const run = direction === 'undo' ? raw.undoResult : raw.redoResult;
      return run ? runInWriteGate(() => run(opts)) : blocked;
    };
    return {
      ...raw,
      canRedo: () => allowed('redo') === true && raw.canRedo(),
      canUndo: () => allowed('undo') === true && raw.canUndo(),
      clear: () => {
        if (!blockHistoryAdmin()) runInWriteGate(() => raw.clear());
      },
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ) => {
        if (isWriteBlocked() || Boolean(getActiveProjectionMode())) {
          return {
            reason: 'readOnly',
            status: 'blocked',
          } as const;
        }
        return (
          runInWriteGate(() => raw.record?.(effect, value, opts)) ?? {
            reason: 'unavailable',
            status: 'blocked',
          }
        );
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        if (!blockHistoryAdmin()) {
          runInWriteGate(() => raw.recordEffect?.(label, undo, redo));
        }
      },
      redo: () => allowed('redo') === true && runInWriteGate(() => raw.redo()),
      redoResult:
        raw.redoResult &&
        ((opts?: Readonly<Record<string, unknown>>) => replay('redo', opts)),
      register: (...args: unknown[]) =>
        blockHistoryAdmin()
          ? () => {}
          : runInWriteGate(
              () =>
                (
                  raw.register as ((...a: unknown[]) => () => void) | undefined
                )?.(...args) ?? (() => {})
            ),
      ...(restore
        ? {
            restore: (snapshot: unknown) =>
              blockHistoryAdmin()
                ? false
                : runInWriteGate(() => restore(snapshot)),
          }
        : {}),
      ...(subscribe
        ? {
            subscribe: (listener: () => void) => {
              if (destroyed || isParentDestroyed()) return () => {};
              const unsub = subscribe(() => {
                if (destroyed || isParentDestroyed()) return;
                listener();
              });
              viewCleanups.add(unsub);
              return () => {
                viewCleanups.delete(unsub);
                unsub();
              };
            },
          }
        : {}),
      ...(toJSON
        ? {
            toJSON: () =>
              hasActiveProjection()
                ? { redos: [], schema: {}, undos: [], version: 9 }
                : toJSON(),
          }
        : {}),
      undo: () => allowed('undo') === true && runInWriteGate(() => raw.undo()),
      undoResult:
        raw.undoResult &&
        ((opts?: Readonly<Record<string, unknown>>) => replay('undo', opts)),
    };
  };

  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    scopedRoot !== undefined && !hasActiveProjection()
      ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot))
      : fn;

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (destroyed || isParentDestroyed()) {
      return null;
    }
    const txFn = wrapTxFn(fn);
    const isForeignProposeOnly =
      isProposeOnlyView &&
      Boolean(
        scopedUserId && rootEditor.userId && scopedUserId !== rootEditor.userId
      );
    const nextTags =
      isForeignProposeOnly && Array.isArray(meta?.tags)
        ? [
            ...meta.tags.filter(
              (t) => t !== 'history-push' && t !== 'history-merge'
            ),
            'history-skip',
          ]
        : isForeignProposeOnly
          ? ['history-skip']
          : meta?.tags;
    const mergedMeta: CommitMeta | undefined = isForeignProposeOnly
      ? {
          ...meta,
          save: false,
          tags: nextTags,
          userId: meta?.userId ?? scopedUserId,
        }
      : scopedUserId && !meta?.userId
        ? { ...meta, userId: scopedUserId }
        : meta;
    const readOnlyBlocked = anyReadOnlyLens
      ? isNonLensWriteBlocked()
      : isWriteBlocked();
    if (!readOnlyBlocked) {
      if (isProposeOnlyView && rootControls) {
        const proposeOnlyLockGate: EditorAdmissionCheck = (draft) => {
          for (const step of draft.steps) {
            if (
              step.kind === 'setProps' &&
              (Object.hasOwn(step.next, 'locked') ||
                Object.hasOwn(step.prev, 'locked'))
            ) {
              return { allow: false, reason: 'propose-only' };
            }
          }
          return { allow: true };
        };
        return withViewCaretActor(view, () =>
          runInWriteGate(() =>
            rootControls.runWithAdmissionCheck(proposeOnlyLockGate, () =>
              rootEditor.tx(txFn, mergedMeta)
            )
          )
        );
      }
      return withViewCaretActor(view, () =>
        runInWriteGate(() => rootEditor.tx(txFn, mergedMeta))
      );
    }
    if (!rootControls || rootControls.isReadOnlyGuarded()) {
      return null;
    }
    const readOnlyGateCheck: EditorAdmissionCheck = (draft) => {
      const draftMeta = draft.meta as Record<string, unknown>;
      if (
        draft.steps.some(isMeaningfulDocStep) ||
        Boolean(draftMeta.__hasStoredMarksChange) ||
        Boolean(draftMeta.__hasFieldChanges) ||
        (Array.isArray(draft.meta.effects) && draft.meta.effects.length > 0)
      ) {
        return { allow: false, reason: 'readOnly' };
      }
      return { allow: true };
    };
    return withViewCaretActor(view, () =>
      runInWriteGate(() =>
        rootControls.runWithAdmissionCheck(readOnlyGateCheck, () =>
          rootEditor.tx(txFn, mergedMeta)
        )
      )
    );
  };

  const makeScopedProxy = (
    cache: WeakMap<object, object>,
    refuse: boolean,
    refusedValue: unknown = false
  ) => {
    const runBlocked = (
      fn: (...a: unknown[]) => unknown,
      thisArg: unknown,
      args: unknown[]
    ) =>
      refuse
        ? refusedValue
        : withEditorReadOnlyGuard(rootEditor, () => fn.apply(thisArg, args));
    const wrapVal = (val: unknown, targetObj: object): unknown => {
      if (typeof val === 'function') {
        return (...args: unknown[]) =>
          isWriteBlocked()
            ? runBlocked(val as (...a: unknown[]) => unknown, targetObj, args)
            : runInWriteGate(() =>
                (val as (...a: unknown[]) => unknown).apply(targetObj, args)
              );
      }
      return val && (refuse ? isPlainObject(val) : typeof val === 'object')
        ? wrapObj(val)
        : val;
    };
    const wrapObj = <T extends object>(target: T): T => {
      const cached = cache.get(target);
      if (cached) return cached as T;
      if (
        typeof target === 'object' &&
        !Array.isArray(target) &&
        Object.isFrozen(target)
      ) {
        // A proxy cannot substitute guarded methods for frozen data properties.
        const guarded = Object.create(Object.getPrototypeOf(target)) as T;
        for (const key of Reflect.ownKeys(target)) {
          Object.defineProperty(guarded, key, {
            enumerable: Object.prototype.propertyIsEnumerable.call(target, key),
            get: () => wrapVal(Reflect.get(target, key), target),
          });
        }
        cache.set(target, guarded);
        return Object.freeze(guarded);
      }
      const proxy = new Proxy(target, {
        ...(refuse
          ? {
              apply: (fn, thisArg, args) =>
                isWriteBlocked()
                  ? refusedValue
                  : runInWriteGate(() =>
                      Reflect.apply(
                        fn as (...a: unknown[]) => unknown,
                        thisArg,
                        args
                      )
                    ),
            }
          : {}),
        get: (obj, prop) => wrapVal(Reflect.get(obj, prop, obj), obj),
        getOwnPropertyDescriptor: (obj, prop) => {
          const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
          if (!desc || !desc.configurable || desc.get || desc.set) return desc;
          return { ...desc, value: wrapVal(desc.value, obj) };
        },
      });
      cache.set(target, proxy);
      return proxy;
    };
    return { wrapObj, wrapVal };
  };
  const { wrapObj: wrapGuardedObject, wrapVal: wrapGuardedValue } =
    makeScopedProxy(new WeakMap(), false);
  const { wrapObj: wrapRefusingObject } = makeScopedProxy(
    new WeakMap(),
    true,
    false
  );
  const throwReadOnlyViewWrite = (): never => {
    throw new Error('Cannot update a read-only editor view.');
  };
  const makeThrowingUpdateProxy = () => {
    const cache = new WeakMap<object, object>();
    const wrapVal = (val: unknown, targetObj: object): unknown => {
      if (typeof val === 'function') {
        return (...args: unknown[]) =>
          isWriteBlocked()
            ? throwReadOnlyViewWrite()
            : runInWriteGate(() =>
                (val as (...a: unknown[]) => unknown).apply(targetObj, args)
              );
      }
      return val && isPlainObject(val) ? wrapObj(val) : val;
    };
    const wrapObj = <T extends object>(target: T): T => {
      const cached = cache.get(target);
      if (cached) return cached as T;
      const proxy = new Proxy(target, {
        apply: (fn, thisArg, args) =>
          isWriteBlocked()
            ? throwReadOnlyViewWrite()
            : runInWriteGate(() =>
                Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, args)
              ),
        get: (obj, prop) => wrapVal(Reflect.get(obj, prop, obj), obj),
        getOwnPropertyDescriptor: (obj, prop) => {
          const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
          if (!desc || !desc.configurable || desc.get || desc.set) return desc;
          return { ...desc, value: wrapVal(desc.value, obj) };
        },
      });
      cache.set(target, proxy);
      return proxy;
    };
    return wrapObj;
  };
  const wrapThrowingUpdateObject = makeThrowingUpdateProxy();

  const wrapViewStateStore = <T extends object>(
    store: StateStore<T>
  ): StateStore<T> => ({
    get: store.get,
    set: ((...args: [any, any?]) => {
      if (!destroyed && !isParentDestroyed()) {
        const target = store.set as (...a: [any, any?]) => void;
        target(...args);
      }
    }) as StateStore<T>['set'],
    snapshot: () => store.snapshot(),
    subscribe: (listener) => {
      if (destroyed || isParentDestroyed()) return () => {};
      const unsub = store.subscribe(listener);
      viewCleanups.add(unsub);
      return () => {
        viewCleanups.delete(unsub);
        unsub();
      };
    },
  });

  const getOrResolveViewPlugin = (key: string, handle: AnyPluginHandle) => {
    const curKit = parentEditor.kit;
    if (cachedPluginKit !== curKit) {
      viewPluginCache.clear();
      viewPluginInstanceCache.clear();
      cachedPluginKit = curKit;
    }
    const entry = curKit.pluginsByKey.get(key);
    const activeHandle = entry ? entry.handle : handle;
    let cached = viewPluginCache.get(activeHandle);
    if (cached) return cached;
    const inFlight = resolvingViewPlugins.get(activeHandle);
    if (inFlight) return inFlight;
    if (parentPluginRuntime) {
      try {
        cached = parentPluginRuntime.resolvePluginForView(
          view,
          key,
          activeHandle,
          wrapViewStateStore,
          (partial) => {
            resolvingViewPlugins.set(activeHandle, partial);
          }
        );
        viewPluginCache.set(activeHandle, cached);
      } finally {
        resolvingViewPlugins.delete(activeHandle);
      }
    }
    return cached;
  };

  const surface: EditorSurfaceRuntime = {
    allowReadOnlyLensTx: anyReadOnlyLens,
    getDocValue: () => {
      if (destroyed || isParentDestroyed()) return DESTROYED_DOC_VALUE;
      if (!hasReadProjection()) return parentEditor.read.value();
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: getGuardedHistoryPort,
    getLastCommit: () =>
      destroyed || isParentDestroyed()
        ? null
        : sanitizeCommit(rootEditor.lastCommit()),
    getLastRefusal: () => rootControls?.getLastRefusal?.(),
    getProjectedRead,
    getSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    hasReadMiddleware: (name) =>
      parentPluginRuntime?.hasReadMiddleware(name) ?? false,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isFocused: () => {
      if (destroyed || isParentDestroyed()) return false;
      const localDomPort = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
        | { readonly isFocused?: () => boolean }
        | undefined;
      if (localDomPort) {
        return Boolean(localDomPort.isFocused?.()) || localFocused;
      }
      return localFocused || parentEditor.read.view.isFocused();
    },
    isProjected: () =>
      hasReadProjection() ||
      Boolean(scopedRoot) ||
      ((parentEditor.kit.hookMask & HOOK_PROJECT_READ) !== 0 &&
        parentEditor.kit.capabilities.some(
          (cap) =>
            (cap.hookMask & HOOK_PROJECT_READ) !== 0 &&
            (cap.id !== AUTHORED_CAPABILITY_ID ||
              (
                parentEditor.getPort(AuthoredPolicyPort) as
                  | { readonly getViewMode?: () => string }
                  | undefined
              )?.getViewMode?.() !== 'raw')
        )),
    isReadOnly: isViewReadOnly,
    isViewing: () => localViewing ?? parentEditor.read.view.isViewing(),
    isWriteBlocked,
    resolveInstalledPluginApi: (keys: readonly string[]) => {
      for (const key of keys) {
        const entry = parentEditor.kit.pluginsByKey.get(key);
        if (entry) {
          const resolved = getOrResolveViewPlugin(key, entry.handle);
          if (resolved?.access.api && typeof resolved.access.api === 'object') {
            return wrapGuardedObject(
              resolved.access.api as Record<string, unknown>
            );
          }
        }
      }
      return undefined;
    },
    rootName: getRootName,
    runWithCommandMiddleware: <T>(
      cmdName: string,
      input: unknown,
      baseFn: (resolvedInput: unknown) => T
    ): T =>
      parentPluginRuntime
        ? runNormalizedCommandMiddleware(
            parentPluginRuntime.runWithCommandMiddleware,
            cmdName,
            input,
            baseFn,
            view
          )
        : baseFn(input),
    runWithReadMiddleware: (name, input, baseFn) =>
      parentPluginRuntime
        ? parentPluginRuntime.runWithReadMiddleware(name, input, baseFn, view)
        : baseFn(input),
    scopedRoot,
    setFocused: (focused: boolean) => {
      localFocused = focused;
    },
    tx: scopedTx,
    withoutMerging: (fn: () => void) =>
      parentEditor.update.history.withoutMerging(fn),
    withoutSaving: (fn: () => void) =>
      parentEditor.update.history.withoutSaving(fn),
  };

  let surfaceKit = parentEditor.kit;
  const surfaces = surfaceKit.surfaces.editor;
  const scopedRead = (surfaces?.createEditorRead ?? createMountedRead)(
    surface,
    hasExplicitRoot ? (scopedRoot ?? 'main') : undefined
  );
  const rawScopedUpdate = createEditorUpdate(surface, scopedRead);
  const THROW_ON_READONLY_UPDATE_NS = new Set<PropertyKey>([
    'blocks',
    'inline',
    'marks',
    'nodes',
    'slice',
    'text',
    'value',
  ]);
  const scopedUpdate = new Proxy(rawScopedUpdate, {
    apply(target, thisArg, args) {
      if (
        isNonLensWriteBlocked() &&
        args.some((arg) => typeof arg === 'function')
      ) {
        throwReadOnlyViewWrite();
      }
      try {
        return Reflect.apply(target, thisArg, args);
      } catch (error) {
        if (
          error instanceof Error &&
          error.name === 'EditorRefusalError' &&
          'refusal' in error
        ) {
          return undefined;
        }
        throw error;
      }
    },
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (prop === 'command') return wrapThrowingUpdateObject(target.command);
      if (
        THROW_ON_READONLY_UPDATE_NS.has(prop) &&
        val &&
        typeof val === 'object'
      ) {
        return wrapThrowingUpdateObject(val as object);
      }
      return val;
    },
  });
  const scopedApi = (surfaces?.createEditorApi ?? createMountedApi)(
    surface,
    scopedRead
  );
  const bindSurfaces = (kit: CompiledKit) => {
    refreshPluginProperties(scopedRead, kit);
    refreshPluginProperties(rawScopedUpdate, kit);
    refreshPluginProperties(scopedApi, kit);
    surfaceKit = kit;
  };
  bindSurfaces(surfaceKit);
  const currentSurface = <T>(target: T): T => {
    const { kit } = parentEditor;
    if (surfaceKit !== kit) bindSurfaces(kit);
    return target;
  };
  // The framework wraps the public entry points to enforce scoped write policies.
  let publicApi = scopedApi;
  let publicUpdate = scopedUpdate;

  const viewCustomApiOverrides = new Map<string, unknown>();
  const baseApiKeys = new Set(Object.keys(scopedApi));
  for (const [k, desc] of Object.entries(
    Object.getOwnPropertyDescriptors(parentEditor.api)
  )) {
    if (baseApiKeys.has(k)) continue;
    Object.defineProperty(scopedApi, k, {
      configurable: true,
      enumerable: desc.enumerable ?? true,
      get: () =>
        viewCustomApiOverrides.has(k)
          ? viewCustomApiOverrides.get(k)
          : wrapGuardedValue(
              Reflect.get(parentEditor.api, k, parentEditor.api),
              parentEditor.api
            ),
      set: (val: unknown) => {
        if (!isWriteBlocked()) viewCustomApiOverrides.set(k, val);
      },
    });
  }

  const getGuardedPort = <T>(token: PortToken<T>): T | undefined => {
    if (destroyed) return undefined;
    const localPorts = VIEW_LOCAL_PORTS.get(view);
    if (localPorts?.has(token)) {
      return localPorts.get(token) as T;
    }
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      return getGuardedHistoryPort() as unknown as T | undefined;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>)) {
      const lockPort = rootEditor.getPort(LockPolicyPort);
      if (!lockPort) return undefined;
      if (scopedRoot === undefined) {
        return wrapGuardedObject(lockPort) as unknown as T;
      }
      const wrapped: LockPolicyPortApi = {
        isPathLocked: (path, root, options) =>
          lockPort.isPathLocked(path, root ?? scopedRoot, options),
        isRootLocked: (root) => lockPort.isRootLocked(root ?? scopedRoot),
      };
      return wrapped as unknown as T;
    }
    const rawPort = parentEditor.getPort(token);
    if (!rawPort || typeof rawPort !== 'object') return rawPort;
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return new Proxy(rawPort as Record<string, unknown>, {
        get(obj, prop) {
          const val = Reflect.get(obj, prop, obj);
          if (typeof val !== 'function') return val;
          if (prop === 'getMode') {
            return () => {
              const av = getActiveAuthoredView();
              if (av?.intent === 'propose') return 'suggesting';
              if (av?.intent === 'edit') return 'editing';
              return (val as () => unknown).call(obj);
            };
          }
          if (prop === 'getViewMode') {
            return () => {
              const av = getActiveAuthoredView();
              if (av?.preview === 'accepted' || av?.preview === 'proposed') {
                return av.preview;
              }
              if (av?.intent !== undefined) return 'raw';
              return (val as () => unknown).call(obj);
            };
          }
          if (
            prop === 'project' ||
            prop === 'reviewOf' ||
            prop === 'subscribeRefusals' ||
            prop === 'withViewAuthored'
          ) {
            return (...args: unknown[]) =>
              (val as (...a: unknown[]) => unknown).apply(obj, args);
          }
          return (...args: unknown[]) =>
            isWriteBlocked()
              ? false
              : runInWriteGate(() =>
                  (val as (...a: unknown[]) => unknown).apply(obj, args)
                );
        },
      }) as unknown as T;
    }
    return wrapGuardedObject(rawPort);
  };

  // A retired host releases its subscriptions and write access. Saved plugin
  // readers still project the live document until the model itself is destroyed.
  const retireView = (): void => {
    if (retired) return;
    retired = true;
    if (VIEW_COMPOSING_MAP.get(view) === true) {
      setEditorViewComposing(view, false);
    }
    VIEW_LOCAL_PORTS.delete(view);
    cachedReadView = null;
    cachedDocValue = null;
    for (const fn of [...viewCleanups]) {
      try {
        fn();
      } catch {
        /* isolate view cleanup errors */
      }
    }
    viewCleanups.clear();
    viewAdmissionChecks.clear();
    viewStateListeners.clear();
    viewCommitListeners.clear();
    viewPluginCache.clear();
    viewPluginInstanceCache.clear();
    unregisterMountedView(view);
  };

  const destroyView = () => {
    retireView();
    destroyed = true;
  };

  const viewSessionFacade: DocumentSession & {
    readonly storedMarks: Readonly<Record<string, unknown>> | null;
  } = {
    destroy: destroyView,
    detach: destroyView,
    get epoch() {
      return parentEditor.getSession().epoch;
    },
    get id() {
      return `${parentEditor.getSession().id}:view`;
    },
    get storedMarks() {
      return rootControls?.getRawSession().storedMarks ?? null;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : scopedRead.value()),
  };

  const subscribeViewCommit = (
    subscribeFn: Editor['subscribe'],
    listener: (commit: Commit) => void
  ): (() => void) => {
    if (retired || isParentDestroyed()) return () => {};
    viewCommitListeners.add(listener);
    const unsub = subscribeFn((commit) => {
      if (destroyed || isParentDestroyed()) return;
      const safe = sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    const cleanup = () => {
      if (!viewCleanups.delete(cleanup)) return;
      viewCommitListeners.delete(listener);
      unsub();
    };
    viewCleanups.add(cleanup);
    return cleanup;
  };

  const notifyViewAuthoredChanged = (): void => {
    cachedReadView = null;
    cachedDocValue = null;
    if (destroyed || isParentDestroyed()) return;
    for (const l of [...viewStateListeners]) l();
    if (viewCommitListeners.size === 0) return;
    const rawSession = rootControls?.getRawSession();
    const curView = getProjectedRead();
    const curDoc = viewToDocumentValue(curView);
    const viewCommit: Commit = {
      after: curDoc,
      before: curDoc,
      changed: {
        anchors: () => [],
        document: false,
        has: (kind) => kind === 'state' || kind === 'snapshot',
        hasAny: (...kinds) =>
          kinds.includes('state') || kinds.includes('snapshot'),
        nodeKeys: () => EMPTY_VIEW_NODE_KEYS,
        selection: false,
      },
      changes: {
        createRoots: EMPTY_VIEW_ROOT_SET,
        deleteRoots: EMPTY_VIEW_ROOT_SET,
        empty: true,
        iterChangedRanges: () => {},
        steps: EMPTY_STEPS,
        toJSON: () =>
          Object.freeze({ empty: true, steps: EMPTY_STEPS, version: 4 }),
      } as Commit['changes'],
      dirtyStateKeys: EMPTY_VIEW_STRINGS,
      docChanged: false,
      effects: Object.freeze([]),
      meta: { origin: 'read:invalidate', save: false },
      selectionAfter: curView.selection,
      selectionBefore: curView.selection,
      selectionChanged: false,
      steps: EMPTY_STEPS,
      tags: EMPTY_VIEW_STRINGS,
      version: rawSession?.version ?? 0,
    };
    for (const l of [...viewCommitListeners]) l(viewCommit);
  };

  const viewKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node || destroyed) return parentEditor.key.id;
      const rawSession = rootControls?.getRawSession();
      if (!rawSession) return parentEditor.key.id;
      const target = Array.isArray(node) ? scopedRead.node(node) : node;
      return target
        ? String(rawSession.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: parentEditor.key.id }
  );

  const view: Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: Record<string, unknown>;
  } = {
    _resolvePlugin: (key, handle) => {
      const resolved = getOrResolveViewPlugin(key, handle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(key, handle);
      return {
        ...access,
        api:
          access.api && typeof access.api === 'object'
            ? wrapGuardedObject(access.api as object)
            : access.api,
        do:
          access.do && typeof access.do === 'object'
            ? wrapRefusingObject(access.do as object)
            : access.do,
        state: resolved ? access.state : wrapViewStateStore(access.state),
      };
    },
    get _runtimeContentAttributes() {
      return rootEditor._runtimeContentAttributes;
    },
    get _runtimeDecorators() {
      return rootEditor._runtimeDecorators;
    },
    get _runtimeShortcuts() {
      return rootEditor._runtimeShortcuts;
    },
    install: (...plugins: any[]) => parentEditor.install(...plugins),
    anchor: <T = any>(target: any, aOpts?: Record<string, unknown>) => {
      if (destroyed || isParentDestroyed()) {
        return { release: () => {}, resolve: () => null };
      }
      const a = parentEditor.anchor<T>(target, aOpts);
      const release = () => {
        viewCleanups.delete(release);
        a.release();
      };
      viewCleanups.add(release);
      return {
        ...a,
        release,
        resolve: (ed?: any) =>
          destroyed || isParentDestroyed() ? null : a.resolve(ed),
      };
    },
    get api() {
      return currentSurface(publicApi);
    },
    set api(value: Editor['api']) {
      publicApi = value;
    },
    applySteps: (steps, meta) =>
      isWriteBlocked()
        ? null
        : withViewCaretActor(view, () =>
            runInWriteGate(() => rootEditor.applySteps(steps, meta))
          ),
    attach: (lazyPlugins) => {
      if (!isWriteBlocked() && !hasActiveProjection()) {
        parentEditor.attach(lazyPlugins);
      }
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isWriteBlocked()
          ? false
          : runInWriteGate(() => rootEditor.can(wrapTxFn(fn))),
      {
        command: (name: unknown, input?: unknown) => {
          if (isWriteBlocked()) return false;
          if (
            typeof name === 'string' &&
            parentPluginRuntime?.hasCommandMiddleware(name) &&
            rootControls
          ) {
            return rootControls.runReadOnlyGuarded(() =>
              Boolean(
                parentPluginRuntime.runWithCommandMiddleware(
                  name,
                  input,
                  () => true,
                  view,
                  (fn) =>
                    rootControls.runReadTransaction(view, (tx) => {
                      fn(tx);
                      return true;
                    })
                )
              )
            );
          }
          return runInWriteGate(() => parentEditor.can.command(name, input));
        },
      }
    ),
    createAnchor: (point, root) => {
      if (destroyed || isParentDestroyed()) return INERT_ANCHOR;
      const handle = rootEditor.createAnchor(
        point,
        root === 'main' ? undefined : (root ?? scopedRoot)
      );
      const cleanup = () => handle.destroy();
      viewCleanups.add(cleanup);
      return {
        ...handle,
        destroy: () => {
          viewCleanups.delete(cleanup);
          handle.destroy();
        },
        read: () => (destroyed || isParentDestroyed() ? null : handle.read()),
      };
    },
    createRangeAnchor: (anchor, focus, root) => {
      if (destroyed || isParentDestroyed()) return INERT_ANCHOR;
      const handle = rootEditor.createRangeAnchor(
        anchor,
        focus,
        root === 'main' ? undefined : (root ?? scopedRoot)
      );
      const cleanup = () => handle.destroy();
      viewCleanups.add(cleanup);
      return {
        ...handle,
        destroy: () => {
          viewCleanups.delete(cleanup);
          handle.destroy();
        },
        read: () => (destroyed || isParentDestroyed() ? null : handle.read()),
      };
    },
    destroy: destroyView,
    editor: parentEditor,
    getPort: getGuardedPort,
    getSession: () => viewSessionFacade,
    id: parentEditor.id,
    key: viewKey,
    get kit() {
      return parentEditor.kit;
    },
    lastCommit: () =>
      destroyed || isParentDestroyed()
        ? null
        : sanitizeCommit(rootEditor.lastCommit()),
    options: scope.rawOptions ?? {},
    plugin: <
      THandle extends {
        readonly handle?: { readonly key: string };
        readonly key?: string;
      },
    >(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      const pluginKey =
        typeof handle === 'string'
          ? handle
          : handle &&
              typeof handle === 'object' &&
              'key' in handle &&
              typeof handle.key === 'string'
            ? handle.key
            : ((handle && typeof handle === 'object'
                ? handle.handle?.key
                : undefined) ?? '');
      const curKit = parentEditor.kit;
      if (cachedPluginKit !== curKit) {
        viewPluginCache.clear();
        viewPluginInstanceCache.clear();
        cachedPluginKit = curKit;
      }
      if (!curKit.pluginsByKey.has(pluginKey)) {
        return buildEmptyPluginInstance<THandle>(
          pluginKey,
          wrapViewStateStore(createStateStore<Record<string, unknown>>({}))
        );
      }
      const rawHandle = (handle &&
      typeof handle === 'object' &&
      'handle' in handle &&
      handle.handle
        ? handle.handle
        : handle) as unknown as AnyPluginHandle;
      const entry = curKit.pluginsByKey.get(pluginKey);
      const activeHandle = entry ? entry.handle : rawHandle;
      const isHandleInstalled = parentEditor.plugin(handle).installed;
      const resolved = getOrResolveViewPlugin(pluginKey, activeHandle);
      const canCache =
        isHandleInstalled && !resolvingViewPlugins.has(activeHandle);
      if (canCache) {
        const cachedInstance = viewPluginInstanceCache.get(pluginKey);
        if (cachedInstance) {
          return cachedInstance as PluginInstanceAccess<THandle>;
        }
      }
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(pluginKey, rawHandle);
      const guardedCommands =
        access.do && typeof access.do === 'object'
          ? wrapRefusingObject(access.do as object)
          : access.do;
      const rawUpdateMethods: Record<string, unknown> =
        resolved?.readMeta.updateMethods &&
        Object.keys(resolved.readMeta.updateMethods).length > 0
          ? {
              ...(access.do as Record<string, unknown>),
              ...resolved.readMeta.updateMethods,
            }
          : (access.do as Record<string, unknown>);
      const guardedUpdateMethods = wrapThrowingUpdateObject(rawUpdateMethods);
      const viewStoreObj =
        resolved?.viewStore ??
        wrapViewStateStore(createStateStore<Record<string, unknown>>({}));
      const instance: PluginInstanceAccess<THandle> = {
        ...access,
        api: (access.api && typeof access.api === 'object'
          ? wrapGuardedObject(access.api as object)
          : access.api) as ExtractPluginApi<THandle>,
        commands: guardedCommands as ExtractPluginCommands<THandle>,
        dataTransferFormats: resolved?.readMeta.formats ?? [],
        contributions:
          resolved?.readMeta.contributions ??
          (Array.isArray(activeHandle.spec.contributions)
            ? activeHandle.spec.contributions
            : []),
        do: guardedCommands as ExtractPluginCommands<THandle>,
        installed: isHandleInstalled,
        inject: parentEditor.plugin(handle).inject,
        targetPlugins: parentEditor.plugin(handle).targetPlugins,
        name: pluginKey,
        component: parentEditor.plugin(handle).component,
        get initialState() {
          return parentEditor.plugin(handle).initialState;
        },
        key: pluginKey,
        on:
          resolved?.readMeta.on ??
          (activeHandle.spec.on && typeof activeHandle.spec.on === 'object'
            ? activeHandle.spec.on
            : {}),
        options: access.options as ExtractPluginOptions<THandle>,
        read: wrapGuardedObject(
          resolved?.readMeta.readProxy ?? {
            list: () => [],
            reviewOf: () => ({ marks: [] }),
            ...(access.api as Record<string, unknown>),
          }
        ) as unknown as PluginInstanceAccess<THandle>['read'],
        rules: parentEditor.plugin(handle).rules,
        get schema() {
          return parentEditor.plugin(handle).schema;
        },
        shortcuts:
          resolved?.readMeta.shortcuts ?? activeHandle.spec.shortcuts ?? {},
        slots: resolved?.readMeta.slots ?? activeHandle.spec.slots ?? {},
        state: access.state as StateStore<ExtractPluginState<THandle>>,
        store: access.state as PluginInstanceAccess<THandle>['store'],
        update: Object.assign(
          (uOpts?: Record<string, unknown>) =>
            uOpts && typeof uOpts === 'object' && parentPluginRuntime
              ? wrapThrowingUpdateObject(
                  parentPluginRuntime.bindUpdateSurface(
                    rawUpdateMethods,
                    uOpts,
                    view
                  )
                )
              : guardedUpdateMethods,
          guardedUpdateMethods
        ) as PluginInstanceAccess<THandle>['update'],
        viewStore: makePluginViewStoreAdapter(
          viewStoreObj
        ) as unknown as PluginInstanceAccess<THandle>['viewStore'],
      };
      if (canCache) {
        viewPluginInstanceCache.set(pluginKey, instance);
      }
      return instance;
    },
    get read() {
      return currentSurface(scopedRead);
    },
    root: (name) =>
      createRootScope(
        {
          api: currentSurface(scopedApi),
          read: scopedRead,
          scopedRoot,
          tx: scopedTx,
        },
        name
      ),
    subscribe: (listener) =>
      subscribeViewCommit(rootEditor.subscribe, listener),
    subscribeCommit: (listener) =>
      subscribeViewCommit(rootEditor.subscribeCommit, listener),
    swapSession: (next) =>
      isWriteBlocked() || hasActiveProjection()
        ? viewSessionFacade
        : parentEditor.swapSession(next),
    tx: scopedTx,
    get update() {
      return currentSurface(publicUpdate);
    },
    set update(value: Editor['update']) {
      publicUpdate = value;
    },
    use: ((handle: PluginHandle<any, any, any, any, any, any>) =>
      handle.of(view)) as Editor['use'],
    userId: scopedUserId,
  };

  Object.defineProperty(view, 'userId', {
    configurable: false,
    writable: false,
  });

  VIEW_REVIVERS.set(view, () => {
    if (parentEditor !== view) reviveEditorView(parentEditor);
    if (!destroyed) return false;
    if (isParentDestroyed()) return false;
    destroyed = false;
    retired = false;
    cachedReadView = null;
    cachedDocValue = null;
    return true;
  });

  EDITOR_INTERNALS.set(view, {
    admissionChecks: viewAdmissionChecks,
    getActiveProjectionMode,
    getRawSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: retired || anyReadOnlyLens ? true : localReadOnly,
      root: getRootName(),
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isDryRun: () => rootControls?.isDryRun() ?? false,
    isReadOnly: isViewReadOnly,
    isReadOnlyGuarded: () => Boolean(rootControls?.isReadOnlyGuarded()),
    isView: true,
    retireView,
    notifyViewState: () => {
      for (const l of [...viewStateListeners]) l();
    },
    parentEditor: rootEditor,
    projectRawReadView: (extraSkip) => {
      if (!extraSkip || extraSkip.size === 0) return getProjectedRead();
      const rawSession = rootControls?.getRawSession();
      if (!rawSession || destroyed || isParentDestroyed()) {
        return DESTROYED_READ_VIEW;
      }
      return projectDocFromRaw(
        rawSession.valueRef,
        rawSession.selection,
        rawSession.storedMarks,
        rawSession,
        extraSkip
      );
    },
    registerAdmissionCheck: (check) => {
      if (isWriteBlocked() || hasActiveProjection()) return () => {};
      viewAdmissionChecks.add(check);
      const dispose = () => {
        viewCleanups.delete(dispose);
        viewAdmissionChecks.delete(check);
      };
      viewCleanups.add(dispose);
      return dispose;
    },
    runReadTransaction: <T>(source: Editor, fn: (tx: Transaction) => T): T => {
      if (!rootControls) throw new Error('Cannot read a detached editor view');
      return rootControls.runReadTransaction(source, (tx) =>
        fn(scopedRoot ? wrapRootScopedTransaction(tx, scopedRoot) : tx)
      );
    },
    runReadOnlyGuarded: <T>(fn: () => T): T =>
      withEditorReadOnlyGuard(rootEditor, fn),
    runWithAdmissionCheck: <T>(check: EditorAdmissionCheck, fn: () => T): T =>
      rootControls ? rootControls.runWithAdmissionCheck(check, fn) : fn(),
    runWithTxProjector: <T>(projector: TxProjectorContext, fn: () => T): T =>
      rootControls ? rootControls.runWithTxProjector(projector, fn) : fn(),
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && localFocused !== patch.focused) {
        localFocused = patch.focused;
        changed = true;
      }
      if ('readOnly' in patch) {
        const nextRo = anyReadOnlyLens ? true : patch.readOnly;
        if (localReadOnly !== nextRo) {
          localReadOnly = nextRo;
          changed = true;
        }
      }
      if ('viewing' in patch && localViewing !== patch.viewing) {
        localViewing = patch.viewing;
        changed = true;
      }
      if (changed) {
        notifyViewAuthoredChanged();
      }
    },
    subscribeChange: (event, listener) =>
      subscribeViewCommit(
        (notify) => rootControls?.subscribeChange(event, notify) ?? (() => {}),
        listener
      ),
    subscribeViewState: (listener) => {
      if (retired) return () => {};
      viewStateListeners.add(listener);
      const unsubParent = parentControls?.subscribeViewState(listener);
      if (unsubParent) viewCleanups.add(unsubParent);
      return () => {
        viewStateListeners.delete(listener);
        if (unsubParent && viewCleanups.delete(unsubParent)) unsubParent();
      };
    },
  });

  VIEW_AUTHORED_CONTROLLERS.set(view, {
    getView: getActiveAuthoredView,
    isProposeOnly: () => isProposeOnlyView,
    setView: (next) => {
      if (next === undefined) {
        if (isProposeOnlyView) {
          throw new Error(
            'Cannot change authored mode on a propose-only view.'
          );
        }
        if (localAuthoredView === undefined) return;
        localAuthoredView = undefined;
        notifyViewAuthoredChanged();
        return;
      }
      if (isProposeOnlyView && next.intent !== 'propose') {
        throw new Error('Cannot change authored mode on a propose-only view.');
      }
      const normalized: ViewAuthoredState =
        'preview' in next && next.preview !== undefined
          ? { preview: next.preview }
          : { intent: next.intent ?? 'edit' };
      if (sameViewAuthored(localAuthoredView, normalized)) return;
      localAuthoredView = normalized;
      if (localReadOnly !== true && parsedAuthored.initial !== undefined) {
        let slotMap = LAST_EXPLICIT_VIEW_AUTHORED.get(rootEditor);
        if (!slotMap) {
          slotMap = new Map();
          LAST_EXPLICIT_VIEW_AUTHORED.set(rootEditor, slotMap);
        }
        if (sameViewAuthored(normalized, parsedAuthored.initial)) {
          slotMap.delete(authoredSlotKey);
        } else {
          slotMap.set(authoredSlotKey, normalized);
        }
      }
      notifyViewAuthoredChanged();
    },
  });

  return view;
}

const VIEW_COMPOSING_MAP = new WeakMap<Editor, boolean>();
const VIEW_COMPOSING_CHILDREN = new WeakMap<Editor, Set<Editor>>();
const VIEW_COMPOSITION_END_LISTENERS = new WeakMap<Editor, Set<() => void>>();

function getComposingParentEditor(editor: Editor): Editor | undefined {
  const unwrapped = unwrapViewProxyTarget(editor);
  const parent =
    EDITOR_INTERNALS.get(editor)?.parentEditor ??
    EDITOR_INTERNALS.get(unwrapped)?.parentEditor;
  if (!parent || parent === editor || parent === unwrapped) return undefined;
  return parent;
}

function fireCompositionEndListeners(editor: Editor): void {
  const set = VIEW_COMPOSITION_END_LISTENERS.get(editor);
  if (set && set.size > 0) {
    for (const listener of [...set]) {
      listener();
    }
  }
}

export function isEditorViewComposing(editor: Editor): boolean {
  if (VIEW_COMPOSING_MAP.get(editor) === true) return true;
  const unwrapped = unwrapViewProxyTarget(editor);
  if (unwrapped !== editor && VIEW_COMPOSING_MAP.get(unwrapped) === true) {
    return true;
  }
  const children =
    VIEW_COMPOSING_CHILDREN.get(editor) ??
    VIEW_COMPOSING_CHILDREN.get(unwrapped);
  return Boolean(children && children.size > 0);
}

export function onEditorViewCompositionEnd(
  editor: Editor,
  listener: () => void
): () => void {
  let set = VIEW_COMPOSITION_END_LISTENERS.get(editor);
  if (!set) {
    set = new Set();
    VIEW_COMPOSITION_END_LISTENERS.set(editor, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

/** Updates an editor view's IME composition state and notifies end listeners. */
export function setEditorViewComposing(
  editor: Editor,
  composing: boolean
): void {
  const target = unwrapViewProxyTarget(editor);
  const wasComposing = isEditorViewComposing(target);
  VIEW_COMPOSING_MAP.set(editor, composing);
  if (target !== editor) {
    VIEW_COMPOSING_MAP.set(target, composing);
  }
  const nowComposing = isEditorViewComposing(target);
  if (wasComposing && !nowComposing) {
    fireCompositionEndListeners(editor);
    if (target !== editor) {
      fireCompositionEndListeners(target);
    }
  }

  let cur: Editor | undefined = target;
  const seen = new Set<Editor>([editor, target]);
  while (cur) {
    const parent = getComposingParentEditor(cur);
    if (!parent || seen.has(parent)) break;
    seen.add(parent);
    const parentWasComposing = isEditorViewComposing(parent);
    let children = VIEW_COMPOSING_CHILDREN.get(parent);
    if (composing) {
      if (!children) {
        children = new Set();
        VIEW_COMPOSING_CHILDREN.set(parent, children);
      }
      children.add(target);
    } else if (children) {
      children.delete(target);
      if (children.size === 0) {
        VIEW_COMPOSING_CHILDREN.delete(parent);
      }
    }
    const parentNowComposing = isEditorViewComposing(parent);
    if (parentWasComposing && !parentNowComposing) {
      fireCompositionEndListeners(parent);
    }
    cur = parent;
  }
}
