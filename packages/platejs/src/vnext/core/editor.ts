import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  assertSafeObjectKey,
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
} from './clone';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  type ConfiguredPlugin,
  createKit,
  createStateStore,
  isConfiguredPlugin,
  type PluginContext,
  type PluginHandle,
  type PluginHandleAccess,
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
import { applyStep, mapSelection } from './steps';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';

const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);
const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_RECORDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = Object.freeze({});
const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});

/** Mutable step-recording handle passed to editor.tx callbacks. */
export interface Transaction {
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly getValue: () => DocumentValue;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => void;
  readonly insertText: (
    path: Path,
    offset: number,
    text: string,
    root?: string
  ) => void;
  readonly joinNodes: (path: Path, root?: string) => void;
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly pushStep: (step: Step) => void;
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setMeta: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: Selection | null) => void;
  readonly setStoredMarks: (
    marks: Readonly<Record<string, unknown>> | null
  ) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
}

/** Memoized read-only facade over the active projected document session. */
export interface EditorRead {
  readonly children: (root?: string) => readonly Descendant[];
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

/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  let activeKit = kit;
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
    string,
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

  // Memoized ReadView keyed by session, version, readEpoch, and kit to keep useSyncExternalStore stable.
  let cachedReadSession: InternalSession | null = null;
  let cachedReadVersion = -1;
  let cachedReadEpoch = -1;
  let cachedReadKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;

  const getOrderedCapabilities = (): ReadonlyArray<CapabilitySlot<any, any>> =>
    activeKit.capabilities;

  const getCapabilityInstance = (
    slot: CapabilitySlot<any, any>
  ): CapabilityInstance<any, any> | undefined =>
    session.capabilityInstances.get(slot.id);

  const sessionHost: SessionHost = {
    applySteps: (steps, meta) => applySteps(steps, meta),
    getPort: (token) => session.getPort(token),
    getValue: () => session.valueRef,
    invalidateRead: () => {
      session.invalidateRead();
      cachedReadView = null;
    },
    registerPort: (token, impl) => session.registerPort(token, impl),
    userId: options?.userId,
  };

  session.mountCapabilities(activeKit.capabilities, sessionHost);

  const getProjectedRead = (): ReadView => {
    if (
      cachedReadView !== null &&
      cachedReadSession === session &&
      cachedReadVersion === session.version &&
      cachedReadEpoch === session.readEpoch &&
      cachedReadKit === activeKit
    ) {
      return cachedReadView;
    }

    let view: ReadView = {
      children: session.valueRef.children,
      meta: session.valueRef.meta ?? EMPTY_META,
      records: session.valueRef.records ?? EMPTY_RECORDS,
      roots: session.valueRef.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    };
    if ((activeKit.hookMask & HOOK_PROJECT_READ) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_PROJECT_READ) === 0) continue;
        const inst = getCapabilityInstance(cap);
        if (inst?.projectRead) {
          view = inst.projectRead(view);
        }
      }
    }

    cachedReadSession = session;
    cachedReadVersion = session.version;
    cachedReadEpoch = session.readEpoch;
    cachedReadKit = activeKit;
    cachedReadView = view;
    return view;
  };

  const abortCapabilities = (): void => {
    for (const inst of session.capabilityInstances.values()) {
      inst.onAbort?.();
    }
  };

  const commitSteps = (
    beforeValue: DocumentValue,
    afterValue: DocumentValue,
    beforeSel: Selection | null,
    afterSel: Selection | null,
    afterStoredMarks: Readonly<Record<string, unknown>> | null,
    steps: readonly Step[],
    meta: CommitMeta,
    onPublish?: () => void
  ): Commit | null => {
    if (destroyed || session.destroyed || session.detached) return null;
    const docChanged =
      steps.some((s) => s.kind !== 'setSelection') &&
      afterValue !== beforeValue;
    const selectionChanged =
      afterSel !== beforeSel || steps.some((s) => s.kind === 'setSelection');

    if (
      !docChanged &&
      !selectionChanged &&
      afterStoredMarks === session.storedMarks
    ) {
      return null;
    }

    const draft: CommitDraft = {
      after: afterValue,
      before: beforeValue,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps,
    };

    // Phase 1: beforeCommit veto check (atomic rollback on refusal)
    if ((activeKit.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_BEFORE_COMMIT) === 0) continue;
        const inst = getCapabilityInstance(cap);
        if (inst?.beforeCommit) {
          const admission = inst.beforeCommit(draft);
          if (!admission.allow) {
            countWork('commit.veto');
            abortCapabilities();
            return null;
          }
        }
      }
    }

    // Phase 2: prepareCommit runs BEFORE mutating anchors so a throw rolls back cleanly.
    if ((activeKit.hookMask & HOOK_PREPARE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_PREPARE_COMMIT) === 0) continue;
        const inst = getCapabilityInstance(cap);
        inst?.prepareCommit?.(draft);
      }
    }

    if (docChanged) {
      session.anchors.mapSteps(steps);
    }

    // Publish atomically onto live session
    session.valueRef = afterValue;
    session.selection = afterSel;
    session.storedMarks = afterStoredMarks;
    session.version += 1;
    if (docChanged) session.docVersion += 1;
    if (selectionChanged) session.selectionVersion += 1;
    cachedReadView = null;
    countWork('commit.publish');

    const commit: Commit = {
      after: afterValue,
      before: beforeValue,
      docChanged,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      selectionChanged,
      steps,
      version: session.version,
    };
    lastCommitRef = commit;

    // Release commit lock right after publish so onCommit/subscribers may schedule follow-up edits.
    onPublish?.();

    // Phase 3: onCommit (history / DOM / observers)
    if ((activeKit.hookMask & HOOK_ON_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_ON_COMMIT) === 0) continue;
        const inst = getCapabilityInstance(cap);
        inst?.onCommit?.(commit);
      }
    }

    for (const listener of listeners) {
      listener(commit);
    }

    return commit;
  };

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (
      destroyed ||
      session.destroyed ||
      session.detached ||
      steps.length === 0
    ) {
      return null;
    }
    if (inCommitLock) {
      throw new Error('Nested editor.applySteps() calls are not allowed');
    }
    inCommitLock = true;
    try {
      const beforeValue = session.valueRef;
      const beforeSel = session.selection;
      let curValue = beforeValue;
      let curSel = beforeSel;

      for (const step of steps) {
        if (step.kind === 'setSelection') {
          curSel = step.next;
        } else {
          curValue = applyStep(curValue, step, session.preserveNodeKey);
          curSel = mapSelection(curSel, step);
        }
      }

      return commitSteps(
        beforeValue,
        curValue,
        beforeSel,
        curSel,
        session.storedMarks,
        steps,
        meta,
        () => {
          inCommitLock = false;
        }
      );
    } finally {
      inCommitLock = false;
    }
  }

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (destroyed || session.destroyed || session.detached) return null;
    if (inCommitLock) {
      throw new Error('Nested editor.tx() calls are not allowed');
    }
    inCommitLock = true;
    const beforeValue = session.valueRef;
    const beforeSel = session.selection;
    let curValue = beforeValue;
    let curSel = beforeSel;
    let curStoredMarks = session.storedMarks;
    const recordedSteps: Step[] = [];
    let sealed = false;

    const assertOpen = () => {
      if (sealed) {
        throw new Error('Transaction handle cannot be used after commit');
      }
    };

    const readRootSafe = (
      roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
      name: string
    ): readonly Descendant[] | undefined => {
      assertSafeObjectKey(name, 'root name');
      return roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
    };

    const readRecordSafe = (
      records:
        | Readonly<Record<string, Readonly<Record<string, unknown>>>>
        | undefined,
      collection: string,
      id: string
    ): unknown => {
      assertSafeObjectKey(collection, 'record collection');
      assertSafeObjectKey(id, 'record id');
      if (!records || !Object.hasOwn(records, collection)) return undefined;
      const col = records[collection];
      return col && Object.hasOwn(col, id) ? col[id] : undefined;
    };

    const getList = (root?: string): readonly Descendant[] =>
      root === undefined
        ? curValue.children
        : (readRootSafe(curValue.roots, root) ?? EMPTY_CHILDREN);

    const pushStep = (step: Step) => {
      assertOpen();
      if (step.kind === 'setSelection') {
        curSel = step.next;
      } else {
        curValue = applyStep(curValue, step, session.preserveNodeKey);
        curSel = mapSelection(curSel, step);
      }
      recordedSteps.push(step);
      countWork('tx.step');
    };

    const txHandle: Transaction = {
      createRoot: (
        name,
        children = [{ children: [{ text: '' }], type: 'paragraph' }]
      ) => {
        assertSafeObjectKey(name, 'root name');
        pushStep({
          kind: 'rootOp',
          next: cloneValue(children),
          op: 'create',
          prev: readRootSafe(curValue.roots, name),
          root: name,
        });
      },
      deleteRecord: (collection, id) => {
        const prev = readRecordSafe(curValue.records, collection, id);
        if (prev === undefined) return;
        pushStep({
          collection,
          id,
          kind: 'recordOp',
          next: undefined,
          prev: cloneValue(prev),
        });
      },
      deleteRoot: (name) => {
        const prev = readRootSafe(curValue.roots, name);
        if (prev === undefined) return;
        pushStep({
          kind: 'rootOp',
          op: 'delete',
          prev: cloneValue(prev),
          root: name,
        });
      },
      deleteText: (path, offset, length, root) => {
        if (length <= 0) return;
        const leaf = getNodeAt(getList(root), path);
        if (!leaf || !isTextNode(leaf)) {
          throw new Error(
            `deleteText expected text node at [${path.join(',')}]`
          );
        }
        const removed = leaf.text.slice(offset, offset + length);
        if (removed.length === 0) return;
        pushStep({
          insert: '',
          kind: 'spliceText',
          offset,
          path,
          removed,
          ...(root !== undefined ? { root } : {}),
        });
      },
      getValue: () => curValue,
      insertNodes: (path, index, nodes, root) => {
        if (nodes.length === 0) return;
        pushStep({
          index,
          insert: cloneValue(nodes),
          kind: 'spliceChildren',
          path,
          removed: [],
          ...(root !== undefined ? { root } : {}),
        });
      },
      insertText: (path, offset, text, root) => {
        if (text.length === 0) return;
        pushStep({
          insert: text,
          kind: 'spliceText',
          offset,
          path,
          removed: '',
          ...(root !== undefined ? { root } : {}),
        });
      },
      joinNodes: (path, root) => {
        const idx = path.at(-1);
        if (idx === undefined || idx <= 0) return;
        const parentPath = path.slice(0, -1);
        const list = getList(root);
        const prevNode = getNodeAt(list, [...parentPath, idx - 1]);
        const curNode = getNodeAt(list, path);
        if (!prevNode || !curNode) return;
        const prevProps: Record<string, unknown> = {};
        if (isElementNode(curNode)) {
          for (const k of Object.keys(curNode)) {
            if (k !== 'children' && isSafeObjectKey(k)) {
              prevProps[k] = cloneValue(curNode[k]);
            }
          }
          const position = isElementNode(prevNode)
            ? prevNode.children.length
            : 0;
          pushStep({
            kind: 'joinNodes',
            path,
            position,
            prevProps,
            ...(root !== undefined ? { root } : {}),
          });
          // Merge adjacent text leaves at the join boundary when marks match.
          if (position > 0) {
            const mergedEl = getNodeAt(getList(root), [...parentPath, idx - 1]);
            if (mergedEl && isElementNode(mergedEl)) {
              const leftLeaf = mergedEl.children[position - 1];
              const rightLeaf = mergedEl.children[position];
              if (
                leftLeaf &&
                rightLeaf &&
                isTextNode(leftLeaf) &&
                isTextNode(rightLeaf)
              ) {
                const leftKeys = Object.keys(leftLeaf)
                  .filter((k) => k !== 'text')
                  .sort();
                const rightKeys = Object.keys(rightLeaf)
                  .filter((k) => k !== 'text')
                  .sort();
                const sameMarks =
                  leftKeys.length === rightKeys.length &&
                  leftKeys.every(
                    (k, i) =>
                      k === rightKeys[i] && Object.is(leftLeaf[k], rightLeaf[k])
                  );
                if (sameMarks) {
                  const leafPrevProps: Record<string, unknown> = {};
                  for (const k of rightKeys) {
                    if (isSafeObjectKey(k)) {
                      leafPrevProps[k] = cloneValue(rightLeaf[k]);
                    }
                  }
                  pushStep({
                    kind: 'joinNodes',
                    path: [...parentPath, idx - 1, position],
                    position: leftLeaf.text.length,
                    prevProps: leafPrevProps,
                    ...(root !== undefined ? { root } : {}),
                  });
                }
              }
            }
          }
          return;
        }
        if (isTextNode(prevNode) && isTextNode(curNode)) {
          for (const k of Object.keys(curNode)) {
            if (k !== 'text' && isSafeObjectKey(k)) {
              prevProps[k] = cloneValue(curNode[k]);
            }
          }
          pushStep({
            kind: 'joinNodes',
            path,
            position: prevNode.text.length,
            prevProps,
            ...(root !== undefined ? { root } : {}),
          });
        }
      },
      moveNode: (from, to, fromRoot, toRoot) => {
        pushStep({
          from,
          ...(fromRoot !== undefined ? { fromRoot } : {}),
          kind: 'moveNode',
          to,
          ...(toRoot !== undefined ? { toRoot } : {}),
        });
      },
      pushStep,
      removeNodes: (path, index, count, root) => {
        if (count <= 0) return;
        const list = getList(root);
        const parentChildren =
          path.length === 0
            ? list
            : (getNodeAt(list, path) as ElementNode | null)?.children;
        if (!parentChildren) return;
        const removed = parentChildren.slice(index, index + count);
        if (removed.length === 0) return;
        pushStep({
          index,
          insert: [],
          kind: 'spliceChildren',
          path,
          removed: cloneValue(removed),
          ...(root !== undefined ? { root } : {}),
        });
      },
      setLeafMarks: (path, marks, root) => {
        const leaf = getNodeAt(getList(root), path);
        if (!leaf || !isTextNode(leaf)) return;
        const prev: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const k of Object.keys(marks)) {
          if (k === 'text') continue;
          assertSafeObjectKey(k, 'mark key');
          prev[k] = Object.hasOwn(leaf, k) ? cloneValue(leaf[k]) : undefined;
          next[k] = marks[k] === undefined ? undefined : cloneValue(marks[k]);
        }
        pushStep({
          kind: 'setLeafMarks',
          next,
          path,
          prev,
          ...(root !== undefined ? { root } : {}),
        });
      },
      setMeta: (patch) => {
        const curMeta = curValue.meta ?? EMPTY_META;
        const prev: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) {
          assertSafeObjectKey(k, 'meta key');
          prev[k] = Object.hasOwn(curMeta, k)
            ? cloneValue(curMeta[k])
            : undefined;
          next[k] = patch[k] === undefined ? undefined : cloneValue(patch[k]);
        }
        pushStep({ kind: 'setMeta', next, prev });
      },
      setNodeProps: (path, props, root) => {
        const node = getNodeAt(getList(root), path);
        if (!node) return;
        const prev: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const k of Object.keys(props)) {
          if (k === 'children' || k === 'text') continue;
          assertSafeObjectKey(k, 'node prop key');
          prev[k] = Object.hasOwn(node, k)
            ? cloneValue((node as Record<string, unknown>)[k])
            : undefined;
          next[k] = props[k] === undefined ? undefined : cloneValue(props[k]);
        }
        pushStep({
          kind: 'setProps',
          next,
          path,
          prev,
          ...(root !== undefined ? { root } : {}),
        });
      },
      setRecord: (collection, id, value) => {
        const prev = readRecordSafe(curValue.records, collection, id);
        pushStep({
          collection,
          id,
          kind: 'recordOp',
          next: cloneValue(value),
          prev: prev === undefined ? undefined : cloneValue(prev),
        });
      },
      setSelection: (selection) => {
        assertOpen();
        const prev = curSel;
        const next = selection ? cloneValue(selection) : null;
        pushStep({ kind: 'setSelection', next, prev });
      },
      setStoredMarks: (marks) => {
        assertOpen();
        curStoredMarks = marks ? cloneValue(marks) : null;
      },
      splitNode: (path, position, props, root) => {
        const node = getNodeAt(getList(root), path);
        if (!node) return;
        if (isTextNode(node)) {
          const leafProps: Record<string, unknown> = {};
          for (const k of Object.keys(node)) {
            if (k !== 'text' && isSafeObjectKey(k)) {
              leafProps[k] = cloneValue(node[k]);
            }
          }
          pushStep({
            kind: 'splitNode',
            path,
            position,
            props: leafProps,
            ...(root !== undefined ? { root } : {}),
          });
          if (path.length >= 2) {
            const blockPath = path.slice(0, -1);
            const childIdx = (path.at(-1) ?? 0) + 1;
            const blockNode = getNodeAt(getList(root), blockPath);
            const blockProps: Record<string, unknown> = {};
            if (blockNode && isElementNode(blockNode)) {
              for (const k of Object.keys(blockNode)) {
                if (k !== 'children' && isSafeObjectKey(k)) {
                  blockProps[k] = cloneValue(blockNode[k]);
                }
              }
            }
            if (props) Object.assign(blockProps, cloneValue(props));
            pushStep({
              kind: 'splitNode',
              path: blockPath,
              position: childIdx,
              props: blockProps,
              ...(root !== undefined ? { root } : {}),
            });
          }
          return;
        }
        const blockProps: Record<string, unknown> = {};
        for (const k of Object.keys(node)) {
          if (k !== 'children' && isSafeObjectKey(k)) {
            blockProps[k] = cloneValue(node[k]);
          }
        }
        if (props) Object.assign(blockProps, cloneValue(props));
        pushStep({
          kind: 'splitNode',
          path,
          position,
          props: blockProps,
          ...(root !== undefined ? { root } : {}),
        });
      },
      get steps() {
        return recordedSteps;
      },
    };

    try {
      if ((activeKit.hookMask & HOOK_INTERCEPT_TX) !== 0) {
        const caps = getOrderedCapabilities();
        const interceptors: Array<(t: Transaction, next: () => void) => void> =
          [];
        for (const cap of caps) {
          if ((cap.hookMask & HOOK_INTERCEPT_TX) === 0) continue;
          const inst = getCapabilityInstance(cap);
          if (inst?.interceptTx) {
            interceptors.push(inst.interceptTx);
          }
        }
        let idx = 0;
        const dispatch = (): void => {
          if (idx < interceptors.length) {
            const current = interceptors[idx];
            idx += 1;
            current(txHandle, dispatch);
          } else {
            fn(txHandle);
          }
        };
        dispatch();
      } else {
        fn(txHandle);
      }
      sealed = true;

      return commitSteps(
        beforeValue,
        curValue,
        beforeSel,
        curSel,
        curStoredMarks,
        recordedSteps,
        meta,
        () => {
          inCommitLock = false;
        }
      );
    } catch (error) {
      abortCapabilities();
      throw error;
    } finally {
      sealed = true;
      inCommitLock = false;
    }
  }

  const read: EditorRead = {
    children: (root) => {
      const v = getProjectedRead();
      if (root === undefined) return v.children;
      if (!isSafeObjectKey(root)) return EMPTY_CHILDREN;
      return Object.hasOwn(v.roots, root) ? v.roots[root] : EMPTY_CHILDREN;
    },
    docVersion: () => session.docVersion,
    key: (at, root) => {
      const target = Array.isArray(at)
        ? getNodeAt(read.children(root), at as Path)
        : (at as Descendant);
      return target ? session.getNodeKey(target) : null;
    },
    marks: () => getProjectedRead().storedMarks,
    meta: () => getProjectedRead().meta,
    node: (at, root) => getNodeAt(read.children(root), at),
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
    selectionVersion: () => session.selectionVersion,
    value: () => {
      const v = getProjectedRead();
      return {
        children: v.children,
        ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
        ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
        ...(Object.keys(v.meta).length > 0 ? { meta: v.meta } : {}),
      };
    },
    version: () => session.version,
  };

  const resolvePlugin = (
    key: string,
    handle: AnyPluginHandle
  ): PluginHandleAccess<any, any, any, any> => {
    const cached = pluginAccessCache.get(key);
    if (cached) return cached;

    const entry = activeKit.pluginsByKey.get(key);
    const resolvedOptions = {
      ...(handle.defaultOptions as Record<string, unknown>),
      ...entry?.options,
      ...optionOverrides.get(key),
    };
    const state = createStateStore(
      handle.spec.stateFields ? handle.spec.stateFields() : {}
    );
    const ctx: PluginContext<any, any> = {
      editor,
      options: resolvedOptions,
      state,
    };
    const access: PluginHandleAccess<any, any, any, any> = {
      api: handle.spec.api ? handle.spec.api(ctx) : {},
      do: handle.spec.commands ? handle.spec.commands(ctx) : {},
      options: resolvedOptions,
      state,
    };
    pluginAccessCache.set(key, access);
    return access;
  };

  const editor: Editor = {
    _resolvePlugin: resolvePlugin,
    applySteps,
    attach: (lazyPlugins) => {
      if (destroyed || lazyPlugins.length === 0) return;
      const existing: AnyPlugin[] = activeKit.pluginsOrdered.map((e) =>
        Object.keys(e.options).length > 0
          ? e.handle.configure(e.options)
          : e.handle
      );
      const nextPlugins: AnyPlugin[] = [...existing];
      const invalidatedKeys = new Set<string>();
      for (const lp of lazyPlugins) {
        const handle = isConfiguredPlugin(lp) ? lp.handle : lp;
        invalidatedKeys.add(handle.key);
        if (isConfiguredPlugin(lp)) {
          optionOverrides.set(handle.key, {
            ...optionOverrides.get(handle.key),
            ...(lp.options as Record<string, unknown>),
          });
        }
        nextPlugins.push(lp);
      }
      activeKit = createKit(nextPlugins);
      for (const key of invalidatedKeys) {
        pluginAccessCache.delete(key);
      }
      cachedReadView = null;
      session.mountCapabilities(activeKit.capabilities, sessionHost);
    },
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cachedReadView = null;
      listeners.clear();
      pluginAccessCache.clear();
      session.destroy();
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
      if (!isDocumentSession(next)) {
        throw new Error('swapSession requires a valid DocumentSession');
      }
      if (next.destroyed) {
        throw new Error(
          `Cannot swap to destroyed DocumentSession "${next.id}"`
        );
      }
      if (next === session) return session;
      const prev = session;
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      prev.detach();
      session = next;
      session.resume(activeKit.capabilities, sessionHost);
      cachedReadView = null;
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
      for (const listener of listeners) {
        listener(swapCommit);
      }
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
