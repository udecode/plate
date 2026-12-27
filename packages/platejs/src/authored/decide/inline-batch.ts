import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  isElementNode,
  isSafeObjectKey,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { type AuthoredApi, DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import { getAuthoredEntries, getMarkChangeId } from '../node-helpers';
import type { AuthoredOutcome } from '../types';
import { recordAuthoredOutcome } from '../view-state';
import { runDecidePhase3And4 } from './inline-batch-finalize';
import {
  type DecideBatchContext,
  runDecidePhase1And2,
} from './inline-batch-remove';
import { walkDocPreOrder } from './inline-helpers';

export function decideInlineBatch(
  editor: Editor,
  actionForMark: (mark: Record<string, unknown>) => 'accept' | 'reject' | null,
  intent: 'decide' | 'withdraw',
  groupIdByChangeId?: ReadonlyMap<string, string>
): {
  readonly appliedIds: readonly string[];
  readonly outcomeById: ReadonlyMap<string, AuthoredOutcome>;
  readonly refused?: boolean;
} {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if (editor.state.readOnly) {
    return { appliedIds: [], outcomeById: new Map() };
  }
  const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
  const appliedIds: string[] = [];
  const seenApplied = new Set<string>();
  const appliedVerdictOutcomes = new Map<string, AuthoredOutcome>();
  const matchesMark = (mark: Record<string, unknown>): boolean =>
    actionForMark(mark) !== null;
  const recordAppliedMark = (
    mark: Record<string, unknown>,
    overrideAction?: 'accept' | 'reject'
  ) => {
    const resolvedAction = overrideAction ?? actionForMark(mark);
    if (!resolvedAction) return;
    const outcome: AuthoredOutcome =
      resolvedAction === 'accept' ? 'accepted' : 'rejected';
    const cid = getMarkChangeId(mark);
    if (cid && !seenApplied.has(cid)) {
      seenApplied.add(cid);
      appliedIds.push(cid);
    }
    if (cid && isSafeObjectKey(cid)) {
      appliedVerdictOutcomes.set(cid, outcome);
      const mappedGroupId = groupIdByChangeId?.get(cid);
      if (mappedGroupId && isSafeObjectKey(mappedGroupId)) {
        appliedVerdictOutcomes.set(mappedGroupId, outcome);
      }
    }
    const gid =
      typeof mark.groupId === 'string' && mark.groupId.length > 0
        ? mark.groupId
        : undefined;
    if (gid && isSafeObjectKey(gid)) {
      appliedVerdictOutcomes.set(gid, outcome);
    }
  };
  const recordMatchedSubtree = (node: Descendant) => {
    for (const m of getAuthoredEntries(node)) {
      const act = actionForMark(m);
      if (act !== null) recordAppliedMark(m, act);
    }
    if (isElementNode(node)) {
      for (const child of node.children) {
        recordMatchedSubtree(child);
      }
    }
  };

  const batchCtx: DecideBatchContext = {
    actionForMark,
    appliedVerdictOutcomes,
    editor,
    intent,
    matchesMark,
    recordAppliedMark,
    recordMatchedSubtree,
    targetEditor,
  };

  const batchPort =
    (targetEditor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined) ??
    getPort();
  let txOrigin: string = 'authored:decide';
  const runBatch = () =>
    targetEditor.tx(
      (tx) => {
        const rawTx =
          EDITOR_INTERNALS.get(targetEditor)?.getRawActiveTransaction?.() ?? tx;
        const stepStart = rawTx.steps.length;
        const { rejectedInsertions, replacementKey } = runDecidePhase1And2(
          batchCtx,
          rawTx
        );
        runDecidePhase3And4(
          batchCtx,
          rawTx,
          rejectedInsertions,
          replacementKey
        );
        if (rawTx.steps.length > stepStart) {
          batchPort?.markBypassedStepRange?.(stepStart, rawTx.steps.length);
        }
      },
      {
        merge: false,
        origin: txOrigin,
        save: true,
      }
    );

  const batchOutcomes = new Set<AuthoredOutcome>();
  walkDocPreOrder(getRawDocumentValue(targetEditor), (node) => {
    for (const m of getAuthoredEntries(node)) {
      const act = actionForMark(m);
      if (act === 'accept') batchOutcomes.add('accepted');
      else if (act === 'reject') batchOutcomes.add('rejected');
    }
  });
  if (batchOutcomes.size === 1) {
    txOrigin = batchOutcomes.has('accepted')
      ? 'authored:accept'
      : 'authored:reject';
  }

  let abortedNonProgress = false;
  const runBatchSafe = () => {
    try {
      return runBatch();
    } catch (error) {
      if (error === DECIDE_NON_PROGRESS_ABORT) {
        abortedNonProgress = true;
        return null;
      }
      throw error;
    }
  };
  const batchCommit = batchPort?.withDecidingBypass
    ? batchPort.withDecidingBypass(runBatchSafe)
    : runBatchSafe();
  if (abortedNonProgress) {
    return { appliedIds: [], outcomeById: new Map() };
  }
  const lastRefusal = EDITOR_INTERNALS.get(targetEditor)?.getLastRefusal?.();
  if (!batchCommit && lastRefusal !== undefined) {
    return {
      appliedIds: [],
      outcomeById: new Map(),
      refused: true,
    };
  }
  if (appliedIds.length > 0) {
    for (const [vid, batchOutcome] of appliedVerdictOutcomes) {
      recordAuthoredOutcome(targetEditor, vid, batchOutcome);
    }
    if (!batchCommit) {
      batchPort?.refreshRead?.();
    }
  }

  return { appliedIds, outcomeById: appliedVerdictOutcomes };
}
