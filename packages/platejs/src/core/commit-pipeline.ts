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
import type { CompiledExtensions } from './extension';
import { getOrInit, isObj, nonEmptyString } from './plugin-utils';
import type { CompiledKit } from './plugins';
import {
  runPluginCorrectionsRich,
  validateStepsSchemaPropsRich,
} from './plugins-rich';
import {
  type CapabilitySlot,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
  AuthoredPolicyPort,
  type PortToken,
} from './ports';
import { valueGet } from './queries/roots';
import { applyTreePropertyDefaults, type CompiledSchema } from './schema';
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

export const hasActiveReadProjection = (
  kit: Pick<CompiledKit, 'capabilities' | 'hookMask'> & {
    readonly stages?: { readonly project: CompiledKit['capabilities'] };
  },
  getPort: <T>(token: PortToken<T>) => T | undefined
): boolean =>
  (kit.hookMask & HOOK_PROJECT_READ) !== 0 &&
  (kit.stages?.project ?? kit.capabilities).some(
    (cap) =>
      (cap.hookMask & HOOK_PROJECT_READ) !== 0 &&
      (cap.id !== AUTHORED_CAPABILITY_ID ||
        (
          getPort(AuthoredPolicyPort) as
            | { readonly getViewMode?: () => string }
            | undefined
        )?.getViewMode?.() !== 'raw')
  );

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
  readonly getExtensions?: () => CompiledExtensions;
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

export const SURFACE_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<object, EditorSurfaceRuntime>();

const walkProto = <T>(
  map: WeakMap<object, T>,
  target: object | null | undefined
): T | undefined => {
  for (let cur = target; cur; cur = Object.getPrototypeOf(cur)) {
    const hit = map.get(cur);
    if (hit) return hit;
  }
  return undefined;
};

export function getSurfaceRuntime(
  target: object | null | undefined
): EditorSurfaceRuntime | undefined {
  return walkProto(SURFACE_RUNTIMES, target);
}

export const READ_NODE_LOOKUPS =
  /*#__PURE__*/
  new WeakMap<
    object,
    (
      at: unknown,
      root?: string,
      idOnly?: boolean
    ) =>
      | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
      | undefined
  >();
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

export { findElement } from './schema';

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

/** Per-session live recorded steps accessor for input rules. */
export const inputSteps =
  /*#__PURE__*/
  new WeakMap<object, () => readonly Step[]>();

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema,
  report?: (property: string) => void
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  return validateStepsSchemaPropsRich(steps, afterValue, schema, report);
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
    if (rid && !rawById.has(rid)) rawById.set(rid, r);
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
    const pid = getNodeId(p);
    let matched: Descendant | undefined =
      origin && rawSet.has(origin) && !claimed.has(origin)
        ? (origin as Descendant)
        : pid
          ? rawById.get(pid)
          : undefined;
    if (matched && !compat(matched, p) && matched !== origin) {
      matched = undefined;
    }
    if (!matched && sameLen) {
      const r = rawList[i];
      const rid = getNodeId(r);
      if ((!rid || !pid || rid === pid) && compat(r, p)) matched = r;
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

export function runPluginCorrections(
  runner: TxDraft,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[],
  forceFullRepair = false
): void {
  if (corrections.length) {
    runPluginCorrectionsRich(runner, editor, corrections, forceFullRepair);
  }
}

/** Returns the true raw canonical document value, unwrapping any EditorView facade (closed when destroyed). */
export function getRawDocumentValue(editor: Editor): DocumentValue {
  const c = walkProto(EDITOR_INTERNALS, editor);
  return c
    ? c.isDestroyed()
      ? DESTROYED_DOC_VALUE
      : c.getRawSession().valueRef
    : valueGet(editor);
}

/** Returns the true underlying session object, unwrapping any EditorView facade. */
export function getRawSession(editor: Editor): object {
  return (
    walkProto(EDITOR_INTERNALS, editor)?.getRawSession() ?? editor.getSession()
  );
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

const resolveProperty =
  /*#__PURE__*/
  Symbol('resolvePluginProperty');
const pluginPrototypes =
  /*#__PURE__*/
  new WeakMap<CompiledKit, Map<object, object>>();

export const withPluginProperties = <T extends object>(
  surface: T,
  resolve: (key: string) => unknown
): T => Object.defineProperty(surface, resolveProperty, { get: () => resolve });

/** Rebinding the prototype also drops getters for plugins removed from a kit. */
export function refreshPluginProperties<T extends object | null | undefined>(
  surface: T,
  kit: CompiledKit
): T {
  if (!surface || !Object.hasOwn(surface, resolveProperty)) return surface;
  const base =
    typeof surface === 'function'
      ? Object.getPrototypeOf(withPluginProperties)
      : Object.prototype;
  const prototypes = getOrInit(
    pluginPrototypes,
    kit,
    () => new Map<object, object>()
  );
  const prototype = getOrInit(prototypes, base, () => {
    const next = Object.create(base) as object;
    for (const key of kit.pluginsByKey.keys()) {
      if (key in base || key === 'then' || key === 'toJSON') continue;
      Object.defineProperty(next, key, {
        get(this: { [resolveProperty]: (name: string) => unknown }) {
          return this[resolveProperty](key);
        },
      });
    }
    return next;
  });
  Object.setPrototypeOf(surface, prototype);
  return surface;
}
