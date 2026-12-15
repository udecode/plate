import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { PersistedDocument, Value } from '../../core';
import type { Editor } from '../../react/core';
import {
  createWorkspaceTransclusionHost,
  type SyncedRootCache,
  type SyncedRootSnapshot,
  type TransclusionNodeConfig,
  type WorkspaceTransclusionHostController,
  type WorkspaceTransclusionHostEntry,
  type WorkspaceTransclusionPeerCoordinator,
  type WorkspaceTransclusionReadResult,
} from '../transclusion-host';

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Options configuring `useWorkspaceTransclusionHost`. */
export type UseWorkspaceTransclusionHostOptions = Readonly<{
  activeTitle: string;
  cache: SyncedRootCache;
  config?: TransclusionNodeConfig;
  createCoordinator?: (scope: string) => WorkspaceTransclusionPeerCoordinator;
  defaultTitle?: string;
  documentId?: string;
  documentLastWriteId?: string | null;
  editor: Editor;
  normalizeContent?: (value: Value) => Value;
  onRootReconciled?: (snapshot: SyncedRootSnapshot, rootValue: Value) => void;
  /** Invoked on unmount while connected and editable with the stripped persisted document for instant SPA return hydration. */
  onUnmountSnapshot?: (persisted: PersistedDocument) => void;
  paragraphType?: string;
  readSyncedRoot?: (
    input: Readonly<{ hostDocumentId: string; id: string }>
  ) => Promise<WorkspaceTransclusionReadResult | null>;
  scope: string | null | undefined;
  syncConnected?: boolean;
  valueVersion?: number;
}>;

/** Return value of `useWorkspaceTransclusionHost`. */
export type UseWorkspaceTransclusionHostResult = Readonly<{
  entries: ReadonlyMap<string, WorkspaceTransclusionHostEntry>;
  publishRoot: (syncedId: string, content: Value, sourceDocId?: string) => void;
  reconcile: () => void;
  registerPortalAttached: (syncedId: string, content: Value) => void;
  unsyncAll: (syncedId: string) => void;
}>;

/**
 * Binds `createWorkspaceTransclusionHost` to a mounted React editor eagerly in
 * layout phase so immediate post-paste edits and single-tab SPA return
 * rehydration never race lazy effects or server round-trips.
 */
export const useWorkspaceTransclusionHost = ({
  activeTitle,
  cache,
  config,
  createCoordinator,
  defaultTitle,
  documentId,
  documentLastWriteId,
  editor,
  normalizeContent,
  onRootReconciled,
  onUnmountSnapshot,
  paragraphType,
  readSyncedRoot,
  scope,
  syncConnected = false,
  valueVersion = 0,
}: UseWorkspaceTransclusionHostOptions): UseWorkspaceTransclusionHostResult => {
  const createCoordinatorRef = useRef(createCoordinator);
  const normalizeContentRef = useRef(normalizeContent);
  const onRootReconciledRef = useRef(onRootReconciled);
  const onUnmountSnapshotRef = useRef(onUnmountSnapshot);
  const readSyncedRootRef = useRef(readSyncedRoot);
  const latestContextRef = useRef({
    activeTitle,
    documentLastWriteId,
    syncConnected,
  });

  useIsomorphicLayoutEffect(() => {
    createCoordinatorRef.current = createCoordinator;
    normalizeContentRef.current = normalizeContent;
    onRootReconciledRef.current = onRootReconciled;
    onUnmountSnapshotRef.current = onUnmountSnapshot;
    readSyncedRootRef.current = readSyncedRoot;
    latestContextRef.current = {
      activeTitle,
      documentLastWriteId,
      syncConnected,
    };
  }, [
    activeTitle,
    createCoordinator,
    documentLastWriteId,
    normalizeContent,
    onRootReconciled,
    onUnmountSnapshot,
    readSyncedRoot,
    syncConnected,
  ]);

  const host: WorkspaceTransclusionHostController = useMemo(
    () =>
      createWorkspaceTransclusionHost({
        cache,
        config,
        defaultTitle,
        paragraphType,
        scope,
      }),
    [cache, config, defaultTitle, paragraphType, scope]
  );

  useEffect(() => {
    if (!scope || !createCoordinatorRef.current) return undefined;

    return host.attachCoordinator(createCoordinatorRef.current(scope));
  }, [host, scope]);

  const snapshot = useSyncExternalStore(
    host.subscribe,
    host.snapshot,
    host.snapshot
  );

  useIsomorphicLayoutEffect(() => {
    if (!documentId) return undefined;

    return host.bindEditor({
      activeTitle: latestContextRef.current.activeTitle,
      documentId,
      documentLastWriteId: latestContextRef.current.documentLastWriteId,
      editor,
      normalizeContent: (value) =>
        normalizeContentRef.current
          ? normalizeContentRef.current(value)
          : value,
      onRootReconciled: (snap, rootValue) =>
        onRootReconciledRef.current?.(snap, rootValue),
      readSyncedRoot: readSyncedRootRef.current
        ? (input) => readSyncedRootRef.current?.(input) ?? Promise.resolve(null)
        : undefined,
      syncConnected: latestContextRef.current.syncConnected,
    });
  }, [documentId, editor, host]);

  const hasReadSyncedRoot = Boolean(readSyncedRoot);

  useEffect(() => {
    host.updateContext({
      activeTitle,
      documentLastWriteId,
      normalizeContent: (value) =>
        normalizeContentRef.current
          ? normalizeContentRef.current(value)
          : value,
      onRootReconciled: (snap, rootValue) =>
        onRootReconciledRef.current?.(snap, rootValue),
      readSyncedRoot: hasReadSyncedRoot
        ? (input) => readSyncedRootRef.current?.(input) ?? Promise.resolve(null)
        : undefined,
      syncConnected,
    });
  }, [
    activeTitle,
    documentLastWriteId,
    hasReadSyncedRoot,
    host,
    syncConnected,
  ]);

  useEffect(
    () => () => {
      const callback = onUnmountSnapshotRef.current;

      if (
        !callback ||
        !documentId ||
        !scope ||
        !latestContextRef.current.syncConnected ||
        editor.read.view.isReadOnly()
      ) {
        return;
      }

      const rawValue = editor.read.value();
      const filteredRoots: Record<string, Value> = {};
      const prefix = config?.rootPrefix ?? 'synced:';
      let hasRemainingRoots = false;

      if (rawValue.roots) {
        for (const [key, rootNodes] of Object.entries(rawValue.roots)) {
          if (key.startsWith(prefix)) continue;
          filteredRoots[key] = rootNodes;
          hasRemainingRoots = true;
        }
      }

      callback({
        document: hasRemainingRoots
          ? { children: rawValue.children, roots: filteredRoots }
          : { children: rawValue.children },
        schema: editor.read.schema.identity(),
      });
    },
    [config?.rootPrefix, documentId, editor, scope]
  );

  useEffect(() => {
    if (!documentId || valueVersion === 0) return;
    host.rebuildEntries();
  }, [documentId, host, valueVersion]);

  return {
    entries: snapshot.entries,
    publishRoot: (syncedId, content) => host.publishRoot(syncedId, content),
    reconcile: host.reconcile,
    registerPortalAttached: host.registerPortalAttached,
    unsyncAll: host.unsyncAll,
  };
};
