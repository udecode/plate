import {
  DocumentChange,
  type Editor,
  type EditorCanTransaction,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorEffect,
  type EditorEffectHistoryReplayResult,
  type EditorEffectType,
  type EditorUpdateTransaction,
  type HistoryOutcome,
  type HistoryRecordOptions,
  type HistoryRecordResult,
  type HistoryReplayOptions,
  type HistoryResult,
  type HistorySettlement,
  type Value,
} from '..';
import { getInternalDocumentChangeRecords } from '../core/change/document-change';
import { historyReplayClaim } from '../core/commit';
import { getEditorDocumentValue } from '../core/document-revisions';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { recordEditorHistoryReplayReceipt } from '../core/history-bridge';
import { reportEditorLifecycleError } from '../core/lifecycle-error';
import {
  documentReplacement,
  getEditorUpdateRoot,
  isInTransaction,
  isBuildingTransactionSpec,
} from '../core/owner-store';
import { emitAnyEditorEffect } from '../core/state-field-runtime';
import { getEffectTypeRuntime } from '../core/state-handles';
import { applyDocumentChange } from '../core/transaction-step';
import { createEditorEffect } from '../core/transaction-values';
import { isProposeOnlyView } from '../core/view-scope';
import { getKernelLensSession } from '../kernel/editor-kernel';
import type { Batch } from './history';
import {
  hasDroppedImmutableRecord,
  runHistoricUpdate,
} from './history-batch-prep';
import {
  isHistoryChangeConfinedToLens,
  isHistoryEffectsConfinedToLens,
} from './history-confinement';
import {
  dropFrozenRedos,
  endFirstWrite,
  type FirstWrite,
  type FirstWriteOutcome,
  firstWriteChanges,
  firstWriteOf,
  observeFirstWrite,
  parseSessionReplayResult,
} from './history-first-write';
import {
  resolveHistorySessionRecordScope,
  resolveHistorySessionReplay,
  retainAdmittedSessionEffect,
} from './history-owners';
import { historyReplaySchemaOf } from './history-replay';
import {
  rebaseSelectiveEntryToHead,
  type SelectiveForwardStep,
  stepsOfChange,
} from './history-selective';
import { resolveHistoryStackEntries } from './history-selective-state';
import {
  listPendingReplayChanges,
  mapEffectsOverChanges,
} from './history-session-replay';
import {
  captureHistoryState,
  type peekHistoryEntry,
  type ResolvedHistoryEntry,
} from './history-state';
import { historyRefusalOf } from './history-step-id';
import type { HistoryRuntime } from './history-store';
import {
  allocateHistoryReplayRequest,
  blockedOf,
  EMPTY_HISTORY_RESULT,
  FAILED_HISTORY_RESULT,
  type FirstWriteSettlement,
  type HistoryAction,
  type HistoryRecordToken,
  historyFirstWrite,
  historyRecord,
  historyReplaySettlement,
  historyRestore,
  isThenable,
  keptHistoryChange,
  RECORDED_HISTORY_RESULT,
  refusalReason,
  reportFailedHistoryReplay,
  reportFirstWrite,
  resolveUndoHead,
  SKIPPED_HISTORY_RESULT,
  SKIPPED_NO_CASCADE_HISTORY_RESULT,
  usesSelectiveReplay,
} from './history-tokens';

/**
 * Settle a recorded step by its first write's answer: `blocked` withdraws the
 * step, anything else confirms it, and a rejection or a malformed answer also
 * reports once. A settlement whose commit cannot publish falls back to the
 * base outcome, the step kept and a redo it froze dropped. The settlement runs
 * on the owner, so a view that turns read-only meanwhile does not stop it.
 */
const answerFirstWrite = (
  editor: Editor,
  write: FirstWrite,
  outcome: FirstWriteOutcome
) => {
  if (write.state === 'running' && write.identity) {
    const end =
      outcome.kind === 'blocked' || outcome.kind === 'skipped'
        ? 'withdrawn'
        : 'confirmed';

    if (firstWriteChanges(editor, write.identity, end)) {
      const settlement: FirstWriteSettlement = {
        end,
        published: false,
        undo:
          outcome.kind === 'blocked'
            ? Object.freeze({ reason: outcome.reason, status: 'blocked' })
            : outcome.kind === 'skipped'
              ? Object.freeze({
                  cascade: outcome.cascade,
                  reason: outcome.reason,
                  status: 'skipped',
                })
              : null,
        write,
      };

      try {
        historyFirstWrite.with(settlement, (id) =>
          getEditorRuntime(getEditorRuntimeOwner(editor)).update(
            (tx) => {
              tx.annotations.set(historyFirstWrite.annotation, id);
            },
            { ignoreGuardRefusals: true }
          )
        );
      } catch (error) {
        reportFirstWrite(editor, error);
      }
      if (!settlement.published) {
        dropFrozenRedos(editor, write.identity);
        endFirstWrite(write, 'confirmed');
      }
    } else {
      endFirstWrite(write, end);
    }
  }
  if (outcome.kind === 'failed') reportFirstWrite(editor, outcome.cause);
};

export const assertNotHistoryRecord = (commit: EditorCommit) => {
  if (historyRecord.of(commit)) {
    throw new Error('History did not record the session step.');
  }
};

/**
 * Record one session step in its own update. A first write is observed before
 * anything can throw, and the step counts as recorded once History publishes
 * it, whatever faults after.
 */
export const recordHistoryStep = (
  editor: Editor,
  effect: EditorEffectType,
  value: unknown,
  options: HistoryRecordOptions | undefined
): HistoryRecordResult => {
  const owner = getEditorRuntimeOwner(editor);

  if (editor !== owner && editor.read.view.isReadOnly()) {
    return Object.freeze({ reason: 'read-only', status: 'blocked' });
  }
  if (isProposeOnlyView(editor)) {
    return Object.freeze({ reason: 'propose-only', status: 'blocked' });
  }

  const update = options?.update;

  if (update !== undefined && typeof update !== 'function') {
    throw new Error('History record takes an update callback as a function.');
  }

  const firstWrite = options?.firstWrite;

  if (firstWrite !== undefined && !isThenable(firstWrite)) {
    throw new Error('History record takes a first write as a promise.');
  }
  if (firstWrite !== undefined && update !== undefined) {
    void Promise.resolve(firstWrite).catch(() => {});
    throw new Error(
      'History record cannot combine firstWrite with a companion update.'
    );
  }
  const write = firstWrite
    ? observeFirstWrite(firstWrite, (observed, outcome) =>
        answerFirstWrite(editor, observed, outcome)
      )
    : null;

  if (isInTransaction(owner) || isBuildingTransactionSpec(owner)) {
    throw new Error(
      'History record cannot run inside editor.update or a transaction spec.'
    );
  }
  if (getEffectTypeRuntime(effect).history !== 'session') {
    throw new Error(
      `History records only session effects; "${effect.key}" is not a session effect.`
    );
  }
  const recordScope = resolveHistorySessionRecordScope(editor, effect);

  if (!recordScope) {
    throw new Error(
      `History records only registered session effects; "${effect.key}" has no active replay owner.`
    );
  }

  const lensSession = getKernelLensSession(editor);

  if (lensSession && lensSession.getStateFieldsPolicy() !== 'passthrough') {
    return Object.freeze({ reason: 'read-only', status: 'blocked' });
  }

  const token: HistoryRecordToken = {
    fallbackToRoot: recordScope.fallbackToRoot,
    published: false,
    scope: recordScope.scope,
    write,
  };
  let blocked: HistoryOutcome | null;

  try {
    blocked = historyRecord.with(token, (id) =>
      blockedOf(editor, (tx) => {
        if (isThenable(update?.(tx))) {
          throw new Error(
            'History record update callbacks must be synchronous.'
          );
        }
        const invalidUpdate =
          tx.annotations.get(historyRestore) !== undefined
            ? 'restore history'
            : tx.annotations.get(documentReplacement) === true
              ? 'replace the document'
              : tx.tags.has('history-skip')
                ? 'skip history'
                : null;
        if (invalidUpdate) {
          throw new Error(
            `History record update callbacks cannot ${invalidUpdate}.`
          );
        }
        emitAnyEditorEffect(owner, effect, value);
        tx.annotations.set(historyRecord.annotation, id);
      })
    );
  } catch (error) {
    if (!token.published) throw error;
    reportFirstWrite(editor, error);
    return RECORDED_HISTORY_RESULT;
  }
  if (token.published) return RECORDED_HISTORY_RESULT;
  if (blocked && 'reason' in blocked) return blocked;
  throw new Error('History did not record the session step.');
};

export const runSessionHistoryReplay = ({
  direction,
  editor,
  entry,
  replayHead,
  replaySelective,
  runtime,
  scopedReplayOptions,
  sessionEffect,
  singleStep = false,
}: Readonly<{
  direction: HistoryAction;
  editor: Editor;
  entry: NonNullable<ReturnType<typeof peekHistoryEntry>>;
  replayHead: (
    direction: HistoryAction,
    shouldFlush?: boolean,
    replayOptions?: HistoryReplayOptions
  ) => HistoryResult;
  replaySelective: (
    direction: HistoryAction,
    options: HistoryReplayOptions,
    shouldFlush?: boolean
  ) => HistoryResult;
  runtime: HistoryRuntime;
  scopedReplayOptions?: HistoryReplayOptions;
  sessionEffect: EditorEffect;
  singleStep?: boolean;
}>): HistoryResult => {
  if (getEffectTypeRuntime(sessionEffect.type).history !== 'session') {
    throw new Error(
      `Session history effect "${sessionEffect.type.key}" is not a session effect.`
    );
  }

  const replayOwner = resolveHistorySessionReplay(
    editor,
    sessionEffect.type,
    entry.identity
  );

  const owner = getEditorRuntimeOwner(editor);
  const { activation } = runtime;
  if (!activation) return EMPTY_HISTORY_RESULT;

  const request = allocateHistoryReplayRequest();
  const root = getEditorUpdateRoot(editor);
  const releaseAdmitted = replayOwner
    ? retainAdmittedSessionEffect(editor, sessionEffect.type)
    : () => {};
  // The store's claim says whether this replay still settles, so a
  // configure that keeps the store keeps it settleable, and the check
  // creates no store after deactivation.
  const holdsClaim = () =>
    captureHistoryState(editor)?.pendingReplay?.request === request;
  const report = (cause: unknown) =>
    reportEditorLifecycleError({
      cause,
      direction,
      editor,
      phase: 'replay',
      source: 'history',
    });
  const settleStatus = (status: 'blocked' | 'skipped') => {
    getEditorRuntime(owner).update(
      (tx) => {
        tx.annotations.set(historyReplaySettlement, {
          request,
          status,
        });
      },
      { ignoreGuardRefusals: true }
    );
  };
  const fail = (cause: unknown): HistorySettlement => {
    releaseAdmitted();
    if (holdsClaim()) {
      try {
        settleStatus('blocked');
      } catch (clearError) {
        if (clearError !== cause) report(clearError);
      }
    }
    report(cause);
    return FAILED_HISTORY_RESULT;
  };

  const nonSessionEffects = (effects: readonly EditorEffect[]) =>
    effects.filter(
      (effect) => getEffectTypeRuntime(effect.type).history !== 'session'
    );
  const mapNonSessionEffects = (
    effects: readonly EditorEffect[],
    changes: readonly DocumentChange[]
  ) =>
    effects.length > 0 && changes.length > 0
      ? mapEffectsOverChanges(effects, changes)
      : effects;
  const readOnlyBlocked = Object.freeze({
    reason: 'read-only',
    status: 'blocked',
  }) satisfies HistoryOutcome;
  const replayOrigin = direction === 'undo' ? 'history-undo' : 'history-redo';

  const rawCompanionChange = keptHistoryChange(editor, entry.batch.change);
  const rawCompanionEffects = nonSessionEffects(entry.batch.effects);

  const checkCompanionAccess = (
    companionChange: DocumentChange,
    companionEffects: readonly EditorEffect[],
    currentDoc: EditorDocumentValue
  ): HistoryOutcome | null => {
    if (companionChange.empty && companionEffects.length === 0) {
      return null;
    }
    if (editor !== owner && editor.read.view.isReadOnly()) {
      return readOnlyBlocked;
    }
    if (isProposeOnlyView(editor)) {
      return Object.freeze({ reason: 'propose-only', status: 'blocked' });
    }
    const lensSession = getKernelLensSession(editor);

    if (lensSession) {
      if (
        !isHistoryEffectsConfinedToLens(editor, lensSession, companionEffects)
      ) {
        return readOnlyBlocked;
      }
      if (!companionChange.empty) {
        let afterDoc: EditorDocumentValue;

        try {
          afterDoc = companionChange.apply(currentDoc);
        } catch {
          return readOnlyBlocked;
        }
        if (
          !isHistoryChangeConfinedToLens(
            owner,
            lensSession,
            currentDoc,
            afterDoc,
            companionChange
          )
        ) {
          return readOnlyBlocked;
        }
      }
    }

    return null;
  };

  const applyCompanion = (
    tx: EditorCanTransaction | EditorUpdateTransaction,
    change: DocumentChange,
    effects: readonly EditorEffect[],
    extraEffect?: EditorEffect
  ) => {
    runHistoricUpdate(editor, root, tx, entry.batch, () => {
      if (!change.empty) applyDocumentChange(owner, change);
      for (const companionEffect of effects) {
        emitAnyEditorEffect(owner, companionEffect.type, companionEffect.value);
      }
      if (extraEffect) {
        emitAnyEditorEffect(owner, extraEffect.type, extraEffect.value);
      }
    });
  };

  const preflightCompanion = (): HistoryOutcome | null => {
    if (rawCompanionChange.empty && rawCompanionEffects.length === 0) {
      return null;
    }
    const accessBlocked = checkCompanionAccess(
      rawCompanionChange,
      rawCompanionEffects,
      getEditorDocumentValue(owner)
    );

    if (accessBlocked) return accessBlocked;

    let refused: HistoryOutcome | null = null;
    const allowed = getEditorRuntime(editor).can(
      (tx) => {
        applyCompanion(tx, rawCompanionChange, rawCompanionEffects);
        return true;
      },
      {
        onRefusal: (refusal) => {
          refused = Object.freeze({
            reason: refusalReason(refusal),
            status: 'blocked',
          });
        },
        origin: replayOrigin,
        root,
      }
    );

    return refused ?? (allowed ? null : readOnlyBlocked);
  };

  if (replayOwner) {
    const preflightBlocked = preflightCompanion();

    if (preflightBlocked) {
      releaseAdmitted();
      return preflightBlocked;
    }
  }

  runtime.pendingReplayClaims.set(request, {
    activation,
    direction,
    entry: entry.resolved,
    identity: entry.identity,
    request,
    undosAtClaim: direction === 'redo' ? resolveUndoHead(editor) : null,
  });
  let claimBlocked;
  try {
    claimBlocked = blockedOf(editor, (tx) => {
      tx.annotations.set(historyReplayClaim, request);
    });
  } catch (error) {
    if (!holdsClaim()) {
      releaseAdmitted();
      throw error;
    }
    return fail(error);
  } finally {
    runtime.pendingReplayClaims.delete(request);
  }
  if (!holdsClaim()) {
    releaseAdmitted();
    return claimBlocked ?? FAILED_HISTORY_RESULT;
  }

  type CompanionResolution =
    | Readonly<{
        change: DocumentChange;
        effects: readonly EditorEffect[];
        ok: true;
      }>
    | Readonly<{
        missingParents?: readonly string[];
        ok: false;
        reason: string;
      }>;

  const resolveCompanionForApply = (
    currentDoc: EditorDocumentValue
  ): CompanionResolution => {
    const pending = captureHistoryState(editor)?.pendingReplay;
    const rebaseFailed: CompanionResolution = {
      ok: false,
      reason: 'rebase-failed',
    };

    if (pending?.phase === 'dropped') {
      return rawCompanionChange.empty && rawCompanionEffects.length === 0
        ? { change: DocumentChange.empty, effects: [], ok: true }
        : rebaseFailed;
    }

    const refusalOf = (batch: Batch): CompanionResolution | null => {
      const refusal = historyRefusalOf(batch);

      return refusal
        ? {
            missingParents: refusal.missingParents,
            ok: false,
            reason: refusal.reason,
          }
        : null;
    };

    const entryRefusal = refusalOf(entry.batch);

    if (entryRefusal) return entryRefusal;

    const claimChanges = listPendingReplayChanges(
      pending?.claimChanges ?? null
    );
    const interveningChanges = claimChanges.map((item) => item.change);

    if (rawCompanionChange.empty) {
      return {
        change: DocumentChange.empty,
        effects: mapNonSessionEffects(rawCompanionEffects, interveningChanges),
        ok: true,
      };
    }

    if (
      pending?.phase === 'attached' &&
      claimChanges.length === 0 &&
      !hasDroppedImmutableRecord(
        rawCompanionChange,
        entry.base,
        currentDoc,
        entry.origin?.outside ?? null
      )
    ) {
      return {
        change: rawCompanionChange,
        effects: rawCompanionEffects,
        ok: true,
      };
    }

    const schema = historyReplaySchemaOf(editor);
    const finishRebase = (
      rebased: ReturnType<typeof rebaseSelectiveEntryToHead>,
      effects: readonly EditorEffect[],
      changes: readonly DocumentChange[]
    ): CompanionResolution =>
      rebased.ok
        ? {
            change: keptHistoryChange(editor, rebased.change),
            effects: mapNonSessionEffects(effects, changes),
            ok: true,
          }
        : {
            missingParents: rebased.missingParents,
            ok: false,
            reason: rebased.reason,
          };
    const rebaseEntryOverJournal = (
      claimedEntry: ResolvedHistoryEntry<Value>
    ): CompanionResolution => {
      const existingRefusal = refusalOf(claimedEntry.batch);

      if (existingRefusal) return existingRefusal;
      const forwardSteps: SelectiveForwardStep[] = [];

      for (const item of claimChanges) {
        const steps = stepsOfChange(
          item.before,
          item.change,
          schema.isSetValued
        );

        if (steps === null) return rebaseFailed;
        forwardSteps.push({
          after: item.after,
          base: item.before,
          records: getInternalDocumentChangeRecords(item.change),
          steps,
        });
      }

      return finishRebase(
        rebaseSelectiveEntryToHead(
          [claimedEntry],
          0,
          currentDoc,
          schema.isSetValued,
          'block',
          { extraForwardChanges: forwardSteps, gridSpec: schema.gridSpec }
        ),
        nonSessionEffects(claimedEntry.batch.effects),
        interveningChanges
      );
    };

    if (direction === 'undo' || pending?.phase === 'attached') {
      const { entries } = resolveHistoryStackEntries(
        owner,
        direction === 'undo' ? 'undos' : 'redos'
      );
      const targetIndex = entries.findIndex(
        (candidate) => candidate.identity === entry.identity
      );

      if (targetIndex === -1) {
        return pending?.entry
          ? rebaseEntryOverJournal(pending.entry)
          : rebaseFailed;
      }

      const live = entries[targetIndex];
      const liveRefusal = refusalOf(live.batch);

      if (liveRefusal) return liveRefusal;

      if (
        targetIndex === 0 &&
        !hasDroppedImmutableRecord(
          keptHistoryChange(editor, live.batch.change),
          live.base,
          currentDoc,
          live.origin?.outside ?? null
        )
      ) {
        return {
          change: keptHistoryChange(editor, live.batch.change),
          effects: nonSessionEffects(live.batch.effects),
          ok: true,
        };
      }

      const followingChanges: DocumentChange[] = [];

      for (let j = targetIndex - 1; j >= 0; j -= 1) {
        try {
          followingChanges.push(
            entries[j].batch.change.invert(entries[j].base)
          );
        } catch {
          // Skip uninvertible intermediate entries when mapping companion effects.
        }
      }

      return finishRebase(
        rebaseSelectiveEntryToHead(
          entries,
          targetIndex,
          currentDoc,
          schema.isSetValued,
          'block',
          { gridSpec: schema.gridSpec }
        ),
        nonSessionEffects(live.batch.effects),
        followingChanges
      );
    }

    return pending?.phase === 'detached' && pending.entry
      ? rebaseEntryOverJournal(pending.entry)
      : rebaseFailed;
  };

  const finishApplied = (blocked: HistoryOutcome | null): HistoryResult => {
    const receipt = runtime.preparedReplays.get(request);
    runtime.preparedReplays.delete(request);
    if (holdsClaim()) {
      settleStatus('blocked');
      return blocked ?? FAILED_HISTORY_RESULT;
    }
    const result = Object.freeze({
      status: 'applied',
    }) satisfies HistorySettlement;

    if (receipt) recordEditorHistoryReplayReceipt(result, receipt);
    return result;
  };

  const settle = (
    rawOwnerResult: EditorEffectHistoryReplayResult
  ): HistoryResult => {
    try {
      const ownerResult = parseSessionReplayResult(rawOwnerResult);
      if (!holdsClaim()) {
        return ownerResult.status === 'applied'
          ? Object.freeze({ status: 'applied' })
          : ownerResult.status === 'skipped'
            ? EMPTY_HISTORY_RESULT
            : ownerResult;
      }
      if (ownerResult.status === 'blocked') {
        settleStatus('blocked');
        return ownerResult;
      }

      const currentDoc = getEditorDocumentValue(owner);

      if (ownerResult.status === 'skipped') {
        const editedDuringClaim =
          captureHistoryState(editor)?.pendingReplay?.edited === true;
        settleStatus('skipped');
        if (holdsClaim()) {
          settleStatus('blocked');
          return FAILED_HISTORY_RESULT;
        }
        if (singleStep) {
          return editedDuringClaim || ownerResult.cascade === false
            ? SKIPPED_NO_CASCADE_HISTORY_RESULT
            : SKIPPED_HISTORY_RESULT;
        }
        return editedDuringClaim || ownerResult.cascade === false
          ? EMPTY_HISTORY_RESULT
          : scopedReplayOptions && usesSelectiveReplay(scopedReplayOptions)
            ? replaySelective(direction, scopedReplayOptions, false)
            : replayHead(direction, false, scopedReplayOptions);
      }

      const companion = resolveCompanionForApply(currentDoc);

      if (!companion.ok) {
        settleStatus('blocked');
        return Object.freeze({
          ...(companion.missingParents?.length
            ? {
                missingParents: Object.freeze([...companion.missingParents]),
              }
            : {}),
          reason: companion.reason,
          status: 'blocked',
        });
      }

      const settlementAccessBlocked = checkCompanionAccess(
        companion.change,
        companion.effects,
        currentDoc
      );

      if (settlementAccessBlocked) {
        settleStatus('blocked');
        return settlementAccessBlocked;
      }

      const replayedEffect = createEditorEffect(
        sessionEffect.type,
        ownerResult.value
      );
      const hasCompanion =
        !companion.change.empty || companion.effects.length > 0;
      const applySettlement = (tx: EditorUpdateTransaction) => {
        applyCompanion(tx, companion.change, companion.effects, replayedEffect);
        tx.annotations.set(historyReplaySettlement, {
          request,
          status: 'applied',
        });
      };
      return finishApplied(
        hasCompanion
          ? blockedOf(editor, applySettlement, { origin: replayOrigin })
          : (getEditorRuntime(owner).update(applySettlement, {
              ignoreGuardRefusals: true,
            }),
            null)
      );
    } catch (error) {
      runtime.preparedReplays.delete(request);
      return fail(error);
    } finally {
      releaseAdmitted();
    }
  };

  if (!replayOwner) {
    return settle({
      reason: 'history-owner-unregistered',
      status: 'skipped',
    });
  }

  const write = direction === 'undo' ? firstWriteOf(entry.identity) : undefined;
  let ownerResult;
  try {
    ownerResult = replayOwner(
      sessionEffect.value,
      Object.freeze({
        editor,
        firstWrite: write?.parsed ?? null,
      })
    );
  } catch (error) {
    return fail(error);
  }
  if (!isThenable(ownerResult)) {
    return settle(ownerResult as EditorEffectHistoryReplayResult);
  }

  const finishAsyncCascade = (
    cascaded: HistoryResult
  ): HistorySettlement | Promise<HistorySettlement> => {
    if (cascaded.status === 'pending') return cascaded.settled;
    if (cascaded.status === 'busy') {
      reportFailedHistoryReplay(
        editor,
        direction,
        new Error('History replay became busy during skipped cascade.')
      );
      return FAILED_HISTORY_RESULT;
    }
    return cascaded;
  };

  // A first write that answers `blocked` or `skipped` first withdraws the
  // step and settles this undo; the owner's later answer is dropped.
  let withdrawn = false;
  const owned: Promise<HistorySettlement> = Promise.resolve(ownerResult).then(
    (result) => {
      if (withdrawn) {
        releaseAdmitted();
        return FAILED_HISTORY_RESULT;
      }
      if (write) write.settleUndo = null;
      return finishAsyncCascade(settle(result));
    },
    (error: unknown) => {
      if (withdrawn) {
        releaseAdmitted();
        return FAILED_HISTORY_RESULT;
      }
      if (write) write.settleUndo = null;
      return fail(error);
    }
  );

  return Object.freeze({
    settled:
      write?.state === 'running'
        ? Promise.race([
            new Promise<HistorySettlement>((resolve) => {
              write.settleUndo = (withdrawal) => {
                withdrawn = true;
                releaseAdmitted();
                if (withdrawal.status === 'skipped') {
                  if (singleStep) {
                    resolve(
                      withdrawal.cascade
                        ? SKIPPED_HISTORY_RESULT
                        : SKIPPED_NO_CASCADE_HISTORY_RESULT
                    );
                    return;
                  }
                  if (!withdrawal.cascade) {
                    resolve(EMPTY_HISTORY_RESULT);
                    return;
                  }
                  try {
                    const cascaded =
                      scopedReplayOptions &&
                      usesSelectiveReplay(scopedReplayOptions)
                        ? replaySelective(direction, scopedReplayOptions, false)
                        : replayHead(direction, false, scopedReplayOptions);
                    Promise.resolve(finishAsyncCascade(cascaded)).then(
                      resolve,
                      (error: unknown) => {
                        reportFailedHistoryReplay(editor, direction, error);
                        resolve(FAILED_HISTORY_RESULT);
                      }
                    );
                  } catch (error) {
                    reportFailedHistoryReplay(editor, direction, error);
                    resolve(FAILED_HISTORY_RESULT);
                  }
                  return;
                }
                resolve(withdrawal);
              };
            }),
            owned,
          ])
        : owned,
    status: 'pending',
  });
};
