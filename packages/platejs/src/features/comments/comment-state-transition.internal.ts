import {
  type Anchor,
  type Editor,
  type EditorCommit,
  type EditorUpdateTransaction,
  RangeApi,
  type Range,
} from '../../core';
import {
  type AnchorValue,
  type HistoryRangeAnchor,
  type ReadonlyAnchor,
  resolveStoredAnchor,
  type RuntimeAnyEditor,
  runEditorObserver,
  withStoredAuthoredRead,
} from '../../facade';
import type {
  CommentAnchor,
  CommentRootStream,
} from '../../internal/comments/comment-anchor.internal';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';
import type {
  CommentMutationResult,
  CommentOperation,
  CommentResolution,
  CommentsSnapshot,
  CommentThread,
} from './BaseCommentsPlugin';
import type { UnresolvedAnchorIndex } from './comment-unresolved-index.internal';

export type CommentCreationHistoryTransition = Readonly<{
  anchorId: number | null;
  attachment: HistoryRangeAnchor | null;
  hadAnchor: boolean;
  lastEncodedAnchor?: CommentAnchor | null;
  messageId: string;
  previous: CommentThread | null;
  value: CommentThread | null;
}>;

export type CommentResolutionHistoryTransition = Readonly<{
  direction: 'redo' | 'undo';
  previous: CommentResolution;
  threadId: string;
  value: CommentResolution;
}>;

export type CommentHistoryStep =
  | Readonly<{ kind: 'creation'; step: CommentCreationHistoryTransition }>
  | Readonly<{ kind: 'resolution'; step: CommentResolutionHistoryTransition }>;

export type RecordCommentHistoryStep = (
  commandEditor: RuntimeAnyEditor,
  record: CommentHistoryStep,
  update?: (tx: EditorUpdateTransaction) => void
) => Readonly<{ reason?: string; status: string }> | null;

export type PendingComposer = {
  activateHandoff?: () => void;
  anchor: Anchor<Range>;
  excerpt: string;
  id: string;
};

export type CommentRuntimeState = {
  anchors: Map<string, Anchor<Range>>;
  composer: PendingComposer | null;
  destroyed: boolean;
  generations: Map<string, number>;
  lastEncodedAnchors: Map<string, CommentAnchor>;
  lastLiveRanges: Map<string, Range>;
  orphans: Map<string, Anchor<Range>>;
  queues: Map<string, Promise<void>>;
  snapshot: CommentsSnapshot;
  threads: Map<string, CommentThread>;
  trackedAnchorIds: WeakMap<ReadonlyAnchor<AnchorValue>, string>;
  unresolvedAnchors: UnresolvedAnchorIndex;
};

export type CommentTransitionContext = Readonly<{
  anchorAt: (range: Range) => Anchor<Range>;
  editor: Editor;
  encodeLiveRange: (
    range: Range,
    readRevision?: () => string
  ) => CommentAnchor | null;
  encodeStoredRange: (range: Range, revision: string) => CommentAnchor | null;
  hasAttachedLiveAnchor: (anchor: Anchor<Range> | undefined) => boolean;
  onClearAnchor?: (id: string) => void;
  pruneActiveId: (id: string) => void;
  publish: (changes?: { threads?: readonly string[] }) => void;
  rebuildSnapshot: (options?: { handoff?: boolean }) => void;
  recordHistoryStep: RecordCommentHistoryStep;
  refreshIds: (ids: readonly string[]) => void;
  refreshViews: (ids?: readonly string[]) => () => void;
  releaseIfUnheld: (id: string, anchor: Anchor<Range> | undefined) => void;
  resolveAnchorPayload: (
    rawAnchor: CommentAnchor,
    options: Readonly<{
      allowFuzzy?: boolean;
      allowTier3: boolean;
      currentRevision?: string;
      restrictToElementId?: string;
      stream?: CommentRootStream | null;
      streamCache?: Map<string, CommentRootStream | null>;
    }>
  ) => Readonly<{ encoded: CommentAnchor; range: Range }> | null;
  state: CommentRuntimeState;
  syncSource: () => void;
  trackLiveRange: (id: string, anchor: Anchor<Range>) => void;
}>;

export type CommentStorageCommitInput = Readonly<{
  activateHandoff?: () => void;
  afterWrite?: (canonical: CommentThread | null) => void;
  anchor?: Anchor<Range>;
  anchorRange?: Range;
  canonical: CommentThread | null;
  commandEditor: RuntimeAnyEditor;
  createHistoryStep?: (canonical: CommentThread) => CommentHistoryStep | null;
  encodedAnchor?: CommentAnchor | null;
  id: string;
  operation: CommentOperation;
  previous: CommentThread | null;
  unresolvedAnchor?: CommentAnchor | null;
}>;

export type CommentStorageAdapter = Readonly<{
  clearAnchorCache?: (id: string) => void;
  commit: (input: CommentStorageCommitInput) => CommentMutationResult;
  consumeOwnRecordWrite?: (commit: EditorCommit) => boolean;
  destroy?: () => void;
  hasCommitDeltas?: (
    commit: EditorCommit,
    isOwnRecordWrite: boolean,
    isSnapshotCommit: boolean,
    isReplaceCommit: boolean
  ) => boolean;
  initializeFromRecords?: () => boolean;
  observeOwnRecordGuard?: (commit: EditorCommit) => (() => void) | undefined;
  reconcileCommit?: (
    commit: EditorCommit,
    options: Readonly<{
      ensureTx: () => StagedCommentTransition;
      isReplaceCommit: boolean;
      isSnapshotCommit: boolean;
      readRevision: () => string;
      snapshotDetachedIds: ReadonlySet<string>;
      streamCache: Map<string, CommentRootStream | null>;
    }>
  ) => void;
  refreshAnchorsAfterLocalEdit?: (
    commit: EditorCommit,
    options: Readonly<{
      changedLiveAnchorIds: ReadonlySet<string>;
      isOwnRecordWrite: boolean;
      isReplaceCommit: boolean;
      isSnapshotCommit: boolean;
      reverifiedLiveIds: ReadonlySet<string>;
    }>
  ) => void;
  storedRevision: () => string;
}>;

export type CommentThreadTransition =
  | Readonly<{
      activateHandoff?: () => void;
      afterWrite?: () => void;
      anchor?: Anchor<Range> | null;
      anchorRange?: Range;
      anchorTouched?: boolean;
      clearOrphan?: boolean;
      encodedAnchor?: CommentAnchor | null;
      id: string;
      kind: 'upsert';
      retireComposer?: boolean;
      thread: CommentThread;
      unresolvedAnchor?: CommentAnchor | null;
    }>
  | Readonly<{
      anchor?: Anchor<Range> | null;
      anchorRange?: Range;
      anchorTouched?: boolean;
      clearOrphan?: boolean;
      encodedAnchor?: CommentAnchor | null;
      id: string;
      kind: 'anchor';
      orphan?: Anchor<Range> | null;
      unresolvedAnchor?: CommentAnchor | null;
    }>
  | Readonly<{
      afterWrite?: () => void;
      bumpGeneration?: boolean;
      clearOrphan?: boolean;
      id: string;
      kind: 'delete';
    }>;

type PriorThreadState = Readonly<{
  anchor: Anchor<Range> | undefined;
  lastEncoded: CommentAnchor | undefined;
  lastLiveRange: Range | undefined;
  orphan: Anchor<Range> | undefined;
  thread: CommentThread | undefined;
  unresolved: CommentAnchor | undefined;
}>;

export type StagedCommentTransition = {
  addedAnchors: Map<Anchor<Range>, string>;
  afterWrites: Array<() => void>;
  anchorsChangedIds: Set<string>;
  announce: () => void;
  bumpGenerationIds: Set<string>;
  changedIds: Set<string>;
  clearedAnchorIds: Set<string>;
  displacedAnchors: Array<Readonly<{ anchor: Anchor<Range>; id: string }>>;
  finalized: boolean;
  handoff: boolean;
  handoffCallbacks: Array<Readonly<{ cb: () => void; id: string }>>;
  hasChanges: boolean;
  idsToPrune: Set<string>;
  prevComposer: PendingComposer | null;
  prevOrphans: Array<readonly [string, Anchor<Range>]> | null;
  prevSnapshot: CommentsSnapshot;
  prevUnresolved: Array<readonly [string, CommentAnchor]> | null;
  priorById: Map<string, PriorThreadState>;
  visibilityChangedIds: Set<string>;
};

const NOOP = () => {};

const applyOptionalMap = <V>(
  map: { delete: (k: string) => unknown; set: (k: string, v: V) => unknown },
  id: string,
  value: V | null | undefined
) => {
  if (value === undefined) return;
  if (value !== null) map.set(id, value);
  else map.delete(id);
};

const restoreOptionalMap = <V>(
  map: { delete: (k: string) => unknown; set: (k: string, v: V) => unknown },
  id: string,
  value: V | undefined
) => {
  if (value !== undefined) map.set(id, value);
  else map.delete(id);
};

export const readAttachedStoredRange = (
  editor: Editor,
  anchor: Anchor<Range>
): Range | null =>
  withStoredAuthoredRead(editor, () => {
    const resolved = resolveStoredAnchor(anchor);
    return resolved && !editor.read.ranges.isEmpty(resolved) ? resolved : null;
  });

export const buildStorageMutationTransition = (
  input: CommentStorageCommitInput,
  afterWrite?: () => void
): CommentThreadTransition =>
  input.canonical
    ? {
        activateHandoff: input.activateHandoff,
        afterWrite,
        ...(input.anchor
          ? { anchor: input.anchor, unresolvedAnchor: null }
          : input.anchorRange
            ? { anchorRange: input.anchorRange, unresolvedAnchor: null }
            : {}),
        ...(input.unresolvedAnchor !== undefined
          ? { unresolvedAnchor: input.unresolvedAnchor }
          : {}),
        ...(input.encodedAnchor ? { encodedAnchor: input.encodedAnchor } : {}),
        id: input.id,
        kind: 'upsert',
        thread: input.canonical,
      }
    : {
        afterWrite,
        clearOrphan: false,
        id: input.id,
        kind: 'delete',
      };

/** Shared incoming range/non-range anchor reconciliation used by both CRDT reconcile and external applyRemote. */
export const resolveIncomingThreadAnchor = (
  ctx: CommentTransitionContext,
  options: {
    checkLiveReanchor?: () => boolean;
    id: string;
    matchingComposerAnchor?: Anchor<Range>;
    onRawAnchorFailed?: () => void;
    onRawAnchorObserved?: (anchor: CommentAnchor) => void;
    previousAnchor: Anchor<Range> | undefined;
    previousOrphan: Anchor<Range> | undefined;
    promoteLiveFallback?: boolean;
    rawAnchor: CommentAnchor | null | undefined;
    readRevision: () => string;
    skipIfDetached?: boolean;
    streamCache: Map<string, CommentRootStream | null>;
    targetType: CommentThread['target']['type'];
  }
) => {
  const {
    checkLiveReanchor,
    id,
    matchingComposerAnchor,
    onRawAnchorFailed,
    onRawAnchorObserved,
    previousAnchor,
    previousOrphan,
    promoteLiveFallback = false,
    rawAnchor,
    readRevision,
    skipIfDetached = false,
    streamCache,
    targetType,
  } = options;
  const { editor, state } = ctx;
  let anchor: Anchor<Range> | null | undefined;
  let anchorTouched = false;
  let clearOrphan = false;
  let encodedAnchor: CommentAnchor | null | undefined;
  let unresolvedAnchor: CommentAnchor | null | undefined;

  if (targetType !== 'range') {
    if (previousAnchor || previousOrphan || state.unresolvedAnchors.has(id)) {
      return {
        anchor: null as Anchor<Range> | null,
        anchorTouched: true,
        clearOrphan: true,
        encodedAnchor: null as CommentAnchor | null,
        unresolvedAnchor: null as CommentAnchor | null,
      };
    }
    return {
      anchor,
      anchorTouched,
      clearOrphan,
      encodedAnchor,
      unresolvedAnchor,
    };
  }
  if (skipIfDetached) {
    return {
      anchor,
      anchorTouched,
      clearOrphan,
      encodedAnchor,
      unresolvedAnchor,
    };
  }

  if (ctx.hasAttachedLiveAnchor(previousAnchor)) {
    clearOrphan = true;
    unresolvedAnchor = null;
    if (rawAnchor && checkLiveReanchor?.()) {
      const resolved = ctx.resolveAnchorPayload(rawAnchor, {
        allowTier3: false,
        currentRevision: readRevision(),
        streamCache,
      });
      if (resolved) {
        onRawAnchorObserved?.(rawAnchor);
        const currentRange = previousAnchor
          ? withStoredAuthoredRead(editor, () =>
              resolveStoredAnchor(previousAnchor)
            )
          : null;
        if (!currentRange || !RangeApi.equals(currentRange, resolved.range)) {
          anchor = ctx.anchorAt(resolved.range);
          anchorTouched = true;
        }
        encodedAnchor = resolved.encoded;
      } else {
        onRawAnchorFailed?.();
      }
    }
    return {
      anchor,
      anchorTouched,
      clearOrphan,
      encodedAnchor,
      unresolvedAnchor,
    };
  }

  const promotedLiveAnchor = promoteLiveFallback
    ? ctx.hasAttachedLiveAnchor(previousOrphan)
      ? previousOrphan
      : ctx.hasAttachedLiveAnchor(matchingComposerAnchor)
        ? matchingComposerAnchor
        : undefined
    : undefined;
  const preservedCollapsedAnchor =
    previousAnchor ?? previousOrphan ?? matchingComposerAnchor;

  if (promotedLiveAnchor) {
    clearOrphan = true;
    unresolvedAnchor = null;
    anchor = promotedLiveAnchor;
    if (rawAnchor && !state.lastEncodedAnchors.has(id)) {
      encodedAnchor = rawAnchor;
    }
    anchorTouched = true;
  } else if (rawAnchor) {
    onRawAnchorObserved?.(rawAnchor);
    clearOrphan = true;
    const resolved = ctx.resolveAnchorPayload(rawAnchor, {
      allowTier3: !preservedCollapsedAnchor,
      currentRevision: readRevision(),
      streamCache,
    });
    if (resolved) {
      unresolvedAnchor = null;
      anchor = ctx.anchorAt(resolved.range);
      encodedAnchor = resolved.encoded;
      anchorTouched = true;
    } else {
      anchor = preservedCollapsedAnchor ?? null;
      if (!isEqual(state.unresolvedAnchors.get(id), rawAnchor)) {
        unresolvedAnchor = rawAnchor;
        anchorTouched = true;
      } else if (anchor !== (previousAnchor ?? null)) {
        anchorTouched = true;
      }
    }
  } else if (
    promoteLiveFallback &&
    preservedCollapsedAnchor &&
    preservedCollapsedAnchor !== previousAnchor
  ) {
    clearOrphan = true;
    unresolvedAnchor = null;
    anchor = preservedCollapsedAnchor;
    anchorTouched = true;
  }

  return {
    anchor,
    anchorTouched,
    clearOrphan,
    encodedAnchor,
    unresolvedAnchor,
  };
};

export const beginTransition = (
  ctx: CommentTransitionContext
): StagedCommentTransition => ({
  addedAnchors: new Map(),
  afterWrites: [],
  anchorsChangedIds: new Set(),
  announce: NOOP,
  bumpGenerationIds: new Set(),
  changedIds: new Set(),
  clearedAnchorIds: new Set(),
  displacedAnchors: [],
  finalized: false,
  handoff: false,
  handoffCallbacks: [],
  hasChanges: false,
  idsToPrune: new Set(),
  prevComposer: ctx.state.composer,
  prevOrphans:
    ctx.state.orphans.size > 0 ? [...ctx.state.orphans.entries()] : null,
  prevSnapshot: ctx.state.snapshot,
  prevUnresolved:
    ctx.state.unresolvedAnchors.size() > 0
      ? (() => {
          const entries: Array<readonly [string, CommentAnchor]> = [];
          ctx.state.unresolvedAnchors.forEach((anchor, id) => {
            entries.push([id, anchor]);
          });
          return entries;
        })()
      : null,
  priorById: new Map(),
  visibilityChangedIds: new Set(),
});

export const stageTransitionEntry = (
  ctx: CommentTransitionContext,
  tx: StagedCommentTransition,
  entry: CommentThreadTransition
): void => {
  const { state } = ctx;
  const { id } = entry;

  if (!tx.priorById.has(id)) {
    tx.priorById.set(id, {
      anchor: state.anchors.get(id),
      lastEncoded: state.lastEncodedAnchors.get(id),
      lastLiveRange: state.lastLiveRanges.get(id),
      orphan: state.orphans.get(id),
      thread: state.threads.get(id),
      unresolved: state.unresolvedAnchors.get(id),
    });
  }

  const prevThread = state.threads.get(id);
  const prevAnchor = state.anchors.get(id);
  const prevOrphan = state.orphans.get(id);
  const prevUnresolved = state.unresolvedAnchors.get(id);

  if (entry.kind === 'upsert' || entry.kind === 'anchor') {
    if (entry.kind === 'upsert') {
      state.threads.set(id, entry.thread);
    }

    if (entry.anchor !== undefined) {
      if (entry.anchor !== null) {
        state.anchors.set(id, entry.anchor);
        ctx.trackLiveRange(id, entry.anchor);
        tx.addedAnchors.set(entry.anchor, id);
        tx.clearedAnchorIds.delete(id);
      } else {
        state.anchors.delete(id);
      }
    } else if (entry.anchorRange !== undefined) {
      const live = ctx.anchorAt(entry.anchorRange);
      state.anchors.set(id, live);
      ctx.trackLiveRange(id, live);
      tx.addedAnchors.set(live, id);
      tx.clearedAnchorIds.delete(id);
    }
    if (entry.kind === 'anchor' && entry.orphan !== undefined) {
      if (entry.orphan !== null) {
        state.orphans.set(id, entry.orphan);
        ctx.trackLiveRange(id, entry.orphan);
        tx.addedAnchors.set(entry.orphan, id);
      } else {
        state.orphans.delete(id);
      }
    } else if (
      entry.kind === 'upsert' ? entry.clearOrphan !== false : entry.clearOrphan
    ) {
      state.orphans.delete(id);
    }
    applyOptionalMap(state.unresolvedAnchors, id, entry.unresolvedAnchor);
    applyOptionalMap(state.lastEncodedAnchors, id, entry.encodedAnchor);
    if (!state.anchors.has(id) && !state.orphans.has(id)) {
      state.lastLiveRanges.delete(id);
    }
    if (
      (entry.anchor === null && prevAnchor !== undefined) ||
      ((entry.anchor === null ||
        (entry.kind === 'anchor' &&
          (Boolean(entry.clearOrphan) || entry.orphan === null))) &&
        !state.anchors.has(id) &&
        !state.orphans.has(id) &&
        !state.unresolvedAnchors.has(id))
    ) {
      tx.clearedAnchorIds.add(id);
    }

    if (entry.kind === 'upsert') {
      const retiredComposer =
        entry.retireComposer !== false && state.composer?.id === id
          ? state.composer
          : null;
      if (retiredComposer) {
        state.composer = null;
        tx.handoff = true;
        tx.displacedAnchors.push({ anchor: retiredComposer.anchor, id });
        const handoffCb =
          entry.activateHandoff ?? retiredComposer.activateHandoff;
        if (handoffCb) tx.handoffCallbacks.push({ cb: handoffCb, id });
      }
    }

    const nextAnchor = state.anchors.get(id);
    const nextOrphan = state.orphans.get(id);
    if (prevAnchor && prevAnchor !== nextAnchor) {
      tx.displacedAnchors.push({ anchor: prevAnchor, id });
    }
    if (prevOrphan && nextOrphan !== prevOrphan) {
      tx.displacedAnchors.push({ anchor: prevOrphan, id });
    }

    const orphanChanged = prevOrphan !== nextOrphan;
    const anchorChanged =
      Boolean(entry.anchorTouched) ||
      prevAnchor !== nextAnchor ||
      orphanChanged ||
      !isEqual(prevUnresolved, state.unresolvedAnchors.get(id));

    if (anchorChanged) tx.anchorsChangedIds.add(id);

    if (entry.kind === 'upsert') {
      const { thread } = entry;
      const visibilityChanged =
        !prevThread ||
        Boolean(prevThread.resolution) !== Boolean(thread.resolution);

      tx.changedIds.add(id);
      if (visibilityChanged) tx.visibilityChangedIds.add(id);
      if (thread.resolution) tx.idsToPrune.add(id);
      else tx.idsToPrune.delete(id);
      if (entry.afterWrite) tx.afterWrites.push(entry.afterWrite);
    }
    return;
  }

  const hadThread = state.threads.delete(id);
  state.anchors.delete(id);
  if (entry.clearOrphan) state.orphans.delete(id);
  if (!state.orphans.has(id)) {
    state.lastLiveRanges.delete(id);
    state.unresolvedAnchors.delete(id);
    state.lastEncodedAnchors.delete(id);
    tx.clearedAnchorIds.add(id);
  }
  if (prevAnchor) tx.displacedAnchors.push({ anchor: prevAnchor, id });
  if (entry.clearOrphan && prevOrphan) {
    tx.displacedAnchors.push({ anchor: prevOrphan, id });
  }
  if (entry.bumpGeneration !== false) tx.bumpGenerationIds.add(id);

  const hadUnresolvedRemoved =
    prevUnresolved !== undefined && !state.unresolvedAnchors.has(id);
  const anchorChanged =
    prevAnchor !== undefined ||
    (Boolean(entry.clearOrphan) && prevOrphan !== undefined) ||
    hadUnresolvedRemoved;

  if (hadThread || prevAnchor || prevOrphan || hadUnresolvedRemoved) {
    tx.changedIds.add(id);
  }
  if (hadThread) tx.visibilityChangedIds.add(id);
  if (anchorChanged) tx.anchorsChangedIds.add(id);
  tx.idsToPrune.add(id);
  if (entry.afterWrite) tx.afterWrites.push(entry.afterWrite);
};

const finalizeStagedTransition = (
  ctx: CommentTransitionContext,
  tx: StagedCommentTransition
): StagedCommentTransition => {
  if (tx.finalized) return tx;
  tx.finalized = true;

  if (
    tx.changedIds.size === 0 &&
    tx.anchorsChangedIds.size === 0 &&
    tx.visibilityChangedIds.size === 0 &&
    tx.idsToPrune.size === 0 &&
    !tx.handoff
  ) {
    tx.hasChanges = false;
    return tx;
  }

  tx.hasChanges = true;
  ctx.rebuildSnapshot({ handoff: tx.handoff });

  if (tx.anchorsChangedIds.size > 0) {
    ctx.syncSource();
    const refreshedIds =
      tx.visibilityChangedIds.size > 0
        ? [...new Set([...tx.anchorsChangedIds, ...tx.visibilityChangedIds])]
        : [...tx.anchorsChangedIds];
    const announceViews = ctx.refreshViews(refreshedIds);
    const visOnlyIds = [...tx.visibilityChangedIds].filter(
      (id) => !tx.anchorsChangedIds.has(id)
    );
    tx.announce =
      visOnlyIds.length > 0
        ? () => {
            announceViews();
            ctx.refreshIds(visOnlyIds);
          }
        : announceViews;
  } else if (tx.visibilityChangedIds.size > 0) {
    const visIds = [...tx.visibilityChangedIds];
    tx.announce = () => ctx.refreshIds(visIds);
  }
  return tx;
};

export const stageTransition = (
  ctx: CommentTransitionContext,
  entries: readonly CommentThreadTransition[]
): StagedCommentTransition => {
  const tx = beginTransition(ctx);
  for (const entry of entries) stageTransitionEntry(ctx, tx, entry);
  return finalizeStagedTransition(ctx, tx);
};

export const rollbackTransition = (
  ctx: CommentTransitionContext,
  tx: StagedCommentTransition
): void => {
  const { state } = ctx;
  for (const [anchor, id] of tx.addedAnchors) {
    const prior = tx.priorById.get(id);
    if (anchor !== prior?.anchor && anchor !== prior?.orphan) {
      state.trackedAnchorIds.delete(anchor);
    }
  }
  let threadDeleted = false;
  for (const [id, prior] of tx.priorById) {
    if (prior.thread !== undefined && !state.threads.has(id)) {
      threadDeleted = true;
    }
    restoreOptionalMap(state.threads, id, prior.thread);
    restoreOptionalMap(state.anchors, id, prior.anchor);
    if (prior.anchor) state.trackedAnchorIds.set(prior.anchor, id);
    if (tx.prevOrphans === null) {
      restoreOptionalMap(state.orphans, id, prior.orphan);
      if (prior.orphan) state.trackedAnchorIds.set(prior.orphan, id);
    }
    if (tx.prevUnresolved === null) {
      restoreOptionalMap(state.unresolvedAnchors, id, prior.unresolved);
    }
    restoreOptionalMap(state.lastEncodedAnchors, id, prior.lastEncoded);
    restoreOptionalMap(state.lastLiveRanges, id, prior.lastLiveRange);
  }
  if (
    threadDeleted &&
    tx.prevSnapshot.threadIds.length === state.threads.size
  ) {
    const ordered: Array<readonly [string, CommentThread]> = [];
    for (const id of tx.prevSnapshot.threadIds) {
      const thread = state.threads.get(id);
      if (thread) ordered.push([id, thread]);
    }
    if (ordered.length === state.threads.size) {
      state.threads.clear();
      for (const [id, thread] of ordered) state.threads.set(id, thread);
    }
  }
  if (tx.prevOrphans !== null) {
    state.orphans.clear();
    for (const [id, anchor] of tx.prevOrphans) {
      state.orphans.set(id, anchor);
      state.trackedAnchorIds.set(anchor, id);
    }
  }
  if (tx.prevUnresolved !== null) {
    state.unresolvedAnchors.clear();
    for (const [id, anchor] of tx.prevUnresolved) {
      state.unresolvedAnchors.set(id, anchor);
    }
  }
  state.composer = tx.prevComposer;
  state.snapshot = tx.prevSnapshot;
  for (const [anchor, id] of tx.addedAnchors) {
    const prior = tx.priorById.get(id);
    if (anchor !== prior?.anchor && anchor !== prior?.orphan) {
      ctx.releaseIfUnheld(id, anchor);
    }
  }
  if (tx.anchorsChangedIds.size > 0) {
    ctx.syncSource();
    ctx.refreshViews([...tx.anchorsChangedIds]);
  }
};

export const commitTransition = (
  ctx: CommentTransitionContext,
  tx: StagedCommentTransition
): void => {
  if (!tx.finalized) finalizeStagedTransition(ctx, tx);
  const { state } = ctx;
  for (const id of tx.clearedAnchorIds) ctx.onClearAnchor?.(id);
  for (const id of tx.bumpGenerationIds) {
    if (state.queues.has(id)) {
      state.generations.set(id, (state.generations.get(id) ?? 0) + 1);
    } else {
      state.generations.delete(id);
    }
  }
  for (const { anchor, id } of tx.displacedAnchors) {
    ctx.releaseIfUnheld(id, anchor);
  }
  for (const { cb, id } of tx.handoffCallbacks) {
    const current = state.threads.get(id);
    if (current && !current.resolution) {
      runEditorObserver(ctx.editor, 'after-commit', cb, 'comments');
    }
  }
  for (const afterWrite of tx.afterWrites) {
    runEditorObserver(ctx.editor, 'after-commit', afterWrite, 'comments');
  }
  for (const id of new Set([...tx.idsToPrune, ...tx.changedIds])) {
    const current = state.threads.get(id);
    if (!current || current.resolution) ctx.pruneActiveId(id);
  }
  if (tx.hasChanges) {
    tx.announce();
    ctx.publish(tx.changedIds.size > 0 ? { threads: [...tx.changedIds] } : {});
  }
};
