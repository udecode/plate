import type {
  DocumentChange,
  Editor,
  EditorDocumentValue,
  HistoryEntrySummary,
  HistoryScopeFilter,
  Value,
} from '..';
import type { AnchorHistoryRecovery } from '../core/anchor-state';
import { jsonEqual } from '../core/change/json';
import type { AnyEditor } from '../interfaces/editor';
import type { Batch } from './history';
import type { HistoryCarets } from './history-carets';
import type { HistoryBatchGroup } from './history-merge-policy';
import {
  createOrigin,
  type HistoryCommitSlice,
  mergeOrigin,
} from './history-origin';
import { historyReplaySchemaOf, recordHistoryReplay } from './history-replay';
import { extractDeleteBoundaries } from './history-selective';
import {
  type HistoryBranch,
  historySelectiveOps,
  type HistoryStack,
  type ResolvedHistoryEntry,
} from './history-state';
import {
  historyAttributionOf,
  historyDeleteBoundariesOf,
  historyStepId,
  type HistoryStepAttribution,
  matchesHistoryScopeFilter,
  sameHistoryMergeScope,
  setStepAttribution,
  stepAttributionOf,
  withHistoryDeleteBoundaries,
} from './history-step-id';
import type { DropSink } from './history-store';

const filterMatchingScopeRedos = <V extends Value>(
  editor: Editor<V>,
  drops: DropSink,
  redos: HistoryBranch<V> | null,
  scope: HistoryStepAttribution | undefined,
  commit: HistoryCommitSlice<V> | undefined,
  maxDepth: number
): HistoryBranch<V> | null => {
  if (!redos) return null;

  const ops = historySelectiveOps<V>();
  const effectiveScope: HistoryStepAttribution = scope ?? {};
  let hasForeignRedo = false;
  let cursor: HistoryBranch<V> | null = redos;

  while (cursor) {
    if (
      !sameHistoryMergeScope(stepAttributionOf(cursor.identity), effectiveScope)
    ) {
      hasForeignRedo = true;
      break;
    }
    cursor = cursor.next;
  }
  if (!hasForeignRedo) return null;

  const resolved = ops.resolveAll(editor, drops, redos);
  const keptIndices: number[] = [];

  for (let i = 0; i < resolved.entries.length; i += 1) {
    if (
      !sameHistoryMergeScope(
        stepAttributionOf(resolved.entries[i].identity),
        effectiveScope
      )
    ) {
      keptIndices.push(i);
    }
  }

  if (keptIndices.length === 0) return null;

  let rebuilt: HistoryBranch<V> | null = null;
  let lastKeptAfter: EditorDocumentValue<V> | null = null;

  for (let idx = keptIndices.length - 1; idx >= 0; idx -= 1) {
    const entryIndex = keptIndices[idx];
    const entry = resolved.entries[entryIndex];
    const tail: HistoryBranch<V> | null =
      rebuilt && lastKeptAfter
        ? ops.mappedOnto(
            editor,
            rebuilt,
            lastKeptAfter,
            entry.replay.record().after
          )
        : rebuilt;

    rebuilt = ops.branch(
      entry.batch,
      entry.base,
      entry.replay,
      tail,
      null,
      entry.group,
      entry.recovery,
      entry.anchorCeiling,
      entry.identity,
      entry.carets,
      null,
      entry.origin
    );
    lastKeptAfter = entry.base;
  }

  const clipped = ops.clipBranch(rebuilt, maxDepth);

  if (!clipped || !commit) return clipped;

  const walked = ops.stepBranchTracks(clipped, commit, false);
  const baseFrom = resolved.entries[keptIndices[0]].base;

  return walked ? ops.mappedOnto(editor, walked, baseFrom, commit.after) : null;
};

export const writeHistory = <V extends Value>(
  editor: Editor<V>,
  batchValue: Batch<V>,
  current: EditorDocumentValue<V>,
  options: Readonly<{
    anchorCeiling?: number;
    attribution?: HistoryStepAttribution;
    carets?: HistoryCarets | null;
    clearRedos?: boolean;
    commit?: HistoryCommitSlice<V>;
    group?: HistoryBatchGroup | null;
    recovery?: AnchorHistoryRecovery | null;
    restores?: EditorDocumentValue<V>;
  }> = {}
) => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const identity = {};
  const attribution = options.attribution ?? historyAttributionOf(batchValue);

  if (attribution) setStepAttribution(identity, attribution);

  const schema = historyReplaySchemaOf(editor);
  const boundaries =
    historyDeleteBoundariesOf(batchValue) ??
    extractDeleteBoundaries(current, batchValue.change, schema.isSetValued);
  const batchWithBoundaries = boundaries
    ? withHistoryDeleteBoundaries(batchValue, boundaries)
    : batchValue;

  const walkedUndos = options.commit
    ? ops.stepBranchTracks(store.undos, options.commit, false)
    : store.undos;
  const nextRedos = options.clearRedos
    ? filterMatchingScopeRedos(
        editor,
        drops,
        store.redos,
        attribution,
        options.commit,
        store.maxDepth
      )
    : options.commit
      ? ops.stepBranchTracks(store.redos, options.commit, false)
      : store.redos;
  const origin = createOrigin(
    editor,
    current,
    batchWithBoundaries.change,
    options.commit,
    options.restores
  );
  const evicted = (walkedUndos?.depth ?? 0) >= store.maxDepth;

  ops.publish(editor, ops.withDrops(store, drops), {
    ...(evicted ? { evictedDepth: true } : {}),
    redos: nextRedos,
    undos: ops.pushBranch(
      walkedUndos,
      batchWithBoundaries,
      current,
      recordHistoryReplay(schema, current, batchWithBoundaries.change, 'undo', {
        ...ops.replayedOf(batchWithBoundaries),
        after: options.restores,
      }),
      store.maxDepth,
      options.group ?? null,
      options.recovery ?? null,
      options.anchorCeiling ?? 0,
      identity,
      options.carets ?? null,
      origin
    ),
  });

  return identity;
};

export const replaceHistoryHead = <V extends Value>(
  editor: Editor<V>,
  batchValue: Batch<V>,
  current: EditorDocumentValue<V>,
  options: Readonly<{
    anchorCeiling?: number;
    attribution?: HistoryStepAttribution;
    carets?: HistoryCarets | null;
    clearRedos?: boolean;
    commit?: HistoryCommitSlice<V>;
    group?: HistoryBatchGroup | null;
    recovery?: AnchorHistoryRecovery | null;
    restores?: EditorDocumentValue<V>;
  }> = {}
) => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const resolved = ops.resolveTop(editor, drops, store.undos);

  if (!resolved) throw new Error('Missing undos history batch.');

  const attribution =
    options.attribution ?? stepAttributionOf(resolved.identity);
  const schema = historyReplaySchemaOf(editor);
  const boundaries = extractDeleteBoundaries(
    current,
    batchValue.change,
    schema.isSetValued
  );
  const batchWithBoundaries = withHistoryDeleteBoundaries(
    batchValue,
    boundaries
  );

  const walkedNext = options.commit
    ? ops.stepBranchTracks(resolved.next, options.commit, false)
    : resolved.next;
  const nextRedos = options.clearRedos
    ? filterMatchingScopeRedos(
        editor,
        drops,
        store.redos,
        attribution,
        options.commit,
        store.maxDepth
      )
    : options.commit
      ? ops.stepBranchTracks(store.redos, options.commit, false)
      : store.redos;
  const mergedOrigin = mergeOrigin(
    editor,
    resolved.origin,
    current,
    batchWithBoundaries.change,
    options.restores
  );

  ops.publish(editor, ops.withDrops(store, drops), {
    redos: nextRedos,
    undos: ops.branch(
      batchWithBoundaries,
      current,
      recordHistoryReplay(schema, current, batchWithBoundaries.change, 'undo', {
        ...ops.replayedOf(batchWithBoundaries),
        after: options.restores,
      }),
      walkedNext,
      null,
      options.group ?? null,
      options.recovery ?? null,
      options.anchorCeiling ?? resolved.anchorCeiling,
      resolved.identity,
      options.carets ?? null,
      null,
      mergedOrigin
    ),
  });
};

export const listHistoryEntries = <V extends Value>(
  editor: Editor<V>,
  stack: HistoryStack,
  filter?: HistoryScopeFilter,
  predicate?: (entry: ResolvedHistoryEntry<V>) => boolean
): readonly HistoryEntrySummary[] => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const { entries } = ops.resolveAll(editor, drops, store[stack]);
  const out: HistoryEntrySummary[] = [];

  for (const entry of entries) {
    if (predicate && !predicate(entry)) continue;

    const attr = stepAttributionOf(entry.identity);

    if (!matchesHistoryScopeFilter(attr, filter)) continue;
    out.push(
      Object.freeze({
        ...(attr?.author !== undefined ? { author: attr.author } : {}),
        id: historyStepId(entry.identity),
        ...(attr?.origin !== undefined ? { origin: attr.origin } : {}),
        ...(attr?.timestamp !== undefined ? { timestamp: attr.timestamp } : {}),
        ...(attr?.txId !== undefined ? { txId: attr.txId } : {}),
      })
    );
  }

  return Object.freeze(out);
};

export const resolveHistoryStackEntries = <V extends Value>(
  editor: Editor<V>,
  stack: HistoryStack
): Readonly<{
  drops: DropSink;
  entries: ReadonlyArray<ResolvedHistoryEntry<V>>;
}> => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const resolved = ops.resolveAll(editor, drops, store[stack]);

  return { drops, entries: resolved.entries };
};

export const isHistoryDepthEvicted = (editor: AnyEditor): boolean =>
  historySelectiveOps().captureHistoryState(editor)?.evictedDepth === true;

const spliceResolvedEntries = <V extends Value>(
  editor: Editor<V>,
  entries: ReadonlyArray<ResolvedHistoryEntry<V>>,
  removedIndices: ReadonlySet<number>,
  maxDepth: number
): HistoryBranch<V> | null => {
  const ops = historySelectiveOps<V>();
  let rebuilt: HistoryBranch<V> | null = null;
  let tailBase: EditorDocumentValue<V> | null = null;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];

    if (removedIndices.has(i)) {
      if (rebuilt && tailBase) {
        let forwardChange: DocumentChange | null = null;

        if (
          !entry.batch.change.empty &&
          jsonEqual(tailBase, entry.replay.record().after)
        ) {
          try {
            forwardChange = entry.batch.change.invert(entry.base);
          } catch {
            forwardChange = null;
          }
        }
        rebuilt =
          forwardChange && !forwardChange.empty
            ? ops.addMapping(rebuilt, {
                after: entry.base,
                change: forwardChange,
                textOnly: ops.isTextOnlyMapping(forwardChange),
              })
            : ops.mappedOnto(editor, rebuilt, tailBase, entry.base);
        tailBase = entry.base;
      }
      continue;
    }

    const nextTail: HistoryBranch<V> | null =
      rebuilt && tailBase
        ? ops.mappedOnto(editor, rebuilt, tailBase, entry.replay.record().after)
        : rebuilt;

    rebuilt = ops.branch(
      entry.batch,
      entry.base,
      entry.replay,
      nextTail,
      null,
      entry.group,
      entry.recovery,
      entry.anchorCeiling,
      entry.identity,
      entry.carets,
      null,
      entry.origin
    );
    tailBase = entry.base;
  }

  return ops.clipBranch(rebuilt, maxDepth);
};

const chainResolvedEntries = <V extends Value>(
  editor: Editor<V>,
  entries: ReadonlyArray<ResolvedHistoryEntry<V>>,
  tail: HistoryBranch<V> | null = null,
  initialTailBase: EditorDocumentValue<V> | null = null
): HistoryBranch<V> | null => {
  const ops = historySelectiveOps<V>();
  let rebuilt: HistoryBranch<V> | null = tail;
  let tailBase: EditorDocumentValue<V> | null = initialTailBase;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    const nextTail: HistoryBranch<V> | null =
      rebuilt && tailBase
        ? ops.mappedOnto(editor, rebuilt, tailBase, entry.replay.record().after)
        : rebuilt;

    rebuilt = ops.branch(
      entry.batch,
      entry.base,
      entry.replay,
      nextTail,
      null,
      entry.group,
      entry.recovery,
      entry.anchorCeiling,
      entry.identity,
      entry.carets,
      null,
      entry.origin
    );
    tailBase = entry.base;
  }

  return rebuilt;
};

const rebuildHistoryBranchAfterSelectiveRemove = <V extends Value>(
  editor: Editor<V>,
  entries: ReadonlyArray<ResolvedHistoryEntry<V>>,
  removedIndices: ReadonlySet<number>,
  commit: HistoryCommitSlice<V>,
  current: EditorDocumentValue<V>,
  maxDepth: number,
  textOnlyMapping: boolean,
  drops: DropSink
): HistoryBranch<V> | null => {
  const ops = historySelectiveOps<V>();
  let maxRemoved = -1;

  for (const idx of removedIndices) {
    if (idx > maxRemoved) maxRemoved = idx;
  }

  if (maxRemoved < 0) {
    const full = spliceResolvedEntries(
      editor,
      entries,
      removedIndices,
      maxDepth
    );
    const walked = full ? ops.stepBranchTracks(full, commit, false) : null;

    return walked && !commit.change.empty
      ? ops.addMapping(walked, {
          after: current,
          change: commit.change,
          textOnly: textOnlyMapping,
        })
      : walked;
  }

  const prefixSlice = entries.slice(0, maxRemoved + 1);
  const olderSlice = entries.slice(maxRemoved + 1);
  const prefixSpliced = spliceResolvedEntries(
    editor,
    prefixSlice,
    removedIndices,
    maxDepth
  );
  const walkedPrefix = prefixSpliced
    ? ops.stepBranchTracks(prefixSpliced, commit, false)
    : null;
  const mappedPrefix =
    walkedPrefix && !commit.change.empty
      ? ops.addMapping(walkedPrefix, {
          after: current,
          change: commit.change,
          textOnly: textOnlyMapping,
        })
      : walkedPrefix;

  if (olderSlice.length === 0) {
    return ops.clipBranch(mappedPrefix, maxDepth);
  }

  const resolvedPrefix = mappedPrefix
    ? ops.resolveAll(editor, drops, mappedPrefix).entries
    : [];
  const tailEntry = resolvedPrefix.at(-1);
  const tailAfter = tailEntry ? tailEntry.replay.record().after : current;
  const firstOlder = olderSlice[0];

  if (!firstOlder || !jsonEqual(tailAfter, firstOlder.base)) {
    const full = spliceResolvedEntries(
      editor,
      entries,
      removedIndices,
      maxDepth
    );
    const walked = full ? ops.stepBranchTracks(full, commit, false) : null;

    return walked && !commit.change.empty
      ? ops.addMapping(walked, {
          after: current,
          change: commit.change,
          textOnly: textOnlyMapping,
        })
      : walked;
  }

  const olderBranch = chainResolvedEntries(editor, olderSlice);

  if (resolvedPrefix.length === 0) {
    return ops.clipBranch(olderBranch, maxDepth);
  }

  return ops.clipBranch(
    chainResolvedEntries(editor, resolvedPrefix, olderBranch, tailAfter),
    maxDepth
  );
};

export const completeSelectiveHistoryAction = <V extends Value>(
  editor: Editor<V>,
  source: HistoryStack,
  destination: HistoryStack,
  removedIndex: number,
  removedIdentity: object,
  oppositeBatch: Batch<V> | null,
  current: EditorDocumentValue<V>,
  commit: HistoryCommitSlice<V>
) => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const { entries } = ops.resolveAll(editor, drops, store[source]);
  const removed = entries[removedIndex];

  if (!removed || removed.identity !== removedIdentity) {
    throw new Error(`Missing selective ${source} history batch.`);
  }

  const nextSource = rebuildHistoryBranchAfterSelectiveRemove(
    editor,
    entries,
    new Set([removedIndex]),
    commit,
    current,
    store.maxDepth,
    ops.isTextOnlyMapping(commit.change),
    drops
  );

  const walkedDest = store[destination]
    ? ops.stepBranchTracks(store[destination], commit, false)
    : null;
  const mappedDest =
    walkedDest && !commit.change.empty
      ? ops.addMapping(walkedDest, {
          after: current,
          change: commit.change,
          textOnly: ops.isTextOnlyMapping(commit.change),
        })
      : walkedDest;

  const hasOpposite =
    oppositeBatch !== null &&
    (!oppositeBatch.change.empty || oppositeBatch.effects.length > 0);
  const pushedOrigin = hasOpposite
    ? createOrigin(editor, current, oppositeBatch.change, commit)
    : null;
  const nextDest = hasOpposite
    ? ops.pushBranch(
        mappedDest,
        oppositeBatch,
        current,
        recordHistoryReplay(
          historyReplaySchemaOf(editor),
          current,
          oppositeBatch.change,
          destination === 'undos' ? 'undo' : 'redo',
          ops.replayedOf(oppositeBatch)
        ),
        store.maxDepth,
        removed.group,
        removed.recovery,
        removed.anchorCeiling,
        removed.identity,
        removed.carets,
        pushedOrigin
      )
    : mappedDest;

  ops.publish(editor, ops.withDrops(store, drops), {
    [destination]: nextDest,
    [source]: nextSource,
  });
};

export const completeSelectiveHistoryRevert = <V extends Value>(
  editor: Editor<V>,
  removedIndices: ReadonlySet<number>,
  oppositeBatch: Batch<V> | null,
  revertAttribution: HistoryStepAttribution | undefined,
  current: EditorDocumentValue<V>,
  commit: HistoryCommitSlice<V>
) => {
  const ops = historySelectiveOps<V>();
  const store = ops.getStore(editor);
  const drops: DropSink = [];
  const { entries } = ops.resolveAll(editor, drops, store.undos);
  const nextUndos = rebuildHistoryBranchAfterSelectiveRemove(
    editor,
    entries,
    removedIndices,
    commit,
    current,
    store.maxDepth,
    false,
    drops
  );

  const walkedRedos = store.redos
    ? ops.stepBranchTracks(store.redos, commit, false)
    : null;
  const mappedRedos =
    walkedRedos && !commit.change.empty
      ? ops.addMapping(walkedRedos, {
          after: current,
          change: commit.change,
          textOnly: false,
        })
      : walkedRedos;

  const hasOpposite =
    oppositeBatch !== null &&
    (!oppositeBatch.change.empty || oppositeBatch.effects.length > 0);
  const identity = {};

  if (revertAttribution) setStepAttribution(identity, revertAttribution);

  const nextRedos = hasOpposite
    ? ops.pushBranch(
        mappedRedos,
        oppositeBatch,
        current,
        recordHistoryReplay(
          historyReplaySchemaOf(editor),
          current,
          oppositeBatch.change,
          'redo',
          ops.replayedOf(oppositeBatch)
        ),
        store.maxDepth,
        null,
        null,
        0,
        identity,
        null,
        createOrigin(editor, current, oppositeBatch.change, commit)
      )
    : mappedRedos;

  ops.publish(editor, ops.withDrops(store, drops), {
    redos: nextRedos,
    undos: nextUndos,
  });
};
