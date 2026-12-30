import React, {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../core';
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
} from '../index';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionSnapshot,
} from '../transclusion';
import { sameValue } from '../value-utils.internal';
import {
  serializeShapeValue,
  useStableKeyedValue,
} from './workspace-query-hook';

export type { WorkspacePageSaveHandle } from '../app/document-saver';
export type {
  WorkspaceDocumentSyncState,
  WorkspaceHistoryCoordinatorLike,
} from '../app/document-session';
export * from './multibuffer-hooks';
export { useWorkspaceQuery } from './workspace-query-hook';

const WorkspaceContext = createContext<Workspace | null>(null);

/** Provides a Workspace instance via React context. */
export function WorkspaceProvider<TEditor = Editor>({
  children,
  workspace,
}: {
  readonly children?: ReactNode;
  readonly workspace: Workspace<TEditor>;
}): ReactElement {
  return React.createElement(
    WorkspaceContext.Provider,
    { value: workspace as unknown as Workspace },
    children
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
  const stableSpec = useStableKeyedValue(specKey, spec);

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
