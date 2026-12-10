import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import { canonicalShapeKey } from '../shape-filter';
import type {
  DocumentSkeletonView,
  DocumentSkeletonViewSnapshot,
} from '../skeleton/skeleton-types';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionSnapshot,
} from '../transclusion/transclusion';
import type {
  DocHandleSnapshot,
  DocId,
  DocUrl,
  ShapeFilter,
  ShapeSpec,
  Workspace,
  WorkspaceBucketIndex,
  WorkspaceGraphReader,
  WorkspaceIndex,
  WorkspaceIndexKey,
  WorkspaceKeyedIndex,
  WorkspaceOpenOptions,
  WorkspaceShapeSnapshot,
} from '../types';

const WorkspaceContext = createContext<Workspace | null>(null);

const INITIAL_SHAPE_SNAPSHOT: WorkspaceShapeSnapshot = Object.freeze({
  cursor: null,
  docs: Object.freeze([]),
  status: 'connecting',
});

/** Provides a `Workspace` instance to descendant React components. */
export const WorkspaceProvider = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  props: Readonly<{
    children?: ReactNode;
    workspace: Workspace<TEditor>;
  }>
): ReactElement =>
  createElement(
    WorkspaceContext.Provider,
    { value: props.workspace as unknown as Workspace },
    props.children
  );

/** Returns the nearest `Workspace` from `WorkspaceProvider`, throwing if absent. */
export const useWorkspace = (): Workspace => {
  const workspace = useContext(WorkspaceContext);

  if (!workspace) {
    throw new Error(
      'useWorkspace must be called inside a <WorkspaceProvider>.'
    );
  }

  return workspace;
};

/**
 * Subscribes to a `DocHandle` snapshot via `useSyncExternalStore`, retaining the
 * handle for the lifetime of the mounted component and releasing it on unmount.
 */
export const useDocHandle = <TEditor extends EditorRuntimeCarrier = Editor>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl | null | undefined,
  options?: Readonly<{
    autoOpen?: boolean;
    resolve?: WorkspaceOpenOptions['resolve'];
  }>
): DocHandleSnapshot<TEditor> | null => {
  const autoOpen = options?.autoOpen ?? true;
  const embeds = options?.resolve?.embeds;
  const links = options?.resolve?.links;
  const maxDocs = options?.resolve?.maxDocs;

  const handle = useMemo(
    () => (idOrUrl ? workspace.doc(idOrUrl) : null),
    [workspace, idOrUrl]
  );

  useEffect(() => {
    if (!handle) return undefined;
    const release = handle.retain();
    const controller = new AbortController();

    if (autoOpen && handle.status() === 'idle') {
      const hasResolve =
        embeds !== undefined || links !== undefined || maxDocs !== undefined;

      void workspace
        .open(handle.id, {
          ...(hasResolve
            ? {
                resolve: {
                  ...(embeds !== undefined ? { embeds } : {}),
                  ...(links !== undefined ? { links } : {}),
                  ...(maxDocs !== undefined ? { maxDocs } : {}),
                },
              }
            : {}),
          signal: controller.signal,
        })
        .catch(() => {
          // Expected when unmounted or StrictMode-aborted while an async open is in flight.
        });
    }

    return () => {
      controller.abort();
      release();
    };
  }, [workspace, handle, autoOpen, embeds, links, maxDocs]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!handle) return () => {};

      return handle.subscribe(onStoreChange);
    },
    [handle]
  );

  const getSnapshot = useCallback(
    () => (handle ? handle.snapshot() : null),
    [handle]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/** Subscribes to a singleton, keyed, or O(delta) bucket index created by `defineWorkspaceIndex`. */
export function useWorkspaceIndex<
  TValue,
  TEditor extends EditorRuntimeCarrier = Editor,
>(workspace: Workspace<TEditor>, index: WorkspaceIndex<TValue>): TValue;
export function useWorkspaceIndex<
  TKey extends WorkspaceIndexKey,
  TValue,
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  index: WorkspaceKeyedIndex<TKey, TValue>,
  key: NoInfer<TKey>
): TValue;
export function useWorkspaceIndex<
  TKey extends WorkspaceIndexKey,
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  index: WorkspaceBucketIndex<TKey>,
  key: NoInfer<TKey>
): readonly DocId[];
export function useWorkspaceIndex(
  workspace: Workspace<EditorRuntimeCarrier>,
  index: object,
  key?: WorkspaceIndexKey
): unknown {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      key === undefined
        ? workspace.subscribeIndex(
            index as WorkspaceIndex<unknown>,
            onStoreChange
          )
        : workspace.subscribeIndex(
            index as WorkspaceKeyedIndex<WorkspaceIndexKey, unknown>,
            key,
            onStoreChange
          ),
    [workspace, index, key]
  );

  const getSnapshot = useCallback(
    () =>
      key === undefined
        ? workspace.readIndex(index as WorkspaceIndex<unknown>)
        : workspace.readIndex(
            index as WorkspaceKeyedIndex<WorkspaceIndexKey, unknown>,
            key
          ),
    [workspace, index, key]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes a React component to workspace graph updates and returns `workspace.graph`. */
export const useWorkspaceGraph = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>
): WorkspaceGraphReader => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => workspace.subscribe(onStoreChange),
    [workspace]
  );
  const getSnapshot = useCallback(() => workspace.revision(), [workspace]);

  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return workspace.graph;
};

/** Subscribes to an Electric-style partial Shape stream for the lifetime of this component. */
export const useWorkspaceShape = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  spec: ShapeSpec
): WorkspaceShapeSnapshot => {
  const specKey = canonicalShapeKey(spec.where);

  const storeRef = useRef<{
    listeners: Set<() => void>;
    snapshot: WorkspaceShapeSnapshot;
  } | null>(null);

  if (storeRef.current === null) {
    storeRef.current = {
      listeners: new Set(),
      snapshot: INITIAL_SHAPE_SNAPSHOT,
    };
  }

  useEffect(() => {
    const store = storeRef.current;

    if (!store) return undefined;

    const notify = () => {
      for (const listener of store.listeners) {
        listener();
      }
    };

    const parsedSpec: ShapeSpec =
      specKey === 'all' ? {} : { where: JSON.parse(specKey) as ShapeFilter };
    const sub = workspace.subscribeShape(parsedSpec);

    store.snapshot = sub.snapshot();
    notify();

    const unsub = sub.subscribe(() => {
      const next = sub.snapshot();

      if (next !== store.snapshot) {
        store.snapshot = next;
        notify();
      }
    });

    return () => {
      unsub();
      sub.close();
    };
  }, [workspace, specKey]);

  const subscribe = useCallback((onStoreChange: () => void) => {
    const store = storeRef.current;

    if (!store) return () => {};
    store.listeners.add(onStoreChange);

    return () => {
      store.listeners.delete(onStoreChange);
    };
  }, []);

  const getSnapshot = useCallback(
    () => storeRef.current?.snapshot ?? INITIAL_SHAPE_SNAPSHOT,
    []
  );
  const getServerSnapshot = useCallback(() => INITIAL_SHAPE_SNAPSHOT, []);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
};

export { useWorkspaceProblems } from './diagnostics';
export {
  createMultiBufferDecorationSource,
  type MultiBufferDecorationOptions,
  resolveMultiBufferAnchorTarget,
  useMultiBuffer,
  useMultiBufferAnchorGeometry,
} from './multibuffer';
export {
  type InferWorkspaceQueryData,
  useWorkspaceQuery,
  type UseWorkspaceQueryResult,
  type UseWorkspaceQuerySpec,
} from './query';

/**
 * Read-only React subscription to a `WorkspaceTransclusionController` snapshot
 * backed by `useSyncExternalStore`. Own the controller once beside the
 * `Workspace` so StrictMode double-renders never spawn duplicate writers.
 */
export const useWorkspaceTransclusion = (
  controller: WorkspaceTransclusionController
): WorkspaceTransclusionSnapshot => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => controller.subscribe(onStoreChange),
    [controller]
  );
  const getSnapshot = useCallback(() => controller.snapshot(), [controller]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Read-only React subscription to a `DocumentSkeletonView` returned by
 * `openDocumentSkeleton(workspace, idOrUrl, options?)`, backed by `useSyncExternalStore`.
 */
export const useDocumentSkeleton = (
  view: DocumentSkeletonView | null
): DocumentSkeletonViewSnapshot | null => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!view) return () => {};

      return view.subscribe(onStoreChange);
    },
    [view]
  );
  const getSnapshot = useCallback(
    () => (view ? view.snapshot() : null),
    [view]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
