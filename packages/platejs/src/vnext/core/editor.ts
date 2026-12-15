import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  type ChunkedList,
  chunkedGet,
  chunkedToArray,
  getDocMainChunks,
} from './chunk-list';
import { getNodeAt, getProjectedNodeOrigin, isSafeObjectKey } from './clone';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  type ConfiguredPlugin,
  createKit,
  createStateStore,
  getPluginLineage,
  isConfiguredPlugin,
  type PluginContext,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  type CapabilityInstance,
  type CapabilitySlot,
  countWork,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
} from './ports';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  isDocumentSession,
} from './session';
import { applyStep, getNodeAtDoc, mapSelection } from './steps';
import { createTransactionHandle, type Transaction } from './transaction';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  NodeKey,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode } from './types';

export type { Transaction } from './transaction';

const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);
const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_RECORDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = Object.freeze({});
const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});
const DESTROYED_READ_VIEW: ReadView = Object.freeze({
  children: EMPTY_CHILDREN,
  meta: EMPTY_META,
  records: EMPTY_RECORDS,
  roots: EMPTY_ROOTS,
  selection: null,
  storedMarks: null,
});
const DESTROYED_DOC_VALUE: DocumentValue = Object.freeze({
  children: EMPTY_CHILDREN,
});

/** Memoized read-only facade over the active projected document session. */
export interface EditorRead {
  readonly blockAt: (index: number, root?: string) => Descendant | null;
  readonly blockCount: (root?: string) => number;
  readonly children: (root?: string) => readonly Descendant[];
  readonly chunks: (root?: string) => ChunkedList<Descendant> | null;
  readonly docVersion: () => number;
  readonly key: (at: Path | Descendant, root?: string) => NodeKey | null;
  readonly marks: () => Readonly<Record<string, unknown>> | null;
  readonly meta: () => Readonly<Record<string, unknown>>;
  readonly node: (at: Path, root?: string) => Descendant | null;
  readonly record: (collection: string, id: string) => unknown;
  readonly records: () => Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly root: (name: string) => readonly Descendant[] | undefined;
  readonly selection: () => Selection | null;
  readonly selectionVersion: () => number;
  readonly value: () => DocumentValue;
  readonly version: () => number;
}

/** Scoped reader and transaction builder bound to a named document root. */
export interface RootScope {
  readonly children: () => readonly Descendant[];
  readonly name: string;
  readonly node: (path: Path) => Descendant | null;
  readonly tx: (
    fn: (tx: RootTransaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
}

/** Transaction methods scoped to a single named document root. */
export interface RootTransaction {
  readonly deleteText: (path: Path, offset: number, length: number) => void;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[]
  ) => void;
  readonly insertText: (path: Path, offset: number, text: string) => void;
  readonly joinNodes: (path: Path) => void;
  readonly moveNode: (from: Path, to: Path) => void;
  readonly removeNodes: (path: Path, index: number, count: number) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>
  ) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>
  ) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>
  ) => void;
}

/** Unified headless editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor {
  readonly _resolvePlugin: (
    key: string,
    handle: AnyPluginHandle
  ) => PluginHandleAccess<any, any, any, any>;
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly attach: (lazyPlugins: readonly AnyPlugin[]) => void;
  readonly createAnchor: (point: Point, root?: string) => AnchorHandle;
  readonly createRangeAnchor: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => RangeAnchorHandle;
  readonly destroy: () => void;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSession: () => DocumentSession;
  readonly kit: CompiledKit;
  readonly lastCommit: () => Commit | null;
  readonly read: EditorRead;
  readonly root: (name: string) => RootScope;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly swapSession: (next: DocumentSession) => DocumentSession;
  readonly tx: (
    fn: (tx: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
    handle: THandle
  ) => ReturnType<THandle['of']>;
  readonly userId?: string;
}

/** Optional editor creation settings including userId and plugin overrides. */
export interface CreateEditorOptions {
  readonly overrides?: ReadonlyArray<ConfiguredPlugin<any>>;
  readonly userId?: string;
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

function kitToPluginInputs(kit: CompiledKit): AnyPlugin[] {
  return kit.pluginsOrdered.map((e) =>
    Object.keys(e.options).length > 0 ? e.handle.configure(e.options) : e.handle
  );
}

/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  let activeKit =
    options?.overrides && options.overrides.length > 0
      ? createKit([...kitToPluginInputs(kit), ...options.overrides])
      : kit;

  let session: InternalSession = isDocumentSession(initial)
    ? initial
    : (createDocumentSession(
        initial as DocumentValue | readonly Descendant[]
      ) as InternalSession);

  if (session.destroyed) {
    throw new Error(`Cannot attach destroyed DocumentSession "${session.id}"`);
  }

  const listeners = new Set<(commit: Commit) => void>();
  const pluginAccessCache = new Map<
    AnyPluginHandle,
    PluginHandleAccess<any, any, any, any>
  >();
  const optionOverrides = new Map<string, Record<string, unknown>>();
  if (options?.overrides) {
    for (const ov of options.overrides) {
      optionOverrides.set(ov.handle.key, {
        ...optionOverrides.get(ov.handle.key),
        ...(ov.options as Record<string, unknown>),
      });
    }
  }

  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  const pendingDeliveries: Array<{
    readonly commit: Commit;
    readonly skipCapabilities?: boolean;
    readonly targetSession: InternalSession;
  }> = [];

  // Memoized ReadView & DocumentValue keyed by session, version, readEpoch, and kit.
  let cachedReadSession: InternalSession | null = null;
  let cachedReadVersion = -1;
  let cachedReadEpoch = -1;
  let cachedReadKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  const getOrderedCapabilities = (): ReadonlyArray<CapabilitySlot<any, any>> =>
    activeKit.capabilities;

  const getCapabilityInstance = (
    slot: CapabilitySlot<any, any>
  ): CapabilityInstance<any, any> | undefined =>
    session.capabilityInstances.get(slot.id);

  const notifyListeners = (commit: Commit): void => {
    let firstError: unknown;
    let hasError = false;
    for (const listener of [...listeners]) {
      try {
        listener(commit);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
    if (hasError) throw firstError;
  };

  const sessionHost: SessionHost = {
    applySteps: (steps, meta) => applySteps(steps, meta),
    getPort: (token) => session.getPort(token),
    getValue: () => session.valueRef,
    invalidateRead: () => {
      cachedReadView = null;
      cachedDocValue = null;
      if (destroyed || session.destroyed || session.detached || inCommitLock) {
        return;
      }
      const viewCommit: Commit = {
        after: session.valueRef,
        before: session.valueRef,
        docChanged: false,
        meta: { origin: 'read:invalidate', save: false },
        selectionAfter: session.selection,
        selectionBefore: session.selection,
        selectionChanged: false,
        steps: [],
        version: session.version,
      };
      notifyListeners(viewCommit);
    },
    registerPort: (token, impl) => session.registerPort(token, impl),
    userId: options?.userId,
  };

  if (session.detached) {
    session.resume(activeKit.capabilities, sessionHost);
  } else {
    session.mountCapabilities(activeKit.capabilities, sessionHost);
  }

  const projectReadView = (rawValue: DocumentValue): ReadView => {
    if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) {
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
    let view: ReadView = {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    };
    const caps = getOrderedCapabilities();
    for (const cap of caps) {
      if ((cap.hookMask & HOOK_PROJECT_READ) === 0) continue;
      const inst = getCapabilityInstance(cap);
      if (inst?.projectRead) {
        view = inst.projectRead(view);
      }
    }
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
  };

  const viewToDocumentValue = (v: ReadView): DocumentValue => ({
    children: v.children,
    ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
    ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
    ...(Object.keys(v.meta).length > 0 ? { meta: v.meta } : {}),
  });

  const getProjectedRead = (): ReadView => {
    if (destroyed || session.destroyed) {
      return DESTROYED_READ_VIEW;
    }
    if (
      cachedReadView !== null &&
      cachedReadSession === session &&
      cachedReadVersion === session.version &&
      cachedReadEpoch === session.readEpoch &&
      cachedReadKit === activeKit
    ) {
      return cachedReadView;
    }

    const view = projectReadView(session.valueRef);
    cachedReadSession = session;
    cachedReadVersion = session.version;
    cachedReadEpoch = session.readEpoch;
    cachedReadKit = activeKit;
    cachedReadView = view;
    cachedDocValue =
      (activeKit.hookMask & HOOK_PROJECT_READ) === 0
        ? session.valueRef
        : viewToDocumentValue(view);
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      try {
        inst.onAbort?.();
      } catch {
        // isolate abort failures
      }
    }
  };

  const deliverOneCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    let firstError: unknown;
    let hasError = false;
    if (!skipCapabilities && (activeKit.hookMask & HOOK_ON_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_ON_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        if (!inst?.onCommit) continue;
        try {
          inst.onCommit(commit);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    }
    try {
      notifyListeners(commit);
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
    if (hasError) throw firstError;
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    if (deliveringCommit) {
      pendingDeliveries.push({ commit, skipCapabilities, targetSession });
      return;
    }
    deliveringCommit = true;
    let firstError: unknown;
    let hasError = false;
    try {
      try {
        deliverOneCommit(targetSession, commit, skipCapabilities);
      } catch (error) {
        hasError = true;
        firstError = error;
      }
      while (pendingDeliveries.length > 0) {
        if (destroyed) break;
        const next = pendingDeliveries.shift();
        if (!next) break;
        try {
          deliverOneCommit(
            next.targetSession,
            next.commit,
            next.skipCapabilities
          );
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
    if (hasError) throw firstError;
  };

  const isSessionOwned = (target: InternalSession): boolean =>
    !destroyed &&
    !target.destroyed &&
    !target.detached &&
    target.getActiveHost() === sessionHost;

  const commitSteps = (
    targetSession: InternalSession,
    beforeValue: DocumentValue,
    afterValue: DocumentValue,
    beforeSel: Selection | null,
    afterSel: Selection | null,
    afterStoredMarks: Readonly<Record<string, unknown>> | null,
    steps: readonly Step[],
    meta: CommitMeta,
    onPublish?: () => void
  ): Commit | null => {
    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }
    const docChanged =
      steps.some((s) => s.kind !== 'setSelection') &&
      afterValue !== beforeValue;
    const selectionChanged =
      afterSel !== beforeSel || steps.some((s) => s.kind === 'setSelection');
    const storedMarksChanged = afterStoredMarks !== targetSession.storedMarks;

    if (!docChanged && !selectionChanged && !storedMarksChanged) {
      abortCapabilities(targetSession);
      return null;
    }

    const frozenSteps = Object.freeze(steps.slice());
    const draft: CommitDraft = {
      after: afterValue,
      before: beforeValue,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };

    // Phase 1: beforeCommit veto check (atomic rollback on refusal)
    if ((activeKit.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_BEFORE_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        if (inst?.beforeCommit) {
          const admission = inst.beforeCommit(draft);
          if (!admission.allow) {
            countWork('commit.veto');
            abortCapabilities(targetSession);
            return null;
          }
        }
      }
    }

    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }

    // Phase 2: prepareCommit runs BEFORE mutating anchors so a throw rolls back cleanly.
    if ((activeKit.hookMask & HOOK_PREPARE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_PREPARE_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        inst?.prepareCommit?.(draft);
      }
    }

    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }

    if (docChanged) {
      targetSession.anchors.mapSteps(frozenSteps);
    }

    // Publish atomically onto live session
    targetSession.valueRef = afterValue;
    targetSession.selection = afterSel;
    targetSession.storedMarks = afterStoredMarks;
    targetSession.version += 1;
    if (docChanged) targetSession.docVersion += 1;
    if (selectionChanged) targetSession.selectionVersion += 1;
    cachedReadView = null;
    cachedDocValue = null;
    countWork('commit.publish');

    const commit: Commit = {
      after: afterValue,
      before: beforeValue,
      docChanged,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      selectionChanged,
      steps: frozenSteps,
      version: targetSession.version,
    };
    lastCommitRef = commit;

    // Release commit lock right after publish
    onPublish?.();

    deliverCommit(targetSession, commit);
    return commit;
  };

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (!isSessionOwned(session) || steps.length === 0) {
      return null;
    }
    if (inCommitLock) {
      throw new Error('Nested editor.applySteps() calls are not allowed');
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    let didCommit = false;
    try {
      const beforeValue = targetSession.valueRef;
      const beforeSel = targetSession.selection;
      let curValue = beforeValue;
      let curSel = beforeSel;

      for (const step of steps) {
        if (step.kind === 'setSelection') {
          curSel = step.next;
        } else {
          curValue = applyStep(curValue, step, stagedTracker);
          curSel = mapSelection(curSel, step);
        }
      }

      return commitSteps(
        targetSession,
        beforeValue,
        curValue,
        beforeSel,
        curSel,
        targetSession.storedMarks,
        steps,
        meta ?? {},
        () => {
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      inCommitLock = false;
    }
  }

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    if (inCommitLock) {
      throw new Error('Nested editor.tx() calls are not allowed');
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    const beforeValue = targetSession.valueRef;
    const beforeSel = targetSession.selection;

    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: targetSession.storedMarks,
      beforeValue,
      onReplaceNode: stagedTracker,
      projectForRead:
        (activeKit.hookMask & HOOK_PROJECT_READ) !== 0
          ? (val) => viewToDocumentValue(projectReadView(val))
          : undefined,
    });

    let didCommit = false;
    try {
      if ((activeKit.hookMask & HOOK_INTERCEPT_TX) !== 0) {
        const caps = getOrderedCapabilities();
        const interceptors: Array<(t: Transaction, next: () => void) => void> =
          [];
        for (const cap of caps) {
          if ((cap.hookMask & HOOK_INTERCEPT_TX) === 0) continue;
          const inst = targetSession.capabilityInstances.get(cap.id);
          if (inst?.interceptTx) {
            interceptors.push(inst.interceptTx);
          }
        }
        let idx = 0;
        const dispatch = (): void => {
          if (idx < interceptors.length) {
            const current = interceptors[idx];
            idx += 1;
            current(runner.txHandle, dispatch);
          } else {
            fn(runner.txHandle);
          }
        };
        dispatch();
      } else {
        fn(runner.txHandle);
      }
      runner.seal();

      return commitSteps(
        targetSession,
        beforeValue,
        runner.getCurValue(),
        beforeSel,
        runner.getCurSel(),
        runner.getCurStoredMarks(),
        runner.getSteps(),
        meta,
        () => {
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      runner.seal();
      inCommitLock = false;
    }
  }

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    return runTxNow(fn, meta);
  }

  const read: EditorRead = {
    blockAt: (index, root) => {
      if (destroyed || session.destroyed) return null;
      if (
        (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
        root === undefined
      ) {
        return chunkedGet(getDocMainChunks(session.valueRef), index) ?? null;
      }
      const list = read.children(root);
      return index >= 0 && index < list.length ? list[index] : null;
    },
    blockCount: (root) => {
      if (destroyed || session.destroyed) return 0;
      if (
        (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
        root === undefined
      ) {
        return getDocMainChunks(session.valueRef).length;
      }
      return read.children(root).length;
    },
    children: (root) => {
      const v = getProjectedRead();
      if (root === undefined) return v.children;
      if (!isSafeObjectKey(root)) return EMPTY_CHILDREN;
      return Object.hasOwn(v.roots, root) ? v.roots[root] : EMPTY_CHILDREN;
    },
    chunks: (root) => {
      if (destroyed || session.destroyed) return null;
      if (
        (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
        root === undefined
      ) {
        return getDocMainChunks(session.valueRef);
      }
      return null;
    },
    docVersion: () => (destroyed ? 0 : session.docVersion),
    key: (at, root) => {
      if (destroyed || session.destroyed) return null;
      const target = Array.isArray(at)
        ? read.node(at as Path, root)
        : (at as Descendant);
      return target ? session.getNodeKey(target) : null;
    },
    marks: () => getProjectedRead().storedMarks,
    meta: () => getProjectedRead().meta,
    node: (at, root) => {
      if (destroyed || session.destroyed) return null;
      if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) {
        return getNodeAtDoc(session.valueRef, at, root);
      }
      return getNodeAt(read.children(root), at);
    },
    record: (collection, id) => {
      if (!isSafeObjectKey(collection) || !isSafeObjectKey(id)) {
        return undefined;
      }
      const recs = getProjectedRead().records;
      if (!Object.hasOwn(recs, collection)) return undefined;
      const col = recs[collection];
      return col && Object.hasOwn(col, id) ? col[id] : undefined;
    },
    records: () => getProjectedRead().records,
    root: (name) => {
      if (!isSafeObjectKey(name)) return undefined;
      const { roots } = getProjectedRead();
      return Object.hasOwn(roots, name) ? roots[name] : undefined;
    },
    selection: () => getProjectedRead().selection,
    selectionVersion: () => (destroyed ? 0 : session.selectionVersion),
    value: () => {
      if (destroyed || session.destroyed) return DESTROYED_DOC_VALUE;
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    version: () => (destroyed ? 0 : session.version),
  };

  const getSessionPluginState = (
    activeHandle: AnyPluginHandle
  ): StateStore<any> => {
    const lineage = getPluginLineage(activeHandle);
    let store = session.pluginStates.get(lineage);
    if (!store) {
      store = createStateStore(
        activeHandle.spec.stateFields ? activeHandle.spec.stateFields() : {}
      );
      session.pluginStates.set(lineage, store);
    }
    return store;
  };

  const resolvePlugin = (
    key: string,
    handle: AnyPluginHandle
  ): PluginHandleAccess<any, any, any, any> => {
    const entry = activeKit.pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage`
      );
    }
    const activeHandle = entry ? entry.handle : handle;
    const cached = pluginAccessCache.get(activeHandle);
    if (cached) return cached;

    const resolvedOptions = {
      ...(activeHandle.defaultOptions as Record<string, unknown>),
      ...entry?.options,
      ...optionOverrides.get(key),
    };
    const state: StateStore<any> = {
      get: (k) => getSessionPluginState(activeHandle).get(k),
      set: (k, v) => getSessionPluginState(activeHandle).set(k, v),
      snapshot: () => getSessionPluginState(activeHandle).snapshot(),
      subscribe: (listener) =>
        getSessionPluginState(activeHandle).subscribe(listener),
    };
    const ctx: PluginContext<any, any> = {
      editor,
      options: resolvedOptions,
      state,
    };
    const access: PluginHandleAccess<any, any, any, any> = {
      api: activeHandle.spec.api ? activeHandle.spec.api(ctx) : {},
      do: activeHandle.spec.commands ? activeHandle.spec.commands(ctx) : {},
      options: resolvedOptions,
      state,
    };
    pluginAccessCache.set(activeHandle, access);
    if (activeHandle !== handle) {
      pluginAccessCache.set(handle, access);
    }
    return access;
  };

  const editor: Editor = {
    _resolvePlugin: resolvePlugin,
    applySteps,
    attach: (lazyPlugins) => {
      if (!isSessionOwned(session) || lazyPlugins.length === 0) return;
      if (inCommitLock) {
        throw new Error('Cannot call editor.attach() inside a transaction');
      }
      const existing = kitToPluginInputs(activeKit);
      const reconfiguredCapIds = new Set<symbol>();
      const prevKit = activeKit;
      const nextKit = createKit([...existing, ...lazyPlugins]);
      for (const lp of lazyPlugins) {
        const handle = isConfiguredPlugin(lp) ? lp.handle : lp;
        if (isConfiguredPlugin(lp)) {
          optionOverrides.set(handle.key, {
            ...optionOverrides.get(handle.key),
            ...(lp.options as Record<string, unknown>),
          });
          if (handle.spec.capabilities) {
            const tempCaps =
              typeof handle.spec.capabilities === 'function'
                ? handle.spec.capabilities({
                    ...(handle.defaultOptions as Record<string, unknown>),
                    ...optionOverrides.get(handle.key),
                  })
                : handle.spec.capabilities;
            for (const c of tempCaps) reconfiguredCapIds.add(c.id);
          }
        }
      }
      activeKit = nextKit;
      // Invalidate all plugin access handles (including transitive deps) while preserving live session StateStores.
      pluginAccessCache.clear();
      cachedReadView = null;
      cachedDocValue = null;
      if (reconfiguredCapIds.size > 0) {
        const toReplace = activeKit.capabilities.filter((c) =>
          reconfiguredCapIds.has(c.id)
        );
        const toMount = activeKit.capabilities.filter(
          (c) => !reconfiguredCapIds.has(c.id)
        );
        session.mountCapabilities(toMount, sessionHost, false);
        session.mountCapabilities(toReplace, sessionHost, true);
      } else {
        session.mountCapabilities(activeKit.capabilities, sessionHost, false);
      }

      // Compute exact affected node types for targeted DOM updates (never fake sessionSwapped).
      const affectedSet = new Set<string>();
      for (const [type, fn] of activeKit.domElementSpecs) {
        if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
      }
      for (const [type, entry] of activeKit.renderStaticByType) {
        if (prevKit.renderStaticByType.get(type)?.render !== entry.render) {
          affectedSet.add(type);
        }
      }
      for (const entry of activeKit.pluginsOrdered) {
        const prevEntry = prevKit.pluginsByKey.get(entry.key);
        if (!prevEntry || prevEntry.handle !== entry.handle) {
          affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
        }
      }
      const hasNewLeafSpecs =
        activeKit.domLeafSpecs.length !== prevKit.domLeafSpecs.length ||
        activeKit.domLeafSpecs.some((fn, i) => prevKit.domLeafSpecs[i] !== fn);

      deliverCommit(
        session,
        {
          after: session.valueRef,
          before: session.valueRef,
          docChanged: false,
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasNewLeafSpecs ? { hasNewLeafSpecs: true } : {}),
          },
          meta: { origin: 'kit:attach', save: false },
          selectionAfter: session.selection,
          selectionBefore: session.selection,
          selectionChanged: false,
          steps: [],
          version: session.version,
        },
        true
      );
    },
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cachedReadView = null;
      cachedDocValue = null;
      cachedReadSession = null;
      cachedReadKit = null;
      lastCommitRef = null;
      listeners.clear();
      pluginAccessCache.clear();
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort: (token) => session.getPort(token),
    getSession: () => session,
    get kit() {
      return activeKit;
    },
    lastCommit: () => lastCommitRef,
    read,
    root: (name: string): RootScope => ({
      children: () => read.root(name) ?? EMPTY_CHILDREN,
      name,
      node: (path) => read.node(path, name),
      tx: (fn, meta) =>
        tx((t) => {
          const scoped: RootTransaction = {
            deleteText: (p, off, len) => t.deleteText(p, off, len, name),
            insertNodes: (p, idx, nodes) => t.insertNodes(p, idx, nodes, name),
            insertText: (p, off, text) => t.insertText(p, off, text, name),
            joinNodes: (p) => t.joinNodes(p, name),
            moveNode: (from, to) => t.moveNode(from, to, name, name),
            removeNodes: (p, idx, count) => t.removeNodes(p, idx, count, name),
            setLeafMarks: (p, marks) => t.setLeafMarks(p, marks, name),
            setNodeProps: (p, props) => t.setNodeProps(p, props, name),
            splitNode: (p, pos, props) => t.splitNode(p, pos, props, name),
          };
          fn(scoped);
        }, meta),
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    swapSession: (next) => {
      if (destroyed) return session;
      if (inCommitLock) {
        throw new Error(
          'Cannot call editor.swapSession() inside a transaction'
        );
      }
      if (!isDocumentSession(next)) {
        throw new Error('swapSession requires a valid DocumentSession');
      }
      if (next.destroyed) {
        throw new Error(
          `Cannot swap to destroyed DocumentSession "${next.id}"`
        );
      }
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        throw new Error(
          `DocumentSession "${next.id}" is already attached to another editor; detach() it first`
        );
      }
      const prev = session;
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      // Resume the next session first so a throwing onResume leaves prev active and intact.
      next.resume(activeKit.capabilities, sessionHost);
      let detachErr: Error | undefined;
      if (
        !prev.detached &&
        !prev.destroyed &&
        prev.getActiveHost() === sessionHost
      ) {
        try {
          prev.detach();
        } catch (error) {
          detachErr = error instanceof Error ? error : new Error(String(error));
        }
      }
      session = next;
      pluginAccessCache.clear();
      cachedReadView = null;
      cachedDocValue = null;
      const swapCommit: Commit = {
        after: session.valueRef,
        before: beforeValue,
        docChanged: true,
        meta: { origin: 'session:swap', save: false },
        selectionAfter: session.selection,
        selectionBefore: beforeSel,
        selectionChanged: true,
        sessionSwapped: true,
        steps: [],
        version: session.version,
      };
      lastCommitRef = swapCommit;
      deliverCommit(session, swapCommit, true);
      if (detachErr !== undefined) throw detachErr;
      return prev;
    },
    tx,
    use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
      handle: THandle
    ) => handle.of(editor) as ReturnType<THandle['of']>,
    userId: options?.userId,
  };

  return editor;
}
