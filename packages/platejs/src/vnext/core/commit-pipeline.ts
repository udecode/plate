import { chunkedToArray, getDocMainChunks } from './chunk-list';
import {
  getNodeAt,
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathEquals,
  pathIsAncestor,
  sameValue,
} from './clone';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import {
  type CapabilitySlot,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
} from './ports';
import type { CompiledSchema } from './schema';
import { type InternalSession, isDocumentSession } from './session';
import { getNodeAtDoc, mapPath } from './steps';
import type { createTransactionHandle, Transaction } from './transaction';
import type {
  Commit,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  ReadView,
  Step,
} from './types';
import { isElementNode } from './types';

export const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);
export const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
export const EMPTY_RECORDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = Object.freeze({});
export const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});
export const DESTROYED_READ_VIEW: ReadView = Object.freeze({
  children: EMPTY_CHILDREN,
  meta: EMPTY_META,
  records: EMPTY_RECORDS,
  roots: EMPTY_ROOTS,
  selection: null,
  storedMarks: null,
});
export const DESTROYED_DOC_VALUE: DocumentValue = Object.freeze({
  children: EMPTY_CHILDREN,
});

export const AUTHORED_CAPABILITY_ID = Symbol.for('platejs.vnext.authored');

interface EditorViewStatePatch {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
}

export interface EditorInternalControls {
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly getRawSession: () => InternalSession;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScopeChain?: () => readonly CoreEditorViewScope[];
  readonly isDestroyed: () => boolean;
  readonly isDryRun: () => boolean;
  readonly isReadOnlyGuarded: () => boolean;
  readonly isView?: boolean;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly runWithAdmissionCheck: <T>(
    check: EditorAdmissionCheck,
    fn: () => T
  ) => T;
  readonly runWithTxProjector: <T>(
    projector: (doc: DocumentValue) => DocumentValue,
    fn: () => T
  ) => T;
  readonly setViewFlags: (patch: EditorViewStatePatch) => void;
  readonly subscribeViewState: (listener: () => void) => () => void;
}

export interface EditorSurfaceRuntime {
  readonly getDocValue: () => DocumentValue;
  readonly getEditor: () => Editor;
  readonly getHistoryPort: () =>
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined;
  readonly getLastCommit: () => Commit | null;
  readonly getProjectedRead: () => ReadView;
  readonly getSession: () => InternalSession;
  readonly hasReadMiddleware: (readName: string) => boolean;
  readonly historyMetaStack?: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly isDestroyed: () => boolean;
  readonly isFocused: () => boolean;
  readonly isProjected: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isViewing: () => boolean;
  readonly isWriteBlocked: () => boolean;
  readonly resolveInstalledPluginApi: (
    keys: readonly string[]
  ) => Record<string, unknown> | undefined;
  readonly resolveTargetPath?: (
    at: Path | Descendant,
    root?: string
  ) => Path | null;
  readonly rootName: () => string | undefined;
  readonly runWithCommandMiddleware: <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly scopedRoot?: string;
  readonly setFocused: (focused: boolean) => void;
  readonly tx: (
    fn: (t: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly withoutMerging?: (fn: () => void) => void;
  readonly withoutSaving?: (fn: () => void) => void;
}

export const EDITOR_INTERNALS = new WeakMap<Editor, EditorInternalControls>();

const internalReadOnlyBypassDepth = new WeakMap<object, number>();

/** Executes `fn` with an unforgeable internal readOnly bypass bound to `target`'s session. */
export function runWithInternalReadOnlyBypass<T>(
  target: Editor | InternalSession,
  fn: () => T
): T {
  const sessionKey: object = isDocumentSession(target)
    ? target
    : (EDITOR_INTERNALS.get(target)?.getRawSession() ?? target);
  internalReadOnlyBypassDepth.set(
    sessionKey,
    (internalReadOnlyBypassDepth.get(sessionKey) ?? 0) + 1
  );
  try {
    return fn();
  } finally {
    const next = (internalReadOnlyBypassDepth.get(sessionKey) ?? 1) - 1;
    if (next <= 0) internalReadOnlyBypassDepth.delete(sessionKey);
    else internalReadOnlyBypassDepth.set(sessionKey, next);
  }
}

export function isInternalReadOnlyBypassActive(
  session: InternalSession
): boolean {
  return (internalReadOnlyBypassDepth.get(session) ?? 0) > 0;
}

export function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  if (
    !doc.meta ||
    Object.keys(doc.meta).length === 0 ||
    Object.hasOwn(doc, 'metadata')
  ) {
    return doc;
  }
  const wrapped: Record<string, unknown> = {};
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get() {
      return doc.children;
    },
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  wrapped.meta = doc.meta;
  Object.defineProperty(wrapped, 'metadata', {
    configurable: true,
    enumerable: false,
    value: doc.meta,
    writable: false,
  });
  return wrapped as DocumentValue;
}

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const hasMeta = Object.keys(v.meta).length > 0;
  const doc: Record<string, unknown> = {
    children: v.children,
    ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
    ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
    ...(hasMeta ? { meta: v.meta } : {}),
  };
  if (hasMeta) {
    Object.defineProperty(doc, 'metadata', {
      configurable: true,
      enumerable: false,
      value: v.meta,
      writable: false,
    });
  }
  return doc as unknown as DocumentValue;
}

export function normalizeInitialMetadata(
  initial: DocumentValue | InternalSession | readonly Descendant[]
): DocumentValue | InternalSession | readonly Descendant[] {
  if (
    isDocumentSession(initial) ||
    Array.isArray(initial) ||
    !initial ||
    typeof initial !== 'object'
  ) {
    return initial;
  }
  const doc = initial as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  if (doc.metadata && typeof doc.metadata === 'object' && !doc.meta) {
    return { ...doc, meta: doc.metadata };
  }
  return initial;
}

function validateTreeProperties(
  nodes: readonly Descendant[],
  validate: (node: ElementNode) => boolean,
  seen: Set<ElementNode>
): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
    if (
      node.children.length > 0 &&
      !validateTreeProperties(node.children, validate, seen)
    ) {
      return false;
    }
  }
  return true;
}

interface DirtyTarget {
  path: Path;
  root: string | undefined;
  subtree: boolean;
}

function mapDirtyTargetsAcrossStep(dirty: DirtyTarget[], step: Step): boolean {
  let movedFromDirtySubtree = false;
  for (let i = dirty.length - 1; i >= 0; i -= 1) {
    const target = dirty[i];
    if (
      step.kind === 'moveNode' &&
      target.subtree &&
      target.root === step.fromRoot &&
      (target.path.length === 0 ||
        pathEquals(target.path, step.from) ||
        pathIsAncestor(target.path, step.from))
    ) {
      movedFromDirtySubtree = true;
    }
    if (target.path.length === 0) {
      if (step.kind === 'rootOp' && step.root === target.root) {
        dirty.splice(i, 1);
      }
      continue;
    }
    if (
      step.kind === 'splitNode' &&
      step.root === target.root &&
      pathEquals(target.path, step.path)
    ) {
      dirty.push({
        path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
        root: target.root,
        subtree: target.subtree,
      });
      continue;
    }
    const nextPath = mapPath(target.path, step, target.root);
    if (nextPath === null) {
      dirty.splice(i, 1);
      continue;
    }
    if (
      step.kind === 'moveNode' &&
      step.fromRoot === target.root &&
      (pathEquals(target.path, step.from) ||
        pathIsAncestor(step.from, target.path))
    ) {
      target.root = step.toRoot;
    }
    target.path = nextPath;
  }
  return movedFromDirtySubtree;
}

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validate = schema.validateNodeProps;
  const dirty: DirtyTarget[] = [];

  for (const step of steps) {
    const movedFromDirtySubtree = mapDirtyTargetsAcrossStep(dirty, step);

    if (step.kind === 'spliceChildren') {
      for (let j = 0; j < step.insert.length; j += 1) {
        dirty.push({
          path: [...step.path, step.index + j],
          root: step.root,
          subtree: true,
        });
      }
    } else if (step.kind === 'setProps') {
      dirty.push({
        path: step.path,
        root: step.root,
        subtree: false,
      });
    } else if (step.kind === 'splitNode') {
      dirty.push({
        path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
        root: step.root,
        subtree: false,
      });
    } else if (
      step.kind === 'moveNode' &&
      (step.fromRoot !== step.toRoot || movedFromDirtySubtree)
    ) {
      dirty.push({
        path: step.to,
        root: step.toRoot,
        subtree: true,
      });
    } else if (step.kind === 'rootOp' && step.op === 'create') {
      dirty.push({
        path: [],
        root: step.root,
        subtree: true,
      });
    }
  }

  const seen = new Set<ElementNode>();
  for (const target of dirty) {
    if (target.path.length === 0) {
      const rootNodes =
        target.root === undefined
          ? afterValue.children
          : afterValue.roots && Object.hasOwn(afterValue.roots, target.root)
            ? afterValue.roots[target.root]
            : [];
      if (!validateTreeProperties(rootNodes, validate, seen)) return false;
      continue;
    }
    const node = getNodeAtDoc(afterValue, target.path, target.root);
    if (!node || !isElementNode(node)) continue;
    if (target.subtree) {
      if (!validateTreeProperties([node], validate, seen)) return false;
    } else if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
  }
  return true;
}

export function isMeaningfulDocStep(step: Step): boolean {
  if (step.kind === 'setSelection') return false;
  if (
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'setMeta'
  ) {
    for (const k of Object.keys(step.next)) {
      if (!sameValue(step.prev[k], step.next[k])) return true;
    }
    for (const k of Object.keys(step.prev)) {
      if (!Object.hasOwn(step.next, k) && step.prev[k] !== undefined) {
        return true;
      }
    }
    return false;
  }
  if (step.kind === 'spliceText') {
    return step.insert.length > 0 || step.removed.length > 0;
  }
  return true;
}

function getNodeId(node: Descendant): string | null {
  const { id } = node as { readonly id?: unknown };
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export function preserveProjectedNodeKeys(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  preserve: (prev: object, next: object) => void
): void {
  if (rawList === projList) return;
  const rawSet = new Set<object>(rawList);
  const rawById = new Map<string, Descendant>();
  for (const r of rawList) {
    const rid = getNodeId(r);
    if (rid !== null && !rawById.has(rid)) rawById.set(rid, r);
  }
  const claimedRaw = new Set<object>();
  const sameLength = rawList.length === projList.length;

  for (let i = 0; i < projList.length; i += 1) {
    const p = projList[i];
    if (rawSet.has(p)) {
      claimedRaw.add(p);
      continue;
    }

    let matched: Descendant | undefined;
    const origin = getProjectedNodeOrigin(p);
    if (origin && rawSet.has(origin) && !claimedRaw.has(origin)) {
      matched = origin as Descendant;
    }

    if (!matched) {
      const pid = getNodeId(p);
      if (pid !== null) {
        const byId = rawById.get(pid);
        if (
          byId &&
          !claimedRaw.has(byId) &&
          isElementNode(byId) === isElementNode(p) &&
          (!isElementNode(byId) || !isElementNode(p) || byId.type === p.type)
        ) {
          matched = byId;
        }
      }
    }

    if (!matched && sameLength) {
      const r = rawList[i];
      const rid = getNodeId(r);
      const pid = getNodeId(p);
      if (
        !claimedRaw.has(r) &&
        (rid === null || pid === null || rid === pid) &&
        isElementNode(r) === isElementNode(p) &&
        (!isElementNode(r) || !isElementNode(p) || r.type === p.type)
      ) {
        matched = r;
      }
    }

    if (!matched) continue;
    claimedRaw.add(matched);
    preserve(matched, p);
    if (isElementNode(matched) && isElementNode(p)) {
      preserveProjectedNodeKeys(matched.children, p.children, preserve);
    }
  }
}

export function runReadProjectionCaps(
  session: InternalSession,
  view: ReadView,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  if (!isDocumentSession(session)) return view;
  let cur = view;
  for (const cap of caps) {
    if ((cap.hookMask & HOOK_PROJECT_READ) === 0 || skipCapIds?.has(cap.id)) {
      continue;
    }
    const inst = session.capabilityInstances.get(cap.id);
    if (inst?.projectRead) {
      cur = inst.projectRead(cur);
    }
  }
  return cur;
}

export function projectSessionReadView(
  session: InternalSession,
  rawValue: DocumentValue,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  hookMask: number,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  const hasAny =
    (hookMask & HOOK_PROJECT_READ) !== 0 &&
    caps.some(
      (c) =>
        (c.hookMask & HOOK_PROJECT_READ) !== 0 &&
        (!skipCapIds || !skipCapIds.has(c.id))
    );
  if (!hasAny) {
    const mainChunks = getDocMainChunks(rawValue);
    const lazyView = {
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    } as ReadView;
    Object.defineProperty(lazyView, 'children', {
      configurable: true,
      enumerable: true,
      get() {
        return chunkedToArray(mainChunks);
      },
    });
    return lazyView;
  }
  const view = runReadProjectionCaps(
    session,
    {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    },
    caps,
    skipCapIds
  );
  preserveProjectedNodeKeys(
    rawValue.children,
    view.children,
    session.copyNodeKey
  );
  if (rawValue.roots && view.roots) {
    const viewRoots = view.roots;
    for (const rKey of Object.keys(viewRoots)) {
      if (
        Object.hasOwn(rawValue.roots, rKey) &&
        Object.hasOwn(viewRoots, rKey)
      ) {
        preserveProjectedNodeKeys(
          rawValue.roots[rKey],
          viewRoots[rKey],
          session.copyNodeKey
        );
      }
    }
  }
  return view;
}

const overlayProxy = <T extends object>(
  target: T,
  overrides: Record<PropertyKey, unknown>
): T =>
  new Proxy(target, {
    get: (t, p) =>
      Object.hasOwn(overrides, p) ? overrides[p] : Reflect.get(t, p, t),
  });

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  projectDoc: (raw: DocumentValue) => DocumentValue,
  getNodeKey: (node: object) => NodeKey
): Transaction {
  let cachedRaw: DocumentValue | null = null;
  let cachedProj: DocumentValue | null = null;
  const getProjectedDoc = (): DocumentValue => {
    const raw = getRawValue();
    if (raw === cachedRaw && cachedProj !== null) return cachedProj;
    cachedRaw = raw;
    cachedProj = projectDoc(raw);
    return cachedProj;
  };
  const getProjChildren = (root?: string): readonly Descendant[] => {
    const doc = getProjectedDoc();
    if (root === undefined || root === 'main') return doc.children;
    return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : EMPTY_CHILDREN;
  };
  const resolveCol = (
    col: string | { readonly key?: string; readonly name?: string }
  ): Readonly<Record<string, unknown>> | undefined => {
    const key =
      typeof col === 'string' ? col : String(col?.key ?? col?.name ?? '');
    if (!isSafeObjectKey(key)) return undefined;
    const recs = getProjectedDoc().records;
    return recs && Object.hasOwn(recs, key) ? recs[key] : undefined;
  };
  const entries = function* (opts?: {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }): IterableIterator<readonly [Descendant, Path]> {
    const out: Array<readonly [Descendant, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(n, p)) out.push([n, p] as const);
        if (isElementNode(n)) walk(n.children, p);
      }
    };
    walk(getProjChildren(opts?.root), []);
    if (opts?.reverse) out.reverse();
    yield* out;
  };
  const blocks = (opts?: {
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly root?: string;
  }): Array<readonly [ElementNode, Path]> => {
    const out: Array<readonly [ElementNode, Path]> = [];
    for (const [n, p] of entries({ root: opts?.root })) {
      if (isElementNode(n) && (!opts?.match || opts.match(n, p))) {
        out.push([n, p] as const);
      }
    }
    return out;
  };

  const nodes = overlayProxy(rawTx.nodes, {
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
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly root?: string;
    }) => blocks(opts)[0],
    blocks,
    byId: (id: string, root?: string) => {
      for (const [node, path] of blocks({ root })) {
        if (node.id === id) return { key: getNodeKey(node), node, path, root };
      }
      return undefined;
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
      if (typeof at === 'number' || typeof at === 'string') {
        for (const [n, p] of entries({ root })) {
          if (String(getNodeKey(n)) === String(at)) return [n, p] as const;
        }
      } else if (at && typeof at === 'object') {
        for (const [n, p] of entries({ root })) {
          if (n === at) return [n, p] as const;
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
  });

  const records = overlayProxy(rawTx.records, {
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
      if (id === undefined) return c;
      return c && isSafeObjectKey(id) && Object.hasOwn(c, id)
        ? c[id]
        : undefined;
    },
    has: (
      col: string | { readonly key?: string; readonly name?: string },
      id: string
    ) => {
      const c = resolveCol(col);
      return Boolean(
        c && isSafeObjectKey(id) && Object.hasOwn(c, id) && c[id] !== undefined
      );
    },
  });

  return overlayProxy(rawTx, {
    children: getProjChildren,
    getValue: getProjectedDoc,
    nodes,
    records,
    value: Object.assign(() => getProjectedDoc(), {
      get: () => getProjectedDoc(),
      replace: rawTx.value.replace,
    }),
  });
}

export function makeChangedSet(
  docChanged: boolean,
  selectionChanged: boolean,
  changedNodeKeys: readonly NodeKey[] = []
) {
  const keys = new Set<string>();
  if (docChanged) keys.add('document');
  if (selectionChanged) keys.add('selection');
  const frozenNodeKeys = Object.freeze([...changedNodeKeys]);
  return {
    document: docChanged,
    has: (k: string) => keys.has(k),
    hasAny: (...ks: string[]) => ks.some((k) => keys.has(k)),
    nodeKeys: () => frozenNodeKeys,
    selection: selectionChanged,
  };
}

export function collectChangedNodeKeys(
  session: InternalSession,
  steps: readonly Step[],
  afterValue: DocumentValue
): NodeKey[] {
  if (steps.length === 0) return [];
  const seen = new Set<NodeKey>();
  const addNodeAt = (path: Path, root?: string) => {
    if (path.length === 0) return;
    const node = getNodeAtDoc(afterValue, path, root);
    if (node) seen.add(session.getNodeKey(node));
  };
  for (const step of steps) {
    if (!isMeaningfulDocStep(step)) continue;
    switch (step.kind) {
      case 'spliceText':
      case 'setProps':
      case 'setLeafMarks':
      case 'splitNode':
      case 'joinNodes': {
        addNodeAt(step.path, step.root);
        break;
      }
      case 'spliceChildren': {
        if (step.path.length > 0) addNodeAt(step.path, step.root);
        for (let i = 0; i < step.insert.length; i += 1) {
          addNodeAt([...step.path, step.index + i], step.root);
        }
        break;
      }
      case 'moveNode': {
        addNodeAt(step.to, step.toRoot);
        break;
      }
      default: {
        break;
      }
    }
  }
  return [...seen];
}

export interface PluginCorrectionEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
    readonly node: Descendant;
    readonly path: Path;
    readonly root?: string;
    readonly tx: Transaction;
  }) => void;
  readonly normalize?: (ctx: {
    readonly editor: Editor;
    readonly tx: Transaction;
  }) => void;
  readonly pluginKey: string;
}

const dirtyPathKey = (root: string | undefined, path: Path): string =>
  `${root ?? ''}:${path.join(',')}`;

function collectDirtyCorrectionTargets(
  steps: readonly Step[],
  startIndex: number,
  endIndex: number
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  for (let i = startIndex; i < endIndex; i += 1) {
    const step = steps[i];
    if (!isMeaningfulDocStep(step)) continue;
    if (step.kind === 'moveNode' && step.from.length > 1) {
      dirty.push({
        path: step.from.slice(0, -1),
        root: step.fromRoot,
        subtree: false,
      });
    }
    const movedFromDirtySubtree = mapDirtyTargetsAcrossStep(dirty, step);
    switch (step.kind) {
      case 'spliceText':
      case 'setLeafMarks': {
        dirty.push({ path: step.path, root: step.root, subtree: false });
        break;
      }
      case 'setProps': {
        const typeChanged =
          (Object.hasOwn(step.next, 'type') &&
            !sameValue(step.prev.type, step.next.type)) ||
          (!Object.hasOwn(step.next, 'type') &&
            Object.hasOwn(step.prev, 'type') &&
            step.prev.type !== undefined);
        dirty.push({
          path: step.path,
          root: step.root,
          subtree: typeChanged,
        });
        break;
      }
      case 'spliceChildren': {
        if (step.path.length > 0) {
          dirty.push({ path: step.path, root: step.root, subtree: false });
        } else {
          if (step.removed.length > 0 && step.index > 0) {
            dirty.push({
              path: [step.index - 1],
              root: step.root,
              subtree: false,
            });
          }
          if (step.removed.length > 0 || step.insert.length > 0) {
            dirty.push({
              path: [step.index + step.insert.length],
              root: step.root,
              subtree: false,
            });
          }
        }
        for (let j = 0; j < step.insert.length; j += 1) {
          dirty.push({
            path: [...step.path, step.index + j],
            root: step.root,
            subtree: true,
          });
        }
        break;
      }
      case 'splitNode': {
        dirty.push({ path: step.path, root: step.root, subtree: false });
        dirty.push({
          path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
          root: step.root,
          subtree: false,
        });
        break;
      }
      case 'joinNodes': {
        dirty.push({
          path: [
            ...step.path.slice(0, -1),
            Math.max(0, (step.path.at(-1) ?? 1) - 1),
          ],
          root: step.root,
          subtree: true,
        });
        break;
      }
      case 'moveNode': {
        const fromParent = step.from.slice(0, -1);
        const toParent = step.to.slice(0, -1);
        const parentChanged =
          step.fromRoot !== step.toRoot || !pathEquals(fromParent, toParent);
        dirty.push({
          path: step.to,
          root: step.toRoot,
          subtree: movedFromDirtySubtree || parentChanged,
        });
        break;
      }
      case 'rootOp': {
        if (step.op === 'create') {
          dirty.push({ path: [], root: step.root, subtree: true });
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  return dirty;
}

function buildCorrectionQueue(
  docValue: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<{ path: Path; root: string | undefined } | null> {
  const queue: Array<{ path: Path; root: string | undefined } | null> = [];
  const queued = new Set<string>();
  const enqueue = (path: Path, root: string | undefined): void => {
    if (queue.length >= limit || path.length === 0) return;
    const key = dirtyPathKey(root, path);
    if (queued.has(key)) return;
    queued.add(key);
    queue.push({ path, root });
  };
  const walkSubtree = (
    node: Descendant,
    path: Path,
    root: string | undefined
  ): void => {
    if (queue.length >= limit) return;
    enqueue(path, root);
    if (isElementNode(node)) {
      for (
        let i = 0;
        i < node.children.length && queue.length < limit;
        i += 1
      ) {
        walkSubtree(node.children[i], [...path, i], root);
      }
    }
  };

  for (const target of targets) {
    if (queue.length >= limit) break;
    if (target.path.length === 0) {
      if (!target.subtree) continue;
      const list =
        target.root === undefined
          ? docValue.children
          : isSafeObjectKey(target.root) &&
              docValue.roots &&
              Object.hasOwn(docValue.roots, target.root)
            ? docValue.roots[target.root]
            : EMPTY_CHILDREN;
      for (let i = 0; i < list.length && queue.length < limit; i += 1) {
        walkSubtree(list[i], [i], target.root);
      }
      continue;
    }
    for (let len = 1; len < target.path.length; len += 1) {
      enqueue(target.path.slice(0, len), target.root);
    }
    const node = getNodeAtDoc(docValue, target.path, target.root);
    if (!node) continue;
    if (target.subtree) {
      walkSubtree(node, target.path, target.root);
    } else {
      enqueue(target.path, target.root);
    }
  }
  return queue;
}

function mapScopedPathAcrossStep(
  item: { readonly path: Path; readonly root: string | undefined },
  step: Step
): { path: Path; root: string | undefined } | null {
  const nextPath = mapPath(item.path, step, item.root);
  if (nextPath === null) return null;
  const nextRoot =
    step.kind === 'moveNode' &&
    step.fromRoot === item.root &&
    (pathEquals(item.path, step.from) || pathIsAncestor(step.from, item.path))
      ? step.toRoot
      : item.root;
  return { path: nextPath, root: nextRoot };
}

export function runPluginCorrections(
  runner: ReturnType<typeof createTransactionHandle>,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[]
): void {
  if (
    corrections.length === 0 ||
    !runner.getSteps().some(isMeaningfulDocStep)
  ) {
    return;
  }
  const MAX_CORRECTION_PASSES = 32;
  const MAX_VISITS_PER_PASS = 4096;
  let dirtyStepStart = 0;
  for (let pass = 0; pass < MAX_CORRECTION_PASSES; pass += 1) {
    const stepsBeforePass = runner.getSteps().length;
    const dirtyTargets = collectDirtyCorrectionTargets(
      runner.getSteps(),
      dirtyStepStart,
      stepsBeforePass
    );
    dirtyStepStart = stepsBeforePass;
    for (const entry of corrections) {
      const stepsBeforeEntry = runner.getSteps().length;
      if (entry.correct && dirtyTargets.length > 0) {
        const queue = buildCorrectionQueue(
          runner.getCurValue(),
          dirtyTargets,
          MAX_VISITS_PER_PASS
        );
        const visitedItems: Array<{ path: Path; root: string | undefined }> =
          [];
        const visitedKeys = new Set<string>();
        let stepCursor = runner.getSteps().length;
        let visits = 0;
        for (
          let qIdx = 0;
          qIdx < queue.length && visits < MAX_VISITS_PER_PASS;
          qIdx += 1
        ) {
          const allSteps = runner.getSteps();
          if (allSteps.length > stepCursor) {
            for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx += 1) {
              const st = allSteps[sIdx];
              for (let v = visitedItems.length - 1; v >= 0; v -= 1) {
                const mapped = mapScopedPathAcrossStep(visitedItems[v], st);
                if (mapped === null) visitedItems.splice(v, 1);
                else visitedItems[v] = mapped;
              }
              for (let r = qIdx; r < queue.length; r += 1) {
                const item = queue[r];
                if (item) queue[r] = mapScopedPathAcrossStep(item, st);
              }
              if (st.kind === 'splitNode') {
                queue.push({
                  path: [...st.path.slice(0, -1), (st.path.at(-1) ?? 0) + 1],
                  root: st.root,
                });
              } else if (st.kind === 'spliceChildren' && st.insert.length > 0) {
                for (let j = 0; j < st.insert.length; j += 1) {
                  queue.push({
                    path: [...st.path, st.index + j],
                    root: st.root,
                  });
                }
              }
            }
            visitedKeys.clear();
            for (const vItem of visitedItems) {
              visitedKeys.add(dirtyPathKey(vItem.root, vItem.path));
            }
            stepCursor = allSteps.length;
          }
          const curItem = queue[qIdx];
          if (!curItem) continue;
          const curKey = dirtyPathKey(curItem.root, curItem.path);
          if (visitedKeys.has(curKey)) continue;
          const liveNode = getNodeAtDoc(
            runner.getCurValue(),
            curItem.path,
            curItem.root
          );
          if (!liveNode) continue;
          visitedKeys.add(curKey);
          visitedItems.push(curItem);
          visits += 1;
          entry.correct({
            editor,
            entry: [liveNode, curItem.path],
            node: liveNode,
            path: curItem.path,
            ...(curItem.root !== undefined ? { root: curItem.root } : {}),
            tx: runner.txHandle,
          });
        }
      }
      if (entry.normalize) {
        entry.normalize({ editor, tx: runner.txHandle });
      }
      const allStepsAfterEntry = runner.getSteps();
      if (
        allStepsAfterEntry.length > stepsBeforeEntry &&
        dirtyTargets.length > 0
      ) {
        for (
          let sIdx = stepsBeforeEntry;
          sIdx < allStepsAfterEntry.length;
          sIdx += 1
        ) {
          const st = allStepsAfterEntry[sIdx];
          if (!isMeaningfulDocStep(st)) continue;
          const movedFromDirtySubtree = mapDirtyTargetsAcrossStep(
            dirtyTargets,
            st
          );
          if (st.kind === 'moveNode' && movedFromDirtySubtree) {
            dirtyTargets.push({
              path: st.to,
              root: st.toRoot,
              subtree: true,
            });
          }
        }
      }
    }
    const addedSteps = runner.getSteps().slice(stepsBeforePass);
    if (!addedSteps.some(isMeaningfulDocStep)) {
      break;
    }
  }
}

/** Returns the true raw canonical document value, unwrapping any EditorView facade. */
export function getRawDocumentValue(editor: Editor): DocumentValue {
  const controls = EDITOR_INTERNALS.get(editor);
  return controls ? controls.getRawSession().valueRef : editor.read.value();
}

/** Returns the true underlying DocumentSession ID, unwrapping any static EditorView facade. */
export function getRawSessionId(editor: Editor): string {
  const controls = EDITOR_INTERNALS.get(editor);
  return controls ? controls.getRawSession().id : editor.getSession().id;
}
