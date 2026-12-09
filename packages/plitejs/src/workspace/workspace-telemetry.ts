import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { Editor } from '../interfaces/editor';
import {
  attachMemoryGovernor,
  attachTelemetry,
  getAttachedMemoryGovernor,
  getAttachedTelemetrySink,
  registerMemoryGovernorHost,
  registerTelemetryHost,
  type InternalTelemetrySink,
} from '../telemetry/internal';
import type { MemoryPressureGovernor } from '../telemetry/types';
import type { WorkspacePersistenceRuntime } from './storage-cohort';
import type { DocId, Workspace } from './types';
import type { InternalHandle, InternalSkeletonView } from './workspace-helpers';
import type {
  WorkspaceHandleLifecycleEvent,
  WorkspaceRecordedCohort,
} from './workspace-host';

export type WorkspaceTelemetryDeps<TEditor extends EditorRuntimeCarrier> =
  Readonly<{
    activeSkeletonViews: Map<DocId, Set<InternalSkeletonView>>;
    attachSkeletonGovernor: (
      view: InternalSkeletonView,
      governor: MemoryPressureGovernor
    ) => void;
    cachedEditorJsonBytes: WeakMap<Editor, number>;
    cachedEvictedDocBytes: WeakMap<object, number>;
    clearEditorByteTracking: (editorObj: Editor) => void;
    cohortListeners: Set<(cohort: WorkspaceRecordedCohort) => void>;
    destroyListeners: Set<() => void>;
    detachSkeletonGovernor: (view: InternalSkeletonView) => void;
    editorByteCommitUnsubs: WeakMap<Editor, () => void>;
    evictHandleInternal: (
      entry: InternalHandle<TEditor>,
      emitCommit?: boolean
    ) => boolean;
    frozenWorkspace: Workspace<TEditor>;
    handleLifecycleListeners: Set<
      (event: WorkspaceHandleLifecycleEvent) => void
    >;
    handles: Map<DocId, InternalHandle<TEditor>>;
    hasPendingSubmitFor: (docId: DocId) => boolean;
    hasTransport: boolean;
    isCommitting: () => boolean;
    isDestroyed: () => boolean;
    lruOrder: Set<DocId>;
    persistence: WorkspacePersistenceRuntime | undefined;
  }>;

export const attachWorkspaceTelemetryAndGovernor = <
  TEditor extends EditorRuntimeCarrier,
>(
  deps: WorkspaceTelemetryDeps<TEditor>
): void => {
  const {
    activeSkeletonViews,
    attachSkeletonGovernor,
    cachedEditorJsonBytes,
    cachedEvictedDocBytes,
    clearEditorByteTracking,
    cohortListeners,
    destroyListeners,
    detachSkeletonGovernor,
    editorByteCommitUnsubs,
    evictHandleInternal,
    frozenWorkspace,
    handleLifecycleListeners,
    handles,
    hasPendingSubmitFor,
    hasTransport,
    isCommitting,
    isDestroyed,
    lruOrder,
    persistence,
  } = deps;

  const transportConn = hasTransport;

  const estimateDocJsonBytes = (value: unknown): number => {
    try {
      return Math.max(256, JSON.stringify(value).length * 2);
    } catch {
      return 1024;
    }
  };

  const EDITOR_RUNTIME_OVERHEAD_BYTES = 16_384;
  const childTelemetryDisposers = new WeakMap<object, () => void>();
  const childGovernorDisposers = new WeakMap<object, () => void>();

  const syncChildAttachmentsForEditor = (
    editorObj: Editor,
    sink: InternalTelemetrySink | null,
    governor: MemoryPressureGovernor | null
  ): void => {
    childTelemetryDisposers.get(editorObj)?.();
    childTelemetryDisposers.delete(editorObj);
    if (sink) {
      childTelemetryDisposers.set(editorObj, attachTelemetry(editorObj, sink));
    }

    childGovernorDisposers.get(editorObj)?.();
    childGovernorDisposers.delete(editorObj);
    if (governor) {
      childGovernorDisposers.set(
        editorObj,
        attachMemoryGovernor(editorObj, governor)
      );
    }
  };

  handleLifecycleListeners.add((event) => {
    const editorObj = event.editor;

    if (event.kind === 'hydrated') {
      const wsGovernor = getAttachedMemoryGovernor(frozenWorkspace);

      syncChildAttachmentsForEditor(
        editorObj,
        getAttachedTelemetrySink(frozenWorkspace),
        wsGovernor
      );
      wsGovernor?.markDirty();
    } else if (event.kind === 'beforeEvict') {
      clearEditorByteTracking(editorObj);
      childTelemetryDisposers.get(editorObj)?.();
      childTelemetryDisposers.delete(editorObj);
      childGovernorDisposers.get(editorObj)?.();
      childGovernorDisposers.delete(editorObj);
    }
  });

  registerTelemetryHost(frozenWorkspace, {
    onSinkChange: (sink) => {
      for (const entry of handles.values()) {
        if (entry.status === 'ready' && entry.editor !== null) {
          const editorObj = entry.editor as unknown as Editor;

          childTelemetryDisposers.get(editorObj)?.();
          childTelemetryDisposers.delete(editorObj);
          if (sink) {
            childTelemetryDisposers.set(
              editorObj,
              attachTelemetry(editorObj, sink)
            );
          }
        }
      }
    },
  });

  let workspacePoolSeq = 0;

  const getEditorJsonBytes = (editorObj: Editor): number => {
    const cached = cachedEditorJsonBytes.get(editorObj);

    if (cached !== undefined) return cached;
    const bytes = estimateDocJsonBytes(editorObj.read.persisted());

    cachedEditorJsonBytes.set(editorObj, bytes);
    if (!editorByteCommitUnsubs.has(editorObj)) {
      editorByteCommitUnsubs.set(
        editorObj,
        editorObj.subscribeCommit(() => {
          cachedEditorJsonBytes.delete(editorObj);
          getAttachedMemoryGovernor(frozenWorkspace)?.markDirty();
        })
      );
    }

    return bytes;
  };

  const getEvictedDocBytes = (evictedDoc: object): number => {
    const cached = cachedEvictedDocBytes.get(evictedDoc);

    if (cached !== undefined) return cached;
    const bytes = estimateDocJsonBytes(evictedDoc);

    cachedEvictedDocBytes.set(evictedDoc, bytes);

    return bytes;
  };

  registerMemoryGovernorHost(frozenWorkspace, {
    attach: (governor) => {
      workspacePoolSeq += 1;
      const poolId = `workspace:${workspacePoolSeq}`;

      for (const entry of handles.values()) {
        if (entry.status === 'ready' && entry.editor !== null) {
          const editorObj = entry.editor as unknown as Editor;

          childGovernorDisposers.get(editorObj)?.();
          childGovernorDisposers.set(
            editorObj,
            attachMemoryGovernor(editorObj, governor)
          );
        }
      }
      for (const set of activeSkeletonViews.values()) {
        for (const view of set) {
          attachSkeletonGovernor(view, governor);
        }
      }

      const measureWorkspaceBytes = (): Readonly<{
        pinned: number;
        used: number;
      }> => {
        let used = 0;
        let pinned = 0;

        for (const entry of handles.values()) {
          if (entry.status === 'ready' && entry.editor !== null) {
            const docJsonBytes = getEditorJsonBytes(
              entry.editor as unknown as Editor
            );
            const totalDocBytes = EDITOR_RUNTIME_OVERHEAD_BYTES + docJsonBytes;
            const evictable =
              entry.retainCount === 0 &&
              !entry.dirty &&
              !isCommitting() &&
              !hasPendingSubmitFor(entry.id);
            const retainsJsonOnEvict =
              !transportConn &&
              (!persistence || entry.dirty || cohortListeners.size > 0);

            used += totalDocBytes;
            if (!evictable) {
              pinned += totalDocBytes;
            } else if (retainsJsonOnEvict) {
              pinned += docJsonBytes;
            }
          } else if (entry.evictedDocument) {
            const retainedBytes = getEvictedDocBytes(entry.evictedDocument);

            used += retainedBytes;
            pinned += retainedBytes;
          }
        }

        return { pinned, used };
      };

      const unregisterPool = governor.registerPool({
        evictBytes: (targetBytes) => {
          if (targetBytes <= 0 || isCommitting() || isDestroyed()) return 0;
          let freed = 0;

          for (const candidateId of [...lruOrder]) {
            if (freed >= targetBytes) break;
            const candidate = handles.get(candidateId);

            if (
              !candidate ||
              candidate.status !== 'ready' ||
              !candidate.editor
            ) {
              continue;
            }
            if (
              candidate.retainCount > 0 ||
              candidate.dirty ||
              hasPendingSubmitFor(candidate.id)
            ) {
              continue;
            }
            const docJsonBytes = getEditorJsonBytes(
              candidate.editor as unknown as Editor
            );
            const retainsJsonOnEvict =
              !transportConn &&
              (!persistence || candidate.dirty || cohortListeners.size > 0);

            if (evictHandleInternal(candidate, false)) {
              freed += retainsJsonOnEvict
                ? EDITOR_RUNTIME_OVERHEAD_BYTES
                : EDITOR_RUNTIME_OVERHEAD_BYTES + docJsonBytes;
            }
          }

          return freed;
        },
        id: poolId,
        pinnedBytes: () => measureWorkspaceBytes().pinned,
        tier: 2,
        usedBytes: () => measureWorkspaceBytes().used,
      });

      const detachAll = () => {
        unregisterPool();
        for (const entry of handles.values()) {
          if (entry.editor !== null) {
            const editorObj = entry.editor as unknown as Editor;

            clearEditorByteTracking(editorObj);
            childGovernorDisposers.get(editorObj)?.();
            childGovernorDisposers.delete(editorObj);
          }
        }
        for (const set of activeSkeletonViews.values()) {
          for (const view of set) {
            detachSkeletonGovernor(view);
          }
        }
      };

      destroyListeners.add(detachAll);

      return () => {
        destroyListeners.delete(detachAll);
        detachAll();
      };
    },
  });
};
