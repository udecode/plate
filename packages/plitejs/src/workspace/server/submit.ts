import { createBranch } from '../../core/branch';
import {
  DocumentChange,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import {
  liftLensChange,
  projectDocumentChangeFromSnapshots,
} from '../../core/lens-change-project';
import { getViewLensSession } from '../../core/lens-host';
import { getEditorSessionRecords } from '../../core/owner-store';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { EditorReadOnlyError } from '../../core/refusal';
import { schemaSetValuedResolver } from '../../core/schema-compiler/properties';
import { runWithCohortObserverGuard } from '../../core/transaction-runner';
import { createEditorView } from '../../editor-runtime-view';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { type EditorLens, EditorLensError } from '../../interfaces/lens';
import { SYNC_REBASE } from '../../sync/wire/protocol';
import { createDocSummaryIndex } from '../projection';
import type {
  DocId,
  DocSummaryInput,
  WorkspaceSubmitReceipt,
  WorkspaceWireClientMessage,
} from '../types';
import { isValidDocId } from '../url';
import {
  type CohortDocDelta,
  type ConnectedPeer,
  isLensPermittingDocLifecycle,
  type PeerSubmitHandlerDeps,
  type ServerDocRecord,
  type WorkspaceServerStorageBatchOp,
} from './types';

export const createPeerSubmitHandler = <TEditor extends EditorRuntimeCarrier>(
  deps: PeerSubmitHandlerDeps<TEditor>
) => {
  const {
    commitStorageBatch,
    computePeerDocView,
    deriveSummaryFromEditor,
    docs,
    fanoutCommit,
    findHistoryDuplicateReceipt,
    installDocRecord,
    lookupActorReceipt,
    mintDocId,
    options,
    projection,
    recordProjectedMapping,
    recordSeenReceipt,
    trimDocHistory,
  } = deps;

  const docRebaseOptions = (editor: TEditor) => {
    const compiled = getCompiledEditorSchema(getEditorRuntimeOwner(editor));

    return {
      ...SYNC_REBASE,
      gridSpec: gridSchemaSpecOf(compiled),
      isSetValued: schemaSetValuedResolver(compiled),
    };
  };

  const handlePeerSubmit = (
    peer: ConnectedPeer,
    message: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
  ): void => {
    const startGrant = peer.grant;
    const startGrantGen = peer.grantGeneration;

    const existingReceipt =
      peer.seenReceipts.get(message.txid) ??
      lookupActorReceipt(peer.grant.actor, message.txid) ??
      findHistoryDuplicateReceipt(peer, message);

    if (existingReceipt) {
      const dupReceipt: WorkspaceSubmitReceipt =
        existingReceipt.status === 'refused'
          ? {
              ...existingReceipt,
              grantGeneration: peer.grantGeneration,
            }
          : Object.freeze({
              ...existingReceipt,
              grantGeneration: peer.grantGeneration,
              status: 'duplicate' as const,
            });

      peer.onMessage({ receipt: dupReceipt, type: 'workspace-receipt' });

      return;
    }

    const refuse = (
      reason: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>['reason'],
      errMessage: string,
      docId?: DocId
    ): void => {
      const receipt: WorkspaceSubmitReceipt = Object.freeze({
        ...(docId !== undefined ? { docId } : {}),
        grantGeneration: peer.grantGeneration,
        message: errMessage,
        reason,
        status: 'refused' as const,
        txid: message.txid,
      });

      recordSeenReceipt(peer, message.txid, receipt);
      peer.onMessage({ receipt, type: 'workspace-receipt' });
    };

    if (
      typeof message.txid !== 'string' ||
      message.txid.length === 0 ||
      !Array.isArray(message.docs) ||
      (message.creates !== undefined && !Array.isArray(message.creates)) ||
      (message.deletes !== undefined && !Array.isArray(message.deletes))
    ) {
      refuse('validation-failed', 'Malformed workspace-submit frame.');

      return;
    }

    if (
      message.grantGeneration !== undefined &&
      message.grantGeneration > startGrantGen
    ) {
      refuse('stale-base', 'Stale grant generation.');

      return;
    }

    const preparedCreates: Array<
      Readonly<{
        docId: DocId;
        document: EditorDocumentValue;
        editor: TEditor;
        summary?: DocSummaryInput;
      }>
    > = [];
    const preparedDeletes: DocId[] = [];
    const preparedEdits: Array<
      Readonly<{
        baseProjectedVersion: number;
        doc: ServerDocRecord<TEditor>;
        finalChange: DocumentChange;
        headAfterDoc: EditorDocumentValue;
        lens: EditorLens | null;
        rebased: boolean;
        submittedChange: DocumentChange;
      }>
    > = [];

    const cleanupPreparedCreates = (): void => {
      for (const item of preparedCreates) {
        try {
          (item.editor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown errors during rollback.
        }
      }
      preparedCreates.length = 0;
    };

    try {
      const seenDocIds = new Set<DocId>();

      // --- PHASE 1: Validate & prepare ALL creates, deletes, and edits ---
      for (const createEntry of message.creates ?? []) {
        const docId = createEntry.docId ?? mintDocId();

        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        // Check creation permission BEFORE checking existence (zero existence oracle).
        const createAccess = startGrant.access(docId, null);

        if (createAccess !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const existing = docs.get(docId);

        if (existing) {
          const access = startGrant.access(docId, existing.canonicalSummary);

          cleanupPreparedCreates();
          refuse(
            access === 'none' ? 'write-denied' : 'doc-exists',
            access === 'none'
              ? 'Write denied.'
              : `Document "${docId}" already exists.`,
            docId
          );

          return;
        }

        const candidateEditor = options.createEditor({
          docId,
          initialValue: createEntry.initialValue
            ? cloneJson(createEntry.initialValue)
            : undefined,
        });
        const rawCandidate = candidateEditor as unknown as Editor;
        const candidateDocValue = cloneJson(rawCandidate.read.value());

        preparedCreates.push({
          docId,
          document: candidateDocValue,
          editor: candidateEditor,
          summary: createEntry.summary,
        });

        const candidateSummaryIndex = createDocSummaryIndex(docId, projection);
        const candidateSummary = deriveSummaryFromEditor(
          docId,
          rawCandidate,
          candidateSummaryIndex,
          createEntry.summary
        );

        if (startGrant.access(docId, candidateSummary) !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const createLens =
          startGrant.lens?.(docId, candidateSummary) ??
          startGrant.lens?.(docId, null) ??
          null;

        if (
          createLens !== null &&
          !isLensPermittingDocLifecycle(rawCandidate, createLens, 'create')
        ) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        if (options.onAdmit) {
          const verdict = options.onAdmit({
            docId,
            document: candidateDocValue,
            grant: startGrant,
          });

          if (!verdict.ok) {
            cleanupPreparedCreates();
            refuse(
              'validation-failed',
              verdict.message ?? 'Server admission rejected document creation.',
              docId
            );

            return;
          }
        }
      }

      for (const docId of message.deletes ?? []) {
        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate or conflicting docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        const doc = docs.get(docId);

        if (!doc) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const access = startGrant.access(docId, doc.canonicalSummary);

        if (access !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const deleteLens =
          startGrant.lens?.(docId, doc.canonicalSummary) ?? null;

        if (
          deleteLens !== null &&
          !isLensPermittingDocLifecycle(
            doc.editor as unknown as Editor,
            deleteLens,
            'delete'
          )
        ) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        if (options.onAdmit) {
          const verdict = options.onAdmit({
            docId,
            document: (doc.editor as unknown as Editor).read.value(),
            grant: startGrant,
          });

          if (!verdict.ok) {
            cleanupPreparedCreates();
            refuse(
              'validation-failed',
              verdict.message ?? 'Server admission rejected document deletion.',
              docId
            );

            return;
          }
        }
        preparedDeletes.push(docId);
      }

      for (const docEntry of message.docs) {
        const { docId } = docEntry;

        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate or conflicting docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        const doc = docs.get(docId);

        if (!doc) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const access = startGrant.access(docId, doc.canonicalSummary);

        if (access !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const openStateForGrant = peer.openDocs.get(docId);

        if (
          openStateForGrant &&
          message.grantGeneration !== undefined &&
          message.grantGeneration < openStateForGrant.minAcceptedGrantGen
        ) {
          cleanupPreparedCreates();
          refuse('stale-base', 'Stale grant generation.', docId);

          return;
        }

        const lens = startGrant.lens?.(docId, doc.canonicalSummary) ?? null;
        let baseCanonicalVersion = docEntry.baseVersion;

        if (lens !== null) {
          const openState = peer.openDocs.get(docId);
          const mapped = openState?.projectedToCanonical.get(
            docEntry.baseVersion
          );

          if (mapped === undefined) {
            cleanupPreparedCreates();
            refuse(
              'stale-base',
              `Unknown projected baseVersion ${docEntry.baseVersion} for "${docId}".`,
              docId
            );

            return;
          }
          baseCanonicalVersion = mapped;
        }

        if (
          baseCanonicalVersion < doc.compactedFloorVersion ||
          baseCanonicalVersion > doc.version
        ) {
          cleanupPreparedCreates();
          refuse(
            'stale-base',
            `Base version ${baseCanonicalVersion} is out of server history window [${doc.compactedFloorVersion}, ${doc.version}].`,
            docId
          );

          return;
        }

        const baseHistory = doc.history.find(
          (h) => h.version === baseCanonicalVersion
        );

        if (!baseHistory) {
          cleanupPreparedCreates();
          refuse(
            'stale-base',
            `Base version ${baseCanonicalVersion} unavailable for "${docId}".`,
            docId
          );

          return;
        }

        let submittedChange: DocumentChange;

        try {
          submittedChange = DocumentChange.fromJSON(docEntry.change);
        } catch (error) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            error instanceof Error
              ? error.message
              : 'Invalid DocumentChange JSON.',
            docId
          );

          return;
        }

        let canonicalChangeAtBase = submittedChange;

        if (lens !== null && !submittedChange.empty) {
          try {
            canonicalChangeAtBase = liftLensChange({
              base: baseHistory.document,
              change: submittedChange,
              editor: doc.editor as unknown as Editor,
              lens,
            });
          } catch (error) {
            cleanupPreparedCreates();
            refuse(
              error instanceof EditorLensError ||
                error instanceof EditorReadOnlyError
                ? 'write-denied'
                : 'validation-failed',
              error instanceof Error
                ? error.message
                : 'Lens write lift failed.',
              docId
            );

            return;
          }
        }

        let finalCanonicalChange = canonicalChangeAtBase;
        let didRebase = false;

        if (baseCanonicalVersion < doc.version && !finalCanonicalChange.empty) {
          const rebaseOpts = docRebaseOptions(doc.editor);
          const gapEntries = doc.history.filter(
            (h) => h.version > baseCanonicalVersion
          );
          let cursorDoc = baseHistory.document as unknown as JsonEditorValue;

          for (const gap of gapEntries) {
            if (gap.change.empty) {
              cursorDoc = gap.document;
              continue;
            }
            const rebased = rebaseDocumentChange(
              gap.change,
              finalCanonicalChange,
              cursorDoc,
              rebaseOpts
            );

            if (rebased.kind !== 'pair') {
              cleanupPreparedCreates();
              refuse(
                'conflict',
                `Concurrent conflict rebasing onto version ${gap.version}.`,
                docId
              );

              return;
            }
            finalCanonicalChange = rebased.b;
            didRebase = true;
            cursorDoc = gap.document;
          }
        }

        // Full admission at canonical head via temporary branch + current-head lens verification + onAdmit!
        const rawEditor = doc.editor as unknown as Editor;
        const candidateBranch = createBranch(rawEditor);
        let headAfterDoc: EditorDocumentValue;

        try {
          if (!finalCanonicalChange.empty) {
            candidateBranch.update((tx) => {
              tx.changes.apply(finalCanonicalChange);
            });
          }

          const headBeforeDoc = rawEditor.read.value();

          headAfterDoc = cloneJson(candidateBranch.read.value());

          if (lens !== null && !finalCanonicalChange.empty) {
            const headView = createEditorView(rawEditor, { lens });
            const headSession = getViewLensSession(headView);

            if (!headSession) {
              cleanupPreparedCreates();
              refuse('write-denied', 'Lens session unavailable.', docId);

              return;
            }
            headSession.verifyCanonicalTransition(
              headBeforeDoc,
              headAfterDoc,
              getEditorSessionRecords(rawEditor),
              getEditorSessionRecords(candidateBranch),
              finalCanonicalChange
            );
          }

          if (options.onAdmit) {
            const verdict = options.onAdmit({
              docId,
              document: headAfterDoc,
              grant: startGrant,
            });

            if (!verdict.ok) {
              cleanupPreparedCreates();
              refuse(
                'validation-failed',
                verdict.message ?? 'Server onAdmit guard rejected change.',
                docId
              );

              return;
            }
          }
        } catch (error) {
          cleanupPreparedCreates();
          refuse(
            error instanceof EditorLensError ||
              error instanceof EditorReadOnlyError
              ? 'write-denied'
              : 'validation-failed',
            error instanceof Error
              ? error.message
              : 'Canonical server editor refused the change.',
            docId
          );

          return;
        } finally {
          try {
            candidateBranch.destroy();
          } catch {
            // Ignore teardown errors.
          }
        }

        preparedEdits.push({
          baseProjectedVersion: docEntry.baseVersion,
          doc,
          finalChange: finalCanonicalChange,
          headAfterDoc,
          lens,
          rebased: didRebase,
          submittedChange,
        });
      }

      // Guard against re-entrant grant mutation inside host callbacks (`onAdmit`/`createEditor`).
      if (peer.closed || peer.grantGeneration !== startGrantGen) {
        cleanupPreparedCreates();
        refuse('stale-base', 'Grant changed during submission.');

        return;
      }

      // --- PHASE 2A: Commit durable storage BEFORE mutating live server memory ---
      const storageOps: WorkspaceServerStorageBatchOp[] = [];

      for (const item of preparedEdits) {
        storageOps.push({
          docId: item.doc.id,
          entry: {
            document: item.headAfterDoc,
            ...(item.doc.baseSummaryMeta !== undefined
              ? { summary: item.doc.baseSummaryMeta }
              : {}),
            version: item.doc.version + 1,
          },
          op: 'put',
        });
      }
      for (const createItem of preparedCreates) {
        storageOps.push({
          docId: createItem.docId,
          entry: {
            document: createItem.document,
            ...(createItem.summary !== undefined
              ? { summary: createItem.summary }
              : {}),
            version: 1,
          },
          op: 'put',
        });
      }
      for (const docId of preparedDeletes) {
        storageOps.push({ docId, op: 'delete' });
      }

      commitStorageBatch(storageOps);

      // --- PHASE 2B: Apply ALL prepared edits/creates/deletes atomically in memory ---
      const createdMap: Record<string, DocId> = {};
      const docVersions: Record<string, number> = {};
      const cohortDeltas: CohortDocDelta[] = [];
      const targetEditors = preparedEdits.map(
        (item) => item.doc.editor as unknown as Editor
      );

      runWithCohortObserverGuard(targetEditors, () => {
        for (const item of preparedEdits) {
          const {
            baseProjectedVersion,
            doc,
            finalChange,
            lens,
            rebased,
            submittedChange,
          } = item;
          const rawEditor = doc.editor as unknown as Editor;
          const prevCanonicalDoc = cloneJson(rawEditor.read.value());

          if (!finalChange.empty) {
            rawEditor.update((tx) => {
              tx.changes.apply(finalChange);
            });
          }
          doc.version += 1;
          const nextDoc = cloneJson(rawEditor.read.value());

          doc.history.push(
            Object.freeze({
              actor: peer.grant.actor,
              change: finalChange,
              document: nextDoc,
              txid: message.txid,
              version: doc.version,
            })
          );
          trimDocHistory(doc);
          doc.canonicalSummary = deriveSummaryFromEditor(
            doc.id,
            rawEditor,
            doc.summaryIndex,
            doc.baseSummaryMeta,
            doc.canonicalSummary
          );

          let originCorrectionChange: DocumentChange | undefined;
          let originCorrectionVersion: number | undefined;

          if (lens !== null) {
            const openState = peer.openDocs.get(doc.id);

            if (openState) {
              const view = computePeerDocView(peer, doc, true);
              let expectedClientDoc: EditorDocumentValue | null = null;
              const baseProjEntry = openState.projectedHistory.find(
                (h) => h.version === baseProjectedVersion
              );

              if (baseProjEntry) {
                try {
                  const rebaseOpts = docRebaseOptions(doc.editor);
                  let curProjChange = submittedChange;
                  let cursorDoc =
                    baseProjEntry.document as unknown as JsonEditorValue;
                  let ok = true;

                  for (const h of openState.projectedHistory) {
                    if (h.version <= baseProjectedVersion) continue;
                    if (!h.change.empty) {
                      const reb = rebaseDocumentChange(
                        h.change,
                        curProjChange,
                        cursorDoc,
                        rebaseOpts
                      );

                      if (reb.kind !== 'pair') {
                        ok = false;
                        break;
                      }
                      curProjChange = reb.b;
                    }
                    cursorDoc = h.document;
                  }
                  if (ok) {
                    expectedClientDoc = curProjChange.apply(
                      openState.lastProjectedDoc
                    );
                  }
                } catch {
                  expectedClientDoc = null;
                }
              }

              const actualViewDoc =
                view?.document ?? openState.lastProjectedDoc;

              openState.projectedVersion += 1;
              const receiptProjVer = openState.projectedVersion;

              docVersions[doc.id] = receiptProjVer;

              if (
                expectedClientDoc !== null &&
                jsonEqual(expectedClientDoc, actualViewDoc)
              ) {
                const projDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  openState.lastProjectedDoc,
                  actualViewDoc
                );

                openState.lastProjectedDoc = actualViewDoc;
                recordProjectedMapping(
                  openState,
                  receiptProjVer,
                  doc.version,
                  projDelta,
                  actualViewDoc
                );
              } else {
                const intermediateDoc =
                  expectedClientDoc ?? openState.lastProjectedDoc;
                const preDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  openState.lastProjectedDoc,
                  intermediateDoc
                );

                recordProjectedMapping(
                  openState,
                  receiptProjVer,
                  doc.version,
                  preDelta,
                  intermediateDoc
                );

                const corrDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  intermediateDoc,
                  actualViewDoc
                );

                if (!corrDelta.empty) {
                  openState.projectedVersion += 1;
                  originCorrectionVersion = openState.projectedVersion;
                  originCorrectionChange = corrDelta;
                  openState.lastProjectedDoc = actualViewDoc;
                  recordProjectedMapping(
                    openState,
                    originCorrectionVersion,
                    doc.version,
                    corrDelta,
                    actualViewDoc
                  );
                } else {
                  openState.lastProjectedDoc = actualViewDoc;
                }
              }
            } else {
              docVersions[doc.id] = doc.version;
            }
          } else {
            docVersions[doc.id] = doc.version;
            const openState = peer.openDocs.get(doc.id);

            if (openState) {
              let expectedCanonicalDoc: EditorDocumentValue | null = null;

              try {
                expectedCanonicalDoc = finalChange.apply(prevCanonicalDoc);
              } catch {
                expectedCanonicalDoc = null;
              }
              openState.lastProjectedDoc = nextDoc;
              openState.projectedVersion = doc.version;
              recordProjectedMapping(
                openState,
                doc.version,
                doc.version,
                finalChange,
                nextDoc
              );
              if (
                expectedCanonicalDoc !== null &&
                !jsonEqual(expectedCanonicalDoc, nextDoc)
              ) {
                const corrDelta = documentChangeBetween(
                  expectedCanonicalDoc,
                  nextDoc,
                  {}
                );

                if (!corrDelta.empty) {
                  originCorrectionChange = corrDelta;
                  originCorrectionVersion = doc.version;
                }
              }
            }
          }

          cohortDeltas.push({
            change: finalChange,
            docId: doc.id,
            ...(originCorrectionChange !== undefined
              ? { originCorrectionChange, originCorrectionVersion }
              : {}),
            rebased,
          });
        }

        for (const createItem of preparedCreates) {
          const record = installDocRecord(
            createItem.docId,
            createItem.editor,
            createItem.summary,
            1
          );

          // Auto-open created doc on the creating peer so it receives future remote edits.
          const creatorView = computePeerDocView(peer, record, true);

          if (creatorView?.document) {
            const initialProjVersion =
              creatorView.lens !== null ? 1 : record.version;

            peer.knownDocs.add(createItem.docId);
            peer.openDocs.set(createItem.docId, {
              access: creatorView.access,
              lastProjectedDoc: creatorView.document,
              lens: creatorView.lens,
              minAcceptedGrantGen: peer.grantGeneration,
              projectedHistory: [
                Object.freeze({
                  change: DocumentChange.empty,
                  document: creatorView.document,
                  version: initialProjVersion,
                }),
              ],
              projectedToCanonical: new Map([
                [initialProjVersion, record.version],
              ]),
              projectedVersion: initialProjVersion,
            });
            docVersions[createItem.docId] = initialProjVersion;
          } else {
            docVersions[createItem.docId] = record.version;
          }

          createdMap[createItem.docId] = createItem.docId;
          cohortDeltas.push({ docId: createItem.docId, rebased: false });
        }

        for (const docId of preparedDeletes) {
          const doc = docs.get(docId);

          if (doc) {
            try {
              (doc.editor as unknown as Editor).destroy();
            } catch {
              // Ignore teardown error.
            }
            docs.delete(docId);
          }
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortDeltas.push({ docId, rebased: false });
        }
      });

      const receipt: WorkspaceSubmitReceipt = Object.freeze({
        created: Object.freeze(createdMap),
        docVersions: Object.freeze(docVersions),
        grantGeneration: peer.grantGeneration,
        status: 'accepted' as const,
        txid: message.txid,
      });

      recordSeenReceipt(peer, message.txid, receipt);
      peer.onMessage({ receipt, type: 'workspace-receipt' });

      fanoutCommit(cohortDeltas, { peerId: peer.id, txid: message.txid });
    } catch (error) {
      cleanupPreparedCreates();
      refuse(
        'validation-failed',
        error instanceof Error ? error.message : 'Workspace submit failed.'
      );
    }
  };

  return handlePeerSubmit;
};
