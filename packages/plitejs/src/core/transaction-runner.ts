import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorStateView,
  EditorTransaction,
  EditorUpdateContext,
  EditorUpdateTransaction,
  Value,
} from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { getDefined } from '../internal/get-defined';
import { lawCheckEnabled } from '../internal/law-check';
import {
  getAttachedTelemetrySink,
  isAnyTelemetryActive,
  isTelemetryActive,
  runTelemetrySyncSpan,
  runWithTelemetryHostScope,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import { promoteSpecNodeKeyOverlay } from '../utils/node-keys';
import { getActiveScopeFrame, withActiveReadViewScope } from './active-scope';
import {
  beginAnchorTransaction,
  clearStagedAnchorHistory,
  commitAnchorTransaction,
  notifyAnchorChanges,
  prepareAnchorPublication,
  promoteDraftAnchorScope,
} from './anchor-state';
import {
  getAuthoredUpdateView,
  notifyAuthoredCommit,
  withAuthoredViewRead,
} from './authored-runtime';
import { notifyEditorChangeListeners } from './change-events';
import {
  getInternalDocumentChangeEntries,
  withDocumentChangeSplitRightBiasAt,
} from './change/document-change';
import { jsonEqual } from './change/json';
import { lazyRootOf, visitRootNames } from './change/lazy-root';
import { isStructurallyImmutable } from './clone';
import { createEditorCommit } from './commit';
import {
  buildCommonCommitFields,
  drainCommitObservers,
  drainCommitObserversSafely,
  EMPTY_COMMIT_LIST,
  enqueueReadyCommitObserver,
  flushPostCommitNotificationQueue,
  materializeAfterCommitHandlers,
  type MaterializedAfterCommitHandler,
  notifyListeners,
  reportAfterCommitError,
  reserveCommitObserver,
  runAfterCommitHandlers,
  runCapturedAfterCommitStep,
  runEndedHandlers,
} from './commit-observers';
import {
  endEditorTransactionDraftGuards,
  ignoreEditorDraftGuardRefusals,
} from './document-recorder';
import {
  COMMIT_DOCUMENT_VALUE_SOURCES,
  getEditorDocumentValue,
} from './document-revisions';
import { assertNoDocumentViewRead } from './document-view-read';
import {
  publishTypedMarks,
  suspendTransactionSpecDraft,
  withEditorUpdateRootChildren,
} from './draft-selection';
import { assertEditorNotDestroyed } from './editor-lifetime';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeUpdateView,
  type InternalEditorRuntime,
  type InternalPluginPublicationEntry,
  SLOW_TX_MASK,
  TX_INTEREST,
} from './editor-runtime';
import {
  assertSynchronousTransactionAuthorResult,
  branchInternalSync,
  type ChildrenSource,
  drainAfterOpenDrafts,
  enterEditorRead,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getDocumentState,
  getEditorDocumentRecords,
  getEditorReadDepth,
  getEditorTransactionDepth,
  getOwnerStore,
  getTransactionSnapshot,
  isInTransaction,
  peekOwnerStore,
  recordBranchParentCommit,
  resolveEditorCommitDefaultAuthor,
  rootsOfValue,
  rootSourceOf,
  withEditorUpdateRoot,
  withRoot,
} from './owner-store';
import {
  assertPluginPublicationInactive,
  getCompiledEditorSchema,
  getPluginRegistry,
  hasChangeListeners as hasPluginChangeListeners,
} from './plugin-registry';
import { isCoreProfilingActive, profileCoreDuration } from './profiling';
import {
  getChangeValue,
  setCachedSnapshot,
  setVersion,
  withEditorDocumentProjection,
} from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import {
  isLocalAuthorSnapshot,
  type OwnerStore,
} from './record-commit-enforcement';
import { EditorRecordConstraintError } from './record-constraints';
import { withOmittedRequiredRecordFields } from './record-schema';
import { getValueRecords } from './record-store';
import { runEditorCommitChecks } from './recorded-draft';
import { EditorRefusalError, publishEditorRefusalOnce } from './refusal';
import { recordCommitSlotForks } from './root-target';
import { areEditorSchemaIdentitiesEqual } from './schema-compiler';
import { committedSettlementSplit } from './settlement-split';
import { assertBuiltUniqueMaps, assertRootDirectory } from './snapshot-index';
import { reconcileStagedSharedFields } from './state-field-runtime';
import { getStateFieldIdentityMap } from './state-fields';
import { getEditorDocumentRoots } from './state-live-queries';
import {
  getCurrentRootSnapshot,
  getSelectionOnlySnapshot,
} from './state-snapshots';
import { getStateView } from './state-view';
import {
  createEditorUpdateDraftContext,
  decrementEditorTransactionDepth,
  enforceAndVerifyBeforeCommit,
  finalizeTransactionDraftCorrections,
  hasTransactionNetChanges,
  incrementEditorTransactionDepth,
  publishTransactionDraft,
  reconcileSpeculativeCaret,
  requireCommittedTransactionSnapshot,
  resolveCommitMainContext,
  rollbackRuntimeIndexes,
  runCommitPreserveRemoteGuard,
  type TransactionAuthority,
  withPluginPublicationRollback,
} from './transaction-commit-phases';
import { withUpdateTagContext } from './transaction-draft';
import { getTransactionView, getUpdateContext } from './transaction-handle';
import {
  disposeTransactionSpecContext,
  finalizeWithoutOrphanedRoots,
} from './transaction-spec';
import {
  applyTransactionSpecDocumentChangeStep,
  rebindTransactionBuilderToCurrentSchema,
} from './transaction-step';
import {
  advanceStoredRootDirectory,
  registerDocumentValueRoots,
  rootsThatCanMoveHolders,
  seedUniqueMaps,
} from './unique-directory';
import { withoutUpdateTagContext } from './update-context';
import {
  type AdmittedRepair,
  applyEditorUpdateTags,
  type InternalEditorUpdateOptions,
  type SpeculativeUpdate,
  type UpdateOutcome,
} from './update-policy';
import {
  commitCarets,
  currentPlacement,
  getCommittedCarets,
  recordCommitCarets,
  withPlacement,
} from './view-carets';
import type { ViewPresentation } from './view-presentation';

const assertCanStartEditorWrite = (
  editor: Editor,
  authority?: TransactionAuthority
) => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  assertPluginPublicationInactive(owner);

  if (isInTransaction(owner)) {
    return;
  }

  if (getEditorReadDepth(owner) > 0) {
    throw new Error('editor writes cannot be started inside editor.read');
  }
  assertNoDocumentViewRead(owner);
  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    throw new Error(
      'editor writes cannot be started while an editor view projection is active'
    );
  }

  if (!authority) {
    throw new Error('editor writes must run inside editor.update');
  }
};

export const readEditorStored = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const exitRead = enterEditorRead(owner);
  const restoreDraft =
    (peekOwnerStore(owner)?.draft.specDraftReadDepth ?? 0) === 0
      ? suspendTransactionSpecDraft(owner)
      : () => {};

  try {
    return fn();
  } finally {
    restoreDraft();
    exitRead();
  }
};

export const readEditor = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  T = unknown,
>(
  editor: Editor<V, TPlugins>,
  fn: (state: EditorStateView<V, TPlugins>) => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const exitRead = enterEditorRead(owner);
  const restoreDraft =
    (peekOwnerStore(owner)?.draft.specDraftReadDepth ?? 0) === 0
      ? suspendTransactionSpecDraft(owner)
      : () => {};

  try {
    const run = () =>
      withActiveReadViewScope(editor, undefined, () =>
        withEditorDocumentProjection(editor, undefined, () =>
          withAuthoredViewRead(editor, editor, () => fn(getStateView(editor)))
        )
      );

    return isTelemetryActive() ? runWithTelemetryHostScope(owner, run) : run();
  } finally {
    restoreDraft();
    exitRead();
  }
};

export const updateEditor = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  R = void,
>(
  editor: Editor<V, TPlugins>,
  fn: (
    transaction: EditorUpdateTransaction<V, TPlugins>,
    context: EditorUpdateContext<Editor<V, TPlugins>>
  ) => R,
  options: InternalEditorUpdateOptions = {}
): R | undefined => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  if (isInTransaction(owner)) {
    throw new Error('editor.update cannot be nested inside another update');
  }
  assertPluginPublicationInactive(owner);
  if ((peekOwnerStore(owner)?.draft.specContexts.length ?? 0) > 0) {
    throw new Error('editor.update cannot be nested inside another update');
  }

  if (getEditorReadDepth(owner) > 0) {
    throw new Error(
      'editor.update cannot be started inside editor.read outside an active update'
    );
  }
  assertNoDocumentViewRead(owner);
  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    throw new Error(
      'editor.update cannot be started while an editor view projection is active'
    );
  }

  const tags = options.tags ?? [];
  const root = getActiveUpdateRoot(editor);
  const run = () =>
    runEditorTransaction(
      editor,
      () => fn(getRuntimeUpdateView(editor), getUpdateContext(editor)),
      {
        author: options.author,
        authority: 'update',
        ignoreGuardRefusals: options.ignoreGuardRefusals,
        onAdmission: options.onAdmission,
        onRefusal: options.onRefusal,
        origin: options.origin,
        outcome: options.outcome,
        placement: options.placement,
        skipCorrections: options.skipCorrections,
        speculative: options.speculative,
      }
    );

  return withUpdateTagContext(editor, tags, () =>
    root
      ? withEditorUpdateRoot(editor, root, () =>
          withEditorUpdateRootChildren(editor, root, run)
        )
      : run()
  );
};

/** @internal */
export const runTrustedUpdate = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  fn: (
    transaction: EditorUpdateTransaction<V, TPlugins>,
    context: EditorUpdateContext<Editor<V, TPlugins>>
  ) => void,
  options: Pick<InternalEditorUpdateOptions, 'onAdmission' | 'tags'> = {}
): Readonly<{ admission: AdmittedRepair | null }> => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot) {
    snapshot.skipCorrections = true;
    applyEditorUpdateTags(snapshot.tags, options.tags ?? []);
    fn(getRuntimeUpdateView(owner), getUpdateContext(owner));
    return { admission: null };
  }

  let admission: AdmittedRepair | null = null;

  getEditorRuntime(owner).update(
    (transaction, context) => {
      fn(transaction as EditorUpdateTransaction<V, TPlugins>, context);
    },
    {
      ...options,
      onAdmission: (admitted) => {
        admission = admitted;
        options.onAdmission?.(admitted);
      },
      skipCorrections: true,
    }
  );

  return { admission };
};

type RunEditorTransactionOptions = {
  author?: string;
  authority?: TransactionAuthority;
  ignoreGuardRefusals?: boolean;
  onAdmission?: (admission: AdmittedRepair | null) => void;
  onRefusal?: (refusal: unknown) => void;
  origin?: string;
  outcome?: UpdateOutcome;
  placement?: ViewPresentation;
  skipCorrections?: boolean;
  speculative?: SpeculativeUpdate;
};

export const runEditorTransaction = <R>(
  editor: Editor,
  fn: (transaction: EditorTransaction) => R,
  options: RunEditorTransactionOptions = {}
): R | undefined => {
  const store = getOwnerStore(editor);

  if (
    !isAnyTelemetryActive() &&
    (store.txInterestMask & TX_INTEREST.OMITTED_REQUIRED_RECORDS) === 0
  ) {
    return runEditorTransactionBody(editor, store, fn, options);
  }

  const owner = getEditorRuntimeOwner(editor);
  const hostSink = getAttachedTelemetrySink(owner);
  const runBody = () => {
    if (store.omittedRequiredRecordFields) {
      const allowedSpecs = new Set(
        getCompiledEditorSchema(editor)?.recordSets.values()
      );

      return withOmittedRequiredRecordFields(
        store.omittedRequiredRecordFields,
        () => runEditorTransactionBody(editor, store, fn, options),
        allowedSpecs
      );
    }

    return runEditorTransactionBody(editor, store, fn, options);
  };

  return runTelemetrySyncSpan(hostSink, TelemetryOp.CommitTransaction, runBody);
};

const runEditorTransactionBody = <R>(
  editor: Editor,
  store: OwnerStore,
  fn: (transaction: EditorTransaction) => R,
  options: RunEditorTransactionOptions
): R | undefined => {
  if (store.draft.preparingCommit) {
    throw new Error('Cannot reenter a finalized editor transaction.');
  }
  const depth = getEditorTransactionDepth(editor);

  if (depth > 0) {
    incrementEditorTransactionDepth(editor, depth);

    try {
      const answer = options.placement
        ? withPlacement(editor, options.placement, () =>
            fn(getTransactionView(editor))
          )
        : fn(getTransactionView(editor));

      assertSynchronousTransactionAuthorResult(answer);

      return answer;
    } finally {
      decrementEditorTransactionDepth(editor);
    }
  }

  let pluginPublication:
    | ReturnType<InternalEditorRuntime['preparePluginPublication']>
    | undefined;
  let pluginSchemaIdentity: EditorSchemaIdentity | undefined;
  let committed: EditorCommit | null = null;
  let deferredDrainEntered = false;
  let answer: R | undefined;
  let transactionFailed = false;
  let transactionError: Readonly<{ value: unknown }> | null = null;
  const draftsBefore = options.speculative
    ? store.commits.afterOpenDrafts
    : undefined;
  const draftCountBefore = draftsBefore?.length ?? 0;

  assertCanStartEditorWrite(editor, options.authority);
  const transactionStartedAt = globalThis.performance?.now?.() ?? Date.now();
  const draftContext = createEditorUpdateDraftContext(
    editor,
    options.placement ?? currentPlacement(editor)
  );
  incrementEditorTransactionDepth(editor, depth);
  if (options.ignoreGuardRefusals) ignoreEditorDraftGuardRefusals(editor);

  try {
    const transaction = getTransactionView(editor);
    answer = isCoreProfilingActive()
      ? profileCoreDuration('transaction-callback', () => fn(transaction))
      : fn(transaction);

    assertSynchronousTransactionAuthorResult(answer);

    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) {
      if (options.author !== undefined) {
        snapshot.author = options.author;
      } else if (
        !options.ignoreGuardRefusals &&
        isLocalAuthorSnapshot(snapshot)
      ) {
        const defaultAuthor = resolveEditorCommitDefaultAuthor(
          getAuthoredUpdateView(editor)
        );

        if (defaultAuthor !== undefined) snapshot.author = defaultAuthor;
      }
      if (options.origin !== undefined) snapshot.origin = options.origin;
    }
    finalizeTransactionDraftCorrections(
      editor,
      store,
      snapshot,
      draftContext,
      options.skipCorrections
    );

    if (snapshot) {
      snapshot.token.active = false;
    }

    if (snapshot?.pluginReconfigurations.size) {
      const stagedReconfigurations = [
        ...snapshot.pluginReconfigurations.values(),
      ];
      const migrations = stagedReconfigurations.flatMap(({ migrate }) =>
        migrate ? [migrate] : []
      );

      if (migrations.length > 1) {
        throw new Error(
          'One editor update cannot stage multiple schema migration callbacks.'
        );
      }
      const entries = stagedReconfigurations.flatMap(
        ({ editor: pluginEditor, input }) =>
          (Array.isArray(input) ? input : [input]).map((plugin) =>
            Object.freeze({
              editor: pluginEditor,
              plugin,
            })
          )
      ) satisfies readonly InternalPluginPublicationEntry[];

      pluginPublication = getEditorRuntime(editor).preparePluginPublication(
        entries,
        migrations[0] ? { migrate: migrations[0] } : {}
      );

      if (!pluginPublication.configurationChanged) {
        pluginPublication.rollback();
        pluginPublication = undefined;
        snapshot.pluginReconfigurations.clear();
      } else {
        pluginSchemaIdentity = pluginPublication.schemaContract().identity;
        pluginPublication.stage();
      }

      if (pluginPublication && !pluginPublication.documentChange.empty) {
        if (
          areEditorSchemaIdentitiesEqual(
            pluginPublication.schemas.before.getIdentity(),
            pluginPublication.schemas.after.getIdentity()
          )
        ) {
          applyEditorUpdateTags(snapshot.tags, ['history-skip']);
          if (options.author === undefined) {
            snapshot.author = undefined;
          }
        }
        withPluginPublicationRollback(pluginPublication, () => {
          pluginPublication?.commit();
          rebindTransactionBuilderToCurrentSchema(editor, snapshot);
        });
        applyTransactionSpecDocumentChangeStep(
          editor,
          snapshot.builder.apply(pluginPublication.documentChange, {
            origin: 'migration',
          }),
          { notifyTransactionListeners: false }
        );
        finalizeWithoutOrphanedRoots(editor);
      }

      reconcileStagedSharedFields(editor, snapshot, {
        applyStep: applyTransactionSpecDocumentChangeStep,
        notifyTransactionListeners: false,
      });
      pluginPublication?.validateDocument(getEditorDocumentValue(editor));
    }
    if (snapshot) {
      enforceAndVerifyBeforeCommit(
        editor,
        store,
        snapshot,
        draftContext,
        options.ignoreGuardRefusals === true
      );
    }
  } catch (error) {
    transactionFailed = true;
    pluginPublication?.rollback();
    pluginPublication = undefined;
    transactionError = { value: error };
  } finally {
    endEditorTransactionDraftGuards(editor);
  }

  decrementEditorTransactionDepth(editor);
  if (getEditorTransactionDepth(editor) === 0) {
    store.draft.activeLensDraft = undefined;
  }
  try {
    if (draftContext) {
      const snapshot = requireCommittedTransactionSnapshot(
        draftContext.snapshot
      );

      if (transactionFailed) {
        clearStagedAnchorHistory(editor);
        rollbackRuntimeIndexes(snapshot);
        disposeTransactionSpecContext(editor, draftContext);
      } else {
        const admitted = snapshot.admissionRepair
          ? Object.freeze({
              base: getDefined(snapshot.admissionBase),
              repair: snapshot.admissionRepair,
            })
          : null;
        reconcileSpeculativeCaret(editor, snapshot, draftContext, false);

        const changed =
          draftContext.changed && hasTransactionNetChanges(editor, snapshot);

        if (!changed) {
          clearStagedAnchorHistory(editor);
          pluginPublication?.rollback();
          rollbackRuntimeIndexes(snapshot);
          const survivingDraftAnchors = disposeTransactionSpecContext(
            editor,
            draftContext,
            { takeDraftAnchors: !options.speculative }
          );
          if (survivingDraftAnchors) {
            promoteDraftAnchorScope(
              editor,
              survivingDraftAnchors,
              getEditorDocumentValue(editor)
            );
          }
          publishTypedMarks(editor, draftContext);
          if (
            !options.speculative &&
            store.dryRunDepth === 0 &&
            store.speculativeRuntime &&
            snapshot.stagedSpeculativeActions &&
            snapshot.stagedSpeculativeActions.length > 0
          ) {
            withoutUpdateTagContext(editor, () => {
              store.speculativeRuntime?.onUnchanged(snapshot);
            });
          }
          let noCommitAdmissionError: Readonly<{ value: unknown }> | null =
            null;

          if (options.onAdmission) {
            try {
              withoutUpdateTagContext(editor, () =>
                options.onAdmission?.(admitted)
              );
            } catch (error) {
              noCommitAdmissionError = { value: error };
            }
          }
          // An update whose only change is a placement still commits it, so a
          // spec built before it goes stale.
          if (
            draftContext.caret.generation !==
            getCommittedCarets(editor).generation
          ) {
            commitCarets(editor, draftContext.caret);
            store.mutationVersion = draftContext.mutationVersion;
          }
          if (snapshot.afterCommitHandlers.length > 0) {
            const runNoCommitEnded = () => {
              withoutUpdateTagContext(editor, () => {
                runEndedHandlers(editor, snapshot.afterCommitHandlers);
              });
            };

            if (
              store.commits.drainingObservers ||
              store.commits.publishingCommits > 0
            ) {
              enqueueReadyCommitObserver(store, runNoCommitEnded);
            } else if (noCommitAdmissionError) {
              try {
                runNoCommitEnded();
              } catch (error) {
                reportAfterCommitError(editor, error);
              }
            } else {
              runNoCommitEnded();
            }
          }
          if (noCommitAdmissionError) {
            throw noCommitAdmissionError.value;
          }
        } else {
          let prepared;
          let anchorPublication:
            | ReturnType<typeof prepareAnchorPublication>
            | undefined;
          store.draft.preparingCommit = true;
          incrementEditorTransactionDepth(editor, depth);
          try {
            const draftValue = snapshot.builder.value as EditorDocumentValue;
            const builderChange = snapshot.builder.change;
            const draftRoots =
              isStructurallyImmutable(snapshot.roots) &&
              snapshot.reason !== 'replace' &&
              snapshot.deletedRoots.size === 0 &&
              snapshot.rootIndexes.size === 0 &&
              builderChange.createRoots.size === 0 &&
              builderChange.deleteRoots.size === 0 &&
              getInternalDocumentChangeEntries(builderChange).next().done ===
                true &&
              (lazyRootOf(draftValue, 'children') ?? draftValue.children) ===
                rootSourceOf(snapshot.roots, MAIN_ROOT_KEY)
                ? snapshot.roots
                : rootsOfValue(draftValue);
            const beforeValue = Object.freeze(
              getChangeValue(snapshot.roots, snapshot.records)
            ) as EditorDocumentValue;
            const afterValue = Object.freeze(
              getChangeValue(draftRoots, getValueRecords(draftValue))
            ) as EditorDocumentValue;
            const canonicalChanges = snapshot.activeChange.change;
            const completedTextDeletion =
              canonicalChanges === snapshot.builder.change
                ? snapshot.builder.completedTextDeletion()
                : null;
            if (
              snapshot.groupingIntent?.kind === 'recorded-delete' &&
              (canonicalChanges !== snapshot.builder.change ||
                snapshot.builder.draftSteps.some(
                  (step, index) => index > 0 && step.origin !== 'canonical'
                ))
            ) {
              snapshot.groupingIntent = undefined;
            }
            const canonicalIndexes =
              snapshot.builder.indexedAfter(canonicalChanges);

            const { beforeSnapshot, mainRootChanged } =
              resolveCommitMainContext(editor, snapshot, canonicalChanges);
            const afterSnapshot = mainRootChanged
              ? getCurrentRootSnapshot(
                  editor,
                  MAIN_ROOT_KEY,
                  beforeSnapshot,
                  snapshot.rootIndexes.get(MAIN_ROOT_KEY),
                  snapshot.previousVersion + 1
                )
              : getSelectionOnlySnapshot(
                  editor,
                  beforeSnapshot,
                  snapshot.previousVersion + 1
                );

            if (snapshot.splitRightBiasAt) {
              withDocumentChangeSplitRightBiasAt(
                canonicalChanges,
                snapshot.splitRightBiasAt
              );
            }
            const change = createEditorCommit(
              {
                ...buildCommonCommitFields(
                  editor,
                  snapshot,
                  draftContext,
                  beforeSnapshot,
                  afterSnapshot,
                  beforeValue,
                  afterValue,
                  canonicalChanges
                ),
                admission: admitted,
                completedTextDeletion,
                configurationChanged: Boolean(
                  pluginPublication?.configurationChanged
                ),
                groupingIntent: snapshot.groupingIntent ?? null,
                schemas: pluginPublication?.schemas ?? {
                  after: getCompiledEditorSchema(editor),
                  before: getCompiledEditorSchema(editor),
                },
                settlement: snapshot.settlement,
                split: committedSettlementSplit(editor, snapshot, afterValue),
              },
              {
                previousVersion: snapshot.previousVersion,
                startedAt: transactionStartedAt,
                version: snapshot.previousVersion + 1,
              }
            );

            recordCommitCarets(
              change,
              draftContext.baseCaret,
              draftContext.caret
            );
            if (snapshot.slotForks.length > 0) {
              recordCommitSlotForks(change, {
                caretPresentation:
                  draftContext.baseCaret.owner?.presentation ?? null,
                forks: snapshot.slotForks,
              });
            }
            const commitInterest = store.txInterestMask;
            let branchSchemaChanged = false;
            let publications: ReadonlyArray<() => void> = EMPTY_COMMIT_LIST;

            if (
              (commitInterest & SLOW_TX_MASK) !== 0 ||
              pluginPublication ||
              snapshot.scopedAnchors.size > 0
            ) {
              if (
                pluginPublication ||
                (commitInterest & TX_INTEREST.ANCHORS) !== 0 ||
                snapshot.scopedAnchors.size > 0
              ) {
                anchorPublication = prepareAnchorPublication(
                  editor,
                  change,
                  () => {
                    beginAnchorTransaction(editor);
                    if (!canonicalChanges.empty) {
                      notifyAnchorChanges(
                        editor,
                        canonicalChanges,
                        canonicalIndexes,
                        {
                          commit: change,
                          replace: snapshot.reason === 'replace',
                        }
                      );
                    }
                    commitAnchorTransaction(editor, undefined, change);
                  }
                );
              }
              if (
                pluginPublication ||
                (commitInterest &
                  (TX_INTEREST.PRESERVE_REMOTE |
                    TX_INTEREST.ADMISSION_CHECKS |
                    TX_INTEREST.GUARDS)) !==
                  0
              ) {
                const admissionChecks = store.admissionChecks
                  ? [...store.admissionChecks]
                  : EMPTY_COMMIT_LIST;
                const transactionGuards = store.guards
                  ? [...store.guards]
                  : EMPTY_COMMIT_LIST;
                const schemaIdentity =
                  pluginSchemaIdentity ?? getEditorSchema(editor).identity();

                branchSchemaChanged =
                  Boolean(pluginPublication) &&
                  !jsonEqual(
                    getEditorSchema(editor).identity(),
                    schemaIdentity
                  );
                const runGuards = () => {
                  if (
                    pluginPublication ||
                    (commitInterest & TX_INTEREST.PRESERVE_REMOTE) !== 0
                  ) {
                    runCommitPreserveRemoteGuard(
                      editor,
                      pluginPublication?.schemas.after ??
                        getCompiledEditorSchema(editor),
                      snapshot,
                      beforeValue,
                      afterValue,
                      canonicalChanges
                    );
                  }

                  return admissionChecks.length > 0 ||
                    transactionGuards.length > 0
                    ? runEditorCommitChecks(
                        admissionChecks,
                        transactionGuards,
                        {
                          after: afterValue,
                          before: beforeValue,
                          change: canonicalChanges,
                          commit: change,
                          effects: snapshot.effects,
                          replace: snapshot.reason === 'replace',
                          schema: schemaIdentity,
                        },
                        options.ignoreGuardRefusals === true
                      )
                    : EMPTY_COMMIT_LIST;
                };

                publications = pluginPublication
                  ? pluginPublication.withCandidateRegistry(runGuards)
                  : runGuards();
              }
            }
            if (pluginPublication) {
              withPluginPublicationRollback(pluginPublication, () =>
                pluginPublication?.commit()
              );
              anchorPublication?.initialize(
                afterValue,
                pluginPublication.beforePublish
              );
            }
            prepared = {
              draftRoots,
              beforeValue,
              afterValue,
              branchSchemaChanged,
              canonicalChanges,
              canonicalIndexes,
              beforeSnapshot,
              afterSnapshot,
              change,
              publications,
            };
          } catch (error) {
            transactionFailed = true;
            anchorPublication?.rollback();
            store.draft.preparingCommit = false;
            clearStagedAnchorHistory(editor);
            decrementEditorTransactionDepth(editor);
            pluginPublication?.rollback();
            pluginPublication = undefined;
            rollbackRuntimeIndexes(snapshot);
            disposeTransactionSpecContext(editor, draftContext);
            throw error;
          }
          store.draft.preparingCommit = false;
          decrementEditorTransactionDepth(editor);
          const {
            draftRoots,
            beforeValue,
            afterValue,
            afterSnapshot,
            branchSchemaChanged,
            canonicalChanges,
            canonicalIndexes,
            change,
            publications,
          } = prepared;
          const survivingDraftAnchors = disposeTransactionSpecContext(
            editor,
            draftContext,
            { takeDraftAnchors: true }
          );
          if (survivingDraftAnchors) {
            anchorPublication?.adoptDraft(
              survivingDraftAnchors,
              afterValue,
              canonicalIndexes
            );
          }

          const { owner } = store;
          let anchorsPublished = false;
          const postInterest = store.txInterestMask;
          try {
            if (pluginPublication) {
              withPluginPublicationRollback(pluginPublication, () =>
                publishTransactionDraft(editor, draftContext, draftRoots)
              );
            } else {
              publishTransactionDraft(editor, draftContext, draftRoots);
            }
            if (draftContext.specKeyOverlay) {
              promoteSpecNodeKeyOverlay(
                store.owner,
                draftContext.specKeyOverlay
              );
            }
            setVersion(editor, snapshot.previousVersion + 1);
            if ((store.lastCommit?.version ?? -1) < change.version) {
              store.lastCommit = change;
            }
            if (!change.changes.empty) {
              store.editedVersion = snapshot.previousVersion + 1;
            }

            setCachedSnapshot(editor, afterSnapshot, MAIN_ROOT_KEY);
            if (
              snapshot.baseSnapshots.size > 1 ||
              snapshot.rootIndexes.size > 1 ||
              (snapshot.rootIndexes.size === 1 &&
                !snapshot.rootIndexes.has(MAIN_ROOT_KEY))
            ) {
              const retainedRoots = new Set([
                ...visitRootNames(snapshot.baseSnapshots),
                ...visitRootNames(snapshot.rootIndexes),
              ]);

              for (const root of retainedRoots) {
                if (
                  root === MAIN_ROOT_KEY ||
                  !Object.hasOwn(draftRoots, root)
                ) {
                  continue;
                }
                const previousRootSnapshot = snapshot.baseSnapshots.get(root);
                const rootSnapshot = getCurrentRootSnapshot(
                  editor,
                  root,
                  previousRootSnapshot,
                  snapshot.rootIndexes.get(root) ?? previousRootSnapshot?.index
                );

                setCachedSnapshot(editor, rootSnapshot, root);
              }
            }
            const committedMain =
              lazyRootOf(afterSnapshot, 'children') ?? afterSnapshot.children;

            store.roots = withRoot(
              getEditorDocumentRoots(editor),
              MAIN_ROOT_KEY,
              committedMain
            );
            if (getCurrentChildrenRoot(editor) === MAIN_ROOT_KEY) {
              store.children = committedMain;
            }

            const committedRoots = getEditorDocumentRoots(editor);

            committed = change;
            registerDocumentValueRoots(afterValue, committedRoots);
            COMMIT_DOCUMENT_VALUE_SOURCES.set(change, {
              editor,
              fields: new Map(getStateFieldIdentityMap(editor)),
              meta: getDocumentState(editor),
              records: getEditorDocumentRecords(editor),
              roots: committedRoots,
            });

            advanceStoredRootDirectory(
              owner,
              () =>
                rootsThatCanMoveHolders(
                  canonicalChanges,
                  snapshot.reason === 'replace',
                  afterValue,
                  beforeValue.roots
                ),
              {
                change: snapshot.builder.change,
                directory: snapshot.rootDirectory,
              }
            );
            if (anchorPublication) {
              anchorPublication.publish();
              anchorsPublished = true;
            } else {
              clearStagedAnchorHistory(editor);
            }
            if ((postInterest & TX_INTEREST.BRANCHES) !== 0) {
              recordBranchParentCommit(
                store,
                change,
                () => getEditorDocumentValue(editor),
                snapshot.reason === 'replace' &&
                  snapshot.annotations.get(branchInternalSync.key)?.value !==
                    true,
                branchSchemaChanged
              );
            }
          } catch (error) {
            if (!anchorsPublished) anchorPublication?.rollback();
            throw error;
          }
          store.commits.deferredDrains += 1;
          deferredDrainEntered = true;
          const observerSlot = reserveCommitObserver(store, change.version);
          const commitRegistry = getPluginRegistry(owner);
          const publishError: { current: Readonly<{ value: unknown }> | null } =
            { current: null };
          const recordPublishError = (error: unknown) => {
            if (!publishError.current) {
              publishError.current = { value: error };
            } else {
              reportAfterCommitError(editor, error);
            }
          };
          const syncError: { current: Readonly<{ value: unknown }> | null } = {
            current: null,
          };
          const recordSynchronousStep = (step: () => void) =>
            runCapturedAfterCommitStep(editor, syncError, step);
          try {
            let authoredNotified = false;

            if ((postInterest & SLOW_TX_MASK) !== 0) {
              if (
                !pluginPublication &&
                (postInterest & TX_INTEREST.AUTHORED) !== 0
              ) {
                authoredNotified = true;
                recordSynchronousStep(() =>
                  notifyAuthoredCommit(owner, change)
                );
              }
              let flushSpeculativeCommitNotifications: (() => void) | undefined;
              if (
                (postInterest & TX_INTEREST.SPECULATIVE) !== 0 &&
                store.speculativeRuntime
              ) {
                recordSynchronousStep(() => {
                  flushSpeculativeCommitNotifications =
                    store.speculativeRuntime?.onCommit(
                      change,
                      snapshot,
                      beforeValue,
                      afterValue
                    );
                });
              }
              if (
                (postInterest & TX_INTEREST.INDEX_RUNTIME) !== 0 &&
                store.indexRuntime
              ) {
                recordSynchronousStep(() =>
                  store.indexRuntime?.onCommit(change)
                );
              }
              if (flushSpeculativeCommitNotifications) {
                recordSynchronousStep(flushSpeculativeCommitNotifications);
              }
            }

            if (options.onAdmission || publications.length > 0) {
              store.commits.publishingCommits += 1;
              try {
                let publishFailed = false;

                if (options.onAdmission) {
                  try {
                    withoutUpdateTagContext(editor, () =>
                      options.onAdmission?.(admitted)
                    );
                  } catch (error) {
                    publishFailed = true;
                    recordPublishError(error);
                  }
                }

                for (const publishPrepared of publications) {
                  if (
                    publishFailed &&
                    store.editedVersion > snapshot.previousVersion + 1
                  ) {
                    break;
                  }
                  try {
                    withoutUpdateTagContext(editor, publishPrepared);
                  } catch (error) {
                    publishFailed = true;
                    recordPublishError(error);
                  }
                }
              } finally {
                store.commits.publishingCommits -= 1;
              }
            }
            if (pluginPublication) {
              const pub = pluginPublication;
              const finishPlugin = () => {
                pub.finalize();
                seedUniqueMaps(editor);
                pub.handUninstalls([
                  ...snapshot.pluginReconfigurations.values(),
                ]);
              };

              if (publishError.current) {
                try {
                  finishPlugin();
                } catch (error) {
                  reportAfterCommitError(editor, error);
                }
              } else {
                finishPlugin();
              }
            }
            if (lawCheckEnabled()) {
              const roots = getEditorDocumentRoots(owner);
              const named: Array<readonly [string, ChildrenSource]> = [];

              for (const root of Object.keys(roots)) {
                assertBuiltUniqueMaps(owner, root, rootSourceOf(roots, root));
                if (root !== MAIN_ROOT_KEY) {
                  named.push([root, rootSourceOf(roots, root)]);
                }
              }
              assertRootDirectory(owner, named, store.rootDirectory);
            }

            if (
              !authoredNotified &&
              (store.txInterestMask & TX_INTEREST.AUTHORED) !== 0
            ) {
              recordSynchronousStep(() => notifyAuthoredCommit(owner, change));
            }
            const registered = snapshot.afterCommitHandlers;
            let afterCommitHandlers: readonly MaterializedAfterCommitHandler[] =
              EMPTY_COMMIT_LIST;

            if (registered.length > 0) {
              recordSynchronousStep(() => {
                afterCommitHandlers = materializeAfterCommitHandlers(
                  editor,
                  change,
                  registered
                );
              });
            }

            const commitNotificationError = syncError.current;
            const failedPublish = publishError.current !== null;

            observerSlot.run = () => {
              const notificationError: {
                current: Readonly<{ value: unknown }> | null;
              } = { current: commitNotificationError };
              const runPostCommitStep = (step: () => void) =>
                runCapturedAfterCommitStep(editor, notificationError, step);

              if (failedPublish) {
                store.commits.drainingFailedPublish += 1;
              }
              try {
                if (registered.length > 0) {
                  runPostCommitStep(() =>
                    runEndedHandlers(editor, registered, 'before')
                  );
                }
                if (anchorPublication) {
                  runPostCommitStep(() => anchorPublication.notify());
                }
                if (
                  commitRegistry.nodeChangeListeners.size > 0 ||
                  commitRegistry.textChangeListeners.size > 0 ||
                  hasPluginChangeListeners(editor)
                ) {
                  runPostCommitStep(() =>
                    notifyEditorChangeListeners(
                      editor,
                      change,
                      beforeValue,
                      afterValue,
                      commitRegistry
                    )
                  );
                }
                if (anchorPublication) {
                  runPostCommitStep(() => anchorPublication.freezeAnchors());
                }
                runPostCommitStep(() =>
                  isCoreProfilingActive()
                    ? profileCoreDuration('notify-listeners', () =>
                        notifyListeners(editor, change, commitRegistry)
                      )
                    : notifyListeners(editor, change, commitRegistry)
                );
                if (afterCommitHandlers.length > 0 || registered.length > 0) {
                  runPostCommitStep(() => {
                    runAfterCommitHandlers(afterCommitHandlers);
                    runEndedHandlers(editor, registered, 'after');
                  });
                }
                if (store.commits.postCommitNotificationQueue.length > 0) {
                  runPostCommitStep(() =>
                    flushPostCommitNotificationQueue(editor)
                  );
                }
                if (pluginPublication) {
                  runPostCommitStep(() => pluginPublication?.afterPublish());
                }
              } finally {
                if (failedPublish) store.commits.drainingFailedPublish -= 1;
              }
              if (notificationError.current) {
                throw notificationError.current.value;
              }
            };
            observerSlot.ready = true;
          } finally {
            if (!observerSlot.ready) {
              observerSlot.cancelled = true;
              drainCommitObserversSafely(owner, editor);
            }
          }
          if (publishError.current) {
            drainCommitObserversSafely(owner, editor);
            throw publishError.current.value;
          }
          drainCommitObservers(owner);
        }
      }
    }
  } catch (error) {
    transactionError = { value: error };
  }
  if (options.speculative) options.speculative.committed = committed !== null;
  if (options.outcome) options.outcome.committed = committed !== null;
  if (deferredDrainEntered) {
    store.commits.deferredDrains -= 1;
  }
  let drainError: Readonly<{ value: unknown }> | null = null;

  if (options.speculative && committed === null) {
    if (store.commits.afterOpenDrafts === draftsBefore) {
      store.commits.afterOpenDrafts.splice(draftCountBefore);
    } else {
      store.commits.afterOpenDrafts = [];
    }
  } else {
    try {
      drainAfterOpenDrafts(editor);
    } catch (error) {
      drainError = { value: error };
    }
  }

  if (transactionError) {
    if (
      committed === null &&
      transactionError.value instanceof EditorRefusalError
    ) {
      const { refusal } = transactionError.value;

      if (options.speculative) {
        options.speculative.refusal = refusal;
      } else if (options.outcome) {
        options.outcome.refused = true;
        options.outcome.refusal = refusal;
      } else if (
        transactionError.value instanceof EditorRecordConstraintError
      ) {
        options.onRefusal?.(refusal);
        publishEditorRefusalOnce(editor, transactionError.value);
        if (drainError) throw drainError.value;
        throw transactionError.value;
      } else {
        options.onRefusal?.(refusal);
        publishEditorRefusalOnce(editor, transactionError.value);
      }
      if (drainError) throw drainError.value;

      return undefined;
    }
    if (drainError) {
      reportAfterCommitError(editor, drainError.value);
    }

    throw transactionError.value;
  }
  if (drainError) throw drainError.value;

  return answer;
};
