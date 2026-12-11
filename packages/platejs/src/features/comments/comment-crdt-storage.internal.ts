import {
  type Editor,
  type EditorCommit,
  type EditorJsonValue,
  type EditorUpdateTransaction,
  fractionalKeyBetween,
  type NamedRootKey,
  nanoid,
  type NodeKey,
  RangeApi,
} from '../../core';
import {
  isProposeOnlyView,
  resolveStoredAnchor,
  withStoredAuthoredRead,
} from '../../facade';
import {
  type CommentAnchor,
  type CommentRootStream,
  commentAnchorStillResolves,
} from '../../internal/comments/comment-anchor.internal';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';
import type {
  CommentMessage,
  CommentMutationResult,
  CommentThread,
} from './BaseCommentsPlugin';
import {
  buildMessageRecord,
  buildThreadRecord,
  commentMessagesByThreadIndex,
  commentMessagesRecordSet,
  commentThreadsRecordSet,
  computeContentRevision,
  encodeMessageRecordKey,
  encodeThreadGenerationKey,
  LOCAL_COMMENT_RECORD_WRITE,
  materializeThreadFromRecords,
  nextMessageOrder,
  nextThreadOrder,
  readRefusalCode,
} from './comment-records.internal';
import {
  buildStorageMutationTransition,
  type CommentStorageAdapter,
  type CommentStorageCommitInput,
  type CommentTransitionContext,
  commitTransition,
  readAttachedStoredRange,
  resolveIncomingThreadAnchor,
  rollbackTransition,
  type StagedCommentTransition,
  stageTransition,
  stageTransitionEntry,
} from './comment-state-transition.internal';

type MessageRecordWrite = Readonly<{
  key: string;
  payload: ReturnType<typeof buildMessageRecord>;
}>;

const buildOrderedMessageWrites = (
  threadId: string,
  generation: string,
  messages: readonly CommentMessage[],
  initialOrder: string | null,
  readFirstOrder: (() => string) | null,
  addedKeys: string[]
) => {
  const writes: MessageRecordWrite[] = [];
  let lastOrder = initialOrder;
  for (const msg of messages) {
    const order =
      lastOrder !== null || !readFirstOrder
        ? fractionalKeyBetween(lastOrder, null)
        : readFirstOrder();
    lastOrder = order;
    const key = encodeMessageRecordKey(threadId, generation, msg.id);
    addedKeys.push(key);
    writes.push({
      key,
      payload: buildMessageRecord(threadId, generation, msg, order),
    });
  }
  return { lastOrder, writes };
};

export const createCrdtCommentStorage = (
  ctx: CommentTransitionContext
): CommentStorageAdapter => {
  const { editor, state } = ctx;

  const activeWriteAttempts = new Map<symbol, { admitted: boolean }>();
  let activeProposeOnlyAttempt: { admitted: boolean } | null = null;
  const crdtThreadIds = new Set<string>();
  const threadGenerations = new Map<string, string>();
  const messageThreadIds = new Map<string, string>();
  // Last CRDT thread-record anchor observed or written locally so metadata updates skip re-resolution.
  const lastReconciledCrdtAnchors = new Map<string, CommentAnchor>();

  const storedRevision = () =>
    withStoredAuthoredRead(editor, () => computeContentRevision(editor));

  const initializeFromRecords = (): boolean => {
    const existingCrdtThreads = editor.read.records.ordered(
      commentThreadsRecordSet
    );
    if (existingCrdtThreads.length === 0) return false;

    state.threads.clear();
    const streamCache = new Map<string, CommentRootStream | null>();
    const revision = storedRevision();

    for (const [entryId] of existingCrdtThreads) {
      const materialized = materializeThreadFromRecords(editor, entryId);
      if (!materialized) continue;
      const {
        anchor: rawAnchor,
        generation,
        messageRecordKeys,
        thread,
      } = materialized;
      crdtThreadIds.add(thread.id);
      threadGenerations.set(thread.id, generation);
      for (const key of messageRecordKeys) messageThreadIds.set(key, thread.id);
      state.threads.set(thread.id, thread);
      if (thread.target.type === 'range' && rawAnchor) {
        lastReconciledCrdtAnchors.set(thread.id, rawAnchor);
        const resolved = ctx.resolveAnchorPayload(rawAnchor, {
          allowTier3: true,
          currentRevision: revision,
          streamCache,
        });
        if (resolved) {
          const live = ctx.anchorAt(resolved.range);
          state.anchors.set(thread.id, live);
          ctx.trackLiveRange(thread.id, live);
          state.lastEncodedAnchors.set(thread.id, resolved.encoded);
        } else {
          state.unresolvedAnchors.set(thread.id, rawAnchor);
        }
      }
    }
    ctx.rebuildSnapshot();
    return true;
  };

  const commitMutation = (
    input: CommentStorageCommitInput
  ): CommentMutationResult => {
    const {
      afterWrite,
      canonical,
      commandEditor,
      createHistoryStep,
      encodedAnchor,
      id,
      operation,
      previous,
    } = input;

    const existingRec = editor.read.records.get(commentThreadsRecordSet, id);
    let nextGeneration = threadGenerations.get(id);
    let nextCrdtTracked = crdtThreadIds.has(id);
    const addedMessageKeys: string[] = [];
    const droppedMessageKeys: string[] = [];
    let hasRecordOps = false;
    let applyCrdtOps: (tx: EditorUpdateTransaction) => void = () => {};

    const currentAnchorForThread = (
      source: CommentThread
    ): CommentAnchor | null => {
      if (source.target.type !== 'range') return null;
      if (encodedAnchor) return encodedAnchor;
      const live = state.anchors.get(source.id);
      const range = live ? readAttachedStoredRange(editor, live) : null;
      if (range) {
        const encoded = ctx.encodeStoredRange(range, storedRevision());
        if (encoded) return encoded;
      }
      return (
        state.lastEncodedAnchors.get(source.id) ??
        state.unresolvedAnchors.get(source.id) ??
        null
      );
    };

    if (canonical === null) {
      if (existingRec) {
        hasRecordOps = true;
        const dropGen = existingRec.generation;
        const keysToDrop = new Set<string>(
          editor.read.index(
            commentMessagesByThreadIndex,
            encodeThreadGenerationKey(id, dropGen)
          )
        );
        for (const msg of previous?.messages ?? []) {
          keysToDrop.add(encodeMessageRecordKey(id, dropGen, msg.id));
        }
        droppedMessageKeys.push(...keysToDrop);
        applyCrdtOps = (tx) => {
          for (const key of keysToDrop) {
            if (editor.read.records.has(commentMessagesRecordSet, key)) {
              tx.records.drop(commentMessagesRecordSet, key);
            }
          }
          tx.records.drop(commentThreadsRecordSet, id);
        };
      }
      nextCrdtTracked = false;
      nextGeneration = undefined;
    } else if (operation === 'createThread') {
      hasRecordOps = true;
      // Mint a fresh generation on every create/redo so stale offline replies from a deleted generation never resurrect.
      const generation = nanoid();
      const threadPayload = buildThreadRecord(
        canonical,
        encodedAnchor,
        nextThreadOrder(editor),
        generation
      );
      const { writes } = buildOrderedMessageWrites(
        id,
        generation,
        canonical.messages,
        null,
        null,
        addedMessageKeys
      );
      nextGeneration = generation;
      nextCrdtTracked = true;
      applyCrdtOps = (tx) => {
        tx.records.put(commentThreadsRecordSet, id, threadPayload);
        for (const item of writes) {
          tx.records.put(commentMessagesRecordSet, item.key, item.payload);
        }
      };
    } else if (previous) {
      hasRecordOps = true;
      const needsMaterialize = !existingRec;
      const generation = existingRec?.generation ?? nextGeneration ?? 'seed';
      const seedThreadPayload = needsMaterialize
        ? buildThreadRecord(
            previous,
            currentAnchorForThread(previous),
            nextThreadOrder(editor),
            generation
          )
        : null;
      const seeded = needsMaterialize
        ? buildOrderedMessageWrites(
            id,
            generation,
            previous.messages,
            null,
            null,
            addedMessageKeys
          )
        : { lastOrder: null, writes: [] as MessageRecordWrite[] };

      const prevMsgsById = new Map(previous.messages.map((m) => [m.id, m]));
      const nextMsgsById = new Map(canonical.messages.map((m) => [m.id, m]));

      const threadSet: {
        anchor?: EditorJsonValue;
        data?: EditorJsonValue;
        excerpt?: string;
        resolution?: EditorJsonValue;
      } = {};
      const threadUnset: Array<'data' | 'resolution'> = [];
      if (!isEqual(previous.resolution, canonical.resolution)) {
        if (canonical.resolution === null) threadUnset.push('resolution');
        else threadSet.resolution = canonical.resolution;
      }
      if (!isEqual(previous.data, canonical.data)) {
        if (canonical.data === undefined) threadUnset.push('data');
        else threadSet.data = canonical.data;
      }
      if (previous.excerpt !== canonical.excerpt) {
        threadSet.excerpt = canonical.excerpt;
      }
      if (
        !needsMaterialize &&
        canonical.target.type === 'range' &&
        encodedAnchor &&
        !isEqual(existingRec.anchor, encodedAnchor)
      ) {
        threadSet.anchor = encodedAnchor;
      }

      const added = buildOrderedMessageWrites(
        id,
        generation,
        canonical.messages.filter((m) => !prevMsgsById.has(m.id)),
        seeded.lastOrder,
        needsMaterialize
          ? null
          : () => nextMessageOrder(editor, id, generation),
        addedMessageKeys
      );

      const patchedMessages: Array<{
        key: string;
        set: {
          body?: EditorJsonValue;
          data?: EditorJsonValue;
          editedAt?: string;
        };
        unset: Array<'data' | 'editedAt'>;
      }> = [];
      for (const msg of canonical.messages) {
        const prevMsg = prevMsgsById.get(msg.id);
        if (!prevMsg) continue;
        const set: {
          body?: EditorJsonValue;
          data?: EditorJsonValue;
          editedAt?: string;
        } = {};
        const unset: Array<'data' | 'editedAt'> = [];
        if (!isEqual(prevMsg.body, msg.body)) {
          set.body = msg.body as unknown as EditorJsonValue;
        }
        if (prevMsg.editedAt !== msg.editedAt) {
          if (msg.editedAt === undefined) unset.push('editedAt');
          else set.editedAt = msg.editedAt;
        }
        if (!isEqual(prevMsg.data, msg.data)) {
          if (msg.data === undefined) unset.push('data');
          else set.data = msg.data;
        }
        if (Object.keys(set).length > 0 || unset.length > 0) {
          patchedMessages.push({
            key: encodeMessageRecordKey(id, generation, msg.id),
            set,
            unset,
          });
        }
      }

      const removedKeys = previous.messages
        .filter((prevMsg) => !nextMsgsById.has(prevMsg.id))
        .map((prevMsg) => encodeMessageRecordKey(id, generation, prevMsg.id));
      droppedMessageKeys.push(...removedKeys);

      nextGeneration = generation;
      nextCrdtTracked = true;

      applyCrdtOps = (tx) => {
        if (seedThreadPayload) {
          tx.records.put(commentThreadsRecordSet, id, seedThreadPayload);
          for (const item of seeded.writes) {
            tx.records.put(commentMessagesRecordSet, item.key, item.payload);
          }
        }
        if (Object.keys(threadSet).length > 0 || threadUnset.length > 0) {
          tx.records.patch(commentThreadsRecordSet, id, {
            ...(Object.keys(threadSet).length > 0 ? { set: threadSet } : {}),
            ...(threadUnset.length > 0 ? { unset: threadUnset } : {}),
          });
        }
        for (const item of added.writes) {
          tx.records.put(commentMessagesRecordSet, item.key, item.payload);
        }
        for (const item of patchedMessages) {
          tx.records.patch(commentMessagesRecordSet, item.key, {
            ...(Object.keys(item.set).length > 0 ? { set: item.set } : {}),
            ...(item.unset.length > 0 ? { unset: item.unset } : {}),
          });
        }
        for (const key of removedKeys) {
          if (editor.read.records.has(commentMessagesRecordSet, key)) {
            tx.records.drop(commentMessagesRecordSet, key);
          }
        }
      };
    }

    const transition = buildStorageMutationTransition(
      input,
      afterWrite ? () => afterWrite(canonical) : undefined
    );

    // Stage in-memory state first so commit observers see settled state,
    // holding displaced anchor release, handoff, pruning, and publish until admission succeeds.
    const staged = stageTransition(ctx, [transition]);
    const rejectWrite = (code: string): CommentMutationResult => {
      rollbackTransition(ctx, staged);
      return { code, status: 'rejected' };
    };
    const historyRecord =
      canonical && createHistoryStep ? createHistoryStep(canonical) : null;

    if (hasRecordOps) {
      const writeEditor: Editor =
        isProposeOnlyView(commandEditor) ||
        !commandEditor.read.view.isReadOnly()
          ? (commandEditor as Editor)
          : editor;

      let wroteThroughHistory = false;
      if (historyRecord) {
        const writeToken = Symbol('comments.local-record-write');
        const attempt = { admitted: false };
        activeWriteAttempts.set(writeToken, attempt);
        try {
          const histResult = ctx.recordHistoryStep(
            commandEditor,
            historyRecord,
            (tx) => {
              tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, writeToken);
              applyCrdtOps(tx);
            }
          );
          if (histResult !== null) {
            wroteThroughHistory = true;
            if (histResult.status !== 'recorded' && !attempt.admitted) {
              return rejectWrite(
                typeof histResult.reason === 'string'
                  ? histResult.reason
                  : 'history-blocked'
              );
            }
          }
        } catch (error) {
          if (!attempt.admitted) {
            return rejectWrite(readRefusalCode(error));
          }
          wroteThroughHistory = true;
        } finally {
          activeWriteAttempts.delete(writeToken);
        }
      }

      if (!wroteThroughHistory) {
        const proposeOnlyWrite = isProposeOnlyView(writeEditor);
        const writeToken = Symbol('comments.local-record-write');
        const attempt = { admitted: false };
        if (proposeOnlyWrite) {
          activeProposeOnlyAttempt = attempt;
        } else {
          activeWriteAttempts.set(writeToken, attempt);
        }
        try {
          const updateResult = writeEditor.update.result((tx) => {
            tx.tags.add('history-skip');
            if (!proposeOnlyWrite) {
              tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, writeToken);
            }
            applyCrdtOps(tx);
          });
          if (updateResult.status === 'refused' && !attempt.admitted) {
            return rejectWrite(readRefusalCode(updateResult.refusal));
          }
        } catch (error) {
          if (!attempt.admitted) {
            return rejectWrite(readRefusalCode(error));
          }
        } finally {
          if (proposeOnlyWrite) {
            if (activeProposeOnlyAttempt === attempt) {
              activeProposeOnlyAttempt = null;
            }
          } else {
            activeWriteAttempts.delete(writeToken);
          }
        }
      }
    }

    if (state.destroyed) {
      return { status: 'stale' };
    }

    if (nextCrdtTracked) {
      crdtThreadIds.add(id);
      if (nextGeneration !== undefined) {
        threadGenerations.set(id, nextGeneration);
      }
      if (encodedAnchor) lastReconciledCrdtAnchors.set(id, encodedAnchor);
    } else {
      crdtThreadIds.delete(id);
      threadGenerations.delete(id);
      lastReconciledCrdtAnchors.delete(id);
    }
    for (const key of droppedMessageKeys) messageThreadIds.delete(key);
    for (const key of addedMessageKeys) messageThreadIds.set(key, id);

    commitTransition(ctx, staged);
    return { status: 'applied', value: undefined };
  };

  const reconcileCommit = (
    commit: EditorCommit,
    options: Readonly<{
      ensureTx: () => StagedCommentTransition;
      isReplaceCommit: boolean;
      isSnapshotCommit: boolean;
      readRevision: () => string;
      snapshotDetachedIds: ReadonlySet<string>;
      streamCache: Map<string, CommentRootStream | null>;
    }>
  ): void => {
    const {
      ensureTx,
      isReplaceCommit,
      isSnapshotCommit,
      readRevision,
      snapshotDetachedIds,
      streamCache,
    } = options;
    const fullSync = isSnapshotCommit || isReplaceCommit;
    const affectedThreadIds = new Set<string>();
    const threadRecordChangedIds = new Set<string>();
    if (fullSync) {
      messageThreadIds.clear();
      for (const id of editor.read.records.ids(commentThreadsRecordSet)) {
        affectedThreadIds.add(id);
        if (isSnapshotCommit) threadRecordChangedIds.add(id);
      }
      for (const id of crdtThreadIds) affectedThreadIds.add(id);
      if (!isSnapshotCommit) {
        for (const delta of commit.changed.records(commentThreadsRecordSet)) {
          threadRecordChangedIds.add(delta.id);
        }
      }
    } else {
      for (const delta of commit.changed.records(commentThreadsRecordSet)) {
        affectedThreadIds.add(delta.id);
        threadRecordChangedIds.add(delta.id);
      }
      for (const delta of commit.changed.records(commentMessagesRecordSet)) {
        if (delta.action === 'drop') {
          const mappedThreadId = messageThreadIds.get(delta.id);
          if (mappedThreadId) affectedThreadIds.add(mappedThreadId);
          messageThreadIds.delete(delta.id);
        } else {
          const msgRec = editor.read.records.get(
            commentMessagesRecordSet,
            delta.id
          );
          if (msgRec && typeof msgRec.threadId === 'string') {
            affectedThreadIds.add(msgRec.threadId);
            messageThreadIds.set(delta.id, msgRec.threadId);
          }
        }
      }
    }
    if (affectedThreadIds.size === 0) return;

    for (const id of affectedThreadIds) {
      const materialized = materializeThreadFromRecords(editor, id);
      if (!materialized) {
        // Only prune threads owned by CRDT records (never wipe external/applyRemote threads).
        if (!crdtThreadIds.has(id)) continue;
        crdtThreadIds.delete(id);
        threadGenerations.delete(id);
        lastReconciledCrdtAnchors.delete(id);
        for (const [msgKey, mappedThreadId] of messageThreadIds) {
          if (mappedThreadId === id) messageThreadIds.delete(msgKey);
        }
        stageTransitionEntry(ctx, ensureTx(), {
          clearOrphan: true,
          id,
          kind: 'delete',
        });
        continue;
      }

      const {
        anchor: rawAnchor,
        generation,
        messageRecordKeys,
        thread,
      } = materialized;
      const previousGeneration = threadGenerations.get(id);
      crdtThreadIds.add(id);
      threadGenerations.set(id, generation);
      if (
        !fullSync &&
        previousGeneration !== undefined &&
        previousGeneration !== generation
      ) {
        for (const [msgKey, mappedThreadId] of messageThreadIds) {
          if (mappedThreadId === id) messageThreadIds.delete(msgKey);
        }
      }
      for (const key of messageRecordKeys) messageThreadIds.set(key, id);

      const existing = state.threads.get(id);
      const previousOrphan = state.orphans.get(id);
      const threadChanged = !existing || !isEqual(existing, thread);
      const anchorUpdate = resolveIncomingThreadAnchor(ctx, {
        checkLiveReanchor: () =>
          threadRecordChangedIds.has(id) &&
          !isEqual(lastReconciledCrdtAnchors.get(id), rawAnchor),
        id,
        onRawAnchorFailed: () => lastReconciledCrdtAnchors.delete(id),
        onRawAnchorObserved: (a) => lastReconciledCrdtAnchors.set(id, a),
        previousAnchor: state.anchors.get(id),
        previousOrphan,
        rawAnchor,
        readRevision,
        skipIfDetached: snapshotDetachedIds.has(id),
        streamCache,
        targetType: thread.target.type,
      });

      if (!threadChanged && !anchorUpdate.anchorTouched) {
        if (
          (anchorUpdate.clearOrphan && previousOrphan) ||
          (anchorUpdate.unresolvedAnchor === null &&
            state.unresolvedAnchors.has(id)) ||
          anchorUpdate.encodedAnchor !== undefined
        ) {
          stageTransitionEntry(ctx, ensureTx(), {
            clearOrphan: anchorUpdate.clearOrphan,
            encodedAnchor: anchorUpdate.encodedAnchor,
            id,
            kind: 'anchor',
            unresolvedAnchor: anchorUpdate.unresolvedAnchor,
          });
        }
        continue;
      }

      stageTransitionEntry(ctx, ensureTx(), {
        ...anchorUpdate,
        id,
        kind: 'upsert',
        retireComposer: false,
        thread,
      });
    }
  };

  const refreshAnchorsAfterLocalEdit = (
    commit: EditorCommit,
    options: Readonly<{
      changedLiveAnchorIds: ReadonlySet<string>;
      isOwnRecordWrite: boolean;
      isReplaceCommit: boolean;
      isSnapshotCommit: boolean;
      reverifiedLiveIds: ReadonlySet<string>;
    }>
  ): void => {
    const {
      changedLiveAnchorIds,
      isOwnRecordWrite,
      isReplaceCommit,
      isSnapshotCommit,
      reverifiedLiveIds,
    } = options;
    if (
      isOwnRecordWrite ||
      isSnapshotCommit ||
      commit.tags.includes('collaboration') ||
      crdtThreadIds.size === 0 ||
      (!commit.changed.hasAny('document') && !isReplaceCommit)
    ) {
      return;
    }

    const anchorCandidates = new Set<string>();
    for (const id of reverifiedLiveIds) {
      if (crdtThreadIds.has(id) && state.anchors.has(id)) {
        anchorCandidates.add(id);
      }
    }
    for (const id of changedLiveAnchorIds) {
      if (crdtThreadIds.has(id)) anchorCandidates.add(id);
    }
    if (isReplaceCommit) {
      for (const id of crdtThreadIds) {
        if (state.anchors.has(id)) anchorCandidates.add(id);
      }
    }

    // Also detect in-place equal-length text replacements inside blocks holding CRDT anchors.
    const rootsToCheck = new Set<NamedRootKey | undefined>();
    for (const id of crdtThreadIds) {
      const live = state.anchors.get(id);
      if (live) rootsToCheck.add(live.root);
    }
    const touchedTextKeys = new Set<NodeKey>();
    for (const root of rootsToCheck) {
      for (const key of commit.changed.nodeKeys('text', root)) {
        touchedTextKeys.add(key);
      }
    }
    if (touchedTextKeys.size > 0) {
      withStoredAuthoredRead(editor, () => {
        for (const id of crdtThreadIds) {
          if (anchorCandidates.has(id)) continue;
          const live = state.anchors.get(id);
          if (!live) continue;
          const range = resolveStoredAnchor(live);
          if (!range) continue;
          const startKey = editor.key(RangeApi.start(range).path);
          const endKey = editor.key(RangeApi.end(range).path);
          if (
            (startKey && touchedTextKeys.has(startKey)) ||
            (endKey && touchedTextKeys.has(endKey))
          ) {
            anchorCandidates.add(id);
          }
        }
      });
    }
    if (anchorCandidates.size === 0) return;

    const patches: Array<Readonly<{ anchor: CommentAnchor; id: string }>> = [];
    let cachedRevision: string | undefined;
    const readRevision = () => {
      cachedRevision ??= storedRevision();
      return cachedRevision;
    };

    for (const id of anchorCandidates) {
      if (!crdtThreadIds.has(id)) continue;
      const live = state.anchors.get(id);
      if (!live) continue;
      const range = readAttachedStoredRange(editor, live);
      if (!range) continue;
      const fresh = ctx.encodeLiveRange(range, readRevision);
      if (!fresh) continue;
      const existingRec = editor.read.records.get(commentThreadsRecordSet, id);
      if (!existingRec) continue;
      const existingAnchor = existingRec.anchor as
        | CommentAnchor
        | null
        | undefined;
      if (existingAnchor && commentAnchorStillResolves(existingAnchor, fresh)) {
        continue;
      }
      patches.push({ anchor: fresh, id });
    }
    if (patches.length === 0) return;

    const appliedPatches: Array<
      Readonly<{ anchor: CommentAnchor; id: string }>
    > = [];
    const writeToken = Symbol('comments.local-record-write');
    const attempt = { admitted: false };
    activeWriteAttempts.set(writeToken, attempt);
    let committed = false;
    try {
      const updateResult = editor.update.result((tx) => {
        tx.tags.add('history-skip');
        tx.annotations.set(LOCAL_COMMENT_RECORD_WRITE, writeToken);
        for (const patch of patches) {
          if (editor.read.records.has(commentThreadsRecordSet, patch.id)) {
            tx.records.patch(commentThreadsRecordSet, patch.id, {
              set: { anchor: patch.anchor as unknown as EditorJsonValue },
            });
            appliedPatches.push(patch);
          }
        }
      });
      committed = updateResult.status === 'committed' || attempt.admitted;
    } catch {
      committed = attempt.admitted;
    } finally {
      activeWriteAttempts.delete(writeToken);
    }
    if (committed && !state.destroyed) {
      for (const { anchor, id } of appliedPatches) {
        if (!crdtThreadIds.has(id)) continue;
        state.lastEncodedAnchors.set(id, anchor);
        lastReconciledCrdtAnchors.set(id, anchor);
      }
    }
  };

  return {
    clearAnchorCache: (id) => {
      lastReconciledCrdtAnchors.delete(id);
    },
    commit: commitMutation,
    consumeOwnRecordWrite: (commit) => {
      if (activeProposeOnlyAttempt) {
        activeProposeOnlyAttempt.admitted = true;
        activeProposeOnlyAttempt = null;
        return true;
      }
      const token = commit.annotations[LOCAL_COMMENT_RECORD_WRITE.key];
      if (typeof token === 'symbol') {
        const attempt = activeWriteAttempts.get(token);
        if (attempt) {
          attempt.admitted = true;
          return true;
        }
      }
      return false;
    },
    destroy: () => {
      activeWriteAttempts.clear();
      activeProposeOnlyAttempt = null;
      crdtThreadIds.clear();
      threadGenerations.clear();
      messageThreadIds.clear();
      lastReconciledCrdtAnchors.clear();
    },
    hasCommitDeltas: (
      commit,
      isOwnRecordWrite,
      isSnapshotCommit,
      isReplaceCommit
    ) =>
      !isOwnRecordWrite &&
      (commit.changed.hasAny('records') || isSnapshotCommit || isReplaceCommit),
    initializeFromRecords,
    observeOwnRecordGuard: (commit) => {
      if (activeProposeOnlyAttempt) {
        const attempt = activeProposeOnlyAttempt;
        return () => {
          attempt.admitted = true;
        };
      }
      const token = commit.annotations[LOCAL_COMMENT_RECORD_WRITE.key];
      if (typeof token === 'symbol') {
        const attempt = activeWriteAttempts.get(token);
        if (attempt) {
          return () => {
            attempt.admitted = true;
          };
        }
      }
      return undefined;
    },
    reconcileCommit,
    refreshAnchorsAfterLocalEdit,
    storedRevision,
  };
};
