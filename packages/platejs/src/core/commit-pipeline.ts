import { snapshotReader } from './chunk-list';
import {
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathEquals,
  pathStartsWith,
  sameValue,
} from './clone';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import { getOrInit, isObj, nonEmptyString } from './plugin-utils';
import {
  type CapabilitySlot,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
} from './ports';
import { applyTreePropertyDefaults, type CompiledSchema } from './schema';
import { findElement } from './schema-content';
import { type InternalSession, isDocumentSession } from './session';
import { advanceTarget } from './step-mapping';
import { getNodeAtDoc } from './steps';
import type { RootVisitor, Transaction, TxDraft } from './tx-types';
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
  ReadView,
  Selection,
  Step,
} from './types';
import { isElementNode } from './types';

const { freeze } = Object;
export const EMPTY_CHILDREN: readonly Descendant[] =
  /*#__PURE__*/
  freeze([]);
export const EMPTY_STEPS: readonly Step[] =
  /*#__PURE__*/
  freeze([]);
export const EMPTY_META: Readonly<Record<string, unknown>> =
  /*#__PURE__*/
  freeze({});
export const EMPTY_RECORDS: ReadView['records'] =
  /*#__PURE__*/
  freeze({});
export const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  /*#__PURE__*/
  freeze({});
export const DESTROYED_READ_VIEW: ReadView =
  /*#__PURE__*/
  freeze({
    children: EMPTY_CHILDREN,
    meta: EMPTY_META,
    records: EMPTY_RECORDS,
    roots: EMPTY_ROOTS,
    selection: null,
    storedMarks: null,
  });
export const DESTROYED_DOC_VALUE: DocumentValue =
  /*#__PURE__*/
  freeze({
    children: EMPTY_CHILDREN,
  });
export const AUTHORED_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.authored');

export function unwrapParentEditor(ed: Editor): Editor {
  let c = ed;
  for (let i = 0; i < 16; i += 1) {
    const p = EDITOR_INTERNALS.get(c)?.parentEditor;
    if (!p || p === c) break;
    c = p;
  }
  return c;
}

interface EditorViewStatePatch {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
}

export interface TxProjectorContext {
  readonly projectView: (
    doc: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<Record<string, unknown>> | null
  ) => ReadView;
  readonly txEditor?: Editor;
  readonly wrap: ProjectedTxWrapper;
}

export interface EditorInternalControls {
  readonly activeEffectCount?: () => number | undefined;
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  dispatchCommand?: (
    tx: Transaction,
    command: unknown,
    input?: unknown
  ) => boolean;
  readonly getActiveProjectionMode?: () => 'accepted' | 'proposed' | undefined;
  readonly getActiveTransaction?: () => Transaction | null;
  readonly getLastRefusal?: () => unknown;
  readonly getRawSession: () => InternalSession;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScopeChain?: () => readonly CoreEditorViewScope[];
  readonly historyMetaStack?: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly isDestroyed: () => boolean;
  readonly isDryRun: () => boolean;
  readonly isReadOnly?: (ignoreHost?: unknown) => boolean;
  readonly isReadOnlyGuarded: () => boolean;
  readonly isView?: boolean;
  readonly notifyViewState?: () => void;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly queuedCommits?: () => readonly Commit[];
  readonly registerAdmissionCheck?: (check: EditorAdmissionCheck) => () => void;
  readonly retireView?: () => void;
  retiring?: boolean;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly runReadTransaction: <T>(
    source: Editor,
    fn: (tx: Transaction) => T
  ) => T;
  readonly runWithAdmissionCheck: <T>(
    check: EditorAdmissionCheck,
    fn: () => T
  ) => T;
  readonly runWithTxProjector: <T>(
    projector: TxProjectorContext,
    fn: () => T
  ) => T;
  readonly setViewFlags: (patch: EditorViewStatePatch) => void;
  readonly subscribeChange: (
    event: 'nodeChange' | 'textChange',
    listener: (commit: Commit) => void
  ) => () => void;
  readonly subscribeViewState: (listener: () => void) => () => void;
}

/** Sessions whose caller handles admission refusals through update.result. */
export const resultSessions =
  /*#__PURE__*/
  new WeakSet<object>();
export const localAnnotationChecks =
  /*#__PURE__*/
  new WeakMap<Editor, (draft: CommitDraft) => boolean>();

export interface EditorSurfaceRuntime {
  readonly allowReadOnlyLensTx?: boolean;
  readonly canAnnotate?: () => boolean;
  readonly getDocValue: () => DocumentValue;
  readonly getEditor: () => Editor;
  readonly getHistoryPort: () =>
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined;
  readonly getLastCommit: () => Commit | null;
  readonly getLastRefusal?: () => unknown;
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

export const commandTransactions =
  /*#__PURE__*/
  new WeakMap<Transaction['effects'], (tx: Transaction) => void>();
export const EDITOR_INTERNALS =
  /*#__PURE__*/
  new WeakMap<Editor, EditorInternalControls>();
const readOnlyBypass =
  /*#__PURE__*/
  new WeakSet<object>();

/** Executes `fn` with an unforgeable internal readOnly bypass bound to `target`'s session. */
export function runWithInternalReadOnlyBypass<T>(
  target: Editor | InternalSession,
  fn: () => T
): T {
  const key: object = isDocumentSession(target)
    ? target
    : (EDITOR_INTERNALS.get(target)?.getRawSession() ?? target);
  if (readOnlyBypass.has(key)) return fn();
  readOnlyBypass.add(key);
  try {
    return fn();
  } finally {
    readOnlyBypass.delete(key);
  }
}

export const isInternalReadOnlyBypassActive = (session: InternalSession) =>
  readOnlyBypass.has(session);

const defineMetadataProp = (
  target: Record<string, unknown>,
  value: Readonly<Record<string, unknown>>
) =>
  Object.defineProperty(target, 'metadata', {
    configurable: true,
    enumerable: false,
    value,
    writable: false,
  });

const hasKeys = (obj: object | undefined) =>
  Boolean(obj && Object.keys(obj).length);

export const nextSiblingPath = (path: Path): Path => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + 1,
];

export const getDocRootNodes = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  root: string | undefined
): readonly Descendant[] =>
  root === undefined
    ? doc.children
    : isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : EMPTY_CHILDREN;

export function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  if (!hasKeys(doc.meta) || Object.hasOwn(doc, 'metadata')) return doc;
  const wrapped: Record<string, unknown> = { meta: doc.meta };
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get: snapshotReader(() => doc.children),
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  if (doc.meta) defineMetadataProp(wrapped, doc.meta);
  return wrapped as unknown as DocumentValue;
}

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const doc: Record<string, unknown> = {
    children: v.children,
    ...(hasKeys(v.roots) ? { roots: v.roots } : {}),
    ...(hasKeys(v.records) ? { records: v.records } : {}),
    ...(hasKeys(v.meta) ? { meta: v.meta } : {}),
  };
  if (hasKeys(v.meta)) defineMetadataProp(doc, v.meta);
  return doc as unknown as DocumentValue;
}

export function normalizeInitialMetadata(
  initial: DocumentValue | InternalSession | readonly Descendant[]
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(initial) || Array.isArray(initial) || !isObj(initial)) {
    return initial;
  }
  const docVal = initial as DocumentValue;
  const meta = (
    initial as { readonly metadata?: Readonly<Record<string, unknown>> }
  ).metadata;
  return isObj(meta) && !docVal.meta ? { ...docVal, meta } : initial;
}

export function applyDocumentPropertyDefaults(
  initial: DocumentValue | InternalSession | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | InternalSession | readonly Descendant[] {
  return !schema.hasPropertyDefaults ||
    !schema.applyNodePropertyDefaults ||
    isDocumentSession(initial)
    ? initial
    : mapInitialTrees(initial, (nodes) =>
        applyTreePropertyDefaults(nodes, schema)
      );
}

export function mapInitialTrees(
  initial: DocumentValue | readonly Descendant[],
  transform: (nodes: readonly Descendant[]) => readonly Descendant[],
  skipInvalidRoots = false
): DocumentValue | readonly Descendant[] {
  if (Array.isArray(initial)) return transform(initial);
  if (!isObj(initial) || !('children' in initial)) return initial;
  const doc = initial as DocumentValue;
  const nextChildren = transform(doc.children);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (isObj(doc.roots)) {
    const roots = doc.roots as Record<string, readonly Descendant[]>;
    for (const [k, list] of Object.entries(roots)) {
      if (skipInvalidRoots && !Array.isArray(list)) continue;
      const next = transform(list);
      if (next !== list) (nextRoots ??= { ...roots })[k] = next;
    }
  }
  return nextChildren === doc.children && !nextRoots
    ? doc
    : {
        ...doc,
        children: nextChildren,
        ...(nextRoots ? { roots: nextRoots } : {}),
      };
}

export { findElement } from './schema-content';

export function visitRootRefs(
  nodes: readonly Descendant[],
  visit: RootVisitor,
  owner?: string,
  includeContentRoots = false,
  prefix: Path = []
): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path = [...prefix, i];
    for (const refs of includeContentRoots
      ? [node.childRoots, node.contentRoots]
      : [node.childRoots]) {
      if (!isObj(refs)) continue;
      for (const [slot, ref] of Object.entries(refs)) {
        if (typeof ref === 'string' && visit(ref, node, slot, owner, path)) {
          return true;
        }
      }
    }
    if (
      node.children.length &&
      visitRootRefs(node.children, visit, owner, includeContentRoots, path)
    ) {
      return true;
    }
  }
  return false;
}

export function visitAllRootRefs(
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, unknown>> | undefined,
  visit: RootVisitor,
  includeContentRoots = false
): boolean {
  if (visitRootRefs(nodes, visit, undefined, includeContentRoots)) return true;
  if (roots) {
    for (const [name, list] of Object.entries(roots)) {
      if (
        Array.isArray(list) &&
        visitRootRefs(list, visit, name, includeContentRoots)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function findRootOwner(
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  rootName: string,
  slotsByType?: ReadonlyMap<string, ReadonlySet<string>>
): { ownerType: string; slot: string } | null {
  let found: { ownerType: string; slot: string } | null = null;
  visitAllRootRefs(doc.children, doc.roots, (ref, node, slot, owner) => {
    if (owner === rootName || ref !== rootName) return false;
    if (slotsByType && !slotsByType.get(node.type)?.has(slot)) return false;
    found = { ownerType: node.type, slot };
    return true;
  });
  return found;
}

type ScopedPath = [path: Path, root: string | undefined];
type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];

export function mapDirtyTargetsAcrossStep(
  dirty: DirtyTarget[],
  step: Step,
  splitTarget = true
): boolean {
  if (
    !dirty.length ||
    (step.kind !== 'spliceChildren' &&
      step.kind !== 'splitNode' &&
      step.kind !== 'joinNodes' &&
      step.kind !== 'moveNode' &&
      step.kind !== 'rootOp')
  ) {
    return false;
  }
  let moved = false;
  for (let i = dirty.length - 1; i >= 0; i--) {
    const t = dirty[i];
    if (
      step.kind === 'moveNode' &&
      t[2] &&
      t[1] === step.fromRoot &&
      pathStartsWith(step.from, t[0])
    ) {
      moved = true;
    }
    if (!t[0].length) {
      if (step.kind === 'rootOp' && step.root === t[1]) dirty.splice(i, 1);
    } else if (
      splitTarget &&
      step.kind === 'splitNode' &&
      step.root === t[1] &&
      pathEquals(t[0], step.path)
    ) {
      dirty.push([nextSiblingPath(step.path), t[1], t[2]]);
    } else if (!advanceTarget(t, step)) {
      dirty.splice(i, 1);
    }
  }
  return moved;
}

function collectDirtyTargetsFromSteps(
  steps: readonly Step[],
  startIndex: number,
  endIndex: number,
  forCorrections: boolean
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  const add = (path: Path, root: string | undefined, subtree = false) =>
    dirty.push([path, root, subtree]);
  const addNeighbors = (
    idx: number,
    right: number,
    root: string | undefined
  ) => {
    if (idx > 0) add([idx - 1], root);
    add([right], root);
  };
  for (let i = startIndex; i < endIndex; i++) {
    const s = steps[i];
    if (forCorrections && !isMeaningfulDocStep(s)) continue;
    if (forCorrections && s.kind === 'moveNode') {
      if (s.from.length > 1) add(s.from.slice(0, -1), s.fromRoot);
      else if (s.from.length === 1) {
        addNeighbors(s.from[0], s.from[0] + 1, s.fromRoot);
      }
    }
    const movedSub = mapDirtyTargetsAcrossStep(dirty, s);
    if (s.kind === 'spliceText' || s.kind === 'setLeafMarks') {
      if (forCorrections) add(s.path, s.root);
    } else if (s.kind === 'setProps') {
      add(
        s.path,
        s.root,
        forCorrections && !sameValue(s.prev.type, s.next.type)
      );
    } else if (s.kind === 'spliceChildren') {
      if (forCorrections) {
        if (s.path.length) add(s.path, s.root);
        else if (s.removed.length || s.insert.length) {
          addNeighbors(s.index, s.index + s.insert.length, s.root);
        }
      }
      for (let j = 0; j < s.insert.length; j++) {
        add([...s.path, s.index + j], s.root, true);
      }
    } else if (s.kind === 'splitNode') {
      if (forCorrections) add(s.path, s.root);
      add(
        nextSiblingPath(s.path),
        s.root,
        forCorrections && Boolean(s.props && 'type' in s.props)
      );
    } else if (s.kind === 'joinNodes' && forCorrections) {
      add(
        [...s.path.slice(0, -1), Math.max(0, (s.path.at(-1) ?? 1) - 1)],
        s.root,
        true
      );
    } else if (s.kind === 'moveNode') {
      const movedParent =
        forCorrections &&
        (s.fromRoot !== s.toRoot ||
          !pathEquals(s.from.slice(0, -1), s.to.slice(0, -1)));
      if (forCorrections || s.fromRoot !== s.toRoot || movedSub) {
        add(s.to, s.toRoot, forCorrections ? movedSub || movedParent : true);
        if (forCorrections && s.to.length === 1) {
          addNeighbors(s.to[0], s.to[0] + 1, s.toRoot);
        }
      }
    } else if (s.kind === 'rootOp' && s.op === 'create') {
      add([], s.root, true);
    }
  }
  return dirty;
}

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema,
  report?: (property: string) => void
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validator = schema.validateNodeProps;
  const seen = new Set<ElementNode>();
  const invalid = (node: ElementNode) =>
    seen.has(node)
      ? null
      : (seen.add(node), validator(node, report) ? null : node);
  for (const [path, root, subtree] of collectDirtyTargetsFromSteps(
    steps,
    0,
    steps.length,
    false
  )) {
    if (!path.length) {
      if (findElement(getDocRootNodes(afterValue, root), invalid)) return false;
    } else {
      const node = getNodeAtDoc(afterValue, path, root);
      if (
        isElementNode(node) &&
        (invalid(node) || (subtree && findElement(node.children, invalid)))
      ) {
        return false;
      }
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
    return (
      Object.keys(step.next).some(
        (k) => !sameValue(step.prev[k], step.next[k])
      ) ||
      Object.keys(step.prev).some(
        (k) => !Object.hasOwn(step.next, k) && step.prev[k] !== undefined
      )
    );
  }
  return (
    step.kind !== 'spliceText' ||
    Boolean(step.insert.length || step.removed.length)
  );
}

const getNodeId = (node: Descendant) =>
  nonEmptyString((node as { readonly id?: unknown }).id) ?? null;

function preserveProjectedNodeKeys(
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
  const claimed = new Set<object>();
  const sameLen = rawList.length === projList.length;
  const compat = (a: Descendant, b: Descendant) =>
    !claimed.has(a) &&
    isElementNode(a) === isElementNode(b) &&
    (!isElementNode(a) || a.type === (b as ElementNode).type);

  for (let i = 0; i < projList.length; i++) {
    const p = projList[i];
    if (rawSet.has(p)) {
      claimed.add(p);
      continue;
    }
    const origin = getProjectedNodeOrigin(p);
    let matched: Descendant | undefined =
      origin && rawSet.has(origin) && !claimed.has(origin)
        ? (origin as Descendant)
        : undefined;
    const pid = matched ? null : getNodeId(p);
    if (!matched && pid !== null) {
      const byId = rawById.get(pid);
      if (byId && compat(byId, p)) matched = byId;
    }
    if (!matched && sameLen) {
      const r = rawList[i];
      const rid = getNodeId(r);
      if ((rid === null || pid === null || rid === pid) && compat(r, p)) {
        matched = r;
      }
    }
    if (!matched) continue;
    claimed.add(matched);
    preserve(matched, p);
    if (isElementNode(matched) && isElementNode(p)) {
      preserveProjectedNodeKeys(matched.children, p.children, preserve);
    }
  }
}

const isProjectCap = (
  cap: CapabilitySlot<any, any>,
  skip?: ReadonlySet<symbol>
) => (cap.hookMask & HOOK_PROJECT_READ) !== 0 && !skip?.has(cap.id);

const activeProjectReadCaps =
  /*#__PURE__*/
  new WeakMap<InternalSession, Set<symbol>>();

export function runReadProjectionCaps(
  session: InternalSession,
  view: ReadView,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  if (!isDocumentSession(session)) return view;
  const active = getOrInit(
    activeProjectReadCaps,
    session,
    () => new Set<symbol>()
  );
  let cur = view;
  for (const cap of caps) {
    if (active.has(cap.id) || !isProjectCap(cap, skipCapIds)) continue;
    const inst = session.capabilityInstances.get(cap.id);
    if (!inst?.projectRead) continue;
    active.add(cap.id);
    try {
      cur = inst.projectRead(cur);
    } finally {
      active.delete(cap.id);
    }
  }
  return cur;
}

export function preserveDocProjectedNodeKeys(
  rawValue: DocumentValue,
  view: ReadView,
  copyNodeKey: (prev: object, next: object) => void
): void {
  preserveProjectedNodeKeys(rawValue.children, view.children, copyNodeKey);
  if (rawValue.roots && view.roots) {
    for (const [rKey, children] of Object.entries(view.roots)) {
      if (Object.hasOwn(rawValue.roots, rKey)) {
        preserveProjectedNodeKeys(rawValue.roots[rKey], children, copyNodeKey);
      }
    }
  }
}

export function projectSessionReadView(
  session: InternalSession,
  rawValue: DocumentValue,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  hookMask: number,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  const baseView = {
    meta: rawValue.meta ?? EMPTY_META,
    records: rawValue.records ?? EMPTY_RECORDS,
    roots: rawValue.roots ?? EMPTY_ROOTS,
    selection: session.selection,
    storedMarks: session.storedMarks,
  };
  if (
    (hookMask & HOOK_PROJECT_READ) === 0 ||
    !caps.some((c) => isProjectCap(c, skipCapIds))
  ) {
    return Object.defineProperty(baseView as ReadView, 'children', {
      configurable: true,
      enumerable: true,
      get: () => rawValue.children,
    });
  }
  const view = runReadProjectionCaps(
    session,
    { ...baseView, children: rawValue.children },
    caps,
    skipCapIds
  );
  preserveDocProjectedNodeKeys(rawValue, view, session.copyNodeKey);
  return view;
}

export function unwrapProjectionOrigin(node: object): object {
  let cur = node;
  for (let d = 0; d < 16; d++) {
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return cur;
}

export type ProjectedTxWrapper = (
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<Record<string, unknown>> | null,
  projectView: TxProjectorContext['projectView'],
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  txEditor?: Editor
) => Transaction;

export function collectChangedNodeKeys(
  session: InternalSession,
  steps: readonly Step[],
  afterValue: DocumentValue
): NodeKey[] {
  if (!steps.length) return [];
  const seen = new Set<NodeKey>();
  const add = (path: Path, root?: string) => {
    const node = path.length ? getNodeAtDoc(afterValue, path, root) : null;
    if (node) seen.add(session.getNodeKey(node));
  };
  for (const step of steps) {
    if (!isMeaningfulDocStep(step)) continue;
    if (step.kind === 'moveNode') add(step.to, step.toRoot);
    else if (step.kind === 'spliceChildren') {
      add(step.path, step.root);
      for (let i = 0; i < step.insert.length; i++) {
        add([...step.path, step.index + i], step.root);
      }
    } else if ('path' in step) add(step.path, step.root);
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

const dirtyPathKey = (root: string | undefined, path: Path) =>
  `${root ?? ''}:${path.join(',')}`;

function buildCorrectionQueue(
  docValue: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<ScopedPath | null> {
  const queue: Array<ScopedPath | null> = [];
  const queued = new Set<string>();
  const enqueue = (path: Path, root: string | undefined) => {
    if (queue.length >= limit || !path.length) return;
    const key = dirtyPathKey(root, path);
    if (!queued.has(key)) {
      queued.add(key);
      queue.push([path, root]);
    }
  };
  const walk = (node: Descendant, path: Path, root: string | undefined) => {
    if (queue.length >= limit) return;
    enqueue(path, root);
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length && queue.length < limit; i++) {
        walk(node.children[i], [...path, i], root);
      }
    }
  };
  for (const [path, root, subtree] of targets) {
    if (queue.length >= limit) break;
    if (!path.length) {
      if (subtree) {
        const list = getDocRootNodes(docValue, root);
        for (let i = 0; i < list.length && queue.length < limit; i++) {
          walk(list[i], [i], root);
        }
      }
      continue;
    }
    for (let len = 1; len < path.length; len++) {
      enqueue(path.slice(0, len), root);
    }
    const node = getNodeAtDoc(docValue, path, root);
    if (node) {
      if (subtree) walk(node, path, root);
      else enqueue(path, root);
    }
  }
  return queue;
}

export function runPluginCorrections(
  runner: TxDraft,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[],
  forceFullRepair = false
): void {
  const allSteps = runner.recordedSteps;
  const hasMeaningful = (from: number) => {
    for (let i = from; i < allSteps.length; i++) {
      if (isMeaningfulDocStep(allSteps[i])) return true;
    }
    return false;
  };
  if (!corrections.length || (!forceFullRepair && !hasMeaningful(0))) return;
  const MAX_VISITS = 4096;
  let dirtyStepStart = 0;
  for (let pass = 0; pass < 32; pass++) {
    const stepsBeforePass = allSteps.length;
    const dirtyTargets: DirtyTarget[] =
      pass === 0 && forceFullRepair
        ? [
            [[], undefined, true],
            ...Object.keys(runner.curValue.roots ?? {}).map(
              (r): DirtyTarget => [[], r, true]
            ),
          ]
        : collectDirtyTargetsFromSteps(
            allSteps,
            dirtyStepStart,
            stepsBeforePass,
            true
          );
    dirtyStepStart = stepsBeforePass;
    for (const entry of corrections) {
      const stepsBeforeEntry = allSteps.length;
      if (entry.correct && dirtyTargets.length) {
        const queue = buildCorrectionQueue(
          runner.curValue,
          dirtyTargets,
          MAX_VISITS
        );
        const visited: ScopedPath[] = [];
        const visitedKeys = new Set<string>();
        let stepCursor = allSteps.length;
        for (
          let qIdx = 0, visits = 0;
          qIdx < queue.length && visits < MAX_VISITS;
          qIdx++
        ) {
          if (allSteps.length > stepCursor) {
            for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx++) {
              const st = allSteps[sIdx];
              for (let v = visited.length - 1; v >= 0; v--) {
                if (!advanceTarget(visited[v], st)) visited.splice(v, 1);
              }
              for (let r = qIdx; r < queue.length; r++) {
                const item = queue[r];
                if (item && !advanceTarget(item, st)) queue[r] = null;
              }
              if (st.kind === 'splitNode') {
                queue.push([nextSiblingPath(st.path), st.root]);
              } else if (st.kind === 'spliceChildren') {
                for (let j = 0; j < st.insert.length; j++) {
                  queue.push([[...st.path, st.index + j], st.root]);
                }
              }
            }
            visitedKeys.clear();
            for (const [vp, vr] of visited) {
              visitedKeys.add(dirtyPathKey(vr, vp));
            }
            stepCursor = allSteps.length;
          }
          const curItem = queue[qIdx];
          if (!curItem) continue;
          const [curPath, curRoot] = curItem;
          const curKey = dirtyPathKey(curRoot, curPath);
          if (visitedKeys.has(curKey)) continue;
          const liveNode = getNodeAtDoc(runner.curValue, curPath, curRoot);
          if (!liveNode) continue;
          visitedKeys.add(curKey);
          visited.push(curItem);
          visits += 1;
          entry.correct({
            editor,
            entry: [liveNode, curPath],
            node: liveNode,
            path: curPath,
            ...(curRoot !== undefined ? { root: curRoot } : {}),
            tx: runner.txHandle,
          });
        }
      }
      entry.normalize?.({ editor, tx: runner.txHandle });
      if (allSteps.length > stepsBeforeEntry && dirtyTargets.length) {
        for (let sIdx = stepsBeforeEntry; sIdx < allSteps.length; sIdx++) {
          const st = allSteps[sIdx];
          if (
            isMeaningfulDocStep(st) &&
            mapDirtyTargetsAcrossStep(dirtyTargets, st) &&
            st.kind === 'moveNode'
          ) {
            dirtyTargets.push([st.to, st.toRoot, true]);
          }
        }
      }
    }
    if (!hasMeaningful(stepsBeforePass)) break;
  }
}

/** Returns the true raw canonical document value, unwrapping any EditorView facade (closed when destroyed). */
export function getRawDocumentValue(editor: Editor): DocumentValue {
  const c = EDITOR_INTERNALS.get(editor);
  if (c) {
    return c.isDestroyed() ? DESTROYED_DOC_VALUE : c.getRawSession().valueRef;
  }
  return editor.read.value();
}

/** Returns the true underlying session object, unwrapping any EditorView facade. */
export function getRawSession(editor: Editor): object {
  return EDITOR_INTERNALS.get(editor)?.getRawSession() ?? editor.getSession();
}

export interface BranchSourceMeta {
  readonly isProjectedView: boolean;
  readonly sourceSessionId: string;
}

const BRANCH_SOURCE_META =
  /*#__PURE__*/
  new WeakMap<Editor, BranchSourceMeta>();

export function setBranchSourceMeta(
  branch: Editor,
  meta: BranchSourceMeta
): void {
  BRANCH_SOURCE_META.set(branch, meta);
}

export function getBranchSourceMeta(
  branch: Editor
): BranchSourceMeta | undefined {
  return BRANCH_SOURCE_META.get(branch);
}

export function clearBranchSourceMeta(branch: Editor): void {
  BRANCH_SOURCE_META.delete(branch);
}
