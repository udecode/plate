import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../core';
import type { SyncedRootCache } from '../app/synced-root-cache';
import {
  createWorkspaceTransclusionHost,
  type WorkspaceTransclusionContextPatch,
  type WorkspaceTransclusionHostEntry,
  type WorkspaceTransclusionPeerCoordinator,
} from '../app/transclusion-host';
import {
  isTransclusionEditorMutable,
  stripTransclusionRoots,
  type TransclusionNodeConfig,
} from '../transclusion';
import {
  readPersistedEnvelope,
  type WorkspacePersistedDocument as PersistedDocument,
  type WorkspaceValue as Value,
} from '../value-utils.internal';

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Options for `useWorkspaceTransclusionHost`. */
export type UseWorkspaceTransclusionHostOptions =
  WorkspaceTransclusionContextPatch &
    Readonly<{
      activeTitle: string;
      cache?: SyncedRootCache;
      config?: TransclusionNodeConfig;
      createCoordinator?: (
        scope: string
      ) => WorkspaceTransclusionPeerCoordinator;
      documentId?: string;
      editor: Editor;
      onUnmountSnapshot?: (persisted: PersistedDocument) => void;
      scope: string | null;
    }>;

/** Reactive synced-root host state and actions returned by `useWorkspaceTransclusionHost`. */
export type UseWorkspaceTransclusionHostResult = Readonly<{
  entries: ReadonlyMap<string, WorkspaceTransclusionHostEntry>;
  publishRoot: (syncedId: string, content: Value, sourceDocId?: string) => void;
  reconcile: () => Promise<void>;
  registerPortalAttached: (syncedId: string, content: Value) => void;
  unsyncAll: (syncedId: string) => void;
}>;

/** Binds an active editor to `createWorkspaceTransclusionHost` with eager layout hydration. */
export function useWorkspaceTransclusionHost(
  options: UseWorkspaceTransclusionHostOptions
): UseWorkspaceTransclusionHostResult {
  const { cache, config, documentId, editor, scope } = options;
  const { elementType, paragraphType, rootPrefix, rootSlot } = config ?? {};
  const hasCoordinator = Boolean(options.createCoordinator);
  const refs = useRef(options);

  const stableConfig = useMemo<TransclusionNodeConfig | undefined>(
    () =>
      elementType || paragraphType || rootPrefix || rootSlot
        ? { elementType, paragraphType, rootPrefix, rootSlot }
        : undefined,
    [elementType, paragraphType, rootPrefix, rootSlot]
  );

  const host = useMemo(
    () => createWorkspaceTransclusionHost({ cache, config: stableConfig }),
    [cache, stableConfig]
  );

  const snapshot = useSyncExternalStore(
    host.subscribe,
    host.getSnapshot,
    host.getSnapshot
  );

  useIsomorphicLayoutEffect(() => {
    refs.current = options;
    host.updateContext(options);
  });

  useEffect(() => {
    const create = refs.current.createCoordinator;
    if (!scope || !hasCoordinator || !create) return undefined;
    const coord = create(scope);
    const detach = host.attachCoordinator(coord);
    return () => {
      detach();
      void Promise.resolve(coord.close()).catch(() => {});
    };
  }, [hasCoordinator, host, scope]);

  useEffect(() => () => host.destroy(), [host]);

  useIsomorphicLayoutEffect(() => {
    if (!documentId) return undefined;
    const unbind = host.bindEditor({ ...refs.current, documentId, editor });
    return () => {
      const { current } = refs;
      if (
        current.onUnmountSnapshot &&
        current.scope &&
        current.syncConnected &&
        isTransclusionEditorMutable(editor)
      ) {
        current.onUnmountSnapshot(
          stripTransclusionRoots(readPersistedEnvelope(editor), stableConfig)
        );
      }
      unbind();
    };
  }, [documentId, editor, host, stableConfig]);

  return {
    entries: snapshot.entries,
    publishRoot: host.publishRoot,
    reconcile: host.reconcile,
    registerPortalAttached: host.registerPortalAttached,
    unsyncAll: host.unsyncAll,
  };
}
