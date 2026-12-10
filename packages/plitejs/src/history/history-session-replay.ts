import {
  DocumentChange,
  type EditorDocumentValue,
  type EditorEffect,
  type Value,
} from '..';
import {
  getInternalDocumentChangeRootKeys,
  getV4RecordSteps,
} from '../core/change/document-change';
import { getEffectTypeRuntime } from '../core/state-handles';
import { mapEffect } from '../core/transaction-values';
import { countCoreWork } from '../core/work';

export type PendingReplayChange<V extends Value = Value> = Readonly<{
  after: EditorDocumentValue<V>;
  before: EditorDocumentValue<V>;
  change: DocumentChange;
}>;

export type PendingReplayChangeJournal<V extends Value = Value> = Readonly<{
  entry: PendingReplayChange<V>;
  previous: PendingReplayChangeJournal<V> | null;
}>;

const appendPendingReplayChange = <V extends Value>(
  journal: PendingReplayChangeJournal<V> | null,
  before: EditorDocumentValue<V>,
  change: DocumentChange,
  after: EditorDocumentValue<V>
): PendingReplayChangeJournal<V> =>
  Object.freeze({
    entry: Object.freeze({ after, before, change }),
    previous: journal,
  });

export const listPendingReplayChanges = <V extends Value>(
  journal: PendingReplayChangeJournal<V> | null
): Array<PendingReplayChange<V>> => {
  const entries: Array<PendingReplayChange<V>> = [];

  for (let current = journal; current; current = current.previous) {
    entries.push(current.entry);
  }

  return entries.reverse();
};

export const dropPendingReplayState = <
  P extends Readonly<{
    claimChanges: unknown;
    entry: unknown;
    phase: 'attached' | 'detached' | 'dropped';
    undosAtClaim: unknown;
  }>,
>(
  pending: P
): P =>
  Object.freeze({
    ...pending,
    claimChanges: null,
    entry: null,
    phase: 'dropped' as const,
    undosAtClaim: null,
  });

export const appendPendingReplayMapping = <
  V extends Value,
  M,
  P extends Readonly<{
    claimChanges: PendingReplayChangeJournal<V> | null;
    phase: 'attached' | 'detached' | 'dropped';
    replayMappings: M | null;
  }>,
>(
  pending: P,
  before: EditorDocumentValue<V>,
  change: DocumentChange,
  after: EditorDocumentValue<V>,
  nextMapping: M | null
): P =>
  Object.freeze({
    ...pending,
    claimChanges: appendPendingReplayChange(
      pending.claimChanges,
      before,
      change,
      after
    ),
    ...(nextMapping !== null ? { replayMappings: nextMapping } : {}),
  });

const isLegacyRecordOnlyChange = (change: DocumentChange): boolean =>
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  getInternalDocumentChangeRootKeys(change).length === 0 &&
  getV4RecordSteps(change).length === 0;

export type SessionReplaySettlementInput<V extends Value> = Readonly<{
  after?: EditorDocumentValue<V>;
  change?: DocumentChange;
  effects?: readonly EditorEffect[];
  forward?: DocumentChange;
  request: number;
  status: 'applied' | 'blocked' | 'skipped';
}>;

export const hasSessionHistoryEffect = (
  effects: readonly EditorEffect[]
): boolean =>
  effects.some(
    (effect) => getEffectTypeRuntime(effect.type).history === 'session'
  );

export const mapEffectsOverChanges = (
  effects: readonly EditorEffect[],
  changes: readonly DocumentChange[],
  onlySession = false
): EditorEffect[] =>
  changes.length === 0
    ? [...effects]
    : changes.reduce(
        (mapped, change) =>
          mapped.flatMap((effect) => {
            if (
              onlySession &&
              getEffectTypeRuntime(effect.type).history !== 'session'
            ) {
              return [effect];
            }
            const next = mapEffect(effect, change);

            return next ? [next] : [];
          }),
        [...effects]
      );

const mapSessionReplayEffects = (
  effects: readonly EditorEffect[],
  changes: readonly DocumentChange[]
): EditorEffect[] => mapEffectsOverChanges(effects, changes, true);

const resolveSessionSettlementBase = <V extends Value>({
  anchorBase,
  claimedBase,
  forward,
  replayEffects,
}: Readonly<{
  anchorBase: EditorDocumentValue<V>;
  claimedBase: EditorDocumentValue<V>;
  forward: DocumentChange;
  replayEffects: readonly EditorEffect[];
}>): Readonly<{
  replayBase: EditorDocumentValue<V>;
  replayEffects: EditorEffect[];
}> => {
  const correction = DocumentChange.between(claimedBase, anchorBase);
  const nextEffects = correction.empty
    ? [...replayEffects]
    : replayEffects.flatMap((effect) => {
        const mapped = mapEffect(effect, correction);

        return mapped ? [mapped] : [];
      });

  return {
    replayBase: forward.empty ? anchorBase : forward.apply(anchorBase),
    replayEffects: nextEffects,
  };
};

type ClaimStep = Readonly<{ identity: object; next: ClaimStep | null }>;

type WaitingClaim = Readonly<{
  direction: 'redo' | 'undo';
  phase: 'attached' | 'detached' | 'dropped';
  undosAtClaim: ClaimStep | 'trimmed' | null;
}>;

const CLAIM_STEPS = new WeakMap<ClaimStep, ReadonlySet<object>>();

const trimsWaitingRedo = (
  pending: WaitingClaim,
  undos: (ClaimStep & Readonly<{ depth: number }>) | null,
  maxDepth: number
) => {
  if (
    pending.direction !== 'redo' ||
    pending.phase !== 'detached' ||
    pending.undosAtClaim === 'trimmed' ||
    (undos?.depth ?? 0) < maxDepth
  ) {
    return false;
  }

  const claimed: ClaimStep | null = pending.undosAtClaim;
  let steps = claimed && CLAIM_STEPS.get(claimed);

  if (claimed && !steps) {
    const identities = new Set<object>();

    for (let step: ClaimStep | null = claimed; step; step = step.next) {
      identities.add(step.identity);
    }
    steps = identities;
    CLAIM_STEPS.set(claimed, identities);
  }
  for (let step: ClaimStep | null = undos; step; step = step.next) {
    if (steps?.has(step.identity)) return false;
    countCoreWork('historyBranchVisits');
  }

  return true;
};

export const trimmedRedoOf = <P extends WaitingClaim>(
  store: Readonly<{ maxDepth: number; pendingReplay: P | null }>,
  patch: Readonly<{
    maxDepth?: number;
    pendingReplay?: P | null;
    undos?: (ClaimStep & Readonly<{ depth: number }>) | null;
  }>
) => {
  const pending =
    patch.pendingReplay === undefined
      ? store.pendingReplay
      : patch.pendingReplay;

  return pending &&
    patch.undos !== undefined &&
    trimsWaitingRedo(pending, patch.undos, patch.maxDepth ?? store.maxDepth)
    ? {
        pendingReplay: Object.freeze({
          ...pending,
          undosAtClaim: 'trimmed' as const,
        }),
      }
    : {};
};

const claimTimeIndex = (
  undos: ReadonlyArray<Readonly<{ identity: object }>>,
  undosAtClaim: ClaimStep | 'trimmed' | null
) => {
  if (undosAtClaim === 'trimmed') return -1;

  const indexes = new Map(undos.map((entry, index) => [entry.identity, index]));

  for (let step = undosAtClaim; step; step = step.next) {
    const index = indexes.get(step.identity);

    if (index !== undefined) return index;
    countCoreWork('historyBranchVisits');
  }

  return undos.length;
};

const placeSettledSessionEntry = <
  E extends Readonly<{
    batch: Readonly<{
      change: DocumentChange;
      effects: readonly EditorEffect[];
    }>;
  }>,
>({
  direction,
  edited,
  effects,
  insertionIndex,
  maxDepth,
  nextRedos,
  nextUndos,
  replayed,
}: Readonly<{
  direction: 'redo' | 'undo';
  edited: boolean;
  effects: readonly EditorEffect[];
  insertionIndex: number | null;
  maxDepth: number;
  nextRedos: E[];
  nextUndos: E[];
  replayed: E;
}>): void => {
  if (
    effects.length > 0 &&
    replayed.batch.change.empty &&
    replayed.batch.effects.length === 0
  ) {
    return;
  }
  if (direction === 'undo') {
    if (!edited) nextRedos.unshift(replayed);
  } else if (!edited) {
    nextUndos.unshift(replayed);
  } else if (
    insertionIndex !== null &&
    insertionIndex >= 0 &&
    insertionIndex < maxDepth
  ) {
    nextUndos.splice(insertionIndex, 0, replayed);
  }
};

const settleSkippedSessionBranches = <
  V extends Value,
  E extends Readonly<{
    base: EditorDocumentValue<V>;
    batch: Readonly<{ change: DocumentChange }>;
    identity: unknown;
    replay: Readonly<{
      record: () => Readonly<{ after: EditorDocumentValue<V> }>;
    }>;
  }>,
  B,
>({
  currentDoc,
  direction,
  identity,
  listed,
  mappedOnto,
  maxDepth,
  rebaseOnto,
  rebuildBranch,
  redos,
  storeRedos,
  undos,
}: Readonly<{
  currentDoc: () => EditorDocumentValue<V>;
  direction: 'redo' | 'undo';
  identity: unknown;
  listed: B | null;
  mappedOnto: (
    branch: B | null,
    from: EditorDocumentValue<V>,
    to: EditorDocumentValue<V>
  ) => B | null;
  maxDepth: number;
  rebaseOnto: (branch: B | null, current: EditorDocumentValue<V>) => B | null;
  rebuildBranch: (
    entries: readonly E[],
    maxDepth: number,
    tail?: B | null
  ) => B | null;
  redos: Readonly<{ branch: B | null; entries: readonly E[] }>;
  storeRedos: B | null;
  undos: Readonly<{ branch: B | null; entries: readonly E[] }>;
}>): Readonly<{ redos: B | null; undos: B | null }> => {
  const dropFrom = (
    source: Readonly<{ branch: B | null; entries: readonly E[] }>
  ) => {
    const removedIndex = source.entries.findIndex(
      (c) => c.identity === identity
    );
    if (removedIndex === -1) return source.branch;

    const skippedEntry = source.entries[removedIndex];
    const prefix = source.entries.slice(0, removedIndex);
    const older = source.entries.slice(removedIndex + 1);

    if (skippedEntry.batch.change.empty || older.length === 0) {
      return rebuildBranch([...prefix, ...older], maxDepth);
    }

    const olderBranch = rebuildBranch(
      older,
      Math.max(0, maxDepth - prefix.length)
    );
    if (!olderBranch) return rebuildBranch(prefix, maxDepth);

    if (prefix.length === 0) {
      return rebaseOnto(olderBranch, currentDoc());
    }

    const bridgedOlder = mappedOnto(
      olderBranch,
      skippedEntry.replay.record().after,
      skippedEntry.base
    );

    return rebuildBranch(prefix, maxDepth, bridgedOlder);
  };

  return {
    redos:
      direction === 'redo'
        ? dropFrom(redos)
        : listed
          ? redos.branch
          : storeRedos,
    undos: direction === 'undo' ? dropFrom(undos) : undos.branch,
  };
};

const resolveEditedRedoSettlement = <
  V extends Value,
  E extends Readonly<{
    base: EditorDocumentValue<V>;
    batch: Readonly<{ change: DocumentChange }>;
    identity: object;
  }>,
>({
  claimedBase,
  fallbackBase,
  forward,
  maxDepth,
  nextUndos,
  replayEffects,
  undosAtClaim,
}: Readonly<{
  claimedBase: EditorDocumentValue<V>;
  fallbackBase: EditorDocumentValue<V>;
  forward: DocumentChange;
  maxDepth: number;
  nextUndos: readonly E[];
  replayEffects: readonly EditorEffect[];
  undosAtClaim: ClaimStep | 'trimmed' | null;
}>): Readonly<{
  insertionIndex: number;
  replayBase: EditorDocumentValue<V>;
  replayEffects: readonly EditorEffect[];
}> => {
  const insertionIndex = claimTimeIndex(nextUndos, undosAtClaim);
  if (insertionIndex < 0 || insertionIndex >= maxDepth) {
    return { insertionIndex, replayBase: fallbackBase, replayEffects };
  }
  const latestUndo = nextUndos.at(-1);
  const anchorBase =
    nextUndos[insertionIndex]?.base ??
    (latestUndo ? latestUndo.batch.change.apply(latestUndo.base) : claimedBase);
  return {
    insertionIndex,
    ...resolveSessionSettlementBase({
      anchorBase,
      claimedBase,
      forward,
      replayEffects,
    }),
  };
};

const applySettledSessionEntry = <
  V extends Value,
  E extends Readonly<{
    base: EditorDocumentValue<V>;
    batch: Readonly<{
      change: DocumentChange;
      effects: readonly EditorEffect[];
    }>;
    identity: object;
  }>,
>({
  buildReplayed,
  claimChanges,
  claimed,
  direction,
  edited,
  effects,
  forward,
  maxDepth,
  phase,
  replayBase,
  replayEffects,
  redos,
  undos,
  undosAtClaim,
}: Readonly<{
  buildReplayed: (
    replayBase: EditorDocumentValue<V>,
    replayEffects: readonly EditorEffect[]
  ) => E;
  claimChanges: PendingReplayChangeJournal<V> | null;
  claimed: E;
  direction: 'redo' | 'undo';
  edited: boolean;
  effects: readonly EditorEffect[];
  forward: DocumentChange;
  maxDepth: number;
  phase: 'attached' | 'detached' | 'dropped';
  redos: readonly E[];
  replayBase: EditorDocumentValue<V>;
  replayEffects: readonly EditorEffect[];
  undos: readonly E[];
  undosAtClaim: ClaimStep | 'trimmed' | null;
}>): Readonly<{
  editedRedoAtHead: boolean;
  nextRedos: E[];
  nextUndos: E[];
  removedUndoIndex: number;
}> => {
  const nextUndos = [...undos];
  let nextRedos = [...redos];
  let insertionIndex: number | null = null;
  let nextReplayBase = replayBase;
  let nextReplayEffects = replayEffects;
  let editedRedoAtHead = false;
  let removedUndoIndex = -1;

  if (direction === 'undo') {
    removedUndoIndex = nextUndos.findIndex(
      (c) => c.identity === claimed.identity
    );
    if (removedUndoIndex >= 0) nextUndos.splice(removedUndoIndex, 1);
  } else {
    nextRedos = nextRedos.filter((c) => c.identity !== claimed.identity);
    if (edited) {
      if (!forward.empty && !isLegacyRecordOnlyChange(forward)) {
        editedRedoAtHead = true;
        insertionIndex = 0;
        nextReplayEffects =
          phase === 'detached'
            ? mapSessionReplayEffects(
                replayEffects,
                listPendingReplayChanges(claimChanges).map(
                  (item) => item.change
                )
              )
            : replayEffects;
      } else {
        ({
          insertionIndex,
          replayBase: nextReplayBase,
          replayEffects: nextReplayEffects,
        } = resolveEditedRedoSettlement({
          claimedBase: claimed.base,
          fallbackBase: nextReplayBase,
          forward,
          maxDepth,
          nextUndos,
          replayEffects: nextReplayEffects,
          undosAtClaim,
        }));
      }
    }
  }

  placeSettledSessionEntry({
    direction,
    edited,
    effects,
    insertionIndex,
    maxDepth,
    nextRedos,
    nextUndos,
    replayed: buildReplayed(nextReplayBase, nextReplayEffects),
  });

  return { editedRedoAtHead, nextRedos, nextUndos, removedUndoIndex };
};

const settleSessionBranches = <
  V extends Value,
  E extends Readonly<{
    base: EditorDocumentValue<V>;
    replay: Readonly<{
      record: () => Readonly<{ after: EditorDocumentValue<V> }>;
    }>;
  }>,
  B,
>({
  addMapping,
  after,
  claimedHadChange,
  currentDoc,
  direction,
  edited,
  editedRedoAtHead,
  forward,
  maxDepth,
  nextRedos,
  nextUndos,
  rebaseOnto,
  rebuildBranch,
  removedUndoIndex,
  resolveEntries,
}: Readonly<{
  addMapping: (
    branch: B | null,
    mapping: Readonly<{
      after: EditorDocumentValue<V>;
      change: DocumentChange;
      textOnly: boolean;
    }>
  ) => B | null;
  after: EditorDocumentValue<V> | undefined;
  claimedHadChange: boolean;
  currentDoc: () => EditorDocumentValue<V>;
  direction: 'redo' | 'undo';
  edited: boolean;
  editedRedoAtHead: boolean;
  forward: DocumentChange;
  maxDepth: number;
  nextRedos: readonly E[];
  nextUndos: readonly E[];
  rebaseOnto: (branch: B | null, current: EditorDocumentValue<V>) => B | null;
  rebuildBranch: (
    entries: readonly E[],
    maxDepth: number,
    tail?: B | null
  ) => B | null;
  removedUndoIndex: number;
  resolveEntries: (branch: B | null) => readonly E[];
}>): Readonly<{ redos: B | null; undos: B | null }> => {
  const redos = rebuildBranch(nextRedos, maxDepth);
  const mapping =
    !forward.empty && after
      ? { after, change: forward, textOnly: false }
      : null;

  if (direction === 'undo') {
    if (removedUndoIndex > 0 && removedUndoIndex < nextUndos.length) {
      const prefix = nextUndos.slice(0, removedUndoIndex);
      const older = nextUndos.slice(removedUndoIndex);
      const prefixBranch = rebuildBranch(prefix, maxDepth);
      const mappedPrefix =
        mapping && prefixBranch
          ? addMapping(prefixBranch, mapping)
          : prefixBranch;
      const resolvedPrefix = mappedPrefix ? resolveEntries(mappedPrefix) : [];
      const tailAfter =
        resolvedPrefix.at(-1)?.replay.record().after ?? after ?? currentDoc();
      const olderBranch = rebuildBranch(
        older,
        Math.max(0, maxDepth - resolvedPrefix.length)
      );
      const bridgedOlder = olderBranch
        ? rebaseOnto(olderBranch, tailAfter)
        : null;

      return {
        redos,
        undos: rebuildBranch(resolvedPrefix, maxDepth, bridgedOlder),
      };
    }

    const undosBranch = rebuildBranch(nextUndos, maxDepth);

    if (removedUndoIndex === 0) {
      const targetDoc = after ?? currentDoc();

      return {
        redos,
        undos:
          mapping || claimedHadChange
            ? rebaseOnto(undosBranch, targetDoc)
            : undosBranch,
      };
    }

    return {
      redos,
      undos: mapping ? addMapping(undosBranch, mapping) : undosBranch,
    };
  }

  const undos = rebuildBranch(nextUndos, maxDepth);

  if (!mapping) {
    return {
      redos: claimedHadChange && after ? rebaseOnto(redos, after) : redos,
      undos,
    };
  }

  return {
    redos: rebaseOnto(redos, mapping.after),
    undos: edited && !editedRedoAtHead ? addMapping(undos, mapping) : undos,
  };
};

export const settlePendingSessionReplay = <
  V extends Value,
  E extends Readonly<{
    base: EditorDocumentValue<V>;
    batch: Readonly<{
      change: DocumentChange;
      effects: readonly EditorEffect[];
    }>;
    identity: object;
    replay: Readonly<{
      record: () => Readonly<{ after: EditorDocumentValue<V> }>;
    }>;
  }>,
  B extends Readonly<{
    batch: Readonly<{ change: DocumentChange }>;
    identity: object;
    mappings: unknown;
    next: B | null;
  }>,
>({
  addMapping,
  buildReplayed,
  clipBranch,
  currentDoc,
  input,
  listed,
  mappedOnto,
  maxDepth,
  pending,
  pushEntry,
  rebaseOnto,
  rebuildBranch,
  replayMappingChanges,
  resolveAll,
  resolvedEntryOf,
  storeRedos,
  storeUndos,
}: Readonly<{
  addMapping: (
    branch: B | null,
    mapping: Readonly<{
      after: EditorDocumentValue<V>;
      change: DocumentChange;
      textOnly: boolean;
    }>
  ) => B | null;
  buildReplayed: (
    claimed: E,
    replayBase: EditorDocumentValue<V>,
    replayChange: DocumentChange,
    replayEffects: readonly EditorEffect[]
  ) => E;
  clipBranch: (branch: B | null, maxDepth: number) => B | null;
  currentDoc: () => EditorDocumentValue<V>;
  input: SessionReplaySettlementInput<V>;
  listed: B | null;
  mappedOnto: (
    branch: B | null,
    from: EditorDocumentValue<V>,
    to: EditorDocumentValue<V>
  ) => B | null;
  maxDepth: number;
  pending: Readonly<{
    claimChanges: PendingReplayChangeJournal<V> | null;
    direction: 'redo' | 'undo';
    edited: boolean;
    entry: E | null;
    identity: object;
    phase: 'attached' | 'detached' | 'dropped';
    replayMappings: unknown;
    undosAtClaim: ClaimStep | 'trimmed' | null;
  }>;
  pushEntry: (entry: E, next: B | null) => B;
  rebaseOnto: (branch: B | null, current: EditorDocumentValue<V>) => B | null;
  rebuildBranch: (
    entries: readonly E[],
    maxDepth: number,
    tail?: B | null
  ) => B | null;
  replayMappingChanges: () => readonly DocumentChange[];
  resolveAll: (branch: B | null) => Readonly<{
    branch: B | null;
    entries: readonly E[];
  }>;
  resolvedEntryOf: (head: B) => E;
  storeRedos: B | null;
  storeUndos: B | null;
}>):
  | Readonly<{
      clearRedoFreeze: boolean;
      identity: object | null;
      publish: true;
      redos: B | null;
      undos: B | null;
    }>
  | Readonly<{
      identity: null;
      publish: false;
      redos: B | null;
      undos: B | null;
    }> => {
  const { change, effects, status } = input;
  if (status === 'blocked') {
    throw new Error('Blocked settlement is handled before branch settlement.');
  }
  const forward = input.forward ?? DocumentChange.empty;
  if (status === 'applied' && (!change || !effects)) {
    throw new Error('Applied history replay settlement requires a batch.');
  }

  const sourceHead = pending.direction === 'undo' ? storeUndos : listed;
  if (
    !pending.edited &&
    pending.phase === 'attached' &&
    pending.replayMappings === null &&
    pending.claimChanges === null &&
    sourceHead &&
    sourceHead.identity === pending.identity &&
    sourceHead.mappings === null
  ) {
    const claimed = resolvedEntryOf(sourceHead);
    const tail = clipBranch(sourceHead.next, maxDepth);

    if (status === 'skipped') {
      const nextSource =
        tail && !claimed.batch.change.empty
          ? rebaseOnto(tail, currentDoc())
          : tail;

      return {
        clearRedoFreeze: false,
        identity: null,
        publish: true,
        redos:
          pending.direction === 'redo'
            ? nextSource
            : listed
              ? listed
              : storeRedos,
        undos: pending.direction === 'undo' ? nextSource : storeUndos,
      };
    }

    const replayBase =
      !forward.empty && input.after ? input.after : claimed.base;
    const replayed = buildReplayed(
      claimed,
      replayBase,
      change ?? DocumentChange.empty,
      effects ?? []
    );
    const targetTail = pending.direction === 'undo' ? listed : storeUndos;
    const nextTarget =
      maxDepth === 0
        ? null
        : clipBranch(pushEntry(replayed, targetTail), maxDepth);
    const claimedHadChange = !claimed.batch.change.empty;
    const needsRebase =
      pending.direction === 'undo'
        ? (!forward.empty && Boolean(input.after)) || claimedHadChange
        : Boolean(input.after) && (!forward.empty || claimedHadChange);
    const nextSource =
      tail && needsRebase
        ? rebaseOnto(tail, input.after ?? currentDoc())
        : tail;

    return {
      clearRedoFreeze: true,
      identity: claimed.identity,
      publish: true,
      redos: pending.direction === 'undo' ? nextTarget : nextSource,
      undos: pending.direction === 'undo' ? nextSource : nextTarget,
    };
  }

  const undos = resolveAll(storeUndos);
  const redos = resolveAll(listed);
  if (status === 'skipped') {
    const skippedBranches = settleSkippedSessionBranches({
      currentDoc,
      direction: pending.direction,
      identity: pending.identity,
      listed,
      mappedOnto,
      maxDepth,
      rebaseOnto,
      rebuildBranch,
      redos,
      storeRedos,
      undos,
    });

    return {
      clearRedoFreeze: false,
      identity: null,
      publish: true,
      redos: skippedBranches.redos,
      undos: skippedBranches.undos,
    };
  }

  const source = pending.direction === 'undo' ? undos.entries : redos.entries;
  const attached = source.find(
    (candidate) => candidate.identity === pending.identity
  );
  const claimed =
    pending.phase === 'dropped' ? null : (attached ?? pending.entry);

  if (!claimed) {
    return {
      identity: null,
      publish: false,
      redos: listed ? redos.branch : storeRedos,
      undos: undos.branch,
    };
  }

  if (!change || !effects) {
    throw new Error('Applied history replay settlement requires a batch.');
  }

  const applied = applySettledSessionEntry({
    buildReplayed: (replayBase, replayEffects) =>
      buildReplayed(claimed, replayBase, change, replayEffects),
    claimChanges: pending.claimChanges,
    claimed,
    direction: pending.direction,
    edited: pending.edited,
    effects,
    forward,
    maxDepth,
    phase: pending.phase,
    redos: redos.entries,
    replayBase: !forward.empty && input.after ? input.after : claimed.base,
    replayEffects: mapSessionReplayEffects(effects, replayMappingChanges()),
    undos: undos.entries,
    undosAtClaim: pending.undosAtClaim,
  });

  const settled = settleSessionBranches<V, E, B>({
    addMapping,
    after: input.after,
    claimedHadChange: !claimed.batch.change.empty,
    currentDoc,
    direction: pending.direction,
    edited: pending.edited,
    editedRedoAtHead: applied.editedRedoAtHead,
    forward,
    maxDepth,
    nextRedos: applied.nextRedos,
    nextUndos: applied.nextUndos,
    rebaseOnto,
    rebuildBranch,
    removedUndoIndex: applied.removedUndoIndex,
    resolveEntries: (b) => resolveAll(b).entries,
  });

  return {
    clearRedoFreeze: true,
    identity: claimed.identity,
    publish: true,
    redos: settled.redos,
    undos: settled.undos,
  };
};
