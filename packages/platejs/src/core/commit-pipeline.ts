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
import type { CompiledPlugins } from './plugin-core';
import { getOrInit, isObj, nonEmptyString } from './plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  HOOK_PROJECT_READ,
  type PortToken,
} from './ports';
import { valueGet } from './queries/roots';
import type { CompiledSchema } from './schema';
import {
  DESTROYED_DOC_VALUE,
  type InternalSession,
  isDocumentSession,
} from './session';
import { advanceTarget } from './step-mapping';
import { getNodeAtDoc } from './steps';
import { walkProto } from './surface-runtime';
import type { RootVisitor, Transaction, TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  ReadView,
  Selection,
  Step,
} from './types';
import { isElementNode } from './types';

const { entries: objEntries, freeze, hasOwn, keys: objKeys } = Object;
export const EMPTY_CHILDREN: readonly Descendant[] =
  /*#__PURE__*/
  freeze([]);
export const EMPTY_STEPS: readonly Step[] =
  EMPTY_CHILDREN as unknown as readonly Step[];
export const EMPTY_META: Readonly<Record<string, unknown>> =
  /*#__PURE__*/
  freeze({});
export const EMPTY_RECORDS: ReadView['records'] =
  EMPTY_META as ReadView['records'];
export const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  EMPTY_META as Readonly<Record<string, readonly Descendant[]>>;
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
export { DESTROYED_DOC_VALUE };
export const AUTHORED_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.authored');

export const hasActiveReadProjection = (
  capabilities: ReadonlyArray<CapabilitySlot<any, any>>,
  hookMask: number,
  getPort: <T>(token: PortToken<T>) => T | undefined
): boolean =>
  (hookMask & HOOK_PROJECT_READ) !== 0 &&
  capabilities.some(
    (cap) =>
      (cap.hookMask & HOOK_PROJECT_READ) !== 0 &&
      (cap.id !== AUTHORED_CAPABILITY_ID ||
        (
          getPort(AuthoredPolicyPort) as
            | { readonly getViewMode?: () => string }
            | undefined
        )?.getViewMode?.() !== 'raw')
  );

const unwrapChain = <T extends object>(
  start: T,
  step: (cur: T) => T | undefined
): T => {
  let cur = start;
  for (let i = 0; i < 16; i += 1) {
    const next = step(cur);
    if (!next || next === cur) break;
    cur = next;
  }
  return cur;
};

export function unwrapParentEditor(ed: Editor): Editor {
  return unwrapChain(ed, (c) => EDITOR_INTERNALS.get(c)?.parentEditor);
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
  readonly admitStandaloneChange?: (meta: CommitMeta) => boolean;
  readonly idService?: typeof import('./element-ids').elementIdServices;
  readonly getActiveProjectionMode?: () => 'accepted' | 'proposed' | undefined;
  readonly getActiveTransaction?: () => Transaction | null;
  readonly getCapabilities?: () => ReadonlyArray<CapabilitySlot<any, any>>;
  readonly getHookMask?: () => number;
  readonly getLastRefusal?: () => unknown;
  readonly getPlugins: () => CompiledPlugins;
  readonly getRawSession: () => InternalSession;
  readonly getSchema: () => CompiledSchema;
  readonly getSchemaConfig?: () =>
    | import('./schema').SchemaIdentityConfig
    | undefined;
  readonly getStoredMarks?: () => Readonly<Record<string, unknown>> | null;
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
  reactViewHost?: unknown;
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

/** Sessions whose caller handles admission refusals through updateResult. */
export const resultSessions =
  /*#__PURE__*/
  new WeakSet<object>();

export const localAnnotationChecks =
  /*#__PURE__*/
  new WeakMap<Editor, (draft: CommitDraft) => boolean>();

export {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  SURFACE_RUNTIMES,
} from './surface-runtime';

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
  Boolean(obj && objKeys(obj).length);

export const scopedPathKey = (root: string | undefined, path: Path): string =>
  `${root ?? ''}:${path.join(',')}`;

export const nextSiblingPath = (path: Path, delta = 1): Path => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + delta,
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
  const { meta } = doc;
  if (!meta || !hasKeys(meta) || hasOwn(doc, 'metadata')) return doc;
  const wrapped: Record<string, unknown> = { meta };
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get: snapshotReader(() => doc.children),
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  defineMetadataProp(wrapped, meta);
  return wrapped as unknown as DocumentValue;
}

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const doc: Record<string, unknown> = { children: v.children };
  if (hasKeys(v.roots)) doc.roots = v.roots;
  if (hasKeys(v.records)) doc.records = v.records;
  if (hasKeys(v.meta)) {
    doc.meta = v.meta;
    defineMetadataProp(doc, v.meta);
  }
  return doc as unknown as DocumentValue;
}

export function mapInitialTrees(
  initial: DocumentValue | readonly Descendant[],
  transform: (nodes: readonly Descendant[]) => readonly Descendant[],
  skipInvalidRoots = false
): DocumentValue | readonly Descendant[] {
  if (Array.isArray(initial)) return transform(initial);
  if (!isObj(initial) || !('children' in initial)) return initial;
  const doc = initial as DocumentValue;
  const children = transform(doc.children);
  let roots: Record<string, readonly Descendant[]> | undefined;
  if (isObj(doc.roots)) {
    for (const [k, list] of objEntries(doc.roots)) {
      if (skipInvalidRoots && !Array.isArray(list)) continue;
      const next = transform(list);
      if (next !== list) (roots ??= { ...doc.roots })[k] = next;
    }
  }
  return children === doc.children && !roots
    ? doc
    : { ...doc, children, ...(roots && { roots }) };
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
      for (const [slot, ref] of objEntries(refs)) {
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

export const visitAllRootRefs = (
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, unknown>> | undefined,
  visit: RootVisitor,
  includeContentRoots = false
): boolean =>
  visitRootRefs(nodes, visit, undefined, includeContentRoots) ||
  Boolean(
    roots &&
    objEntries(roots).some(
      ([name, list]) =>
        Array.isArray(list) &&
        visitRootRefs(list, visit, name, includeContentRoots)
    )
  );

export function findRootOwner(
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  rootName: string
): { ownerType: string; slot: string } | null {
  let found: { ownerType: string; slot: string } | null = null;
  visitAllRootRefs(doc.children, doc.roots, (ref, node, slot, owner) => {
    if (owner === rootName || ref !== rootName) return false;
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

/** Pending post-commit follow-up callbacks registered by input rules on paste steps. */
export const pendingInputCommits =
  /*#__PURE__*/
  new WeakMap<Step, (commit: Commit) => void>();

export function isMeaningfulDocStep(step: Step): boolean {
  if (step.kind === 'setSelection') return false;
  if (
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'setMeta'
  ) {
    return (
      objKeys(step.next).some((k) => !sameValue(step.prev[k], step.next[k])) ||
      objKeys(step.prev).some(
        (k) => !hasOwn(step.next, k) && step.prev[k] !== undefined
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
    const byId = pid ? rawById.get(pid) : undefined;
    let matched: Descendant | undefined =
      origin && rawSet.has(origin) && !claimed.has(origin)
        ? (origin as Descendant)
        : byId && compat(byId, p)
          ? byId
          : undefined;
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
    for (const [rKey, children] of objEntries(view.roots)) {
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
  return unwrapChain(node, getProjectedNodeOrigin);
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

const CAPTURED_STEP_NODE_KEYS =
  /*#__PURE__*/
  new WeakMap<Step, readonly [object, number, ReadonlySet<NodeKey>]>();

function addStepNodeKeys(
  step: Step,
  doc: DocumentValue,
  getKey: (node: object) => NodeKey,
  out: Set<NodeKey>,
  tail?: readonly Step[]
): void {
  const add = (path: Path, root?: string) => {
    const target: [Path, string | undefined] = [path, root];
    if (tail && !tail.every((next) => advanceTarget(target, next))) return;
    const node = target[0].length
      ? getNodeAtDoc(doc, target[0], target[1])
      : null;
    if (node) out.add(getKey(node));
  };
  if (step.kind === 'moveNode') add(step.to, step.toRoot);
  else if (step.kind === 'spliceChildren') {
    add(step.path, step.root);
    for (let i = 0; i < step.insert.length; i += 1) {
      add([...step.path, step.index + i], step.root);
    }
  } else if (step.kind === 'joinNodes') {
    if ((step.path.at(-1) ?? 0) > 0) {
      add(nextSiblingPath(step.path, -1), step.root);
    }
  } else if ('path' in step) {
    add(step.path, step.root);
    if (step.kind === 'splitNode') add(nextSiblingPath(step.path), step.root);
  }
}

/** Records affected NodeKeys for a step immediately after it applies in a transaction draft. */
export function captureStepNodeKeys(draft: TxDraft, step: Step): void {
  const { getNodeKey, onReplaceNode, session } = draft.params;
  if (
    typeof onReplaceNode !== 'object' ||
    !session ||
    !getNodeKey ||
    !isMeaningfulDocStep(step)
  ) {
    return;
  }
  const keys = new Set<NodeKey>();
  addStepNodeKeys(step, draft.curValue, getNodeKey, keys);
  if (keys.size) {
    CAPTURED_STEP_NODE_KEYS.set(step, [session, session.version, keys]);
  }
}

export function collectChangedNodeKeys(
  session: InternalSession,
  steps: readonly Step[],
  afterValue: DocumentValue
): NodeKey[] {
  if (!steps.length) return [];
  const seen = new Set<NodeKey>();
  const baseVersion = session.version - 1;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!isMeaningfulDocStep(step)) continue;
    const captured = CAPTURED_STEP_NODE_KEYS.get(step);
    if (captured && captured[0] === session && captured[1] === baseVersion) {
      for (const key of captured[2]) seen.add(key);
    } else {
      addStepNodeKeys(
        step,
        afterValue,
        session.getNodeKey,
        seen,
        steps.slice(i + 1)
      );
    }
  }
  return [...seen];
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

export const setBranchSourceMeta = (
  branch: Editor,
  meta: BranchSourceMeta
): void => {
  BRANCH_SOURCE_META.set(branch, meta);
};
export const getBranchSourceMeta = (
  branch: Editor
): BranchSourceMeta | undefined => BRANCH_SOURCE_META.get(branch);
export const clearBranchSourceMeta = (branch: Editor): void => {
  BRANCH_SOURCE_META.delete(branch);
};

export const SPECULATIVE_TX_HOOKS =
  /*#__PURE__*/
  new WeakMap<
    object,
    Readonly<{
      captureCommitToken: () => number;
      onAbort: () => void;
      onCommit: (
        token: number,
        commit?: Commit
      ) => Array<() => void> | undefined;
      onDestroy: (editor: Editor) => void;
      onSwap: (editor: Editor) => void;
    }>
  >();
