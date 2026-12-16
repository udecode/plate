import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import { chunkedFromArray, createChunkedDocValue } from './chunk-list';
import { cloneValue, getProjectedNodeOrigin, isSafeObjectKey } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  preserveProjectedNodeKeys,
  runReadProjectionCaps,
  viewToDocumentValue,
} from './commit-pipeline';
import {
  createEditor,
  setEditorReadOnly,
  withEditorReadOnlyGuard,
} from './editor';
import {
  createEditorApi,
  createEditorUpdate,
  createRootScope,
} from './editor-api';
import {
  buildEmptyPluginInstance,
  EDITOR_PLUGIN_RUNTIMES,
  makePluginViewStoreAdapter,
  type PluginReadMeta,
} from './editor-plugins';
import { createEditorRead } from './editor-read';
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
} from './editor-types';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createKit,
  createStateStore,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  AuthoredPolicyPort,
  HistoryReplayPort,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
} from './ports';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
} from './session';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryReplayExtensions,
  Path,
  Point,
  ReadView,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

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

function unwrapProjectionOrigin(node: object): object {
  let cur: object = node;
  for (let depth = 0; depth < 16; depth += 1) {
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return cur;
}

function findNodePathInTree(
  nodes: readonly Descendant[],
  targetNode: object,
  targetOrigin: object,
  targetKey: unknown,
  session: InternalSession,
  prefix: readonly number[] = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const curPath = [...prefix, i];
    if (
      node === targetNode ||
      node === targetOrigin ||
      (targetKey !== undefined && session.getNodeKey(node) === targetKey)
    ) {
      return curPath;
    }
    if (isElementNode(node) && node.children.length > 0) {
      const childPath = findNodePathInTree(
        node.children,
        targetNode,
        targetOrigin,
        targetKey,
        session,
        curPath
      );
      if (childPath) return childPath;
    }
  }
  return null;
}

function mapRawBlockIndexToProjected(
  rawBlock: Descendant | undefined,
  projBlocks: readonly Descendant[],
  session: InternalSession
): number {
  if (!rawBlock) return -1;
  const rawOrigin = unwrapProjectionOrigin(rawBlock);
  const rawKey = session.hasNodeKey(rawBlock)
    ? session.getNodeKey(rawBlock)
    : undefined;
  for (let i = 0; i < projBlocks.length; i += 1) {
    const pb = projBlocks[i];
    if (pb === rawBlock || unwrapProjectionOrigin(pb) === rawOrigin) return i;
    if (
      rawKey !== undefined &&
      session.hasNodeKey(pb) &&
      session.getNodeKey(pb) === rawKey
    ) {
      return i;
    }
  }
  return -1;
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

function projectSelectionForLens(
  rawSel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  session: InternalSession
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

  if (rawSel.kind === 'text') {
    const aIdx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.anchor.path[0]],
      projBlocks,
      session
    );
    const fIdx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.focus.path[0]],
      projBlocks,
      session
    );
    if (aIdx === -1 || fIdx === -1) return null;
    const clampedAnchor = clampPointOffsetInTree(
      projBlocks,
      [aIdx, ...rawSel.anchor.path.slice(1)],
      rawSel.anchor.offset
    );
    const clampedFocus = clampPointOffsetInTree(
      projBlocks,
      [fIdx, ...rawSel.focus.path.slice(1)],
      rawSel.focus.offset
    );
    return {
      ...rawSel,
      anchor: {
        ...rawSel.anchor,
        offset: clampedAnchor.offset,
        path: clampedAnchor.path,
      },
      focus: {
        ...rawSel.focus,
        offset: clampedFocus.offset,
        path: clampedFocus.path,
      },
    };
  }
  if (rawSel.kind === 'node') {
    const mappedPaths: Path[] = [];
    for (const p of rawSel.paths) {
      const idx = mapRawBlockIndexToProjected(
        rawBlocks[p[0]],
        projBlocks,
        session
      );
      if (idx !== -1) mappedPaths.push([idx, ...p.slice(1)]);
    }
    return mappedPaths.length === 0 ? null : { ...rawSel, paths: mappedPaths };
  }
  if (rawSel.kind === 'grid') {
    const idx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.tablePath[0]],
      projBlocks,
      session
    );
    return idx === -1
      ? null
      : { ...rawSel, tablePath: [idx, ...rawSel.tablePath.slice(1)] };
  }
  return rawSel;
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
    selection: projectSelectionForLens(cur.selection, cur, lensDoc, session),
    storedMarks: cur.storedMarks,
  };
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
  const parentControls = EDITOR_INTERNALS.get(parentEditor);
  const rootEditor = parentControls?.parentEditor ?? parentEditor;
  const rootControls = EDITOR_INTERNALS.get(rootEditor) ?? parentControls;
  const parentPluginRuntime = EDITOR_PLUGIN_RUNTIMES.get(rootEditor);
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentControls?.getViewScopeChain?.() ?? []),
    scope,
  ];

  let destroyed = false;
  let localReadOnly: boolean | undefined = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  for (const s of scopeChain) {
    if (typeof s.root === 'string' && s.root.length > 0) {
      scopedRoot = s.root === 'main' ? undefined : s.root;
    }
  }
  const ancestorLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const hasProjection = scopeChain.some((s) =>
    Boolean(s.projectionMode || s.lens)
  );
  const scopedUserId = scope.userId ?? parentEditor.userId;

  const viewCleanups = new Set<() => void>();
  const viewStateListeners = new Set<() => void>();
  let cachedPluginKit: CompiledKit | null = null;
  type ViewPluginEntry = {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<Record<string, unknown>>;
  };
  const viewPluginCache = new Map<AnyPluginHandle, ViewPluginEntry>();
  const resolvingViewPlugins = new Map<AnyPluginHandle, ViewPluginEntry>();

  const skipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    for (const id of collectLensCapabilityIds(lens)) skipCapIds.add(id);
  }
  if (scopeChain.some((s) => Boolean(s.projectionMode))) {
    skipCapIds.add(AUTHORED_CAPABILITY_ID);
  }

  const isParentDestroyed = (): boolean =>
    Boolean(
      parentControls?.isDestroyed() ||
      rootControls?.isDestroyed() ||
      rootControls?.getRawSession().destroyed
    );
  const isViewReadOnly = (): boolean => {
    if (destroyed || anyReadOnlyLens || localReadOnly === true) {
      return true;
    }
    return Boolean(
      parentEditor.read.readOnly() || parentEditor.read.view.isReadOnly()
    );
  };
  const isWriteBlocked = (): boolean =>
    destroyed ||
    isParentDestroyed() ||
    isViewReadOnly() ||
    Boolean(rootControls?.isReadOnlyGuarded());

  const lensWriteCheck: EditorAdmissionCheck | undefined =
    ancestorLenses.length > 0
      ? (draft: CommitDraft) => {
          for (const lens of ancestorLenses) {
            const res = lens.checkWrite(draft);
            if (res && !res.allow) return res;
          }
          return { allow: true };
        }
      : undefined;

  let cachedSess: InternalSession | null = null;
  let cachedVer = -1;
  let cachedEpoch = -1;
  let cachedKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<Record<string, unknown>> | null,
    session: InternalSession
  ): ReadView => {
    const { kit } = parentEditor;
    const rawView: ReadView = {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: rawSelection,
      storedMarks: rawStoredMarks,
    };

    let curView: ReadView;
    let startIdx = 0;
    const firstScope = scopeChain[0];
    if (firstScope?.projectionMode && firstScope.projectAuthored) {
      const preKitView = runReadProjectionCaps(
        session,
        rawView,
        kit.capabilities,
        skipCapIds
      );
      const filteredRecords = firstScope.lens
        ? (firstScope.lens.projectValue(toDocInput(preKitView)).records ??
          EMPTY_RECORDS)
        : preKitView.records;
      const docForAuthored: DocumentValue = {
        children: rawValue.children,
        ...(rawValue.meta && Object.keys(rawValue.meta).length > 0
          ? { meta: rawValue.meta }
          : {}),
        ...(Object.keys(filteredRecords).length > 0
          ? { records: filteredRecords }
          : {}),
        ...(rawValue.roots && Object.keys(rawValue.roots).length > 0
          ? { roots: rawValue.roots }
          : {}),
      };
      const authoredDoc = firstScope.projectAuthored(
        docForAuthored,
        firstScope.projectionMode
      );
      curView = runReadProjectionCaps(
        session,
        {
          children: authoredDoc.children,
          meta: authoredDoc.meta ?? EMPTY_META,
          records: authoredDoc.records ?? EMPTY_RECORDS,
          roots: authoredDoc.roots ?? EMPTY_ROOTS,
          selection: rawSelection,
          storedMarks: rawStoredMarks,
        },
        kit.capabilities,
        skipCapIds
      );
      if (firstScope.lens) {
        curView = applyLensToView(curView, firstScope.lens, session);
      }
      startIdx = 1;
    } else if (rootControls && rawValue === session.valueRef) {
      curView = rootControls.projectRawReadView(
        skipCapIds.size > 0 ? skipCapIds : undefined
      );
    } else {
      curView = runReadProjectionCaps(
        session,
        rawView,
        kit.capabilities,
        skipCapIds
      );
    }

    for (let i = startIdx; i < scopeChain.length; i += 1) {
      const s = scopeChain[i];
      if (s.projectionMode && s.projectAuthored) {
        const filteredRecords = s.lens
          ? (s.lens.projectValue(toDocInput(curView)).records ?? EMPTY_RECORDS)
          : curView.records;
        const authoredDoc = s.projectAuthored(
          {
            children: curView.children,
            ...(Object.keys(curView.meta).length > 0
              ? { meta: curView.meta }
              : {}),
            ...(Object.keys(filteredRecords).length > 0
              ? { records: filteredRecords }
              : {}),
            ...(Object.keys(curView.roots).length > 0
              ? { roots: curView.roots }
              : {}),
          },
          s.projectionMode
        );
        curView = {
          children: authoredDoc.children,
          meta: authoredDoc.meta ?? EMPTY_META,
          records: authoredDoc.records ?? EMPTY_RECORDS,
          roots: authoredDoc.roots ?? EMPTY_ROOTS,
          selection: curView.selection,
          storedMarks: curView.storedMarks,
        };
      }
      if (s.lens) {
        curView = applyLensToView(curView, s.lens, session);
      }
    }

    preserveProjectedNodeKeys(
      rawValue.children,
      curView.children,
      session.copyNodeKey
    );
    if (rawValue.roots && curView.roots) {
      for (const rKey of Object.keys(curView.roots)) {
        if (
          Object.hasOwn(rawValue.roots, rKey) &&
          Object.hasOwn(curView.roots, rKey)
        ) {
          preserveProjectedNodeKeys(
            rawValue.roots[rKey],
            curView.roots[rKey],
            session.copyNodeKey
          );
        }
      }
    }
    return curView;
  };

  const projectTxDoc = (rawDoc: DocumentValue): DocumentValue => {
    const rawSession = rootControls?.getRawSession();
    if (!rawSession) return rawDoc;
    return viewToDocumentValue(
      projectDocFromRaw(
        rawDoc,
        rawSession.selection,
        rawSession.storedMarks,
        rawSession
      )
    );
  };

  const runInWriteGate = <T>(fn: () => T): T => {
    const withProjection =
      hasProjection && rootControls
        ? () => rootControls.runWithTxProjector(projectTxDoc, fn)
        : fn;
    return lensWriteCheck && rootControls
      ? rootControls.runWithAdmissionCheck(lensWriteCheck, withProjection)
      : withProjection();
  };

  const getProjectedRead = (): ReadView => {
    if (destroyed || isParentDestroyed()) return DESTROYED_READ_VIEW;
    const rawSession = rootControls?.getRawSession();
    if (!rawSession || rawSession.destroyed) return DESTROYED_READ_VIEW;
    if (!hasProjection && rootControls) {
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
    if (!commit || !hasProjection) return commit;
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
      | (import('./ports').HistoryReplayPortApi & HistoryReplayExtensions)
      | undefined = rootControls?.getRawSession().getPort(HistoryReplayPort);
    if (!raw) return undefined;
    const { restore, toJSON } = raw;
    return {
      ...raw,
      canRedo: () => (isWriteBlocked() ? false : raw.canRedo()),
      canUndo: () => (isWriteBlocked() ? false : raw.canUndo()),
      clear: () => {
        if (!isWriteBlocked()) runInWriteGate(() => raw.clear());
      },
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ) => {
        if (!isWriteBlocked()) {
          runInWriteGate(() => raw.record?.(effect, value, opts));
        }
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        if (!isWriteBlocked()) {
          runInWriteGate(() => raw.recordEffect?.(label, undo, redo));
        }
      },
      redo: () => (isWriteBlocked() ? false : runInWriteGate(() => raw.redo())),
      register: (...args: unknown[]) =>
        isWriteBlocked()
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
              isWriteBlocked()
                ? false
                : runInWriteGate(() => restore(snapshot)),
          }
        : {}),
      ...(toJSON ? { toJSON: () => toJSON() } : {}),
      undo: () => (isWriteBlocked() ? false : runInWriteGate(() => raw.undo())),
    };
  };

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isWriteBlocked()) return null;
    const mergedMeta: CommitMeta | undefined =
      scopedUserId && !meta?.userId ? { ...meta, userId: scopedUserId } : meta;
    return runInWriteGate(() => rootEditor.tx(fn, mergedMeta));
  };

  const resolveTargetPath = (
    at: Path | Descendant,
    targetRoot?: string
  ): Path | null => {
    const rawSession = rootControls?.getRawSession();
    if (!rawSession) return Array.isArray(at) ? at : null;
    const effectiveRoot =
      targetRoot === 'main' ? undefined : (targetRoot ?? scopedRoot);
    const rawBlocks =
      effectiveRoot === undefined
        ? rawSession.valueRef.children
        : rawSession.valueRef.roots &&
            isSafeObjectKey(effectiveRoot) &&
            Object.hasOwn(rawSession.valueRef.roots, effectiveRoot)
          ? rawSession.valueRef.roots[effectiveRoot]
          : [];
    if (!Array.isArray(at)) {
      const origin = unwrapProjectionOrigin(at);
      const nodeKey = rawSession.hasNodeKey(at)
        ? rawSession.getNodeKey(at)
        : undefined;
      return findNodePathInTree(rawBlocks, at, origin, nodeKey, rawSession);
    }
    const needsRemap =
      hasProjection || (parentEditor.kit.hookMask & HOOK_PROJECT_READ) !== 0;
    if (!needsRemap || at.length === 0) return at;
    const projBlock = scopedRead.children(effectiveRoot)[at[0]];
    if (!projBlock) return null;
    const projOrigin = unwrapProjectionOrigin(projBlock);
    const projKey = rawSession.hasNodeKey(projBlock)
      ? rawSession.getNodeKey(projBlock)
      : undefined;
    for (let i = 0; i < rawBlocks.length; i += 1) {
      const rb = rawBlocks[i];
      if (
        rb === projBlock ||
        rb === projOrigin ||
        (projKey !== undefined &&
          rawSession.hasNodeKey(rb) &&
          rawSession.getNodeKey(rb) === projKey)
      ) {
        return [i, ...at.slice(1)];
      }
    }
    return null;
  };

  const guardedProxyCache = new WeakMap<object, object>();
  const refusingProxyCache = new WeakMap<object, object>();

  const wrapGuardedValue = (val: unknown, targetObj: object): unknown => {
    if (typeof val === 'function') {
      return (...args: unknown[]) =>
        isWriteBlocked()
          ? withEditorReadOnlyGuard(rootEditor, () =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            )
          : runInWriteGate(() =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            );
    }
    return val && typeof val === 'object' ? wrapGuardedObject(val) : val;
  };

  const wrapGuardedObject = <T extends object>(target: T): T => {
    const cached = guardedProxyCache.get(target);
    if (cached) return cached as T;
    const proxy = new Proxy(target, {
      get: (obj, prop) => wrapGuardedValue(Reflect.get(obj, prop, obj), obj),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!desc || !desc.configurable || desc.get || desc.set) return desc;
        return { ...desc, value: wrapGuardedValue(desc.value, obj) };
      },
    });
    guardedProxyCache.set(target, proxy);
    return proxy;
  };

  const wrapRefusingValue = (
    val: unknown,
    targetObj: object,
    refusedValue: unknown
  ): unknown => {
    if (typeof val === 'function') {
      return (...args: unknown[]) =>
        isWriteBlocked()
          ? refusedValue
          : runInWriteGate(() =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            );
    }
    return val && isPlainObject(val)
      ? wrapRefusingObject(val, refusedValue)
      : val;
  };

  const wrapRefusingObject = <T extends object>(
    target: T,
    refusedValue: unknown = false
  ): T => {
    const cached = refusingProxyCache.get(target);
    if (cached) return cached as T;
    const proxy = new Proxy(target, {
      apply: (fn, thisArg, args) =>
        isWriteBlocked()
          ? refusedValue
          : runInWriteGate(() =>
              Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, args)
            ),
      get: (obj, prop) =>
        wrapRefusingValue(Reflect.get(obj, prop, obj), obj, refusedValue),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!desc || !desc.configurable || desc.get || desc.set) return desc;
        return {
          ...desc,
          value: wrapRefusingValue(desc.value, obj, refusedValue),
        };
      },
    });
    refusingProxyCache.set(target, proxy);
    return proxy;
  };

  const wrapViewStateStore = <T extends object>(
    store: StateStore<T>
  ): StateStore<T> => ({
    get: store.get,
    set: ((...args: [any, any?]) => {
      if (!isWriteBlocked()) {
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
    getDocValue: () => {
      if (destroyed || isParentDestroyed()) return DESTROYED_DOC_VALUE;
      if (!hasProjection) return parentEditor.read.value();
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: getGuardedHistoryPort,
    getLastCommit: () =>
      destroyed || isParentDestroyed()
        ? null
        : sanitizeCommit(parentEditor.lastCommit()),
    getProjectedRead,
    getSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    hasReadMiddleware: (name) =>
      parentPluginRuntime?.hasReadMiddleware(name) ?? false,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isFocused: () =>
      !destroyed &&
      !isParentDestroyed() &&
      (localFocused || parentEditor.read.view.isFocused()),
    isProjected: () =>
      hasProjection ||
      Boolean(scopedRoot) ||
      (parentEditor.kit.hookMask & HOOK_PROJECT_READ) !== 0,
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
    resolveTargetPath,
    rootName: () => scopedRoot ?? parentEditor.read.view.root(),
    runWithCommandMiddleware: <T>(
      cmdName: string,
      input: unknown,
      baseFn: (resolvedInput: unknown) => T
    ): T =>
      parentPluginRuntime
        ? parentPluginRuntime.runWithCommandMiddleware(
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

  const scopedRead = createEditorRead(surface);
  const scopedUpdate = createEditorUpdate(surface, scopedRead);
  const scopedApi = createEditorApi(surface, scopedRead);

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
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      return getGuardedHistoryPort() as unknown as T | undefined;
    }
    const rawPort = parentEditor.getPort(token);
    if (!rawPort || typeof rawPort !== 'object') return rawPort;
    if (
      scopedRoot !== undefined &&
      token === (LockPolicyPort as unknown as PortToken<T>)
    ) {
      const lockPort = rawPort as unknown as LockPolicyPortApi;
      const wrapped: LockPolicyPortApi = {
        isPathLocked: (path, root, options) =>
          lockPort.isPathLocked(path, root ?? scopedRoot, options),
        isRootLocked: (root) => lockPort.isRootLocked(root ?? scopedRoot),
      };
      return wrapped as unknown as T;
    }
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return new Proxy(rawPort as Record<string, unknown>, {
        get(obj, prop) {
          const val = Reflect.get(obj, prop, obj);
          if (typeof val !== 'function') return val;
          if (
            prop === 'getMode' ||
            prop === 'getViewMode' ||
            prop === 'project'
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

  const destroyView = (): void => {
    if (destroyed) return;
    destroyed = true;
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
    viewStateListeners.clear();
    viewPluginCache.clear();
  };

  const viewSessionFacade: DocumentSession = {
    destroy: destroyView,
    detach: destroyView,
    get epoch() {
      return parentEditor.getSession().epoch;
    },
    get id() {
      return `${parentEditor.getSession().id}:view`;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : scopedRead.value()),
  };

  const subscribeViewCommit = (
    subscribeFn: Editor['subscribe'],
    listener: (commit: Commit) => void
  ): (() => void) => {
    if (destroyed) return () => {};
    const unsub = subscribeFn((commit) => {
      if (destroyed) return;
      const safe = sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    viewCleanups.add(unsub);
    return () => {
      viewCleanups.delete(unsub);
      unsub();
    };
  };

  const viewKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node || destroyed) return parentEditor.key.id;
      const rawSession = rootControls?.getRawSession();
      if (!rawSession) return parentEditor.key.id;
      const target = Array.isArray(node) ? scopedRead.node(node) : node;
      return target
        ? String(rawSession.getNodeKey(target))
        : parentEditor.key.id;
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
            ? wrapRefusingObject(access.do as object, false)
            : access.do,
        state: resolved ? access.state : wrapViewStateStore(access.state),
      };
    },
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
    api: scopedApi,
    applySteps: (steps, meta) =>
      isWriteBlocked()
        ? null
        : runInWriteGate(() => rootEditor.applySteps(steps, meta)),
    attach: (lazyPlugins) => {
      if (!isWriteBlocked() && !hasProjection) parentEditor.attach(lazyPlugins);
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isWriteBlocked() ? false : runInWriteGate(() => rootEditor.can(fn)),
      {
        command: (...args: unknown[]) =>
          isWriteBlocked() ? false : parentEditor.can.command(...args),
      }
    ),
    createAnchor: (point, root) => {
      if (destroyed || isParentDestroyed()) return INERT_ANCHOR;
      const handle = parentEditor.createAnchor(point, root ?? scopedRoot);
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
      const handle = parentEditor.createRangeAnchor(
        anchor,
        focus,
        root ?? scopedRoot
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
      destroyed ? null : sanitizeCommit(parentEditor.lastCommit()),
    options: scope.rawOptions ?? {},
    plugin: <THandle extends { readonly key: string }>(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      if (!parentEditor.kit.pluginsByKey.has(handle.key)) {
        return buildEmptyPluginInstance<THandle>(
          handle.key,
          wrapViewStateStore(createStateStore<Record<string, unknown>>({}))
        );
      }
      const rawHandle = handle as unknown as AnyPluginHandle;
      const entry = parentEditor.kit.pluginsByKey.get(handle.key);
      const activeHandle = entry ? entry.handle : rawHandle;
      const resolved = getOrResolveViewPlugin(handle.key, activeHandle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(handle.key, rawHandle);
      const guardedCommands =
        access.do && typeof access.do === 'object'
          ? wrapRefusingObject(access.do as object, false)
          : access.do;
      const guardedUpdateMethods = wrapRefusingObject(
        resolved?.readMeta.updateMethods ??
          (access.do as Record<string, unknown>),
        false
      );
      const viewStoreObj =
        resolved?.viewStore ??
        wrapViewStateStore(createStateStore<Record<string, unknown>>({}));
      const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
      return {
        ...access,
        api: (access.api && typeof access.api === 'object'
          ? wrapGuardedObject(access.api as object)
          : access.api) as ExtractPluginApi<THandle>,
        commands: guardedCommands as ExtractPluginCommands<THandle>,
        do: guardedCommands as ExtractPluginCommands<THandle>,
        installed: true,
        key: handle.key,
        options: access.options as ExtractPluginOptions<THandle>,
        read: wrapGuardedObject(
          resolved?.readMeta.readProxy ?? {
            list: () => [],
            reviewOf: () => ({ marks: [] }),
            ...(access.api as Record<string, unknown>),
          }
        ) as unknown as PluginInstanceAccess<THandle>['read'],
        rules: activeHandle.spec.rules ?? {},
        schema: {
          element: parentEditor.kit.schema.element(nodeType) ?? {},
          mark: {},
          property: {},
          type: nodeType,
        },
        shortcuts: activeHandle.spec.shortcuts ?? {},
        slots: resolved?.readMeta.slots ?? activeHandle.spec.slots ?? {},
        state: access.state as StateStore<ExtractPluginState<THandle>>,
        store: access.state as PluginInstanceAccess<THandle>['store'],
        update: Object.assign(
          (_uOpts?: Record<string, unknown>) => guardedUpdateMethods,
          guardedUpdateMethods
        ) as PluginInstanceAccess<THandle>['update'],
        viewStore: makePluginViewStoreAdapter(
          viewStoreObj
        ) as unknown as PluginInstanceAccess<THandle>['viewStore'],
      };
    },
    read: scopedRead,
    root: (name) =>
      createRootScope(
        { api: scopedApi, read: scopedRead, scopedRoot, tx: scopedTx },
        name
      ),
    subscribe: (listener) =>
      subscribeViewCommit(parentEditor.subscribe, listener),
    subscribeCommit: (listener) =>
      subscribeViewCommit(parentEditor.subscribeCommit, listener),
    swapSession: (next) =>
      isWriteBlocked() || hasProjection
        ? viewSessionFacade
        : parentEditor.swapSession(next),
    tx: scopedTx,
    update: scopedUpdate,
    use: ((handle: PluginHandle<any, any, any, any, any, any>) =>
      handle.of(view)) as Editor['use'],
    userId: scopedUserId,
  };

  EDITOR_INTERNALS.set(view, {
    admissionChecks: rootControls?.admissionChecks ?? new Set(),
    getRawSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: anyReadOnlyLens ? true : localReadOnly,
      root: scopedRoot ?? parentEditor.read.view.root(),
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isDryRun: () => rootControls?.isDryRun() ?? false,
    isReadOnlyGuarded: () => Boolean(rootControls?.isReadOnlyGuarded()),
    isView: true,
    parentEditor: rootEditor,
    projectRawReadView: (extraSkip) => {
      if (!extraSkip || extraSkip.size === 0) return getProjectedRead();
      const rawSession = rootControls?.getRawSession();
      if (!rawSession || destroyed || isParentDestroyed()) {
        return DESTROYED_READ_VIEW;
      }
      const combinedSkip = new Set<symbol>(skipCapIds);
      for (const id of extraSkip) combinedSkip.add(id);
      let curView = rootControls
        ? rootControls.projectRawReadView(combinedSkip)
        : getProjectedRead();
      for (const s of scopeChain) {
        if (
          s.projectionMode &&
          s.projectAuthored &&
          !combinedSkip.has(AUTHORED_CAPABILITY_ID)
        ) {
          const filteredRecords = s.lens
            ? (s.lens.projectValue(toDocInput(curView)).records ??
              EMPTY_RECORDS)
            : curView.records;
          const authoredDoc = s.projectAuthored(
            {
              children: curView.children,
              ...(Object.keys(curView.meta).length > 0
                ? { meta: curView.meta }
                : {}),
              ...(Object.keys(filteredRecords).length > 0
                ? { records: filteredRecords }
                : {}),
              ...(Object.keys(curView.roots).length > 0
                ? { roots: curView.roots }
                : {}),
            },
            s.projectionMode
          );
          curView = {
            children: authoredDoc.children,
            meta: authoredDoc.meta ?? EMPTY_META,
            records: authoredDoc.records ?? EMPTY_RECORDS,
            roots: authoredDoc.roots ?? EMPTY_ROOTS,
            selection: curView.selection,
            storedMarks: curView.storedMarks,
          };
        }
        if (s.lens) {
          curView = applyLensToView(curView, s.lens, rawSession);
        }
      }
      return curView;
    },
    runReadOnlyGuarded: <T>(fn: () => T): T =>
      withEditorReadOnlyGuard(rootEditor, fn),
    runWithAdmissionCheck: <T>(check: EditorAdmissionCheck, fn: () => T): T =>
      rootControls ? rootControls.runWithAdmissionCheck(check, fn) : fn(),
    runWithTxProjector: <T>(
      projector: (doc: DocumentValue) => DocumentValue,
      fn: () => T
    ): T =>
      rootControls ? rootControls.runWithTxProjector(projector, fn) : fn(),
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && localFocused !== patch.focused) {
        localFocused = patch.focused;
        changed = true;
      }
      if (patch.readOnly !== undefined) {
        const nextRo = anyReadOnlyLens ? true : patch.readOnly;
        if (localReadOnly !== nextRo) {
          localReadOnly = nextRo;
          changed = true;
        }
      }
      if (patch.viewing !== undefined && localViewing !== patch.viewing) {
        localViewing = patch.viewing;
        changed = true;
      }
      if (changed) for (const l of [...viewStateListeners]) l();
    },
    subscribeViewState: (listener) => {
      viewStateListeners.add(listener);
      return () => {
        viewStateListeners.delete(listener);
      };
    },
  });

  return view;
}

const BRANCH_SOURCE_SYMBOL = Symbol.for('platejs.vnext.branchSource');

let branchCounter = 0;

/** Creates an isolated, independent branch editor preserving state/guards without double-projection or activate() side effects. */
export function createCoreBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): Editor & {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
} {
  branchCounter += 1;
  let destroyed = false;
  let id: string;
  let branchEditor: Editor;
  let branchSourceMeta:
    | {
        readonly isProjectedView: boolean;
        readonly sourceEditor: Editor;
        readonly sourceSessionId?: string;
      }
    | undefined;

  if (typeof editorOrId === 'string') {
    id = editorOrId;
    const raw = valueOrOptions as DocumentValue | undefined;
    const isExplicitEmpty =
      !raw?.children ||
      (Array.isArray(raw.children) && raw.children.length === 0);
    const initialVal: DocumentValue = raw?.children
      ? cloneValue(raw)
      : { children: [] };
    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (isExplicitEmpty) {
      branchSession.valueRef = createChunkedDocValue(
        chunkedFromArray([]),
        initialVal.roots ? cloneValue(initialVal.roots) : undefined,
        initialVal.records ? cloneValue(initialVal.records) : undefined,
        initialVal.meta ? cloneValue(initialVal.meta) : undefined
      );
    }
    branchEditor = createEditor(createKit([]), branchSession, { id });
  } else {
    const opts =
      valueOrOptions &&
      typeof valueOrOptions === 'object' &&
      !Array.isArray(valueOrOptions)
        ? (valueOrOptions as Record<string, unknown>)
        : undefined;
    id =
      typeof opts?.id === 'string' && opts.id.length > 0
        ? opts.id
        : `branch_${editorOrId.id}_${branchCounter}`;
    const userId =
      typeof opts?.userId === 'string' ? opts.userId : editorOrId.userId;

    const srcControls = EDITOR_INTERNALS.get(editorOrId);
    const srcScopeChain = srcControls?.getViewScopeChain?.() ?? [];
    const srcLenses = srcScopeChain
      .map((s) => s.lens)
      .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
    const isProjectedView = Boolean(
      srcControls?.isView &&
      srcScopeChain.some((s) => Boolean(s.lens || s.projectionMode))
    );
    const rawSession = srcControls?.getRawSession();
    const hasExplicitChildren = Boolean(opts && Array.isArray(opts.children));
    if (!hasExplicitChildren) {
      branchSourceMeta = {
        isProjectedView,
        sourceEditor: editorOrId,
        sourceSessionId: rawSession?.id,
      };
    }

    const initialVal: DocumentValue = hasExplicitChildren
      ? cloneValue(opts as unknown as DocumentValue)
      : isProjectedView
        ? cloneValue(editorOrId.read.value() as DocumentValue)
        : cloneValue(
            rawSession
              ? rawSession.valueRef
              : (editorOrId.read.value() as DocumentValue)
          );

    const branchKitPlugins: AnyPlugin[] = [];
    const strippedBeforeCommitGuards: EditorAdmissionCheck[] = [];
    for (const entry of editorOrId.kit.pluginsOrdered) {
      if (isProjectedView && entry.handle.spec.capabilities) {
        const caps =
          typeof entry.handle.spec.capabilities === 'function'
            ? entry.handle.spec.capabilities(entry.options)
            : entry.handle.spec.capabilities;
        const hasProjectRead = caps.some(
          (c) => (c.hookMask & HOOK_PROJECT_READ) !== 0
        );
        if (hasProjectRead) {
          const isAuthored = caps.some((c) => c.id === AUTHORED_CAPABILITY_ID);
          const hasWriteGuard =
            !isAuthored &&
            caps.some((c) => (c.hookMask & HOOK_BEFORE_COMMIT) !== 0);
          if (!hasWriteGuard) {
            if (!isAuthored && rawSession) {
              for (const c of caps) {
                if ((c.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
                  const guard = rawSession.capabilityInstances.get(
                    c.id
                  )?.beforeCommit;
                  if (guard) strippedBeforeCommitGuards.push(guard);
                }
              }
            }
            continue;
          }
        }
      }
      const clonedOpts = cloneValue(entry.options);
      branchKitPlugins.push(
        Object.keys(clonedOpts).length > 0
          ? entry.handle.configure(clonedOpts)
          : entry.handle
      );
    }

    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (
      Array.isArray(initialVal.children) &&
      initialVal.children.length === 0
    ) {
      branchSession.valueRef = createChunkedDocValue(
        chunkedFromArray([]),
        initialVal.roots ? cloneValue(initialVal.roots) : undefined,
        initialVal.records ? cloneValue(initialVal.records) : undefined,
        initialVal.meta ? cloneValue(initialVal.meta) : undefined
      );
    }
    if (rawSession) {
      branchSession.docVersion = rawSession.docVersion;
      branchSession.version = rawSession.version;
      branchSession.selection = isProjectedView
        ? cloneValue(editorOrId.read.selection())
        : cloneValue(rawSession.selection);
      branchSession.storedMarks = cloneValue(rawSession.storedMarks);
      for (const [field, val] of rawSession.stateFields) {
        branchSession.stateFields.set(field, cloneValue(val));
      }
      for (const [lineage, store] of rawSession.pluginStates) {
        branchSession.pluginStates.set(
          lineage,
          createStateStore(cloneValue(store.snapshot()) as object)
        );
      }
      for (const [lineage, store] of rawSession.pluginViewStores) {
        branchSession.pluginViewStores.set(
          lineage,
          createStateStore(
            cloneValue(store.snapshot()) as Record<string, unknown>
          )
        );
      }
    }

    branchEditor = createEditor(createKit(branchKitPlugins), branchSession, {
      clonePluginOptions: true,
      id,
      skipPluginActivation: true,
      ...(userId ? { userId } : {}),
    });

    const branchControls = EDITOR_INTERNALS.get(branchEditor);
    const rootControls = EDITOR_INTERNALS.get(
      srcControls?.parentEditor ?? editorOrId
    );
    if (branchControls) {
      if (rootControls) {
        for (const check of rootControls.admissionChecks) {
          branchControls.admissionChecks.add(check);
        }
      }
      for (const guard of strippedBeforeCommitGuards) {
        branchControls.admissionChecks.add(guard);
      }
      for (const lens of srcLenses) {
        branchControls.admissionChecks.add((draft) => lens.checkWrite(draft));
      }
    }
    if (
      editorOrId.read.readOnly() ||
      srcLenses.some((l) => l.readOnly) ||
      opts?.readOnly === true
    ) {
      setEditorReadOnly(branchEditor, true);
    }
  }

  const baseDestroy = branchEditor.destroy;
  return Object.defineProperties(
    branchEditor as unknown as Record<string, unknown>,
    {
      ...(branchSourceMeta
        ? {
            [BRANCH_SOURCE_SYMBOL]: {
              configurable: false,
              enumerable: false,
              value: Object.freeze(branchSourceMeta),
              writable: false,
            },
          }
        : {}),
      destroy: {
        configurable: true,
        enumerable: true,
        value: () => {
          if (destroyed) return;
          destroyed = true;
          baseDestroy();
        },
        writable: true,
      },
      id: { configurable: true, enumerable: true, value: id, writable: false },
      value: {
        configurable: true,
        enumerable: true,
        get: (): DocumentValue =>
          destroyed
            ? { children: [] }
            : (branchEditor.read.value() as DocumentValue),
      },
    }
  ) as unknown as Editor & {
    readonly destroy: () => void;
    readonly id: string;
    readonly value: DocumentValue;
  };
}
