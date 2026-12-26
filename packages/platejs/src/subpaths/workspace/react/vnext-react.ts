import React, {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type Editor,
  type HistoryReplayPortApi,
  type Range,
  sameValue,
} from '../../../core';
import type {
  DocHandleSnapshot,
  DocId,
  DocSummary,
  DocUrl,
  ShapeSpec,
  Workspace,
  WorkspaceGraphReader,
  WorkspaceOpenOptions,
  WorkspaceShapeSnapshot,
  WorkspaceShapeSubscription,
} from '../../../workspace';
import type {
  MultiBuffer,
  MultiBufferExcerpt,
  MultiBufferSnapshot,
} from '../../../workspace/multibuffer';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionHost,
  WorkspaceTransclusionSnapshot,
} from '../../../workspace/transclusion';

const WorkspaceContext = createContext<Workspace | null>(null);
const WorkspaceTransclusionHostContext =
  createContext<WorkspaceTransclusionHost | null>(null);

/** Provides a Workspace instance and optional transclusion host via React context. */
export function WorkspaceProvider<TEditor = Editor>({
  children,
  transclusionHost,
  workspace,
}: {
  readonly children?: ReactNode;
  readonly transclusionHost?: WorkspaceTransclusionHost | null;
  readonly workspace: Workspace<TEditor>;
}): ReactElement {
  const inner =
    transclusionHost !== undefined
      ? React.createElement(
          WorkspaceTransclusionHostContext.Provider,
          { value: transclusionHost },
          children
        )
      : children;
  return React.createElement(
    WorkspaceContext.Provider,
    { value: workspace as unknown as Workspace },
    inner
  );
}

/** Returns the Workspace instance from the nearest WorkspaceProvider. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) {
    throw new Error(
      'useWorkspace must be called inside a <WorkspaceProvider>.'
    );
  }
  return workspace;
}

const emptySubscribe = (_listener: () => void) => () => {};

/** Subscribes to a workspace document handle snapshot by ID or URL. */
export function useDocHandle<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl | null | undefined,
  options?: Readonly<{
    autoOpen?: boolean;
    resolve?: WorkspaceOpenOptions['resolve'];
  }>
): DocHandleSnapshot<TEditor> | null {
  const handle = idOrUrl ? workspace.doc(idOrUrl) : null;
  const autoOpen = options?.autoOpen ?? false;
  const resolveOpt = options?.resolve;

  useEffect(() => {
    if (!autoOpen || !idOrUrl) return;
    void workspace.open(
      idOrUrl,
      resolveOpt ? { resolve: resolveOpt } : undefined
    );
  }, [autoOpen, idOrUrl, resolveOpt, workspace]);

  const lastSnapRef = useRef<{
    dirty: boolean;
    handle: typeof handle;
    rawSnapshot: DocHandleSnapshot<TEditor> | null;
    snapshot: DocHandleSnapshot<TEditor> | null;
  }>({ dirty: false, handle: null, rawSnapshot: null, snapshot: null });

  const subscribe = useCallback(
    (onChange: () => void) =>
      handle ? handle.subscribe(onChange) : emptySubscribe(onChange),
    [handle]
  );
  const getSnapshot = useCallback(() => {
    if (!handle) {
      lastSnapRef.current = {
        dirty: false,
        handle: null,
        rawSnapshot: null,
        snapshot: null,
      };
      return null;
    }
    const next = handle.snapshot();
    const dirty = handle.isDirty();
    const prev = lastSnapRef.current;
    if (
      prev.handle === handle &&
      prev.snapshot !== null &&
      prev.dirty === dirty &&
      (prev.rawSnapshot === next ||
        (prev.snapshot.status === next.status &&
          prev.snapshot.editor === next.editor &&
          prev.snapshot.summary === next.summary))
    ) {
      return prev.snapshot;
    }
    const returned = Object.is(next, prev.snapshot)
      ? Object.freeze({ ...next })
      : next;
    lastSnapRef.current = {
      dirty,
      handle,
      rawSnapshot: next,
      snapshot: returned,
    };
    return returned;
  }, [handle]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to workspace revisions and returns the current document graph reader. */
export function useWorkspaceGraph<TEditor = Editor>(
  workspace: Workspace<TEditor>
): WorkspaceGraphReader {
  const subscribe = useCallback(
    (onChange: () => void) => workspace.subscribe(onChange),
    [workspace]
  );
  const getSnapshot = useCallback(() => workspace.revision(), [workspace]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return workspace.graph;
}

const EMPTY_SHAPE_DOCS: readonly DocSummary[] = Object.freeze([]);
const INITIAL_SHAPE_SNAPSHOT: WorkspaceShapeSnapshot = Object.freeze({
  cursor: null,
  docs: EMPTY_SHAPE_DOCS,
  status: 'connecting' as const,
});

const shapeFilterFnIds = new WeakMap<(...args: never[]) => unknown, number>();
let nextShapeFilterFnId = 1;

function serializeShapeValue(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'num:NaN';
    if (!Number.isFinite(value)) {
      return value > 0 ? 'num:Inf' : 'num:-Inf';
    }
    if (Object.is(value, -0)) return 'num:-0';
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (typeof value === 'symbol') return `sym:${String(value)}`;
  if (typeof value === 'function') {
    const fn = value as (...args: never[]) => unknown;
    let id = shapeFilterFnIds.get(fn);
    if (id === undefined) {
      id = nextShapeFilterFnId;
      nextShapeFilterFnId += 1;
      shapeFilterFnIds.set(fn, id);
    }
    return `fn:${id}`;
  }
  if (typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? 'date:NaN' : `date:${time}`;
  }
  if (value instanceof RegExp) {
    return `re:${JSON.stringify(value.source)}/${value.flags}`;
  }
  if (seen.has(value)) return '"[cycle]"';
  seen.add(value);
  try {
    if (value instanceof Set) {
      const items = [...value]
        .map((item) => serializeShapeValue(item, seen))
        .sort();
      return `set:[${items.join(',')}]`;
    }
    if (value instanceof Map) {
      const entries = [...value.entries()]
        .map(
          ([k, v]) =>
            `${serializeShapeValue(k, seen)}=>${serializeShapeValue(v, seen)}`
        )
        .sort();
      return `map:[${entries.join(',')}]`;
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => serializeShapeValue(item, seen)).join(',')}]`;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (rec[key] === undefined) continue;
      parts.push(
        `${JSON.stringify(key)}:${serializeShapeValue(rec[key], seen)}`
      );
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

function sameShapeSnapshot(
  a: WorkspaceShapeSnapshot,
  b: WorkspaceShapeSnapshot
): boolean {
  if (a === b) return true;
  if (a.status !== b.status) return false;
  if (!sameValue(a.cursor, b.cursor)) return false;
  if (a.docs === b.docs) return true;
  if (a.docs.length !== b.docs.length) return false;
  for (let i = 0; i < a.docs.length; i += 1) {
    if (a.docs[i] !== b.docs[i] && !sameValue(a.docs[i], b.docs[i])) {
      return false;
    }
  }
  return true;
}

/** Subscribes to a reactive query shape over workspace documents. */
export function useWorkspaceShape<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  spec: ShapeSpec
): WorkspaceShapeSnapshot {
  const specKey = serializeShapeValue(spec, new WeakSet());
  const [specEntry, setSpecEntry] = useState<{
    readonly key: string;
    readonly spec: ShapeSpec;
  }>(() => ({ key: specKey, spec }));
  if (specEntry.key !== specKey) {
    setSpecEntry({ key: specKey, spec });
  }
  const stableSpec = specEntry.key === specKey ? specEntry.spec : spec;

  const subEntryRef = useRef<{
    readonly specKey: string;
    readonly sub: WorkspaceShapeSubscription;
    readonly workspace: Workspace<TEditor>;
  } | null>(null);
  const snapEntryRef = useRef<{
    readonly snapshot: WorkspaceShapeSnapshot;
    readonly specKey: string;
    readonly workspace: Workspace<TEditor>;
  }>({
    snapshot: INITIAL_SHAPE_SNAPSHOT,
    specKey,
    workspace,
  });
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const sub = workspace.subscribeShape(stableSpec);
      const entry = { specKey, sub, workspace };
      subEntryRef.current = entry;
      const initial = sub.snapshot();
      const prev = snapEntryRef.current;
      const changed =
        prev.workspace !== workspace ||
        prev.specKey !== specKey ||
        !sameShapeSnapshot(prev.snapshot, initial);
      if (changed) {
        snapEntryRef.current = { snapshot: initial, specKey, workspace };
      }
      const unsubscribe = sub.subscribe(() => {
        const updated = sub.snapshot();
        const cur = snapEntryRef.current;
        if (
          cur.workspace !== workspace ||
          cur.specKey !== specKey ||
          !sameShapeSnapshot(cur.snapshot, updated)
        ) {
          snapEntryRef.current = { snapshot: updated, specKey, workspace };
          onStoreChange();
        }
      });
      if (changed) {
        onStoreChange();
      }
      return () => {
        unsubscribe();
        if (subEntryRef.current === entry) {
          subEntryRef.current = null;
          snapEntryRef.current = {
            snapshot: INITIAL_SHAPE_SNAPSHOT,
            specKey,
            workspace,
          };
        }
        sub.close();
      };
    },
    [specKey, stableSpec, workspace]
  );
  const getSnapshot = useCallback(() => {
    const activeSub = subEntryRef.current;
    if (
      !activeSub ||
      activeSub.workspace !== workspace ||
      activeSub.specKey !== specKey
    ) {
      return INITIAL_SHAPE_SNAPSHOT;
    }
    const live = activeSub.sub.snapshot();
    const prev = snapEntryRef.current;
    if (
      prev.workspace === workspace &&
      prev.specKey === specKey &&
      sameShapeSnapshot(prev.snapshot, live)
    ) {
      return prev.snapshot;
    }
    snapEntryRef.current = { snapshot: live, specKey, workspace };
    return live;
  }, [specKey, workspace]);
  const getServerSnapshot = useCallback(() => INITIAL_SHAPE_SNAPSHOT, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** Fallback renderer invoked for unrecognized document element types. */
export type RenderUnknownElementRenderer = (props: any) => ReactNode;

/** Imperative flush and status subscription handle for saving a workspace page. */
export type WorkspacePageSaveHandle = Readonly<{
  flush: () => void;
  isSaving: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

/** Coordinator interface attaching document editors to shared workspace undo history. */
export type WorkspaceHistoryCoordinatorLike = Readonly<{
  attach: (
    key: string,
    target: Editor | HistoryReplayPortApi,
    options?: { preserve?: boolean }
  ) => () => void;
  getRetainedKeys?: () => readonly string[];
}>;

/** Connection, lock, and read-only flags for a synced workspace document. */
export type WorkspaceDocumentSyncState = Readonly<{
  effectiveReadOnly: boolean;
  shouldEvictToken: boolean;
  sseStopped: boolean;
  syncConnected: boolean;
  syncLocked: boolean;
}>;

/** Options customizing excerpt headers, footers, and cursors for a multibuffer. */
export interface MultiBufferDecorationOptions {
  readonly cursorAttributes?: Readonly<Record<string, unknown>>;
  readonly id?: string;
  readonly renderCursor?: (range: Range, index: number) => ReactNode;
  readonly renderExcerptFooter?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly renderExcerptHeader?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly selectionAttributes?: Readonly<Record<string, unknown>>;
}

/** Widget decoration entry anchored to a composite block inside a multibuffer. */
export type MultiBufferDecorationItem = {
  readonly at: readonly [number];
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly block: true;
  readonly blockIndex: number;
  readonly excerpt: MultiBufferExcerpt;
  readonly key: string;
  readonly kind: 'widget';
  readonly render: () => ReactNode;
  readonly rendered?: ReactNode;
  readonly side: -1 | 1;
  readonly slot: 'footer' | 'header';
};

/** Creates a decoration source rendering excerpt headers and footers for a multibuffer. */
export function createMultiBufferDecorationSource<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
) {
  const buildDecorations = (ctx?: {
    readonly entry?: readonly [unknown, readonly number[]];
  }): readonly MultiBufferDecorationItem[] => {
    const entryPath = ctx?.entry?.[1];
    if (entryPath && entryPath.length !== 1) {
      return [];
    }
    const filterBlockIndex = entryPath ? entryPath[0] : undefined;
    const excerpts = multiBuffer.excerpts();
    const out: MultiBufferDecorationItem[] = [];
    for (const excerpt of excerpts) {
      const { renderExcerptHeader } = options;
      if (renderExcerptHeader) {
        const blockIndex = excerpt.startBlockIndex;
        if (filterBlockIndex === undefined || filterBlockIndex === blockIndex) {
          const rendered = renderExcerptHeader(excerpt);
          out.push({
            at: [blockIndex],
            attributes: {
              'data-multibuffer-excerpt': excerpt.id,
              'data-multibuffer-slot': 'header',
              ...options.selectionAttributes,
            },
            block: true,
            blockIndex,
            excerpt,
            key: `mb-${excerpt.id}-header-${blockIndex}`,
            kind: 'widget',
            render: () => renderExcerptHeader(excerpt),
            rendered,
            side: -1,
            slot: 'header',
          });
        }
      }
      const { renderExcerptFooter } = options;
      if (renderExcerptFooter) {
        const blockIndex = Math.max(
          excerpt.startBlockIndex,
          excerpt.endBlockIndex - 1
        );
        if (filterBlockIndex === undefined || filterBlockIndex === blockIndex) {
          const rendered = renderExcerptFooter(excerpt);
          out.push({
            at: [blockIndex],
            attributes: {
              'data-multibuffer-excerpt': excerpt.id,
              'data-multibuffer-slot': 'footer',
              ...options.selectionAttributes,
            },
            block: true,
            blockIndex,
            excerpt,
            key: `mb-${excerpt.id}-footer-${blockIndex}`,
            kind: 'widget',
            render: () => renderExcerptFooter(excerpt),
            rendered,
            side: 1,
            slot: 'footer',
          });
        }
      }
    }
    return out;
  };

  return Object.freeze({
    getDecorations: () => buildDecorations(),
    id: options.id ?? 'workspace-multibuffer',
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: buildDecorations,
  });
}

/** Resolved node-ID or path anchor target inside a composite multibuffer. */
export type MultiBufferAnchorTarget =
  | Readonly<{ id: string; kind: 'node-id' }>
  | Readonly<{ kind: 'node-path'; path: readonly number[] }>;

/** Resolves an excerpt block reference to an anchor target in the composite buffer. */
export function resolveMultiBufferAnchorTarget<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string,
  target?: Readonly<{ blockId?: string; localBlockIndex?: number }>
): MultiBufferAnchorTarget | null {
  const compositeBlockIndex = multiBuffer.toCompositeBlockIndex(
    excerptId,
    target?.blockId ?? target?.localBlockIndex ?? 0
  );
  if (compositeBlockIndex === null) return null;
  const loc = multiBuffer.locateBlock(compositeBlockIndex);
  if (!loc) return null;
  return loc.compositeBlockId.length > 0
    ? { id: loc.compositeBlockId, kind: 'node-id' as const }
    : { kind: 'node-path' as const, path: [compositeBlockIndex] };
}

/** Subscribes to snapshots of a composite MultiBuffer instance. */
export function useMultiBuffer<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>
): MultiBufferSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => multiBuffer.subscribe(onChange),
    [multiBuffer]
  );
  const getSnapshot = useCallback(() => multiBuffer.snapshot(), [multiBuffer]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type MultiBufferAnchorGeometryValue = Readonly<{
  height: number;
  left: number;
  target: MultiBufferAnchorTarget;
  top: number;
  width: number;
}>;

function findMultiBufferAnchorElement(
  rootEl: HTMLElement,
  anchorTarget: MultiBufferAnchorTarget
): HTMLElement | null {
  const wantAttr =
    anchorTarget.kind === 'node-id' ? 'data-block-id' : 'data-editor-path';
  const wantVal =
    anchorTarget.kind === 'node-id'
      ? anchorTarget.id
      : anchorTarget.path.join(',');
  const stack: Element[] = [rootEl];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.getAttribute?.(wantAttr) === wantVal) {
      return cur as HTMLElement;
    }
    const { children } = cur;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return null;
}

function createMultiBufferAnchorGeometryStore<TCompositeEditor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  target: MultiBufferAnchorTarget | null,
  containerRef: { readonly current: HTMLElement | null } | undefined,
  editableRef: { readonly current: HTMLElement | null } | undefined,
  epsilon: number
) {
  let current: MultiBufferAnchorGeometryValue | null = null;
  const listeners = new Set<() => void>();
  const measure = () => {
    let next: MultiBufferAnchorGeometryValue | null = null;
    if (target) {
      const rootEl = editableRef?.current ?? containerRef?.current ?? null;
      const nodeEl = rootEl
        ? findMultiBufferAnchorElement(rootEl, target)
        : null;
      if (nodeEl && typeof nodeEl.getBoundingClientRect === 'function') {
        const rect = nodeEl.getBoundingClientRect();
        const containerRect = containerRef?.current?.getBoundingClientRect();
        next = {
          height: rect.height,
          left: containerRect ? rect.left - containerRect.left : rect.left,
          target,
          top: containerRect ? rect.top - containerRect.top : rect.top,
          width: rect.width,
        };
      }
    }
    const same =
      current === next ||
      (current !== null &&
        next !== null &&
        current.target === next.target &&
        Math.abs(current.top - next.top) <= epsilon &&
        Math.abs(current.left - next.left) <= epsilon &&
        Math.abs(current.width - next.width) <= epsilon &&
        Math.abs(current.height - next.height) <= epsilon);
    if (!same) {
      current = next;
      for (const l of listeners) l();
    }
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      const unsub = multiBuffer.subscribe(measure);
      queueMicrotask(measure);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    },
  };
}

/** Subscribes to layout-stable anchor geometry for an excerpt inside a composite MultiBuffer. */
export function useMultiBufferAnchorGeometry<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string | null | undefined,
  options?: Readonly<{
    blockId?: string;
    containerRef?: { readonly current: HTMLElement | null };
    editableRef?: { readonly current: HTMLElement | null };
    epsilon?: number;
    localBlockIndex?: number;
  }>
): MultiBufferAnchorGeometryValue | null {
  const snapshot = useMultiBuffer(multiBuffer);
  const blockId = options?.blockId;
  const localBlockIndex = options?.localBlockIndex;
  const target = useMemo(() => {
    void snapshot.revision;
    if (!excerptId) return null;
    return resolveMultiBufferAnchorTarget(multiBuffer, excerptId, {
      ...(blockId !== undefined ? { blockId } : {}),
      ...(localBlockIndex !== undefined ? { localBlockIndex } : {}),
    });
  }, [blockId, excerptId, localBlockIndex, multiBuffer, snapshot.revision]);

  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon ?? 0.5;

  const geometryStore = useMemo(
    () =>
      createMultiBufferAnchorGeometryStore(
        multiBuffer,
        target,
        containerRef,
        editableRef,
        epsilon
      ),
    [containerRef, editableRef, epsilon, multiBuffer, target]
  );

  return useSyncExternalStore(
    geometryStore.subscribe,
    geometryStore.getSnapshot,
    geometryStore.getSnapshot
  );
}

type WorkspaceQueryStoreLike<TData> = Readonly<{
  aggregateRecords?: (spec: any) => Promise<TData>;
  queryDocs?: (spec: any) => Promise<TData>;
  queryRecords?: (spec: any) => Promise<TData>;
  searchDocs?: (spec: any) => Promise<TData>;
  subscribeChanges?: (listener: () => void) => () => void;
}>;

type WorkspaceQueryHookSnapshot<TData> = Readonly<{
  data: TData | undefined;
  error: unknown;
  status: 'error' | 'idle' | 'loading' | 'ready';
}>;

function createWorkspaceQuerySubscription<TData>(
  store: WorkspaceQueryStoreLike<TData> | null | undefined,
  specKey: string | null
) {
  const idleSnap: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'idle' as const,
  });
  if (!store || !specKey) {
    return {
      getSnapshot: () => idleSnap,
      subscribe: () => () => {},
    };
  }
  const parsedSpec = JSON.parse(specKey) as Readonly<{
    readonly kind?: string;
    readonly [key: string]: unknown;
  }>;
  let current: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'loading' as const,
  });
  const listeners = new Set<() => void>();
  const emit = (next: WorkspaceQueryHookSnapshot<TData>) => {
    current = next;
    for (const l of listeners) l();
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      let cancelled = false;
      const run = async () => {
        try {
          let data: TData | undefined;
          switch (parsedSpec.kind) {
            case 'aggregate': {
              data = await store.aggregateRecords?.(parsedSpec);
              break;
            }
            case 'records': {
              data = await store.queryRecords?.(parsedSpec);
              break;
            }
            case 'search': {
              data = await store.searchDocs?.(parsedSpec);
              break;
            }
            default: {
              data = await store.queryDocs?.(parsedSpec);
              break;
            }
          }
          if (!cancelled) {
            emit(
              Object.freeze({
                data,
                error: undefined,
                status: 'ready' as const,
              })
            );
          }
        } catch (error) {
          if (!cancelled) {
            emit(
              Object.freeze({
                data: undefined,
                error,
                status: 'error' as const,
              })
            );
          }
        }
      };
      void run();
      const unsub = store.subscribeChanges?.(() => {
        void run();
      });
      return () => {
        cancelled = true;
        listeners.delete(listener);
        unsub?.();
      };
    },
  };
}

/** Subscribes a React component to reactive queries against a `WorkspaceQueryStore`. */
export function useWorkspaceQuery(
  store: WorkspaceQueryStoreLike<unknown> | null | undefined,
  spec:
    | Readonly<{ readonly kind?: string; readonly [key: string]: unknown }>
    | null
    | undefined
): WorkspaceQueryHookSnapshot<unknown> {
  const specKey = useMemo(
    () => (store != null && spec != null ? JSON.stringify(spec) : null),
    [spec, store]
  );

  const querySub = useMemo(
    () => createWorkspaceQuerySubscription(store, specKey),
    [specKey, store]
  );

  return useSyncExternalStore(
    querySub.subscribe,
    querySub.getSnapshot,
    querySub.getSnapshot
  );
}

/** Subscribes to snapshots of a workspace transclusion controller. */
export function useWorkspaceTransclusion(
  controller: WorkspaceTransclusionController
): WorkspaceTransclusionSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => controller.subscribe(onChange),
    [controller]
  );
  const getSnapshot = useCallback(() => controller.snapshot(), [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
