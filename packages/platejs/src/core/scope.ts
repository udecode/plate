import {
  getNodeAt,
  getOwn,
  getProjectedCoalescedLeaves,
  isSafeObjectKey,
  pathCompare,
} from './clone';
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
  getDocRootNodes,
  isMeaningfulDocStep,
  nextSiblingPath,
  preserveDocProjectedNodeKeys,
  refreshPluginProperties,
  runReadProjectionCaps,
  unwrapParentEditor,
  unwrapProjectionOrigin,
  viewToDocumentValue,
} from './commit-pipeline';
import {
  runNormalizedCommandMiddleware,
  withEditorReadOnlyGuard,
} from './editor';
import {
  createEditorUpdate,
  createMountedApi,
  createRootScope,
} from './editor-api';
import {
  buildEmptyPluginInstance,
  EDITOR_PLUGIN_RUNTIMES,
  type PluginReadMeta,
} from './editor-plugins';
import { createMountedRead } from './editor-read';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
  PluginInstanceAccess,
} from './editor-types';
import {
  collectBlocks,
  extractFilterNodeTypes,
  findAncestor,
  findEdgeTextPointIn,
  walkNodeEntries,
} from './node-query';
import { getOrInit, isFunction, isObj, isString } from './plugin-utils';
import {
  type AnyPluginHandle,
  type CompiledKit,
  createStateStore,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  AuthoredPolicyPort,
  DOMHostPort,
  type DOMHostPortApi,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import type { CompiledSchema } from './schema';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import type {
  AnchorHandle,
  DocumentSession,
  InternalSession,
  RangeAnchorHandle,
} from './session';
import { isPlainRecord, normalizeRoot } from './step-validate';
import type { Range } from './tree-api';
import type { Transaction } from './tx';
import { isPointLike, isRangeLike } from './tx-delete';
import type { RecordCollectionRef } from './tx-types';
import {
  optRoot,
  readRecordSafe,
  readRootSafe,
  resolveCollectionKey,
} from './tx-utils';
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
} from './types';
import { isElementNode, isTextNode } from './types';
import {
  VIEW_AUTHORED_CONTROLLERS,
  type ViewAuthoredState,
} from './view-authored-state';
import {
  aliasViewCaret,
  unregisterMountedView,
  withViewCaretActor,
} from './view-carets';
import { setEditorViewComposing } from './view-composition';
import {
  EDITOR_VIEW_PROXY_TARGET,
  reviveEditorView,
  unwrapViewProxyTarget,
  VIEW_LOCAL_PORTS,
  VIEW_REVIVERS,
} from './view-local-ports';

export {
  getEditorViewAuthored,
  isEditorViewProposeOnly,
  type ViewAuthoredState,
} from './view-authored-state';
export {
  isEditorViewComposing,
  onEditorViewCompositionEnd,
  setEditorViewComposing,
} from './view-composition';
export { reviveEditorView };

type OptRec = Record<string, unknown>;
type NodeTarget = Path | Descendant | NodeKey | string;
type ScopeProxyMode = 'guard' | 'refuse' | 'throw';
type KeySession = Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;
type HistoryPort = HistoryReplayPortApi & HistoryReplayExtensions;
type ProjectedTxCfg = {
  readonly getRawSel: () => Selection | null;
  readonly getRawStoredMarks: () => Readonly<OptRec> | null;
  readonly getRawValue: () => DocumentValue;
  readonly projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<OptRec> | null
  ) => ReadView;
  readonly session: KeySession;
  readonly txEditor?: Editor;
};

const { freeze } = Object;
const LIST_AWARE_HTML_KEY = Symbol.for('platejs.vnext.listAwareHtml');
const NOOP = () => {};
const FALLBACK_SCHEMA = { isInline: () => false } as unknown as CompiledSchema;
const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle = Object.freeze({
  destroy: NOOP,
  id: 0,
  read: () => null,
});
const EMPTY_ROOTS_SET: ReadonlySet<string> = Object.freeze(new Set<string>());
const EMPTY_STRS: readonly string[] = Object.freeze([]);
const EMPTY_KEYS: readonly NodeKey[] = Object.freeze([]);
const EMPTY_COMMIT_BASE = Object.freeze({
  changed: Object.freeze({
    anchors: () => [],
    document: false,
    has: (k: string) => k === 'state' || k === 'snapshot',
    hasAny: (...ks: string[]) =>
      ks.includes('state') || ks.includes('snapshot'),
    nodeKeys: () => EMPTY_KEYS,
    selection: false,
  }),
  changes: Object.freeze({
    createRoots: EMPTY_ROOTS_SET,
    deleteRoots: EMPTY_ROOTS_SET,
    empty: true,
    iterChangedRanges: NOOP,
    steps: EMPTY_STEPS,
    toJSON: () =>
      Object.freeze({ empty: true, steps: EMPTY_STEPS, version: 4 }),
  }),
  dirtyStateKeys: EMPTY_STRS,
  docChanged: false,
  effects: Object.freeze([]),
  meta: Object.freeze({ origin: 'read:invalidate', save: false }),
  selectionChanged: false,
  steps: EMPTY_STEPS,
  tags: EMPTY_STRS,
});

const AUTHORED_PASS = new Set<PropertyKey>([
  'project',
  'reviewOf',
  'subscribeRefusals',
  'withViewAuthored',
]);
const THROW_UPDATE_NS = new Set<PropertyKey>([
  'blocks',
  'inline',
  'marks',
  'nodes',
  'slice',
  'text',
  'value',
]);
const PATH_ROOT_ARG: Readonly<Record<string, number>> = {
  deleteText: 3,
  insertText: 3,
  joinNodes: 1,
  setLeafMarks: 2,
  setNodeProps: 2,
  splitLeaf: 2,
  splitNode: 3,
};
const ROOT_PATH_ARG: Readonly<Record<string, number>> = {
  ...PATH_ROOT_ARG,
  children: 0,
  insertNode: 2,
  insertNodes: 3,
  removeNodes: 3,
};
const NODE_WRITE_OPTS: Readonly<Record<string, number>> = {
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
const ROOT_NODE_OPTS: Readonly<Record<string, number>> = {
  ...NODE_WRITE_OPTS,
  above: 0,
  block: 0,
  blocks: 0,
  entries: 0,
  find: 0,
  some: 0,
  toArray: 0,
};
const BLOCK_OPTS: Readonly<Record<string, number>> = {
  duplicate: 0,
  insert: 1,
  move: 0,
  remove: 0,
  replace: 1,
  reset: 0,
  set: 1,
  toggle: 0,
};
const BREAK_OPTS: Readonly<Record<string, number>> = { exit: 0, insert: 0 };
const SLICE_OPTS: Readonly<Record<string, number>> = { delete: 0, replace: 1 };
const POINTS_ROOT_ARGS: Readonly<Record<string, number>> = {
  after: 1,
  before: 1,
  end: 1,
  start: 1,
};

const VIEW_LENS_ERROR_FACTORIES = new WeakMap<
  object,
  (message: string, code?: string) => Error
>();
const LAST_EXPLICIT_VIEW_AUTHORED = new WeakMap<
  Editor,
  Map<string, ViewAuthoredState>
>();

const isRec = (v: unknown): v is OptRec => isObj(v) && !Array.isArray(v);
const docChildren = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  root?: string
): readonly Descendant[] => getDocRootNodes(doc, normalizeRoot(root));
const rootBlocksOf = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  selRoot: string
): readonly Descendant[] | null =>
  selRoot === 'main'
    ? doc.children
    : isSafeObjectKey(selRoot)
      ? (readRootSafe(doc.roots, selRoot) ?? null)
      : null;
const getRootOpt = (v: unknown): string | undefined =>
  explicitRootOf(v) ?? trySelectionRoot(v as Selection | Range | undefined);
const clampOffset = (off: number, len: number) =>
  Math.max(0, Math.min(off, len));
const toReadView = (
  doc: DocumentValue,
  selection: Selection | null,
  storedMarks: Readonly<OptRec> | null
): ReadView => ({
  children: doc.children,
  meta: doc.meta ?? EMPTY_META,
  records: doc.records ?? EMPTY_RECORDS,
  roots: doc.roots ?? EMPTY_ROOTS,
  selection,
  storedMarks,
});
const walkList = (
  list: readonly Descendant[],
  match?: (n: Descendant, p: Path) => boolean
) =>
  walkNodeEntries(
    (p) => getNodeAt(list, p),
    list.length,
    (i) => list[i],
    { match }
  );

const extractPluginKey = (handle: unknown): string =>
  isString(handle)
    ? handle
    : isRec(handle)
      ? isString(handle.key)
        ? handle.key
        : isRec(handle.handle) && isString(handle.handle.key)
          ? handle.handle.key
          : ''
      : '';

const matchesOriginOrKey = (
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

function findMatchingBlockIndex(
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

const wrapDomainArg = <T extends object>(
  getLive: () => T,
  table: Readonly<Record<string, number>>,
  mapArg: (cur: unknown, prop: string, args: unknown[]) => unknown,
  overrides?: Record<PropertyKey, unknown>,
  skipMissing = false
): T =>
  new Proxy(getLive(), {
    get: (_t, p) => {
      if (overrides && Object.hasOwn(overrides, p)) return overrides[p];
      const live = getLive();
      const val = Reflect.get(live, p, live);
      if (!isString(p) || !isFunction(val) || !Object.hasOwn(table, p)) {
        return val;
      }
      const idx = table[p];
      return (...rawArgs: unknown[]) => {
        const args = rawArgs.slice();
        if (!skipMissing || isRec(args[idx]) || p === 'insert') {
          args[idx] = mapArg(args[idx], p, args);
        }
        return (val as (...a: unknown[]) => unknown).apply(live, args);
      };
    },
  });

const guardPortProxy = <T extends object>(
  raw: T,
  overrides: Record<PropertyKey, unknown>,
  fallback?: (
    prop: PropertyKey,
    fn: (...a: unknown[]) => unknown,
    obj: T
  ) => unknown
): T =>
  new Proxy(raw, {
    get(obj, prop) {
      if (Object.hasOwn(overrides, prop)) return overrides[prop];
      const val = Reflect.get(obj, prop, obj);
      return isFunction(val) && fallback
        ? fallback(prop, val as (...a: unknown[]) => unknown, obj)
        : val;
    },
  });

function wrapScopedTransaction(
  rawTx: Transaction,
  scopedRoot: string | undefined,
  proj?: ProjectedTxCfg
): Transaction {
  const rawViewRoot = proj?.txEditor
    ? EDITOR_INTERNALS.get(proj.txEditor)?.getViewFlags().root
    : undefined;
  const defaultRoot = proj
    ? isString(rawViewRoot) && rawViewRoot && rawViewRoot !== 'main'
      ? rawViewRoot
      : undefined
    : scopedRoot;
  const resolveRoot = (root?: string): string | undefined =>
    root === 'main' ? undefined : (root ?? defaultRoot);
  const rArg = (root?: string) => (proj ? root : resolveRoot(root));

  let cachedRaw: DocumentValue | null = null;
  let cachedSel: Selection | null | undefined;
  let cachedMarks: Readonly<OptRec> | null | undefined;
  let cachedView: ReadView | null = null;
  let cachedDoc: DocumentValue | null = null;

  const getProjView = (): ReadView => {
    if (!proj) return DESTROYED_READ_VIEW;
    const raw = proj.getRawValue();
    const sel = proj.getRawSel();
    const marks = proj.getRawStoredMarks();
    if (
      raw === cachedRaw &&
      sel === cachedSel &&
      marks === cachedMarks &&
      cachedView
    ) {
      return cachedView;
    }
    cachedRaw = raw;
    cachedSel = sel;
    cachedMarks = marks;
    cachedView = proj.projectView(raw, sel, marks);
    cachedDoc = null;
    return cachedView;
  };
  const getProjDoc = (): DocumentValue => {
    const view = getProjView();
    return (cachedDoc ??= viewToDocumentValue(view));
  };
  const getProjChildren = (r?: string) => docChildren(getProjDoc(), r);
  const getRawChildren = (r?: string) =>
    proj ? docChildren(proj.getRawValue(), r) : EMPTY_CHILDREN;

  const scopes = proj?.txEditor
    ? EDITOR_INTERNALS.get(proj.txEditor)?.getViewScopeChain?.()
    : undefined;
  const blockParent = scopes?.find((s) => s.lens?.blockParent)?.lens
    ?.blockParent;
  const createLensError = proj?.txEditor
    ? VIEW_LENS_ERROR_FACTORIES.get(proj.txEditor)
    : undefined;
  const lensErr = (msg: string, code?: string) =>
    createLensError?.(msg, code) ?? new Error(msg);
  const parentPath = (root?: string): Path => {
    if (!blockParent || root) return [];
    const index = blockParent(getRawChildren());
    if (index < 0) throw lensErr('Missing or ambiguous lens parent.');
    return [index];
  };
  const hasInsertProjection = Boolean(
    blockParent || scopes?.some((s) => s.lens?.prepareInsert)
  );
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
    const idx = parentPath(root)[0];
    const parent = idx === undefined ? undefined : raw[idx];
    return findMatchingBlockIndex(
      getProjChildren(root)[projIdx],
      parent && isElementNode(parent) ? parent.children : raw,
      proj?.session
    );
  };

  const mapPathToRaw = (path: Path, root?: string): Path => {
    if (!proj || !path.length) return path;
    const rawIdx = mapProjBlockIdxToRaw(path[0], root);
    if (blockParent && rawIdx < 0) throw lensErr('Unknown projected block.');
    return [
      ...parentPath(root),
      rawIdx === -1 ? path[0] : rawIdx,
      ...path.slice(1),
    ];
  };

  const mapInsertIdx = (index: number, root?: string): number => {
    if (index > 0) {
      const prev = mapProjBlockIdxToRaw(index - 1, root);
      if (prev !== -1) return prev + 1;
    }
    const ri = mapProjBlockIdxToRaw(index, root);
    return ri !== -1 ? ri : index;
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
      !isTextNode(projLeaf) ||
      !isTextNode(rawLeaf) ||
      projLeaf.text === rawLeaf.text ||
      getProjectedCoalescedLeaves(projLeaf) !== undefined
    ) {
      return offset;
    }
    const cText = rawLeaf.text;
    const pText = projLeaf.text;
    const minLen = Math.min(cText.length, pText.length);
    let pref = 0;
    while (pref < minLen && cText.charCodeAt(pref) === pText.charCodeAt(pref)) {
      pref += 1;
    }
    let suff = 0;
    while (
      suff < minLen - pref &&
      cText.charCodeAt(cText.length - 1 - suff) ===
        pText.charCodeAt(pText.length - 1 - suff)
    ) {
      suff += 1;
    }
    const cEnd = cText.length - suff;
    const pEnd = pText.length - suff;
    if (
      deleteLen > 0
        ? offset < pEnd && offset + deleteLen > pref
        : offset > pref && offset < pEnd
    ) {
      throw lensErr(
        'Cannot edit inside a masked text span through this lens.',
        'LENS_MASKED_TEXT_WRITE'
      );
    }
    return offset <= pref ? offset : Math.max(0, offset + (cEnd - pEnd));
  };

  const findRawLeafPath = (
    target: TextNode,
    projBlockIdx: number,
    root?: string
  ): Path | null => {
    const session = proj?.session;
    const targetOrigin = unwrapProjectionOrigin(target);
    const targetKey = session?.hasNodeKey(target)
      ? session.getNodeKey(target)
      : session?.hasNodeKey(targetOrigin)
        ? session.getNodeKey(targetOrigin)
        : undefined;
    const walk = (list: readonly Descendant[], prefix: Path): Path | null => {
      for (const [n, p] of walkList(list)) {
        if (
          isTextNode(n) &&
          matchesOriginOrKey(n, target, targetOrigin, targetKey, session)
        ) {
          return [...prefix, ...p];
        }
      }
      return null;
    };
    const rawChildren = getRawChildren(root);
    const rawIdx = blockParent
      ? parentPath(root)[0]
      : mapProjBlockIdxToRaw(projBlockIdx, root);
    if (rawIdx >= 0 && rawIdx < rawChildren.length) {
      const block = rawChildren[rawIdx];
      if (isElementNode(block)) {
        const hit = walk(block.children, [rawIdx]);
        if (hit) return hit;
      } else if (
        isTextNode(block) &&
        matchesOriginOrKey(block, target, targetOrigin, targetKey, session)
      ) {
        return [rawIdx];
      }
    }
    return walk(rawChildren, []);
  };

  const mapLeafOrNodePathToRaw = (path: Path, root?: string): Path => {
    const projNode = getNodeAt(getProjChildren(root), path);
    if (isTextNode(projNode)) {
      const leafPath = findRawLeafPath(projNode, path[0] ?? 0, root);
      if (leafPath) return leafPath;
    }
    return mapPathToRaw(path, root);
  };

  const mapPt = (pt: Point, root?: string): Point => {
    const projLeaf = getNodeAt(getProjChildren(root), pt.path);
    const sources = isTextNode(projLeaf)
      ? getProjectedCoalescedLeaves(projLeaf)
      : undefined;
    const lastSrc = sources?.at(-1);
    if (sources && lastSrc) {
      let rem = Math.max(0, pt.offset);
      let targetSrc = lastSrc;
      let targetOff = lastSrc.text.length;
      for (const src of sources) {
        if (rem <= src.text.length) {
          targetSrc = src;
          targetOff = rem;
          break;
        }
        rem -= src.text.length;
      }
      const rawLeafPath = findRawLeafPath(targetSrc, pt.path[0] ?? 0, root);
      if (rawLeafPath) return { ...pt, offset: targetOff, path: rawLeafPath };
    }
    const rawPath = mapLeafOrNodePathToRaw(pt.path, root);
    return {
      ...pt,
      offset: liftOffsetToRaw(pt.path, rawPath, pt.offset, root),
      path: rawPath,
    };
  };

  const mapRangePts = (rng: Range, r?: string) => ({
    ...rng,
    anchor: mapPt(rng.anchor, r),
    focus: mapPt(rng.focus, r),
  });

  const mapSelectionToRaw = (sel: Selection | null): Selection | null => {
    if (!sel || sel.kind === 'record') return sel;
    const rec = sel as unknown as OptRec;
    const r = normalizeRoot(getRootOpt(rec));
    if (sel.kind === 'text' || isRangeLike(rec)) {
      const { anchor, focus } = sel as unknown as Range;
      if (
        !pathCompare(anchor.path, focus.path) &&
        anchor.offset !== focus.offset
      ) {
        liftOffsetToRaw(
          anchor.path,
          mapLeafOrNodePathToRaw(anchor.path, r),
          Math.min(anchor.offset, focus.offset),
          r,
          Math.abs(focus.offset - anchor.offset)
        );
      }
      return {
        ...rec,
        ...mapRangePts(sel as unknown as Range, r),
      };
    }
    if (isPointLike(rec)) return mapPt(rec, r) as unknown as Selection;
    if (sel.kind === 'multi-range') {
      return { ...sel, ranges: sel.ranges.map((rng) => mapRangePts(rng, r)) };
    }
    if (sel.kind === 'node') {
      return { ...sel, paths: sel.paths.map((p) => mapPathToRaw(p, r)) };
    }
    return sel.kind === 'grid'
      ? { ...sel, tablePath: mapPathToRaw(sel.tablePath, r) }
      : sel;
  };

  const entries = (opts?: {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }): IterableIterator<readonly [Descendant, Path]> => {
    const it = walkList(getProjChildren(opts?.root), opts?.match);
    return opts?.reverse ? [...it].reverse()[Symbol.iterator]() : it;
  };

  const findEntry = (
    target: NodeTarget,
    root: string | undefined,
    matchOrigin: boolean
  ): readonly [Descendant, Path, string | undefined] | undefined => {
    const session = proj?.session;
    const isKey = isString(target) || typeof target === 'number';
    const keyStr = isKey ? String(target) : '';
    const origin =
      !isKey && matchOrigin ? unwrapProjectionOrigin(target) : null;
    const nr = normalizeRoot(root);
    const hasKey = (n: object) =>
      Boolean(session?.hasNodeKey(n)) &&
      String(session?.getNodeKey(n)) === keyStr;
    for (const r of nr === undefined
      ? [undefined, ...Object.keys(getProjDoc().roots ?? EMPTY_ROOTS)]
      : [nr]) {
      for (const [n, p] of walkList(getProjChildren(r))) {
        const orig = matchOrigin ? unwrapProjectionOrigin(n) : n;
        if (
          isKey
            ? hasKey(n) ||
              (matchOrigin
                ? orig !== n && hasKey(orig)
                : isElementNode(n) && n.id === keyStr)
            : n === target || (matchOrigin && orig === origin)
        ) {
          return [n, p, r] as const;
        }
      }
    }
    return undefined;
  };

  const findTarget = (target: NodeTarget | undefined, root?: string) => {
    const nr = normalizeRoot(root);
    if (target === undefined || Array.isArray(target)) {
      return { path: (target ?? []) as Path, ...optRoot(nr) };
    }
    const hit = findEntry(target, nr, true);
    return hit ? { path: hit[1], ...optRoot(hit[2]) } : null;
  };

  const findEdge = (
    target: NodeTarget | undefined,
    root: string | undefined,
    last: boolean
  ) => {
    const res = findTarget(target, root);
    return res
      ? findEdgeTextPointIn(
          (p, r) => getNodeAt(getProjChildren(r), p),
          getProjChildren,
          res.path,
          last,
          res.root
        )
      : null;
  };

  const findRawPathForNode = (
    node: unknown,
    root?: string
  ): Path | undefined => {
    for (const [n, p] of walkList(getProjChildren(root))) {
      if (n === node) return mapPathToRaw(p, root);
    }
    return undefined;
  };

  const mapAtToRaw = (at: unknown, root?: string): unknown => {
    if (Array.isArray(at)) return mapPathToRaw(at as Path, root);
    if (!isRec(at)) return at;
    const r = isString(at.root) && at.root !== 'main' ? at.root : root;
    if (isRangeLike(at)) return mapRangePts(at, r);
    if (isPointLike(at)) return mapPt(at, r);
    return findRawPathForNode(at, root) ?? at;
  };

  const mapOpts = (opts?: OptRec, insertRoot?: boolean): OptRec | undefined => {
    if (!proj) {
      if (!opts) return { root: defaultRoot };
      if (opts.root === undefined) {
        return getRootOpt(opts.at) !== undefined
          ? opts
          : { ...opts, root: defaultRoot };
      }
      return opts.root === 'main' ? { ...opts, root: undefined } : opts;
    }
    if (!opts) return defaultRoot ? { root: defaultRoot } : opts;
    const r = resolveRoot(isString(opts.root) ? opts.root : undefined);
    let next =
      opts.root === undefined && r !== undefined ? { ...opts, root: r } : opts;
    if (opts.at !== undefined) {
      const fromR = resolveRoot(isString(opts.fromRoot) ? opts.fromRoot : r);
      next = {
        ...next,
        at:
          insertRoot && Array.isArray(opts.at) && opts.at.length === 1
            ? [...parentPath(fromR), mapInsertIdx(opts.at[0], fromR)]
            : mapAtToRaw(opts.at, fromR),
      };
    }
    for (const k of ['after', 'before'] as const) {
      if (Array.isArray(opts[k])) {
        next = { ...next, [k]: mapPathToRaw(opts[k] as Path, r) };
      }
    }
    if (Array.isArray(opts.to)) {
      next = {
        ...next,
        to: mapPathToRaw(
          opts.to as Path,
          resolveRoot(isString(opts.toRoot) ? opts.toRoot : r)
        ),
      };
    }
    return next;
  };
  const optMapper =
    (insertAware = false) =>
    (cur: unknown, prop: string) =>
      mapOpts(isRec(cur) ? cur : undefined, insertAware && prop === 'insert');

  const blocks = (opts?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
  }) => {
    const curSel = getProjView().selection;
    return collectBlocks({
      at: opts?.at !== undefined ? opts.at : curSel,
      getNode: (p, r) => getNodeAt(getProjChildren(r), p),
      getRootChildren: getProjChildren,
      match: opts?.match,
      mode: opts?.mode ?? 'all',
      root: resolveRoot(
        opts?.root ?? getRootOpt(opts?.at) ?? getRootOpt(curSel)
      ),
      schema: proj?.txEditor?.kit.schema ?? FALLBACK_SCHEMA,
    });
  };

  const readRecord = (col: RecordCollectionRef, id?: string) => {
    const key = resolveCollectionKey(col);
    if (!isSafeObjectKey(key)) return undefined;
    const { records } = getProjDoc();
    return id === undefined
      ? getOwn(records, key)
      : readRecordSafe(records, key, id);
  };

  const insertNodes = (
    path: Path,
    index: number,
    list: readonly Descendant[],
    root?: string
  ) => {
    const r = resolveRoot(root);
    if (!path.length) {
      rawTx.insertNodes(
        parentPath(r),
        mapInsertIdx(index, r),
        list.map(prepareBlock),
        r
      );
    } else rawTx.insertNodes(mapPathToRaw(path, r), index, list, r);
  };

  const setSelection = (sel: Selection | null): void => {
    rawTx.setSelection(
      proj
        ? mapSelectionToRaw(sel)
        : !sel ||
            !isRec(sel) ||
            sel.kind === 'record' ||
            getRootOpt(sel) !== undefined
          ? sel
          : ({
              ...(sel as unknown as OptRec),
              root: defaultRoot,
            } as unknown as Selection)
    );
  };

  const textEdit = (
    method: 'delete' | 'insert',
    first: unknown,
    a1: unknown,
    a2: unknown,
    root?: string
  ) => {
    const fn = rawTx.text[method] as (...a: unknown[]) => unknown;
    if (method === 'delete' ? Array.isArray(first) : !isString(first)) {
      return fn.call(
        rawTx.text,
        mapPathToRaw(first as Path, root),
        a1,
        a2,
        rArg(root)
      );
    }
    const optArg = method === 'delete' ? first : a1;
    if (!proj || (isRec(optArg) && optArg.at !== undefined)) {
      const mapped = mapOpts(isRec(optArg) ? optArg : undefined);
      return method === 'delete'
        ? fn.call(rawTx.text, mapped, a1, a2, root)
        : fn.call(rawTx.text, first, mapped, a2, root);
    }
    if (
      getProjView().selection ||
      (method === 'insert' && proj.getRawSel() === null)
    ) {
      return fn.call(rawTx.text, first, a1, a2, root);
    }
    return undefined;
  };
  const textDir =
    (m: 'deleteBackward' | 'deleteForward') => (opts?: OptRec) => {
      if (!proj) rawTx.text[m](mapOpts(opts));
      else if (getProjView().selection) rawTx.text[m](opts);
    };

  const selectionOverrides: Record<PropertyKey, unknown> = {
    select: setSelection,
    set: setSelection,
    setNodes: (targets: readonly unknown[], opts?: Readonly<OptRec>) => {
      if (!proj) {
        rawTx.selection.setNodes(targets, mapOpts(opts));
        return;
      }
      const root = isString(opts?.root) ? opts.root : undefined;
      rawTx.selection.setNodes(
        (targets ?? []).map((item) =>
          Array.isArray(item)
            ? mapPathToRaw(item as Path, root)
            : isObj(item)
              ? (findRawPathForNode(item, root) ??
                (proj.session.hasNodeKey(item)
                  ? String(proj.session.getNodeKey(item))
                  : item))
              : item
        ),
        opts
      );
    },
    ...(proj && {
      collapse: (opts?: OptRec) => {
        if (getProjView().selection) rawTx.selection.collapse(opts);
      },
      move: (opts?: OptRec) => {
        if (getProjView().selection) rawTx.selection.move(opts);
      },
      nodeMode: () => {
        const sel = getProjView().selection;
        return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
      },
    }),
  };

  const nodeOverrides: Record<string, unknown> = proj
    ? {
        above: (opts?: {
          readonly at?: any;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly type?: unknown;
        }) => {
          const at: Path = Array.isArray(opts?.at)
            ? opts.at
            : Array.isArray(opts?.at?.path)
              ? opts.at.path
              : [];
          return findAncestor(
            (p, r) => getNodeAt(getProjChildren(r), p),
            at,
            opts?.root,
            extractFilterNodeTypes(opts?.type),
            opts?.match,
            at.length
          );
        },
        block: (opts?: any) =>
          blocks({ mode: opts?.mode ?? 'lowest', ...opts })[0],
        blocks,
        byId: (id: string, root?: string) => {
          for (const [node, path] of blocks({ at: [], root })) {
            if (node.id === id) {
              return { key: proj.session.getNodeKey(node), node, path, root };
            }
          }
          return null;
        },
        entries,
        get: (at?: NodeTarget, opts?: string | OptRec) => {
          const r = isString(opts)
            ? opts
            : isString(opts?.root)
              ? opts.root
              : undefined;
          if (Array.isArray(at)) {
            const n = getNodeAt(getProjChildren(r), at);
            return n ? ([n, at] as const) : undefined;
          }
          const hit = at === undefined ? undefined : findEntry(at, r, false);
          return hit ? ([hit[0], hit[1]] as const) : undefined;
        },
        some: (opts?: any) => !entries(opts).next().done,
        toArray: (opts?: any) => Array.from(entries(opts)),
      }
    : {
        byId: (id: string, r?: string) => rawTx.nodes.byId(id, resolveRoot(r)),
        get: (at?: any, o?: string | OptRec) =>
          isString(o)
            ? rawTx.nodes.get(at, resolveRoot(o))
            : rawTx.nodes.get(at, mapOpts(o)),
        move: (o?: OptRec) => {
          if (!o) return rawTx.nodes.move(o);
          const base = resolveRoot(isString(o.root) ? o.root : undefined);
          return rawTx.nodes.move({
            ...o,
            fromRoot: isString(o.fromRoot) ? resolveRoot(o.fromRoot) : base,
            root: base,
            toRoot: isString(o.toRoot) ? resolveRoot(o.toRoot) : base,
          });
        },
      };

  const overrides: Record<PropertyKey, unknown> = {
    blocks:
      rawTx.blocks &&
      wrapDomainArg(() => rawTx.blocks, BLOCK_OPTS, optMapper(Boolean(proj))),
    break:
      rawTx.break && wrapDomainArg(() => rawTx.break, BREAK_OPTS, optMapper()),
    marks: overlayProxy(() => rawTx.marks, {
      set: (p: Path, m: Readonly<OptRec>, r?: string) =>
        rawTx.marks.set(mapPathToRaw(p, r), m, rArg(r)),
    }),
    moveNode: (from: Path, to: Path, fr?: string, tr?: string) =>
      proj
        ? rawTx.moveNode(
            mapPathToRaw(from, fr),
            to.length === 1
              ? [...parentPath(tr), mapInsertIdx(to[0], tr)]
              : mapPathToRaw(to, tr),
            fr,
            tr
          )
        : rawTx.moveNode(from, to, resolveRoot(fr), resolveRoot(tr)),
    nodes: wrapDomainArg(
      () => rawTx.nodes,
      proj ? NODE_WRITE_OPTS : ROOT_NODE_OPTS,
      (cur, prop, args) => {
        let next = isRec(cur) ? cur : undefined;
        if (!proj) return mapOpts(next);
        if (prop === 'insert' && hasInsertProjection) {
          if (next?.at === undefined && !getProjView().selection) {
            next = {
              ...next,
              at: [
                getProjChildren(resolveRoot(next?.root as string | undefined))
                  .length,
              ],
            };
          }
          if (!Array.isArray(next?.at) || next.at.length === 1) {
            args[0] = Array.isArray(args[0])
              ? args[0].map(prepareBlock)
              : prepareBlock(args[0] as Descendant);
          }
        }
        return next ? mapOpts(next, prop === 'insert') : next;
      },
      nodeOverrides,
      Boolean(proj)
    ),
    points: proj
      ? overlayProxy(() => rawTx.points, {
          after: (target: NodeTarget, root?: string): Point | null => {
            const res = findTarget(target, root);
            if (!res?.path.length) return null;
            const nextSib = nextSiblingPath(res.path);
            return isTextNode(getNodeAt(getProjChildren(res.root), nextSib))
              ? { offset: 0, path: nextSib, ...optRoot(res.root) }
              : null;
          },
          end: (t?: NodeTarget, r?: string) => findEdge(t, r, true),
          start: (t?: NodeTarget, r?: string) => findEdge(t, r, false),
        })
      : wrapDomainArg(
          () => rawTx.points,
          POINTS_ROOT_ARGS,
          (r) => resolveRoot(r as string | undefined)
        ),
    selection: new Proxy(rawTx.selection, {
      apply: () => {
        if (proj) return getProjView().selection;
        const sel = rawTx.selection();
        return (sel?.root ?? 'main') === defaultRoot ? sel : null;
      },
      get: (_t, p) =>
        Object.hasOwn(selectionOverrides, p)
          ? selectionOverrides[p]
          : Reflect.get(rawTx.selection, p, rawTx.selection),
    }),
    setSelection,
    slice: wrapDomainArg(() => rawTx.slice, SLICE_OPTS, optMapper()),
    text: overlayProxy(() => rawTx.text, {
      delete: (a?: unknown, b?: unknown, c?: unknown, r?: string) =>
        textEdit('delete', a, b, c, r),
      deleteBackward: textDir('deleteBackward'),
      deleteForward: textDir('deleteForward'),
      insert: (a?: unknown, b?: unknown, c?: unknown, r?: string) =>
        textEdit('insert', a, b, c, r),
      ...(proj
        ? {}
        : {
            string: (at?: unknown, r?: string) =>
              rawTx.text.string(at, resolveRoot(r)),
          }),
    }),
    ...(proj
      ? {
          children: (root?: string) => getProjChildren(resolveRoot(root)),
          getValue: getProjDoc,
          insertNode: (path: Path, node: Descendant, root?: string) => {
            if (path.length === 1) {
              insertNodes([], path[0], [node], root);
            } else {
              const r = resolveRoot(root);
              rawTx.insertNode(mapPathToRaw(path, r), node, r);
            }
          },
          insertNodes,
          plugin: <THandle extends { readonly key: string }>(
            handle: THandle
          ) => {
            if (!proj.txEditor) return rawTx.plugin(handle);
            const {
              api,
              commands,
              do: doCmd,
              update,
            } = proj.txEditor.plugin(handle);
            return { ...api, ...commands, api, commands, do: doCmd, update };
          },
          records: overlayProxy(() => rawTx.records, {
            entries: (col: RecordCollectionRef) => {
              const c = readRecord(col);
              return isRec(c) ? Object.entries(c) : [];
            },
            get: readRecord,
            has: (col: RecordCollectionRef, id: string) =>
              readRecord(col, id) !== undefined,
          }),
          removeNodes: (
            path: Path,
            index: number,
            count: number,
            root?: string
          ) => {
            if (!path.length && count > 0) {
              const rawIndices: number[] = [];
              for (let k = 0; k < count; k += 1) {
                const ri = mapProjBlockIdxToRaw(index + k, root);
                if (ri !== -1) rawIndices.push(ri);
              }
              if (rawIndices.length) {
                for (const ri of Array.from(new Set(rawIndices)).sort(
                  (a, b) => b - a
                )) {
                  rawTx.removeNodes(parentPath(root), ri, 1, root);
                }
                return;
              }
              if (getProjChildren(root).length) return;
            }
            rawTx.removeNodes(mapPathToRaw(path, root), index, count, root);
          },
          steps: EMPTY_STEPS,
          value: new Proxy(rawTx.value, {
            apply: () => getProjDoc(),
            get: (_t, p) =>
              p === 'get'
                ? getProjDoc
                : Reflect.get(rawTx.value, p, rawTx.value),
          }),
        }
      : {
          insertText: (
            a: Path | string,
            b?: number | OptRec,
            c?: string,
            r?: string
          ) =>
            isString(a)
              ? (rawTx.insertText as (...x: unknown[]) => unknown)(
                  a,
                  mapOpts(isRec(b) ? b : undefined)
                )
              : rawTx.insertText(a, b as number, c as string, resolveRoot(r)),
          ranges: overlayProxy(() => rawTx.ranges, {
            get: (at?: unknown, b?: unknown, r?: string) =>
              isString(b)
                ? rawTx.ranges.get(at, resolveRoot(b))
                : rawTx.ranges.get(at, b, resolveRoot(r)),
          }),
          roots: wrapDomainArg(() => rawTx.roots, { fork: 1 }, optMapper()),
        }),
  };

  const pathTable = proj ? PATH_ROOT_ARG : ROOT_PATH_ARG;
  return new Proxy(rawTx, {
    get: (t, p) => {
      if (Object.hasOwn(overrides, p)) return overrides[p];
      if (isString(p) && Object.hasOwn(pathTable, p)) {
        const rootIdx = pathTable[p];
        const fn = Reflect.get(t, p, t) as (...a: unknown[]) => unknown;
        return (...rawArgs: unknown[]) => {
          const args = rawArgs.slice();
          if (proj) {
            if (Array.isArray(args[0])) {
              args[0] = mapPathToRaw(
                args[0] as Path,
                args[rootIdx] as string | undefined
              );
            }
          } else {
            args[rootIdx] = resolveRoot(args[rootIdx] as string | undefined);
          }
          return fn.apply(t, args);
        };
      }
      return Reflect.get(t, p, t);
    },
  });
}

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<OptRec> | null,
  projectView: ProjectedTxCfg['projectView'],
  session: KeySession,
  txEditor?: Editor
): Transaction {
  return wrapScopedTransaction(rawTx, undefined, {
    getRawSel,
    getRawStoredMarks,
    getRawValue,
    projectView,
    session,
    txEditor,
  });
}

export function wrapRootScopedTransaction(
  rawTx: Transaction,
  scopedRoot: string
): Transaction {
  return wrapScopedTransaction(rawTx, scopedRoot);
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
    const index = findMatchingBlockIndex(
      getNodeAt(rawBlocks, path.slice(0, depth + 1)) ?? undefined,
      projBlocks,
      session
    );
    return index < 0 ? null : [index, ...path.slice(depth + 1)];
  };
  const clampPt = (pt: Point, path: Path): Point => {
    const cur = getNodeAt(projBlocks, path);
    return {
      ...pt,
      offset: isTextNode(cur)
        ? clampOffset(pt.offset, cur.text.length)
        : cur
          ? pt.offset
          : 0,
      path,
    };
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

export function aliasEditorViewAuthored(proxy: object, baseView: object): void {
  const ctrl = VIEW_AUTHORED_CONTROLLERS.get(baseView);
  if (ctrl) VIEW_AUTHORED_CONTROLLERS.set(proxy, ctrl);
  const proxyEd = proxy as Editor;
  const baseEd = baseView as Editor;
  EDITOR_VIEW_PROXY_TARGET.set(proxyEd, baseEd);
  aliasViewCaret(proxyEd, baseEd);
  const internals = EDITOR_INTERNALS.get(baseEd);
  if (internals) EDITOR_INTERNALS.set(proxyEd, internals);
  const pluginRt =
    EDITOR_PLUGIN_RUNTIMES.get(baseEd) ??
    (internals?.parentEditor
      ? EDITOR_PLUGIN_RUNTIMES.get(internals.parentEditor)
      : undefined);
  if (pluginRt) EDITOR_PLUGIN_RUNTIMES.set(proxyEd, pluginRt);
}

function parseInitialViewAuthored(scope: CoreEditorViewScope) {
  const raw = scope.rawOptions?.authored as Readonly<OptRec> | undefined;
  const proposeOnly = Boolean(
    scope.rawOptions?.writePolicy === 'propose-only' ||
    scope.rawOptions?.proposeOnly ||
    raw?.proposeOnly ||
    raw?.mode === 'propose-only'
  );
  const mode = scope.projectionMode ?? raw?.preview;
  return mode === 'accepted' || mode === 'proposed'
    ? {
        initial: { preview: mode } as ViewAuthoredState,
        key: `preview:${mode}`,
        proposeOnly,
      }
    : raw?.intent === 'propose' || raw?.intent === 'suggest' || proposeOnly
      ? {
          initial: { intent: 'propose' } as ViewAuthoredState,
          key: proposeOnly ? 'intent:propose-only' : 'intent:propose',
          proposeOnly,
        }
      : raw?.intent === 'edit'
        ? {
            initial: { intent: 'edit' } as ViewAuthoredState,
            key: 'intent:edit',
            proposeOnly,
          }
        : {
            initial: undefined as ViewAuthoredState | undefined,
            key: 'none',
            proposeOnly,
          };
}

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

function clampSelectionForDoc(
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

const throwReadOnlyViewWrite = (): never => {
  throw new Error('Cannot update a read-only editor view.');
};

function createScopedProxy(
  rootEditor: Editor,
  isBlocked: () => boolean,
  runInWriteGate: <T>(fn: () => T) => T
) {
  const caches: Record<ScopeProxyMode, WeakMap<object, object>> = {
    guard: new WeakMap(),
    refuse: new WeakMap(),
    throw: new WeakMap(),
  };
  const invoke = (
    mode: ScopeProxyMode,
    fn: (...a: unknown[]) => unknown,
    thisArg: unknown,
    args: unknown[]
  ) =>
    isBlocked()
      ? mode === 'throw'
        ? throwReadOnlyViewWrite()
        : mode === 'refuse'
          ? false
          : withEditorReadOnlyGuard(rootEditor, () => fn.apply(thisArg, args))
      : runInWriteGate(() => fn.apply(thisArg, args));

  const wrapVal = (
    mode: ScopeProxyMode,
    val: unknown,
    owner: object
  ): unknown =>
    isFunction(val)
      ? (...args: unknown[]) =>
          invoke(mode, val as (...a: unknown[]) => unknown, owner, args)
      : val && (mode === 'guard' ? typeof val === 'object' : isPlainRecord(val))
        ? wrapObj(mode, val)
        : val;

  const wrapObj = <T extends object>(mode: ScopeProxyMode, target: T): T => {
    const cache = caches[mode];
    const hit = cache.get(target);
    if (hit) return hit as T;
    if (mode === 'guard' && !Array.isArray(target) && Object.isFrozen(target)) {
      const guarded = Object.create(Object.getPrototypeOf(target)) as T;
      for (const key of Reflect.ownKeys(target)) {
        Object.defineProperty(guarded, key, {
          enumerable: Object.prototype.propertyIsEnumerable.call(target, key),
          get: () => wrapVal(mode, Reflect.get(target, key), target),
        });
      }
      cache.set(target, guarded);
      return freeze(guarded);
    }
    const proxy = new Proxy(target, {
      ...(mode !== 'guard'
        ? {
            apply: (fn, thisArg, args) =>
              invoke(mode, fn as (...a: unknown[]) => unknown, thisArg, args),
          }
        : {}),
      get: (obj, prop) => wrapVal(mode, Reflect.get(obj, prop, obj), obj),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        return !desc || !desc.configurable || desc.get || desc.set
          ? desc
          : { ...desc, value: wrapVal(mode, desc.value, obj) };
      },
    });
    cache.set(target, proxy);
    return proxy;
  };
  return { wrapObj, wrapVal };
}

function wrapHistoryPort(
  raw: HistoryPort,
  view: Editor,
  ctx: {
    readonly getActiveProjectionMode: () => 'accepted' | 'proposed' | undefined;
    readonly hasActiveProjection: () => boolean;
    readonly isBlocked: () => boolean;
    readonly isDead: () => boolean;
    readonly runInWriteGate: <T>(fn: () => T) => T;
    readonly trackCleanup: (unsub: () => void) => () => void;
  }
): HistoryPort {
  const { isBlocked, isDead, runInWriteGate, hasActiveProjection } = ctx;
  const blockAdmin = () => isBlocked() || hasActiveProjection();
  const admin =
    <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
    (...args: A): R =>
      blockAdmin() || !fn ? fb : runInWriteGate(() => fn.apply(raw, args));
  const allowed = (dir: 'redo' | 'undo', opts?: Readonly<OptRec>) =>
    !isBlocked() && (raw.allowsReplay?.(view, dir, opts) ?? true);
  const blocked = { reason: 'read-only', status: 'blocked' } as const;
  const replay = (dir: 'redo' | 'undo', opts?: Readonly<OptRec>) => {
    const access = allowed(dir, opts);
    if (access === 'unavailable') {
      return { settled: Promise.resolve(blocked), status: 'pending' } as const;
    }
    const run = dir === 'undo' ? raw.undoResult : raw.redoResult;
    return access && run ? runInWriteGate(() => run(opts)) : blocked;
  };
  const { restore, subscribe, toJSON } = raw;
  return guardPortProxy(raw, {
    canRedo: () => allowed('redo') === true && raw.canRedo(),
    canUndo: () => allowed('undo') === true && raw.canUndo(),
    clear: admin(raw.clear, undefined),
    record: (effect: unknown, value: unknown, opts?: Readonly<OptRec>) =>
      isBlocked() || Boolean(ctx.getActiveProjectionMode())
        ? ({ reason: 'readOnly', status: 'blocked' } as const)
        : (runInWriteGate(() => raw.record?.(effect, value, opts)) ??
          ({ reason: 'unavailable', status: 'blocked' } as const)),
    recordEffect: admin(raw.recordEffect, undefined),
    redo: () => allowed('redo') === true && runInWriteGate(() => raw.redo()),
    redoResult:
      raw.redoResult && ((opts?: Readonly<OptRec>) => replay('redo', opts)),
    register: admin(
      raw.register as ((...a: unknown[]) => () => void) | undefined,
      NOOP
    ),
    ...(restore ? { restore: admin(restore, false) } : {}),
    ...(subscribe
      ? {
          subscribe: (listener: () => void) =>
            isDead()
              ? NOOP
              : ctx.trackCleanup(
                  subscribe(() => {
                    if (!isDead()) listener();
                  })
                ),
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
      raw.undoResult && ((opts?: Readonly<OptRec>) => replay('undo', opts)),
  });
}

/** Creates a scoped Editor view backed by the parent editor's core runtime and unified EDITOR_INTERNALS. */
export function createCoreEditorView(
  parentEditor: Editor,
  scope: CoreEditorViewScope
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: OptRec;
} {
  const unwrappedParent = unwrapViewProxyTarget(parentEditor);
  const parentControls =
    EDITOR_INTERNALS.get(parentEditor) ?? EDITOR_INTERNALS.get(unwrappedParent);
  const rootEditor = unwrapViewProxyTarget(
    unwrapParentEditor(parentControls?.parentEditor ?? unwrappedParent)
  );
  const rootControls = EDITOR_INTERNALS.get(rootEditor) ?? parentControls;
  const parentPluginRuntime =
    EDITOR_PLUGIN_RUNTIMES.get(rootEditor) ??
    EDITOR_PLUGIN_RUNTIMES.get(unwrappedParent) ??
    EDITOR_PLUGIN_RUNTIMES.get(parentEditor);
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentControls?.getViewScopeChain?.() ?? []),
    scope,
  ];
  const getRawSession = () => rootControls?.getRawSession();

  let destroyed = false;
  let retired = false;
  let localReadOnly = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  let explicitScopedUserId: string | undefined;
  let inheritedProposeOnlyRoot: string | undefined;
  let rawStaticDocument: DocumentValue | undefined;
  let staticProjectAuthored: CoreEditorViewScope['projectAuthored'];

  for (let i = 0; i < scopeChain.length; i += 1) {
    const s = scopeChain[i];
    const isLast = i === scopeChain.length - 1;
    if (isString(s.root) && s.root) scopedRoot = normalizeRoot(s.root);
    else if (isLast) scopedRoot = inheritedProposeOnlyRoot;
    if (!isLast && parseInitialViewAuthored(s).proposeOnly && scopedRoot) {
      inheritedProposeOnlyRoot = scopedRoot;
    }
    if (isString(s.userId) && s.userId) explicitScopedUserId = s.userId;
    if (s.projectAuthored) staticProjectAuthored = s.projectAuthored;
    const cand = s.rawOptions?.document;
    if (isRec(cand) && Array.isArray(cand.children)) {
      rawStaticDocument = cand as unknown as DocumentValue;
    }
  }

  const ancestorLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const parsedAuthored = parseInitialViewAuthored(scope);
  const isProposeOnlyView = parsedAuthored.proposeOnly;
  const authoredSlotKey = `${scopedRoot ?? ''}|${parsedAuthored.key}`;
  let localAuthoredView: ViewAuthoredState | undefined =
    (localReadOnly === true && parsedAuthored.initial !== undefined
      ? LAST_EXPLICIT_VIEW_AUTHORED.get(rootEditor)?.get(authoredSlotKey)
      : undefined) ?? parsedAuthored.initial;

  const getActiveAuthoredView = (): ViewAuthoredState | undefined =>
    localAuthoredView ?? VIEW_AUTHORED_CONTROLLERS.get(parentEditor)?.getView();
  const getActiveProjectionMode = (): 'accepted' | 'proposed' | undefined => {
    const active = getActiveAuthoredView();
    if (active !== undefined) return active.preview;
    for (let i = scopeChain.length - 1; i >= 0; i -= 1) {
      const m = scopeChain[i].projectionMode;
      if (m === 'accepted' || m === 'proposed') return m;
    }
    return undefined;
  };
  const isExplicitStoredAuthored = () => {
    const active = getActiveAuthoredView();
    return active?.intent !== undefined && active.preview === undefined;
  };
  const hasActiveProjection = () =>
    Boolean(
      rawStaticDocument ||
      getActiveProjectionMode() ||
      (localReadOnly === true && isExplicitStoredAuthored()) ||
      ancestorLenses.length
    );
  const hasReadProjection = () =>
    hasActiveProjection() || isExplicitStoredAuthored();
  const scopedUserId = explicitScopedUserId ?? parentEditor.userId;

  const viewAdmissionChecks = new Set<EditorAdmissionCheck>();
  const viewCleanups = new Set<() => void>();
  const viewStateListeners = new Set<() => void>();
  const viewCommitListeners = new Set<(commit: Commit) => void>();
  const trackCleanup = (unsub: () => void): (() => void) => {
    const dispose = () => {
      if (viewCleanups.delete(dispose)) unsub();
    };
    viewCleanups.add(dispose);
    return dispose;
  };

  type ViewPluginEntry = {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<OptRec>;
  };
  let cachedPluginKit: CompiledKit | null = null;
  const viewPluginCache = new Map<AnyPluginHandle, ViewPluginEntry>();
  const resolvingViewPlugins = new Map<AnyPluginHandle, ViewPluginEntry>();
  const viewPluginInstanceCache = new Map<string, PluginInstanceAccess<any>>();

  const ensurePluginCache = () => {
    const { kit } = parentEditor;
    if (cachedPluginKit !== kit) {
      viewPluginCache.clear();
      viewPluginInstanceCache.clear();
      cachedPluginKit = kit;
    }
    return kit;
  };

  const lensSkipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    if (lens.capabilityId) lensSkipCapIds.add(lens.capabilityId);
    const caps = lens.plugin?.spec?.capabilities;
    const list = isFunction(caps)
      ? caps(lens.plugin?.defaultOptions ?? {})
      : Array.isArray(caps)
        ? caps
        : [];
    for (const c of list) lensSkipCapIds.add(c.id);
  }
  const getSkipCapIds = (): ReadonlySet<symbol> =>
    !getActiveProjectionMode() && !isExplicitStoredAuthored()
      ? lensSkipCapIds
      : new Set<symbol>([...lensSkipCapIds, AUTHORED_CAPABILITY_ID]);

  const parentDead = () =>
    Boolean(
      parentControls?.isDestroyed() ||
      rootControls?.isDestroyed() ||
      getRawSession()?.destroyed
    );
  const isDead = () => destroyed || parentDead();
  const isReadOnly = (includeLens = true, ignoreHost?: unknown): boolean => {
    if (
      destroyed ||
      retired ||
      (includeLens && anyReadOnlyLens) ||
      rawStaticDocument !== undefined ||
      localReadOnly === true ||
      localViewing === true
    ) {
      return true;
    }
    const localHost = includeLens
      ? (VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
          | DOMHostPortApi
          | undefined)
      : undefined;
    if (localHost && localHost !== ignoreHost && localHost.isReadOnly()) {
      return true;
    }
    return parentControls?.isReadOnly
      ? parentControls.isReadOnly(ignoreHost)
      : Boolean(
          parentEditor.read.readOnly() || parentEditor.read.view.isReadOnly()
        );
  };
  const isBlocked = (includeLens = true) =>
    isDead() ||
    isReadOnly(includeLens) ||
    Boolean(rootControls?.isReadOnlyGuarded());

  const viewGateCheck: EditorAdmissionCheck = (draft: CommitDraft) => {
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
        (isRec(res) && (!res.allow || (res as { ok?: unknown }).ok === false))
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

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<OptRec> | null,
    session: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const { kit } = parentEditor;
    const mode = getActiveProjectionMode();
    const projectAuthoredFn = mode
      ? (staticProjectAuthored ??
        (
          rootEditor.getPort(AuthoredPolicyPort) as
            | {
                readonly project?: (
                  v: DocumentValue,
                  m: 'accepted' | 'proposed'
                ) => DocumentValue;
              }
            | undefined
        )?.project)
      : undefined;
    const skip = getSkipCapIds();
    const combinedSkip = extraSkip?.size
      ? new Set<symbol>([...skip, ...extraSkip])
      : skip;
    const rawView = toReadView(rawValue, rawSelection, rawStoredMarks);
    const deferAuthored =
      !(mode && projectAuthoredFn) &&
      ancestorLenses.length > 0 &&
      !extraSkip?.has(AUTHORED_CAPABILITY_ID) &&
      isFunction(
        session.capabilityInstances.get(AUTHORED_CAPABILITY_ID)?.projectRead
      );
    const baseSkip = deferAuthored
      ? new Set<symbol>([...combinedSkip, AUTHORED_CAPABILITY_ID])
      : combinedSkip;

    let curView: ReadView;
    if (mode && projectAuthoredFn && !extraSkip?.has(AUTHORED_CAPABILITY_ID)) {
      let { records } = rawValue;
      for (const lens of ancestorLenses) {
        if (!records || !Object.keys(records).length) break;
        ({ records } = lens.projectValue(
          viewToDocumentValue({ ...rawView, records })
        ));
      }
      const authoredDoc = projectAuthoredFn(
        viewToDocumentValue({ ...rawView, records: records ?? EMPTY_RECORDS }),
        mode
      );
      curView = runReadProjectionCaps(
        session,
        toReadView(
          authoredDoc,
          clampSelectionForDoc(rawSelection, authoredDoc, rawValue),
          rawStoredMarks
        ),
        kit.capabilities,
        combinedSkip
      );
    } else if (rootControls && rawValue === session.valueRef) {
      curView = rootControls.projectRawReadView(
        baseSkip.size ? baseSkip : undefined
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
      // Fail-closed: NEVER swallow lens.projectValue errors.
      const lensDoc = lens.projectValue(viewToDocumentValue(curView));
      curView = toReadView(
        lensDoc,
        projectSelectionForLens(
          curView.selection,
          curView,
          lensDoc,
          session,
          lens.blockParent?.(curView.children)
        ),
        curView.storedMarks
      );
    }
    if (deferAuthored) {
      const inst = session.capabilityInstances.get(AUTHORED_CAPABILITY_ID);
      if (inst?.projectRead) curView = inst.projectRead(curView);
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
                  s: ViewAuthoredState,
                  run: () => R
                ) => R;
              }
            | undefined)
        : undefined;
    let run = fn;
    const wrap = (next: (prev: () => T) => () => T) => {
      run = next(run);
    };
    const withAuthor = authoredPort?.withAuthor;
    if (explicitScopedUserId && withAuthor) {
      const uid = explicitScopedUserId;
      wrap((prev) => () => withAuthor(uid, prev));
    }
    const withViewAuthored = authoredPort?.withViewAuthored;
    if (activeAuthored && withViewAuthored) {
      wrap((prev) => () => withViewAuthored(activeAuthored, prev));
    }
    if (hasActiveProjection() && rootControls) {
      wrap((prev) => () => {
        const errFn = ancestorLenses.find((l) =>
          isFunction(l.createLensError)
        )?.createLensError;
        if (errFn) VIEW_LENS_ERROR_FACTORIES.set(view, errFn);
        return rootControls.runWithTxProjector(
          {
            projectView: (rawDoc, rawSel, rawMarks) =>
              projectDocFromRaw(
                rawDoc,
                rawSel,
                rawMarks,
                rootControls.getRawSession()
              ),
            txEditor: view,
            wrap: wrapProjectedTransaction,
          },
          prev
        );
      });
    }
    return (ancestorLenses.length || viewAdmissionChecks.size) && rootControls
      ? rootControls.runWithAdmissionCheck(viewGateCheck, run)
      : run();
  };

  const getProjectedRead = (): ReadView => {
    if (isDead()) return DESTROYED_READ_VIEW;
    const rawSession = getRawSession();
    if (!rawSession || rawSession.destroyed) return DESTROYED_READ_VIEW;
    if (!rawStaticDocument && !hasReadProjection()) {
      return (
        parentControls?.projectRawReadView() ??
        rootControls?.projectRawReadView() ??
        DESTROYED_READ_VIEW
      );
    }
    if (
      cachedReadView &&
      cachedKit === parentEditor.kit &&
      (rawStaticDocument ||
        (cachedSess === rawSession &&
          cachedVer === rawSession.version &&
          cachedEpoch === rawSession.readEpoch))
    ) {
      return cachedReadView;
    }
    cachedSess = rawSession;
    cachedVer = rawSession.version;
    cachedEpoch = rawSession.readEpoch;
    cachedKit = parentEditor.kit;
    cachedReadView = rawStaticDocument
      ? projectDocFromRaw(rawStaticDocument, null, null, rawSession)
      : projectDocFromRaw(
          rawSession.valueRef,
          rawSession.selection,
          rawSession.storedMarks,
          rawSession
        );
    cachedDocValue = viewToDocumentValue(cachedReadView);
    return cachedReadView;
  };

  const sanitizeCommit = (commit: Commit | null): Commit | null => {
    if (!commit || !hasActiveProjection()) return commit;
    const rawSession = getRawSession();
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
      rawSession.storedMarks,
      rawSession
    );
    return {
      ...commit,
      after: viewToDocumentValue(afterView),
      before: viewToDocumentValue(beforeView),
      selectionAfter: afterView.selection,
      selectionBefore: beforeView.selection,
      steps: EMPTY_STEPS,
    };
  };

  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    scopedRoot !== undefined && !hasActiveProjection()
      ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot))
      : fn;

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isDead()) return null;
    const txFn = wrapTxFn(fn);
    const isForeignProposeOnly =
      isProposeOnlyView &&
      Boolean(
        scopedUserId && rootEditor.userId && scopedUserId !== rootEditor.userId
      );
    const mergedMeta: CommitMeta | undefined = isForeignProposeOnly
      ? {
          ...meta,
          save: false,
          tags: [
            ...(Array.isArray(meta?.tags)
              ? meta.tags.filter(
                  (t) => t !== 'history-push' && t !== 'history-merge'
                )
              : []),
            'history-skip',
          ],
          userId: meta?.userId ?? scopedUserId,
        }
      : scopedUserId && !meta?.userId
        ? { ...meta, userId: scopedUserId }
        : meta;

    const run = (gate?: EditorAdmissionCheck) =>
      withViewCaretActor(view, () =>
        runInWriteGate(() =>
          gate && rootControls
            ? rootControls.runWithAdmissionCheck(gate, () =>
                rootEditor.tx(txFn, mergedMeta)
              )
            : rootEditor.tx(txFn, mergedMeta)
        )
      );

    if (!isBlocked(!anyReadOnlyLens)) {
      if (!isProposeOnlyView || !rootControls) return run();
      return run((draft) =>
        draft.steps.some(
          (step) =>
            step.kind === 'setProps' &&
            (Object.hasOwn(step.next, 'locked') ||
              Object.hasOwn(step.prev, 'locked'))
        )
          ? { allow: false, reason: 'propose-only' }
          : { allow: true }
      );
    }
    if (!rootControls || rootControls.isReadOnlyGuarded()) return null;
    return run((draft) => {
      const m = draft.meta as OptRec;
      return draft.steps.some(isMeaningfulDocStep) ||
        m.__hasStoredMarksChange ||
        m.__hasFieldChanges ||
        (Array.isArray(draft.meta.effects) && draft.meta.effects.length > 0)
        ? { allow: false, reason: 'readOnly' }
        : { allow: true };
    });
  };

  const { wrapObj: wrapScopedObject, wrapVal: wrapScopedValue } =
    createScopedProxy(rootEditor, () => isBlocked(), runInWriteGate);
  const guardIfObj = <T>(v: T): T =>
    isObj(v) ? wrapScopedObject('guard', v) : v;
  const refuseIfObj = <T>(v: T): T =>
    isObj(v) ? wrapScopedObject('refuse', v) : v;

  const wrapViewStateStore = <T extends object>(
    store: StateStore<T>
  ): StateStore<T> => ({
    get: store.get,
    set: ((...args: [any, any?]) => {
      if (!isDead()) (store.set as (...a: [any, any?]) => void)(...args);
    }) as StateStore<T>['set'],
    snapshot: () => store.snapshot(),
    subscribe: (listener) =>
      isDead() ? NOOP : trackCleanup(store.subscribe(listener)),
  });

  const getOrResolveViewPlugin = (key: string, handle: AnyPluginHandle) => {
    const curKit = ensurePluginCache();
    const activeHandle = curKit.pluginsByKey.get(key)?.handle ?? handle;
    const hit =
      viewPluginCache.get(activeHandle) ??
      resolvingViewPlugins.get(activeHandle);
    if (hit || !parentPluginRuntime) return hit;
    try {
      const resolved = parentPluginRuntime.resolvePluginForView(
        view,
        key,
        activeHandle,
        wrapViewStateStore,
        (partial) => resolvingViewPlugins.set(activeHandle, partial)
      );
      viewPluginCache.set(activeHandle, resolved);
      return resolved;
    } finally {
      resolvingViewPlugins.delete(activeHandle);
    }
  };

  const getGuardedPort = <T>(token: PortToken<T>): T | undefined => {
    if (destroyed) return undefined;
    const localPorts = VIEW_LOCAL_PORTS.get(view);
    if (localPorts?.has(token)) return localPorts.get(token) as T;
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      if (isDead()) return undefined;
      const raw = getRawSession()?.getPort(HistoryReplayPort);
      return (raw &&
        wrapHistoryPort(raw, view, {
          getActiveProjectionMode,
          hasActiveProjection,
          isBlocked: () => isBlocked(),
          isDead,
          runInWriteGate,
          trackCleanup,
        })) as unknown as T;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>)) {
      const lockPort = rootEditor.getPort(LockPolicyPort);
      if (!lockPort) return undefined;
      return (scopedRoot === undefined
        ? wrapScopedObject('guard', lockPort)
        : ({
            isPathLocked: (path, root, options) =>
              lockPort.isPathLocked(path, root ?? scopedRoot, options),
            isRootLocked: (root) => lockPort.isRootLocked(root ?? scopedRoot),
          } satisfies LockPolicyPortApi)) as unknown as T;
    }
    if (
      token === (DOMHostPort as unknown as PortToken<T>) &&
      scopedRoot === undefined &&
      parentEditor.read.view.root() !== undefined
    ) {
      return rootEditor.getPort(token);
    }
    const rawPort = parentEditor.getPort(token);
    if (!isObj(rawPort)) return rawPort;
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return guardPortProxy(
        rawPort,
        {
          getMode: () => {
            const av = getActiveAuthoredView();
            return av?.intent === 'propose'
              ? 'suggesting'
              : av?.intent === 'edit'
                ? 'editing'
                : (rawPort.getMode as () => unknown)();
          },
          getViewMode: () => {
            const av = getActiveAuthoredView();
            return av?.preview === 'accepted' || av?.preview === 'proposed'
              ? av.preview
              : av?.intent !== undefined
                ? 'raw'
                : (rawPort.getViewMode as () => unknown)();
          },
        },
        (prop, fn, obj) =>
          AUTHORED_PASS.has(prop)
            ? (...args: unknown[]) => fn.apply(obj, args)
            : (...args: unknown[]) =>
                isBlocked() ? false : runInWriteGate(() => fn.apply(obj, args))
      );
    }
    return wrapScopedObject('guard', rawPort);
  };

  let cachedViewHtml: {
    readonly merged: Record<PropertyKey, unknown>;
    readonly root: object;
    readonly view: object;
  } | null = null;

  const surface: EditorSurfaceRuntime = {
    allowReadOnlyLensTx: anyReadOnlyLens,
    getDocValue: () => {
      if (isDead()) return DESTROYED_DOC_VALUE;
      if (!hasReadProjection()) return parentEditor.read.value();
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: () => getGuardedPort(HistoryReplayPort),
    getLastCommit: () =>
      isDead() ? null : sanitizeCommit(rootEditor.lastCommit()),
    getLastRefusal: () => rootControls?.getLastRefusal?.(),
    getProjectedRead,
    getSession: () =>
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    hasReadMiddleware: (name) =>
      parentPluginRuntime?.hasReadMiddleware(name) ?? false,
    isDestroyed: isDead,
    isFocused: () => {
      if (isDead()) return false;
      const localDom = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
        | { readonly isFocused?: () => boolean }
        | undefined;
      return localDom
        ? Boolean(localDom.isFocused?.()) || localFocused
        : localFocused || parentEditor.read.view.isFocused();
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
    isReadOnly: () => isReadOnly(),
    isViewing: () => localViewing ?? parentEditor.read.view.isViewing(),
    isWriteBlocked: () => isBlocked(),
    resolveInstalledPluginApi: (keys: readonly string[]) => {
      for (const key of keys) {
        const entry = parentEditor.kit.pluginsByKey.get(key);
        const api =
          entry && getOrResolveViewPlugin(key, entry.handle)?.access.api;
        if (!isObj(api)) continue;
        if (key === 'html') {
          const rootHtml = Object.getOwnPropertyDescriptor(
            rootEditor.api,
            'html'
          )?.value as Record<PropertyKey, unknown> | undefined;
          if (rootHtml?.[LIST_AWARE_HTML_KEY]) {
            if (
              cachedViewHtml?.root !== rootHtml ||
              cachedViewHtml.view !== api
            ) {
              cachedViewHtml = {
                merged: {
                  ...rootHtml,
                  [LIST_AWARE_HTML_KEY]: true,
                  ...(isFunction(api.serialize)
                    ? { serialize: api.serialize }
                    : {}),
                },
                root: rootHtml,
                view: api,
              };
            }
            return wrapScopedObject('guard', cachedViewHtml.merged);
          }
        }
        return wrapScopedObject('guard', api);
      }
      return undefined;
    },
    rootName: () => scopedRoot,
    runWithCommandMiddleware: (cmdName, input, baseFn) =>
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
    scopedRoot ?? 'main'
  );
  const rawScopedUpdate = createEditorUpdate(surface, scopedRead);
  const scopedUpdate = new Proxy(rawScopedUpdate, {
    apply(target, thisArg, args) {
      if (isBlocked(false) && args.some(isFunction)) throwReadOnlyViewWrite();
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
      if (prop === 'command') return wrapScopedObject('throw', target.command);
      return THROW_UPDATE_NS.has(prop) && isObj(val)
        ? wrapScopedObject('throw', val)
        : val;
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
    if (surfaceKit !== parentEditor.kit) bindSurfaces(parentEditor.kit);
    return target;
  };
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
          : wrapScopedValue(
              'guard',
              Reflect.get(parentEditor.api, k, parentEditor.api),
              parentEditor.api
            ),
      set: (val: unknown) => {
        if (!isBlocked()) viewCustomApiOverrides.set(k, val);
      },
    });
  }

  const retireView = (): void => {
    if (retired) return;
    retired = true;
    setEditorViewComposing(view, false);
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
    for (const c of [
      viewCleanups,
      viewAdmissionChecks,
      viewStateListeners,
      viewCommitListeners,
      viewPluginCache,
      viewPluginInstanceCache,
    ]) {
      c.clear();
    }
    unregisterMountedView(view);
  };
  const destroyView = () => {
    retireView();
    destroyed = true;
  };

  const viewSessionFacade: DocumentSession & {
    readonly storedMarks: Readonly<OptRec> | null;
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
      return getRawSession()?.storedMarks ?? null;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : scopedRead.value()),
  };

  const subscribeViewCommit = (
    subscribeFn: Editor['subscribe'],
    listener: (commit: Commit) => void
  ): (() => void) => {
    if (retired || parentDead()) return NOOP;
    viewCommitListeners.add(listener);
    const unsub = subscribeFn((commit) => {
      if (isDead()) return;
      const safe = sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    return trackCleanup(() => {
      viewCommitListeners.delete(listener);
      unsub();
    });
  };

  const notifyViewAuthoredChanged = (): void => {
    cachedReadView = null;
    cachedDocValue = null;
    if (isDead()) return;
    for (const l of [...viewStateListeners]) l();
    if (!viewCommitListeners.size) return;
    const curView = getProjectedRead();
    const curDoc = viewToDocumentValue(curView);
    const viewCommit: Commit = {
      ...EMPTY_COMMIT_BASE,
      after: curDoc,
      before: curDoc,
      selectionAfter: curView.selection,
      selectionBefore: curView.selection,
      version: getRawSession()?.version ?? 0,
    };
    for (const l of [...viewCommitListeners]) l(viewCommit);
  };

  const trackAnchor = <T extends AnchorHandle | RangeAnchorHandle>(
    create: () => T
  ): T => {
    if (isDead()) return INERT_ANCHOR as unknown as T;
    const h = create();
    return {
      ...h,
      destroy: trackCleanup(() => h.destroy()),
      read: () => (isDead() ? null : h.read()),
    };
  };

  const viewKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node || destroyed) return parentEditor.key.id;
      const rawSession = getRawSession();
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
    readonly options: OptRec;
  } = {
    _resolvePlugin: (key, handle) => {
      const resolved = getOrResolveViewPlugin(key, handle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(key, handle);
      return {
        ...access,
        api: guardIfObj(access.api),
        do: refuseIfObj(access.do),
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
    anchor: <T = any>(target: any, aOpts?: OptRec) => {
      if (isDead()) return { release: NOOP, resolve: () => null };
      const a = parentEditor.anchor<T>(target, aOpts);
      return {
        ...a,
        release: trackCleanup(() => a.release()),
        resolve: (ed?: any) => (isDead() ? null : a.resolve(ed)),
      };
    },
    get api() {
      return currentSurface(publicApi);
    },
    set api(value: Editor['api']) {
      publicApi = value;
    },
    applySteps: (steps, meta) =>
      isBlocked()
        ? null
        : withViewCaretActor(view, () =>
            runInWriteGate(() => rootEditor.applySteps(steps, meta))
          ),
    attach: (lazyPlugins) => {
      if (!isBlocked() && !hasActiveProjection()) {
        parentEditor.attach(lazyPlugins);
      }
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isBlocked()
          ? false
          : runInWriteGate(() => rootEditor.can(wrapTxFn(fn))),
      {
        command: (name: unknown, input?: unknown) => {
          if (isBlocked()) return false;
          if (
            isString(name) &&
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
    createAnchor: (point, root) =>
      trackAnchor(() =>
        rootEditor.createAnchor(point, normalizeRoot(root) ?? scopedRoot)
      ),
    createRangeAnchor: (anchor, focus, root) =>
      trackAnchor(() =>
        rootEditor.createRangeAnchor(
          anchor,
          focus,
          normalizeRoot(root) ?? scopedRoot
        )
      ),
    destroy: destroyView,
    get editor() {
      return ancestorLenses.length ? view : parentEditor;
    },
    getPort: getGuardedPort,
    getSession: () => viewSessionFacade,
    id: parentEditor.id,
    install: (...plugins: any[]) => parentEditor.install(...plugins),
    key: viewKey,
    get kit() {
      return parentEditor.kit;
    },
    lastCommit: () =>
      isDead() ? null : sanitizeCommit(rootEditor.lastCommit()),
    options: scope.rawOptions ?? {},
    plugin: <
      THandle extends {
        readonly handle?: { readonly key: string };
        readonly key?: string;
      },
    >(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      const pluginKey = extractPluginKey(handle);
      const curKit = ensurePluginCache();
      if (!curKit.pluginsByKey.has(pluginKey)) {
        return buildEmptyPluginInstance<THandle>(
          pluginKey,
          wrapViewStateStore(createStateStore<OptRec>({}))
        );
      }
      const rawHandle = (isRec(handle) && handle.handle
        ? handle.handle
        : handle) as unknown as AnyPluginHandle;
      const activeHandle =
        curKit.pluginsByKey.get(pluginKey)?.handle ?? rawHandle;
      const parentPlugin = parentEditor.plugin(handle);
      const resolved = getOrResolveViewPlugin(pluginKey, activeHandle);
      const canCache =
        parentPlugin.installed && !resolvingViewPlugins.has(activeHandle);
      const cached = canCache
        ? viewPluginInstanceCache.get(pluginKey)
        : undefined;
      if (cached) return cached as PluginInstanceAccess<THandle>;
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(pluginKey, rawHandle);
      const meta = resolved?.readMeta;
      const guardedCommands = refuseIfObj(access.do);
      const rawUpdateMethods: OptRec =
        meta?.updateMethods && Object.keys(meta.updateMethods).length
          ? { ...(access.do as OptRec), ...meta.updateMethods }
          : (access.do as OptRec);
      const guardedUpdate = wrapScopedObject('throw', rawUpdateMethods);
      const instance = Object.defineProperties(
        Object.assign(
          Object.defineProperties(
            {},
            Object.getOwnPropertyDescriptors(parentPlugin)
          ),
          access,
          {
            api: guardIfObj(access.api),
            commands: guardedCommands,
            do: guardedCommands,
            read: wrapScopedObject(
              'guard',
              meta?.readProxy ?? {
                list: () => [],
                reviewOf: () => ({ marks: [] }),
                ...(access.api as OptRec),
              }
            ),
            ...(meta
              ? {
                  contributions: meta.contributions,
                  dataTransferFormats: meta.formats,
                  on: meta.on,
                  shortcuts: meta.shortcuts,
                  slots: meta.slots,
                }
              : {}),
            store: access.state,
            update: Object.assign(
              (uOpts?: OptRec) =>
                isRec(uOpts) && parentPluginRuntime
                  ? wrapScopedObject(
                      'throw',
                      parentPluginRuntime.bindUpdateSurface(
                        rawUpdateMethods,
                        uOpts,
                        view
                      )
                    )
                  : guardedUpdate,
              guardedUpdate
            ),
            viewStore:
              resolved?.viewStore ??
              wrapViewStateStore(createStateStore<OptRec>({})),
          }
        ),
        {
          initialState: {
            configurable: true,
            enumerable: true,
            get: () => parentPlugin.initialState,
          },
          schema: {
            configurable: true,
            enumerable: true,
            get: () => parentPlugin.schema,
          },
        }
      ) as unknown as PluginInstanceAccess<THandle>;
      if (canCache) viewPluginInstanceCache.set(pluginKey, instance);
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
      isBlocked() || hasActiveProjection()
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
    if (!destroyed || parentDead()) return false;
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
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: retired || anyReadOnlyLens ? true : localReadOnly,
      root: scopedRoot,
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: isDead,
    isDryRun: () => rootControls?.isDryRun() ?? false,
    isReadOnly: (ignoreHost) => isReadOnly(true, ignoreHost),
    isReadOnlyGuarded: () => Boolean(rootControls?.isReadOnlyGuarded()),
    isView: true,
    notifyViewState: () => {
      for (const l of [...viewStateListeners]) l();
    },
    parentEditor: rootEditor,
    projectRawReadView: (extraSkip) => {
      if (!extraSkip?.size) return getProjectedRead();
      const rawSession = getRawSession();
      return !rawSession || isDead()
        ? DESTROYED_READ_VIEW
        : projectDocFromRaw(
            rawSession.valueRef,
            rawSession.selection,
            rawSession.storedMarks,
            rawSession,
            extraSkip
          );
    },
    registerAdmissionCheck: (check) => {
      if (isBlocked() || hasActiveProjection()) return NOOP;
      viewAdmissionChecks.add(check);
      return trackCleanup(() => viewAdmissionChecks.delete(check));
    },
    retireView,
    runReadOnlyGuarded: (fn) => withEditorReadOnlyGuard(rootEditor, fn),
    runReadTransaction: (source, fn) => {
      if (!rootControls) throw new Error('Cannot read a detached editor view');
      return rootControls.runReadTransaction(source, (tx) =>
        fn(scopedRoot ? wrapRootScopedTransaction(tx, scopedRoot) : tx)
      );
    },
    runWithAdmissionCheck: (check, fn) =>
      rootControls ? rootControls.runWithAdmissionCheck(check, fn) : fn(),
    runWithTxProjector: (projector, fn) =>
      rootControls ? rootControls.runWithTxProjector(projector, fn) : fn(),
    setViewFlags: (patch) => {
      const nextRo =
        'readOnly' in patch
          ? anyReadOnlyLens
            ? true
            : patch.readOnly
          : localReadOnly;
      const nextF = patch.focused ?? localFocused;
      const nextV = 'viewing' in patch ? patch.viewing : localViewing;
      if (
        nextF === localFocused &&
        nextRo === localReadOnly &&
        nextV === localViewing
      ) {
        return;
      }
      localFocused = nextF;
      localReadOnly = nextRo;
      localViewing = nextV;
      notifyViewAuthoredChanged();
    },
    subscribeChange: (event, listener) =>
      subscribeViewCommit(
        (notify) => rootControls?.subscribeChange(event, notify) ?? NOOP,
        listener
      ),
    subscribeViewState: (listener) => {
      if (retired) return NOOP;
      viewStateListeners.add(listener);
      const unsubParent = parentControls?.subscribeViewState(listener);
      return trackCleanup(() => {
        viewStateListeners.delete(listener);
        unsubParent?.();
      });
    },
  });

  VIEW_AUTHORED_CONTROLLERS.set(view, {
    getView: getActiveAuthoredView,
    isProposeOnly: () => isProposeOnlyView,
    setView: (next) => {
      if (isProposeOnlyView && next?.intent !== 'propose') {
        throw new Error('Cannot change authored mode on a propose-only view.');
      }
      const norm: ViewAuthoredState | undefined =
        next === undefined
          ? undefined
          : next.preview !== undefined
            ? { preview: next.preview }
            : { intent: next.intent ?? 'edit' };
      if (
        localAuthoredView === norm ||
        (localAuthoredView &&
          norm &&
          localAuthoredView.intent === norm.intent &&
          localAuthoredView.preview === norm.preview)
      ) {
        return;
      }
      localAuthoredView = norm;
      const init = parsedAuthored.initial;
      if (norm && localReadOnly !== true && init !== undefined) {
        const slots = getOrInit(
          LAST_EXPLICIT_VIEW_AUTHORED,
          rootEditor,
          () => new Map()
        );
        if (norm.intent === init.intent && norm.preview === init.preview) {
          slots.delete(authoredSlotKey);
        } else {
          slots.set(authoredSlotKey, norm);
        }
      }
      notifyViewAuthoredChanged();
    },
  });

  if (!rawStaticDocument) {
    const parentPresentation =
      EDITOR_PRESENTATIONS.get(parentEditor) ??
      EDITOR_PRESENTATIONS.get(unwrappedParent);
    if (parentPresentation) EDITOR_PRESENTATIONS.set(view, parentPresentation);
  }

  return view;
}

export function createCoreViewFromOptions(
  editor: Editor,
  options: Record<string, unknown> = {}
) {
  const authoredOpts = isObj(options.authored) ? options.authored : undefined;
  const rawProjection =
    (isString(options.projection) ? options.projection : undefined) ??
    (isString(authoredOpts?.preview) ? authoredOpts.preview : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedUserId = isString(options.authorId)
    ? options.authorId
    : isString(authoredOpts?.authorId)
      ? authoredOpts.authorId
      : isObj(options.author) && isString(options.author.id)
        ? options.author.id
        : isString(options.author)
          ? options.author
          : undefined;
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly project?: (
          value: DocumentValue,
          mode: 'accepted' | 'proposed'
        ) => DocumentValue;
      }
    | undefined;
  const rawLens = options.lens;
  const scopedLens =
    rawLens &&
    rawLens !== 'allow-all' &&
    isObj(rawLens) &&
    isFunction(rawLens.projectValue)
      ? (rawLens as any)
      : undefined;
  return createCoreEditorView(editor, {
    ...(scopedLens ? { lens: scopedLens } : {}),
    ...(projectionMode
      ? {
          ...(authoredPort?.project
            ? { projectAuthored: authoredPort.project }
            : {}),
          projectionMode,
        }
      : {}),
    rawOptions: options,
    ...(options.readOnly !== undefined
      ? { readOnly: Boolean(options.readOnly) }
      : {}),
    ...(isString(options.root) ? { root: options.root } : {}),
    ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
  });
}
