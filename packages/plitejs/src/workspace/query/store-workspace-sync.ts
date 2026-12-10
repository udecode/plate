import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { DocId, DocSummary, Workspace } from '../types';
import { WorkspaceQueryError } from './errors';
import { extractPublicDocumentRecords } from './extract';
import type { LiveViewHost } from './ivm/host';
import type {
  BodyTextExtractor,
  SqliteRow,
  SqliteValue,
  WorkspaceQueryAttachOptions,
  WorkspaceQueryCacheState,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
} from './types';
import {
  buildWorkspaceReconcileBatch,
  type ExistingReconcileEntry,
  type InternalIngestBatch,
  type InternalIngestDoc,
  isBenignColdReadError,
  parseStoredSensitivityJson,
  readDocBodySensitivity,
  readSyncWorkspaceDoc,
  type StagedDeltaPacket,
  stageWorkspaceDelta,
  type SyncWorkspaceDocSnapshot,
} from './workspace-delta-staging';

export type StoreWorkspaceSyncDeps = Readonly<{
  applyIngestInternal: (
    batch: InternalIngestBatch,
    ingestOptions?: Readonly<{
      silentLiveCommit?: boolean;
      suppressNotifications?: boolean;
    }>
  ) => Promise<void>;
  assertOpen: () => void;
  bodyTextExtractor: BodyTextExtractor;
  enqueueWrite: <T>(fn: () => Promise<T>) => Promise<T>;
  getCacheState: () => WorkspaceQueryCacheState;
  getIndexGeneration: () => number;
  getLiveViewHost: () => LiveViewHost | null;
  isClosed: () => boolean;
  isClosing: () => boolean;
  labelProperty: string;
  lattice: SensitivityLattice;
  markNeedsRebuildBestEffort: (cause?: unknown) => Promise<void>;
  notifyListeners: (event: WorkspaceQueryChangeEvent) => void;
  p: string;
  performRebuildDocs: (
    docs: readonly InternalIngestDoc[],
    rebuildOptions?: Readonly<{ deferPublish?: boolean }>
  ) => Promise<
    Readonly<{
      changedDocIds: readonly DocId[];
      changedRecordSets: readonly string[];
    }>
  >;
  runDriverQuery: <T extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly T[]>;
}>;

const isWorkspaceSource = <TEditor extends EditorRuntimeCarrier>(
  source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
): source is Workspace<TEditor> => !Array.isArray(source);

export type StoreWorkspaceSyncController = Readonly<{
  attach: WorkspaceQueryStore['attach'];
  detachActive: () => void;
  rebuild: WorkspaceQueryStore['rebuild'];
}>;

export const createStoreWorkspaceSync = (
  deps: StoreWorkspaceSyncDeps
): StoreWorkspaceSyncController => {
  const {
    applyIngestInternal,
    assertOpen,
    bodyTextExtractor,
    enqueueWrite,
    getCacheState,
    getIndexGeneration,
    getLiveViewHost,
    isClosed,
    isClosing,
    labelProperty,
    lattice,
    markNeedsRebuildBestEffort,
    notifyListeners,
    p,
    performRebuildDocs,
    runDriverQuery,
  } = deps;

  let activeAttachment: {
    detach: () => void;
    onError?: (error: unknown) => void;
    workspace: Workspace<EditorRuntimeCarrier>;
  } | null = null;
  let activeRebuildWorkspace: Workspace<EditorRuntimeCarrier> | null = null;
  let lastRebuiltDeltaSeq = -1;

  const applyStagedPacket = async (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedDeltaPacket,
    ingestOptions?: Readonly<{
      silentLiveCommit?: boolean;
      suppressNotifications?: boolean;
    }>
  ): Promise<void> => {
    if (isClosed()) return;
    if (packet.extractionError !== undefined) {
      await markNeedsRebuildBestEffort(packet.extractionError);
      throw packet.extractionError instanceof Error
        ? packet.extractionError
        : new WorkspaceQueryError(
            'driver-error',
            'Workspace bodyTextExtractor threw a non-Error value.',
            { cause: packet.extractionError }
          );
    }
    if (packet.entries.length === 0) return;

    let clear = false;
    let upserts: InternalIngestDoc[] = [];
    let removes: DocId[] = [];
    let invalidateContent: DocSummary[] = [];
    const touchedInSubBatch = new Set<DocId>();

    const flushSubBatch = async (): Promise<void> => {
      if (
        !clear &&
        upserts.length === 0 &&
        removes.length === 0 &&
        invalidateContent.length === 0
      ) {
        return;
      }
      await applyIngestInternal(
        {
          clear,
          grantGeneration: packet.grantGeneration,
          invalidateContent,
          removes,
          upserts,
        },
        ingestOptions
      );
      clear = false;
      upserts = [];
      removes = [];
      invalidateContent = [];
      touchedInSubBatch.clear();
    };

    for (const item of packet.entries) {
      if (item.kind === 'clear') {
        clear = true;
        upserts = [];
        removes = [];
        invalidateContent = [];
        touchedInSubBatch.clear();
        continue;
      }
      const itemDocId =
        item.kind === 'invalidate-content' ? item.summary.id : item.docId;

      if (touchedInSubBatch.has(itemDocId)) {
        await flushSubBatch();
      }
      touchedInSubBatch.add(itemDocId);

      if (item.kind === 'remove') {
        removes.push(item.docId);
        continue;
      }
      if (item.kind === 'invalidate-content') {
        invalidateContent.push(item.summary);
        continue;
      }

      let { bodyText, docSensitivity, docSensitivityKnown } = item;
      let recordsReplace = item.recordsSync;

      if (item.needsColdRead) {
        let coldDoc: EditorDocumentValue | null = null;

        try {
          coldDoc = await workspace.readDocument(item.docId);
        } catch (error) {
          if (!isBenignColdReadError(error)) {
            throw error;
          }
          coldDoc = null;
        }
        if (coldDoc !== null) {
          bodyText = bodyTextExtractor(coldDoc, item.docId);
          docSensitivity = readDocBodySensitivity(
            coldDoc,
            lattice,
            labelProperty
          );
          docSensitivityKnown = true;
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = extractPublicDocumentRecords(coldDoc);
          }
        } else {
          docSensitivityKnown = false;
          docSensitivity = undefined;
          if (item.bodyChanged) {
            bodyText = '';
          }
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = {};
          }
        }
      }

      const recordSync =
        item.recordDelta.kind === 'ops'
          ? { kind: 'ops' as const, ops: item.recordDelta.ops }
          : item.recordDelta.kind === 'replace' && recordsReplace !== undefined
            ? { kind: 'replace' as const, records: recordsReplace }
            : { kind: 'unchanged' as const };

      upserts.push({
        ...(bodyText !== undefined ? { bodyText } : {}),
        ...(docSensitivity !== undefined ? { docSensitivity } : {}),
        docSensitivityKnown,
        grantGeneration: packet.grantGeneration,
        recordSync,
        summary: item.summary,
      });
    }

    await flushSubBatch();
  };

  const enqueueStagedDelta = (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedDeltaPacket,
    onError?: (error: unknown) => void
  ): void => {
    if (isClosed() || isClosing()) return;
    if (packet.extractionError === undefined && packet.entries.length === 0) {
      return;
    }

    enqueueWrite(async () => {
      if (isClosed()) return;
      if (packet.deltaSeq <= lastRebuiltDeltaSeq) return;
      try {
        await applyStagedPacket(workspace, packet);
      } catch (error) {
        if (
          error instanceof WorkspaceQueryError &&
          error.code === 'rebuilding'
        ) {
          return;
        }
        await markNeedsRebuildBestEffort();
        throw error;
      }
    }).catch((error: unknown) => {
      onError?.(error);
    });
  };

  return {
    attach: <TEditor extends EditorRuntimeCarrier = Editor>(
      workspace: Workspace<TEditor>,
      attachOptions: WorkspaceQueryAttachOptions = {}
    ): (() => void) => {
      assertOpen();
      if (activeAttachment !== null) {
        throw new WorkspaceQueryError(
          'already-attached',
          'WorkspaceQueryStore is already attached to a Workspace; detach first.'
        );
      }

      const { onError, reconcile = true } = attachOptions;
      const untypedWorkspace =
        workspace as unknown as Workspace<EditorRuntimeCarrier>;

      const stopDelta = untypedWorkspace.subscribeDeltas((delta) => {
        if (activeRebuildWorkspace === untypedWorkspace) {
          return;
        }
        const packet = stageWorkspaceDelta(
          untypedWorkspace,
          delta,
          bodyTextExtractor,
          lattice,
          labelProperty
        );

        enqueueStagedDelta(untypedWorkspace, packet, onError);
      });

      const detach = (): void => {
        if (activeAttachment?.workspace !== untypedWorkspace) return;
        activeAttachment = null;
        stopDelta();
      };

      activeAttachment = {
        detach,
        onError,
        workspace: untypedWorkspace,
      };
      lastRebuiltDeltaSeq = -1;

      if (reconcile) {
        const initialSummaries = untypedWorkspace.list();
        const initialHydrated = new Map<DocId, SyncWorkspaceDocSnapshot>();
        let reconcileExtractionError: unknown;

        try {
          for (const summary of initialSummaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWorkspace,
              summary.id,
              bodyTextExtractor,
              lattice,
              labelProperty
            );

            if (syncRead !== null) {
              initialHydrated.set(summary.id, syncRead);
            }
          }
        } catch (error) {
          reconcileExtractionError = error;
        }

        enqueueWrite(async () => {
          if (isClosed() || getCacheState() !== 'ready') return;
          try {
            if (reconcileExtractionError !== undefined) {
              throw reconcileExtractionError instanceof Error
                ? reconcileExtractionError
                : new WorkspaceQueryError(
                    'driver-error',
                    'Workspace bodyTextExtractor threw a non-Error value during reconcile.',
                    { cause: reconcileExtractionError }
                  );
            }

            const existingRows = await runDriverQuery<{
              content_hash: SqliteValue;
              doc_id: SqliteValue;
              doc_sensitivity_json: SqliteValue;
              has_content: SqliteValue;
              summary_json: SqliteValue;
            }>(
              `SELECT d.doc_id, d.summary_json, d.content_hash, d.doc_sensitivity_json, (CASE WHEN d.body_text != '' OR EXISTS (SELECT 1 FROM "${p}records" r WHERE r.doc_id = d.doc_id) THEN 1 ELSE 0 END) AS has_content FROM "${p}docs" d`
            );
            const existingById = new Map<DocId, ExistingReconcileEntry>();

            for (const row of existingRows) {
              if (typeof row.doc_id === 'string') {
                existingById.set(row.doc_id as DocId, {
                  contentHash: String(row.content_hash ?? ''),
                  docSensitivityJson:
                    typeof row.doc_sensitivity_json === 'string'
                      ? row.doc_sensitivity_json
                      : null,
                  hasContent: Number(row.has_content ?? 0) === 1,
                  summaryJson: String(row.summary_json ?? ''),
                });
              }
            }

            const { invalidateContent, removes, upserts } =
              await buildWorkspaceReconcileBatch({
                bodyTextExtractor,
                existingById,
                initialHydrated,
                initialSummaries,
                labelProperty,
                lattice,
                workspace: untypedWorkspace,
              });

            if (
              (removes?.length ?? 0) > 0 ||
              (invalidateContent?.length ?? 0) > 0 ||
              (upserts?.length ?? 0) > 0
            ) {
              await applyIngestInternal({
                invalidateContent,
                removes,
                upserts,
              });
            }
          } catch (error) {
            await markNeedsRebuildBestEffort();
            throw error;
          }
        }).catch((error: unknown) => {
          onError?.(error);
        });
      }

      return detach;
    },

    detachActive: () => {
      activeAttachment?.detach();
      activeAttachment = null;
    },

    rebuild: async <TEditor extends EditorRuntimeCarrier = Editor>(
      source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
    ): Promise<void> => {
      assertOpen();

      await enqueueWrite(async () => {
        if (!isWorkspaceSource(source)) {
          await performRebuildDocs(source);

          return;
        }

        const untypedWs = source as unknown as Workspace<EditorRuntimeCarrier>;
        const bufferedPackets: StagedDeltaPacket[] = [];
        const rebuildSnapshotSeq = untypedWs.deltaSeq();

        activeRebuildWorkspace = untypedWs;
        const stopRebuildDelta = untypedWs.subscribeDeltas((delta) => {
          bufferedPackets.push(
            stageWorkspaceDelta(
              untypedWs,
              delta,
              bodyTextExtractor,
              lattice,
              labelProperty
            )
          );
        });

        try {
          const existingDocSensById = new Map<DocId, SensitivityLabel>();

          try {
            const existingRows = await runDriverQuery<{
              doc_id: SqliteValue;
              doc_sensitivity_json: SqliteValue;
            }>(
              `SELECT doc_id, doc_sensitivity_json FROM "${p}docs" WHERE doc_sensitivity_json IS NOT NULL`
            );

            for (const row of existingRows) {
              if (
                typeof row.doc_id !== 'string' ||
                typeof row.doc_sensitivity_json !== 'string'
              ) {
                continue;
              }
              const parsed = parseStoredSensitivityJson(
                row.doc_sensitivity_json,
                lattice
              );

              if (parsed !== undefined) {
                existingDocSensById.set(row.doc_id as DocId, parsed);
              }
            }
          } catch {
            // Table may not exist yet on first rebuild or after schema mismatch.
          }

          const summaries = untypedWs.list();
          const hydratedByDocId = new Map<DocId, SyncWorkspaceDocSnapshot>();

          for (const summary of summaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWs,
              summary.id,
              bodyTextExtractor,
              lattice,
              labelProperty
            );

            if (syncRead !== null) {
              hydratedByDocId.set(summary.id, syncRead);
            }
          }

          const docs: InternalIngestDoc[] = [];

          for (const summary of summaries) {
            const syncRead = hydratedByDocId.get(summary.id);

            if (syncRead !== undefined) {
              docs.push({
                bodyText: syncRead.bodyText,
                ...(syncRead.docSensitivity !== undefined
                  ? { docSensitivity: syncRead.docSensitivity }
                  : {}),
                docSensitivityKnown: true,
                recordSync: { kind: 'replace', records: syncRead.records },
                summary,
              });
              continue;
            }

            let coldDoc: EditorDocumentValue | null = null;

            try {
              coldDoc = await untypedWs.readDocument(summary.id);
            } catch (error) {
              if (!isBenignColdReadError(error)) {
                throw error;
              }
              coldDoc = null;
            }

            const preservedColdSensitivity =
              coldDoc === null
                ? existingDocSensById.get(summary.id)
                : undefined;
            const coldSensitivity =
              coldDoc !== null
                ? readDocBodySensitivity(coldDoc, lattice, labelProperty)
                : preservedColdSensitivity;

            docs.push({
              bodyText:
                coldDoc !== null ? bodyTextExtractor(coldDoc, summary.id) : '',
              ...(coldSensitivity !== undefined
                ? { docSensitivity: coldSensitivity }
                : {}),
              docSensitivityKnown:
                coldDoc !== null || preservedColdSensitivity !== undefined,
              recordSync: {
                kind: 'replace',
                records:
                  coldDoc !== null ? extractPublicDocumentRecords(coldDoc) : {},
              },
              summary,
            });
          }

          const rebuildMeta = await performRebuildDocs(docs, {
            deferPublish: true,
          });

          let maxSeq = rebuildSnapshotSeq;

          try {
            while (bufferedPackets.length > 0) {
              const batch = bufferedPackets.splice(0);

              for (const packet of batch) {
                if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                await applyStagedPacket(untypedWs, packet, {
                  suppressNotifications: true,
                });
              }
            }
            if (maxSeq > lastRebuiltDeltaSeq) {
              lastRebuiltDeltaSeq = maxSeq;
            }

            const liveHost = getLiveViewHost();

            await liveHost?.hydrateRebuildSources(getIndexGeneration());

            // Drain any workspace deltas that arrived while hydrateRebuildSources awaited SQLite,
            // updating SQLite + hydrated source tables silently before publishing any view snapshots.
            while (bufferedPackets.length > 0) {
              const lateBatch = bufferedPackets.splice(0);

              for (const packet of lateBatch) {
                if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                await applyStagedPacket(untypedWs, packet, {
                  silentLiveCommit: true,
                  suppressNotifications: true,
                });
              }
              if (maxSeq > lastRebuiltDeltaSeq) {
                lastRebuiltDeltaSeq = maxSeq;
              }
            }
          } catch (error) {
            await markNeedsRebuildBestEffort(error);
            throw error;
          }

          stopRebuildDelta();
          activeRebuildWorkspace = null;
          const nextGen = getIndexGeneration();

          getLiveViewHost()?.publishRebuildViews(nextGen);

          notifyListeners(
            Object.freeze({
              changedDocIds: rebuildMeta.changedDocIds,
              changedRecordSets: rebuildMeta.changedRecordSets,
              indexGeneration: nextGen,
              rebuilt: true,
            })
          );
        } catch (error) {
          if (bufferedPackets.length > 0) {
            await markNeedsRebuildBestEffort(error);
          }
          throw error;
        } finally {
          stopRebuildDelta();
          activeRebuildWorkspace = null;
        }
      });
    },
  };
};
