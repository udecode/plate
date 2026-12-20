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
import {
  type CapabilitySlot,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
} from './ports';
import { applyTreePropertyDefaults, type CompiledSchema } from './schema';
import { type InternalSession, isDocumentSession } from './session';
import { getNodeAtDoc, mapPath } from './steps';
import type { createTransactionHandle, Transaction } from './transaction';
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
}

export interface EditorInternalControls {
  retiring?: boolean;
  readonly retireView?: () => void;
  readonly activeEffectCount?: () => number | undefined;
  readonly getActiveProjectionMode?: () => 'accepted' | 'proposed' | undefined;
  readonly getActiveTransaction?: () => Transaction | null;
  readonly queuedCommits?: () => readonly Commit[];
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly getLastRefusal?: () => unknown;
  readonly getRawSession: () => InternalSession;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScopeChain?: () => readonly CoreEditorViewScope[];
  readonly isDestroyed: () => boolean;
  readonly isDryRun: () => boolean;
  readonly isReadOnly?: (ignoreHost?: unknown) => boolean;
  readonly isReadOnlyGuarded: () => boolean;
  readonly isView?: boolean;
  readonly notifyViewState?: () => void;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly registerAdmissionCheck?: (check: EditorAdmissionCheck) => () => void;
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
export const resultSessions = new WeakSet<object>();

export const localAnnotationChecks = new WeakMap<
  Editor,
  (draft: CommitDraft) => boolean
>();

export interface EditorSurfaceRuntime {
  readonly canAnnotate?: () => boolean;
  readonly allowReadOnlyLensTx?: boolean;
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

// Command callbacks may replay against a transaction that already has pending effects.
export const commandTransactions = new WeakMap<
  Transaction['effects'],
  (tx: Transaction) => void
>();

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

function defineMetadataProp(
  target: Record<string, unknown>,
  meta: Readonly<Record<string, unknown>>
): void {
  Object.defineProperty(target, 'metadata', {
    configurable: true,
    enumerable: false,
    value: meta,
    writable: false,
  });
}

const hasKeys = (obj: object | undefined): boolean =>
  Boolean(obj && Object.keys(obj).length > 0);

const nextSiblingPath = (path: Path): Path => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + 1,
];

export function getDocRootNodes(
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  root: string | undefined
): readonly Descendant[] {
  if (root === undefined) return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : EMPTY_CHILDREN;
}

export function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  if (!doc.meta || !hasKeys(doc.meta) || Object.hasOwn(doc, 'metadata')) {
    return doc;
  }
  const wrapped: Record<string, unknown> = { meta: doc.meta };
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get: snapshotReader(() => doc.children),
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  defineMetadataProp(wrapped, doc.meta);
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

export function applyDocumentPropertyDefaults(
  initial: DocumentValue | InternalSession | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | InternalSession | readonly Descendant[] {
  if (
    !schema.hasPropertyDefaults ||
    !schema.applyNodePropertyDefaults ||
    isDocumentSession(initial)
  ) {
    return initial;
  }
  return mapInitialTrees(initial, (nodes) =>
    applyTreePropertyDefaults(nodes, schema)
  );
}

export function mapInitialTrees(
  initial: DocumentValue | readonly Descendant[],
  transform: (nodes: readonly Descendant[]) => readonly Descendant[],
  skipInvalidRoots = false
): DocumentValue | readonly Descendant[] {
  if (Array.isArray(initial)) return transform(initial);
  if (!initial || typeof initial !== 'object' || !('children' in initial)) {
    return initial;
  }
  const doc = initial;
  const nextChildren = transform(doc.children);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (doc.roots && typeof doc.roots === 'object') {
    for (const rKey of Object.keys(doc.roots)) {
      if (!Object.hasOwn(doc.roots, rKey)) continue;
      const prevList = doc.roots[rKey];
      if (skipInvalidRoots && !Array.isArray(prevList)) continue;
      const defaultedList = transform(prevList);
      if (defaultedList !== prevList) {
        if (!nextRoots) nextRoots = { ...doc.roots };
        nextRoots[rKey] = defaultedList;
      }
    }
  }
  if (nextChildren === doc.children && !nextRoots) return doc;
  return {
    ...doc,
    children: nextChildren,
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
}

export function findElement<T>(
  nodes: readonly Descendant[],
  visit: (node: ElementNode) => T | null
): T | null {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const match = visit(node);
    if (match !== null) return match;
    if (node.children.length) {
      const nested = findElement(node.children, visit);
      if (nested !== null) return nested;
    }
  }
  return null;
}

export function findRootOwner(
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  rootName: string,
  slotsByType?: ReadonlyMap<string, ReadonlySet<string>>
) {
  const match = (node: ElementNode) => {
    const slots = slotsByType?.get(node.type);
    if (slotsByType && !slots) return null;
    const roots = node.childRoots;
    if (roots && typeof roots === 'object') {
      for (const slot of slots ?? Object.keys(roots)) {
        if (Object.hasOwn(roots, slot) && roots[slot] === rootName) {
          return { ownerType: node.type, slot };
        }
      }
    }
    return null;
  };
  const main = findElement(doc.children, match);
  if (main || !doc.roots) return main;
  for (const name of Object.keys(doc.roots)) {
    if (name === rootName || !Object.hasOwn(doc.roots, name)) continue;
    const owner = findElement(doc.roots[name], match);
    if (owner) return owner;
  }
  return null;
}

type ScopedPath = [path: Path, root: string | undefined];
type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];

function mapScopedPathAcrossStep(
  item: ScopedPath,
  step: Step
): ScopedPath | null {
  const nextPath = mapPath(item[0], step, item[1]);
  if (nextPath === null) return null;
  const nextRoot =
    step.kind === 'moveNode' &&
    step.fromRoot === item[1] &&
    pathStartsWith(item[0], step.from)
      ? step.toRoot
      : item[1];
  return [nextPath, nextRoot];
}

function mapDirtyTargetsAcrossStep(dirty: DirtyTarget[], step: Step): boolean {
  let movedFromDirtySubtree = false;
  for (let i = dirty.length - 1; i >= 0; i -= 1) {
    const target = dirty[i];
    if (
      step.kind === 'moveNode' &&
      target[2] &&
      target[1] === step.fromRoot &&
      pathStartsWith(step.from, target[0])
    ) {
      movedFromDirtySubtree = true;
    }
    if (target[0].length === 0) {
      if (step.kind === 'rootOp' && step.root === target[1]) {
        dirty.splice(i, 1);
      }
      continue;
    }
    if (
      step.kind === 'splitNode' &&
      step.root === target[1] &&
      pathEquals(target[0], step.path)
    ) {
      dirty.push([nextSiblingPath(step.path), target[1], target[2]]);
      continue;
    }
    const mapped = mapScopedPathAcrossStep([target[0], target[1]], step);
    if (mapped === null) {
      dirty.splice(i, 1);
    } else {
      target[0] = mapped[0];
      target[1] = mapped[1];
    }
  }
  return movedFromDirtySubtree;
}

function collectDirtyTargetsFromSteps(
  steps: readonly Step[],
  startIndex: number,
  endIndex: number,
  forCorrections: boolean
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  const add = (path: Path, root: string | undefined, subtree = false) => {
    dirty.push([path, root, subtree]);
  };
  const addRootNeighbors = (
    idx: number,
    rightIdx: number,
    root: string | undefined
  ) => {
    if (idx > 0) add([idx - 1], root);
    add([rightIdx], root);
  };
  for (let i = startIndex; i < endIndex; i += 1) {
    const step = steps[i];
    if (forCorrections && !isMeaningfulDocStep(step)) continue;
    if (forCorrections && step.kind === 'moveNode') {
      if (step.from.length > 1) add(step.from.slice(0, -1), step.fromRoot);
      else if (step.from.length === 1) {
        addRootNeighbors(step.from[0], step.from[0] + 1, step.fromRoot);
      }
    }
    const movedFromDirtySubtree = mapDirtyTargetsAcrossStep(dirty, step);
    switch (step.kind) {
      case 'spliceText':
      case 'setLeafMarks': {
        if (forCorrections) add(step.path, step.root);
        break;
      }
      case 'setProps': {
        add(
          step.path,
          step.root,
          forCorrections && !sameValue(step.prev.type, step.next.type)
        );
        break;
      }
      case 'spliceChildren': {
        if (forCorrections) {
          if (step.path.length > 0) add(step.path, step.root);
          else if (step.removed.length > 0 || step.insert.length > 0) {
            addRootNeighbors(
              step.index,
              step.index + step.insert.length,
              step.root
            );
          }
        }
        for (let j = 0; j < step.insert.length; j += 1) {
          add([...step.path, step.index + j], step.root, true);
        }
        break;
      }
      case 'splitNode': {
        if (forCorrections) add(step.path, step.root);
        add(
          nextSiblingPath(step.path),
          step.root,
          forCorrections && Boolean(step.props && 'type' in step.props)
        );
        break;
      }
      case 'joinNodes': {
        if (forCorrections) {
          add(
            [
              ...step.path.slice(0, -1),
              Math.max(0, (step.path.at(-1) ?? 1) - 1),
            ],
            step.root,
            true
          );
        }
        break;
      }
      case 'moveNode': {
        const parentChanged =
          forCorrections &&
          (step.fromRoot !== step.toRoot ||
            !pathEquals(step.from.slice(0, -1), step.to.slice(0, -1)));
        if (
          forCorrections ||
          step.fromRoot !== step.toRoot ||
          movedFromDirtySubtree
        ) {
          add(
            step.to,
            step.toRoot,
            forCorrections ? movedFromDirtySubtree || parentChanged : true
          );
          if (forCorrections && step.to.length === 1) {
            addRootNeighbors(step.to[0], step.to[0] + 1, step.toRoot);
          }
        }
        break;
      }
      case 'rootOp': {
        if (step.op === 'create') add([], step.root, true);
        break;
      }
      default: {
        break;
      }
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
  const invalid = (node: ElementNode) => {
    if (seen.has(node)) return null;
    seen.add(node);
    return validator(node, report) ? null : node;
  };
  for (const [path, root, subtree] of collectDirtyTargetsFromSteps(
    steps,
    0,
    steps.length,
    false
  )) {
    if (path.length === 0) {
      if (findElement(getDocRootNodes(afterValue, root), invalid)) return false;
      continue;
    }
    const node = getNodeAtDoc(afterValue, path, root);
    if (
      isElementNode(node) &&
      (invalid(node) || (subtree && findElement(node.children, invalid)))
    ) {
      return false;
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
  if (step.kind === 'spliceText') {
    return step.insert.length > 0 || step.removed.length > 0;
  }
  return true;
}

function getNodeId(node: Descendant): string | null {
  const { id } = node as { readonly id?: unknown };
  return typeof id === 'string' && id.length > 0 ? id : null;
}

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
  const claimedRaw = new Set<object>();
  const sameLength = rawList.length === projList.length;
  const isCompatible = (a: Descendant, b: Descendant): boolean =>
    !claimedRaw.has(a) &&
    isElementNode(a) === isElementNode(b) &&
    (!isElementNode(a) || a.type === (b as ElementNode).type);

  for (let i = 0; i < projList.length; i += 1) {
    const p = projList[i];
    if (rawSet.has(p)) {
      claimedRaw.add(p);
      continue;
    }
    const origin = getProjectedNodeOrigin(p);
    let matched: Descendant | undefined =
      origin && rawSet.has(origin) && !claimedRaw.has(origin)
        ? (origin as Descendant)
        : undefined;
    const pid = matched ? null : getNodeId(p);
    if (!matched && pid !== null) {
      const byId = rawById.get(pid);
      if (byId && isCompatible(byId, p)) matched = byId;
    }
    if (!matched && sameLength) {
      const r = rawList[i];
      const rid = getNodeId(r);
      if ((rid === null || pid === null || rid === pid) && isCompatible(r, p)) {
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

const isProjectCap = (
  cap: CapabilitySlot<any, any>,
  skipCapIds?: ReadonlySet<symbol>
): boolean =>
  (cap.hookMask & HOOK_PROJECT_READ) !== 0 && !skipCapIds?.has(cap.id);

const activeProjectReadCaps = new WeakMap<InternalSession, Set<symbol>>();

export function runReadProjectionCaps(
  session: InternalSession,
  view: ReadView,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  if (!isDocumentSession(session)) return view;
  let active = activeProjectReadCaps.get(session);
  if (!active) {
    active = new Set<symbol>();
    activeProjectReadCaps.set(session, active);
  }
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
    for (const rKey of Object.keys(view.roots)) {
      if (
        Object.hasOwn(rawValue.roots, rKey) &&
        Object.hasOwn(view.roots, rKey)
      ) {
        preserveProjectedNodeKeys(
          rawValue.roots[rKey],
          view.roots[rKey],
          copyNodeKey
        );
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
  let cur: object = node;
  for (let depth = 0; depth < 16; depth += 1) {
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

let projectedTxWrapper: ProjectedTxWrapper | null = null;

export function registerProjectedTxWrapper(fn: ProjectedTxWrapper): void {
  projectedTxWrapper = fn;
}

export function applyProjectedTxWrapper(
  ...args: Parameters<ProjectedTxWrapper>
): Transaction {
  return projectedTxWrapper ? projectedTxWrapper(...args) : args[0];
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
    if (step.kind === 'moveNode') {
      addNodeAt(step.to, step.toRoot);
    } else if (step.kind === 'spliceChildren') {
      if (step.path.length > 0) addNodeAt(step.path, step.root);
      for (let i = 0; i < step.insert.length; i += 1) {
        addNodeAt([...step.path, step.index + i], step.root);
      }
    } else if ('path' in step) {
      addNodeAt(step.path, step.root);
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

function buildCorrectionQueue(
  docValue: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<ScopedPath | null> {
  const queue: Array<ScopedPath | null> = [];
  const queued = new Set<string>();
  const enqueue = (path: Path, root: string | undefined): void => {
    if (queue.length >= limit || path.length === 0) return;
    const key = dirtyPathKey(root, path);
    if (queued.has(key)) return;
    queued.add(key);
    queue.push([path, root]);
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

  for (const [path, root, subtree] of targets) {
    if (queue.length >= limit) break;
    if (path.length === 0) {
      if (!subtree) continue;
      const list = getDocRootNodes(docValue, root);
      for (let i = 0; i < list.length && queue.length < limit; i += 1) {
        walkSubtree(list[i], [i], root);
      }
      continue;
    }
    for (let len = 1; len < path.length; len += 1) {
      enqueue(path.slice(0, len), root);
    }
    const node = getNodeAtDoc(docValue, path, root);
    if (!node) continue;
    if (subtree) walkSubtree(node, path, root);
    else enqueue(path, root);
  }
  return queue;
}

export function runPluginCorrections(
  runner: ReturnType<typeof createTransactionHandle>,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[],
  forceFullRepair = false
): void {
  const allSteps = runner.getSteps();
  const hasMeaningful = (from: number) => {
    for (let i = from; i < allSteps.length; i++) {
      if (isMeaningfulDocStep(allSteps[i])) return true;
    }
    return false;
  };
  if (corrections.length === 0 || (!forceFullRepair && !hasMeaningful(0))) {
    return;
  }
  const MAX_VISITS = 4096;
  let dirtyStepStart = 0;
  for (let pass = 0; pass < 32; pass += 1) {
    const stepsBeforePass = allSteps.length;
    const dirtyTargets: DirtyTarget[] =
      pass === 0 && forceFullRepair
        ? (() => {
            const doc = runner.getCurValue();
            const targets: DirtyTarget[] = [];
            for (let i = 0; i < doc.children.length; i += 1) {
              targets.push([[i], undefined, true]);
            }
            if (doc.roots) {
              for (const [rootName, rootNodes] of Object.entries(doc.roots)) {
                if (!Array.isArray(rootNodes)) continue;
                for (let i = 0; i < rootNodes.length; i += 1) {
                  targets.push([[i], rootName, true]);
                }
              }
            }
            return targets;
          })()
        : collectDirtyTargetsFromSteps(
            allSteps,
            dirtyStepStart,
            stepsBeforePass,
            true
          );
    dirtyStepStart = stepsBeforePass;
    for (const entry of corrections) {
      const stepsBeforeEntry = allSteps.length;
      if (entry.correct && dirtyTargets.length > 0) {
        const queue = buildCorrectionQueue(
          runner.getCurValue(),
          dirtyTargets,
          MAX_VISITS
        );
        const visitedItems: ScopedPath[] = [];
        const visitedKeys = new Set<string>();
        let stepCursor = allSteps.length;
        let visits = 0;
        for (
          let qIdx = 0;
          qIdx < queue.length && visits < MAX_VISITS;
          qIdx += 1
        ) {
          if (allSteps.length > stepCursor) {
            for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx += 1) {
              const st = allSteps[sIdx];
              for (let v = visitedItems.length - 1; v >= 0; v -= 1) {
                const mapped = mapScopedPathAcrossStep(visitedItems[v], st);
                if (mapped) visitedItems[v] = mapped;
                else visitedItems.splice(v, 1);
              }
              for (let r = qIdx; r < queue.length; r += 1) {
                const item = queue[r];
                if (item) queue[r] = mapScopedPathAcrossStep(item, st);
              }
              if (st.kind === 'splitNode') {
                queue.push([nextSiblingPath(st.path), st.root]);
              } else if (st.kind === 'spliceChildren') {
                for (let j = 0; j < st.insert.length; j += 1) {
                  queue.push([[...st.path, st.index + j], st.root]);
                }
              }
            }
            visitedKeys.clear();
            for (const [vp, vr] of visitedItems) {
              visitedKeys.add(dirtyPathKey(vr, vp));
            }
            stepCursor = allSteps.length;
          }
          const curItem = queue[qIdx];
          if (!curItem) continue;
          const [curPath, curRoot] = curItem;
          const curKey = dirtyPathKey(curRoot, curPath);
          if (visitedKeys.has(curKey)) continue;
          const liveNode = getNodeAtDoc(runner.getCurValue(), curPath, curRoot);
          if (!liveNode) continue;
          visitedKeys.add(curKey);
          visitedItems.push(curItem);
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
      if (allSteps.length > stepsBeforeEntry && dirtyTargets.length > 0) {
        for (let sIdx = stepsBeforeEntry; sIdx < allSteps.length; sIdx += 1) {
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
  const controls = EDITOR_INTERNALS.get(editor);
  if (controls) {
    return controls.isDestroyed()
      ? { children: [] }
      : controls.getRawSession().valueRef;
  }
  return editor.read.value();
}

/** Returns the true underlying DocumentSession object identity, unwrapping any EditorView facade. */
export function getRawSession(editor: Editor): object {
  const controls = EDITOR_INTERNALS.get(editor);
  if (controls && !controls.isDestroyed()) {
    return controls.getRawSession();
  }
  return editor.getSession();
}

export interface BranchSourceMeta {
  readonly isProjectedView: boolean;
  readonly sourceSessionId: string;
}

const BRANCH_SOURCE_META = new WeakMap<Editor, BranchSourceMeta>();

/** Associates immutable branch provenance metadata without pinning or exposing sourceEditor. */
export function setBranchSourceMeta(
  branch: Editor,
  meta: BranchSourceMeta
): void {
  BRANCH_SOURCE_META.set(branch, Object.freeze({ ...meta }));
}

/** Reads immutable branch provenance metadata for a branched editor. */
export function getBranchSourceMeta(
  branch: Editor
): BranchSourceMeta | undefined {
  return BRANCH_SOURCE_META.get(branch);
}

/** Clears branch provenance metadata on branch destroy. */
export function clearBranchSourceMeta(branch: Editor): void {
  BRANCH_SOURCE_META.delete(branch);
}
