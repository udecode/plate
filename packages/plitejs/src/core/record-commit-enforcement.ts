import type {
  AnyEditor as Editor,
  EditorUpdateTransaction,
} from '../interfaces/editor';
import { hydrateKernelIfRegistered } from '../kernel/editor-kernel';
import {
  createInternalDocumentChange,
  createRegisterDocumentChange,
} from './change/document-change';
import { cloneJson } from './change/json';
import { historyReplayClaim } from './commit';
import {
  getEditorRuntimeOwner,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import type { ActiveLensDraftScope } from './lens-runtime';
import {
  branchInternalSync,
  bumpMutationVersion,
  documentReplacement,
  type EditorAdmissionCheck,
  type EditorRecordCommitHook,
  type EditorTransactionGuard,
  getOwnerStore,
  markTransactionChanged,
  syncInternalConverge,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import {
  enforceRecordConstraintsAtCommit,
  isRecordConstraintReplayExemptScope,
} from './record-constraints';
import { applyRecordOps, getValueRecords, recordDrop } from './record-store';
import { applyRecordChange } from './transaction-step';

export type OwnerStore = ReturnType<typeof getOwnerStore>;

const registerOwnerStoreSetEntry = <T>(
  editor: Editor,
  ensureSet: (store: OwnerStore) => Set<T>,
  clearSet: (store: OwnerStore) => void,
  bit: number,
  entry: T
): (() => void) => {
  const store = getOwnerStore(editor);
  const set = ensureSet(store);

  set.add(entry);
  setEditorTxInterestBit(store.owner, bit, true);
  let active = true;

  return () => {
    if (!active) return;
    active = false;
    set.delete(entry);
    if (set.size === 0) {
      clearSet(store);
      setEditorTxInterestBit(store.owner, bit, false);
    }
  };
};

/**
 * Register a pure admission check that runs before a draft publishes and
 * during side-effect-free `editor.can` dry runs.
 */
export const registerEditorAdmissionCheck = (
  editor: Editor,
  check: EditorAdmissionCheck
) =>
  registerOwnerStoreSetEntry(
    editor,
    (s) => (s.admissionChecks ??= new Set()),
    (s) => {
      s.admissionChecks = undefined;
    },
    TX_INTEREST.ADMISSION_CHECKS,
    check
  );

/** Register an internal acceptance guard that runs before a draft publishes. */
export const registerEditorTransactionGuard = (
  editor: Editor,
  guard: EditorTransactionGuard
) => {
  hydrateKernelIfRegistered(getEditorRuntimeOwner(editor));

  return registerOwnerStoreSetEntry(
    editor,
    (s) => (s.guards ??= new Set()),
    (s) => {
      s.guards = undefined;
    },
    TX_INTEREST.GUARDS,
    guard
  );
};

/**
 * Register an internal pre-commit record-lifecycle hook that runs once at the
 * end of each local transaction (excluding collaboration, history replay,
 * branch sync/merge, and document replacement) with the coalesced record diff.
 *
 * @internal
 */
export const registerEditorRecordCommitHook = (
  editor: Editor,
  hook: EditorRecordCommitHook
): (() => void) =>
  registerOwnerStoreSetEntry(
    editor,
    (s) => (s.recordCommitHooks ??= new Set()),
    (s) => {
      s.recordCommitHooks = undefined;
    },
    TX_INTEREST.RECORD_COMMIT_HOOKS,
    hook
  );

export const isLocalAuthorSnapshot = (snapshot: TransactionSnapshot): boolean =>
  !snapshot.tags.has('collaboration') &&
  !snapshot.tags.has('historic') &&
  !snapshot.tags.has('history-restore') &&
  !snapshot.tags.has('history-skip') &&
  snapshot.annotations.get(branchInternalSync.key)?.value !== true &&
  snapshot.annotations.get(syncInternalConverge.key)?.value !== true &&
  !snapshot.annotations.has(historyReplayClaim.key) &&
  !snapshot.annotations.has('history.record');

const isLocalAuthorRecordTransaction = (
  snapshot: TransactionSnapshot,
  skipCorrections?: boolean
): boolean =>
  !skipCorrections &&
  !snapshot.skipCorrections &&
  isLocalAuthorSnapshot(snapshot) &&
  snapshot.annotations.get(documentReplacement.key)?.value !== true;

const MAX_RECORD_COMMIT_HOOK_ROUNDS = 64;

export const runEditorRecordCommitHooks = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  tx: EditorUpdateTransaction,
  skipCorrections?: boolean
) => {
  const store = getOwnerStore(editor);
  const hooks = store.recordCommitHooks;

  if (!hooks || hooks.size === 0) return;
  if (!isLocalAuthorRecordTransaction(snapshot, skipCorrections)) return;

  const committedRecords = snapshot.records;
  let roundBefore = committedRecords;
  let currentDraft = getValueRecords(snapshot.builder.value);

  if (roundBefore === currentDraft) return;

  for (let round = 0; round < MAX_RECORD_COMMIT_HOOK_ROUNDS; round += 1) {
    const roundStartDraft = currentDraft;

    for (const hook of [...hooks]) {
      hook({
        beforeRecords: roundBefore,
        committedRecords,
        draftRecords: roundStartDraft,
        editor,
        round,
        tx,
      });
    }

    const nextDraft = getValueRecords(snapshot.builder.value);

    if (nextDraft === roundStartDraft) return;
    roundBefore = roundStartDraft;
    currentDraft = nextDraft;
  }

  // Final cycle check pass so any still-oscillating hook raises its cycle error,
  // even when a plugin configured `maxIterations > MAX_RECORD_COMMIT_HOOK_ROUNDS`.
  for (const hook of [...hooks]) {
    hook({
      beforeRecords: roundBefore,
      committedRecords,
      draftRecords: currentDraft,
      editor,
      round: Number.POSITIVE_INFINITY,
      tx,
    });
  }

  if (getValueRecords(snapshot.builder.value) !== currentDraft) {
    throw new Error(
      `Record commit hooks failed to converge within ${MAX_RECORD_COMMIT_HOOK_ROUNDS} rounds (possible hook cycle).`
    );
  }
};

const isRecordConstraintCommitExempt = (
  snapshot: TransactionSnapshot,
  ignoreGuardRefusals: boolean
): boolean =>
  ignoreGuardRefusals ||
  isRecordConstraintReplayExemptScope() ||
  snapshot.reason === 'replace' ||
  snapshot.annotations.get(syncInternalConverge.key)?.value === true ||
  snapshot.annotations.get(branchInternalSync.key)?.value === true ||
  snapshot.annotations.has(historyReplayClaim.key) ||
  snapshot.annotations.get(documentReplacement.key)?.value === true;

export const runRecordConstraintCommitEnforcement = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  ignoreGuardRefusals: boolean
): void => {
  if (isRecordConstraintCommitExempt(snapshot, ignoreGuardRefusals)) return;

  const compiled = getCompiledEditorSchema(editor);

  if (!compiled) return;

  const store = getOwnerStore(editor);
  const activeLensDraft = store.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

  enforceRecordConstraintsAtCommit(
    compiled,
    snapshot.records,
    snapshot.sessionRecordsBefore,
    {
      applyDocumentDrop: (setName, recordId, mutable) => {
        if (mutable) {
          applyRecordChange(
            editor,
            createRegisterDocumentChange([
              {
                action: 'drop',
                id: recordId,
                op: 'patch_record',
                recordSet: setName,
                writeId: compiled.elementIdMint.next(),
              },
            ])
          );

          return;
        }
        applyRecordChange(
          editor,
          createInternalDocumentChange(new Map(), {
            records: recordDrop(setName, recordId),
          })
        );
      },
      applyDocumentPatch: (setName, recordId, delta) => {
        applyRecordChange(
          editor,
          createRegisterDocumentChange([
            {
              action: 'patch',
              delta: cloneJson(delta),
              id: recordId,
              op: 'patch_record',
              recordSet: setName,
              writeId: compiled.elementIdMint.next(),
            },
          ])
        );
      },
      applySessionDrop: (setName, recordId) => {
        const nextSession = applyRecordOps(
          snapshot.sessionRecords,
          recordDrop(setName, recordId)
        );

        if (nextSession !== snapshot.sessionRecords) {
          snapshot.sessionRecords = nextSession;
          snapshot.sessionRecordsChanged = true;
          bumpMutationVersion(editor);
          markTransactionChanged(editor);
        }
      },
      applySessionPatch: (setName, recordId, nextRecordText) => {
        const nextSession = applyRecordOps(
          snapshot.sessionRecords,
          new Map([[setName, new Map([[recordId, nextRecordText]])]])
        );

        if (nextSession !== snapshot.sessionRecords) {
          snapshot.sessionRecords = nextSession;
          snapshot.sessionRecordsChanged = true;
          bumpMutationVersion(editor);
          markTransactionChanged(editor);
        }
      },
      getDraftDocumentRecords: () => getValueRecords(snapshot.builder.value),
      getDraftSessionRecords: () => snapshot.sessionRecords,
      ...(activeLensDraft
        ? {
            lensGuard:
              activeLensDraft.session.createRecordConstraintCommitGuard(
                activeLensDraft
              ),
          }
        : {}),
    }
  );
};
