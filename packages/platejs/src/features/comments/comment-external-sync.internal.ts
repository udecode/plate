import { type Anchor, nanoid, type Range } from '../../core';
import {
  resolveStoredAnchor,
  type RuntimeAnyEditor,
  withStoredAuthoredRead,
} from '../../facade';
import {
  type CommentAnchor,
  type CommentRootStream,
  prepareCommentAnchor,
} from '../../internal/comments/comment-anchor.internal';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';
import type {
  CommentMutationDecision,
  CommentMutationRequest,
  CommentMutationResult,
  CommentOperation,
  CommentRemoteUpdate,
  CommentTarget,
  CommentThread,
} from './BaseCommentsPlugin';
import {
  beginTransition,
  buildStorageMutationTransition,
  type CommentHistoryStep,
  type CommentStorageAdapter,
  type CommentStorageCommitInput,
  type CommentTransitionContext,
  commitTransition,
  resolveIncomingThreadAnchor,
  stageTransition,
  stageTransitionEntry,
} from './comment-state-transition.internal';
import {
  isCallerAbort,
  isCommentId,
  isVersion,
  prepareCommentThread,
  record,
} from './comment-validation.internal';

const MAX_TOMBSTONES = 10_000;
const MAX_SETTLED_MUTATIONS = 512;

type EchoPayload =
  | Readonly<{ anchor?: CommentAnchor; kind: 'upsert'; thread: CommentThread }>
  | Readonly<{ kind: 'delete'; version?: number }>;

type InFlightMutation = {
  echoed: EchoPayload | null;
  mutationId: string;
  superseded: boolean;
};

export type CommitCommentMutationOptions = Readonly<{
  activateHandoff?: () => void;
  afterWrite?: (canonical: CommentThread | null) => void;
  allowEmpty?: boolean;
  commandEditor: RuntimeAnyEditor;
  createHistoryStep?: (canonical: CommentThread) => CommentHistoryStep | null;
  fallbackEncodedAnchor?: CommentAnchor | null;
  fromReplay?: boolean;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
}>;

export type ExternalCommentSyncHost = Readonly<{
  announceAnchors: () => void;
  getMutate: () => (
    request: CommentMutationRequest
  ) => CommentMutationDecision | Promise<CommentMutationDecision>;
  rangesAwaitingMutate: Map<string, Anchor<Range>>;
  setOrphan: (id: string, anchor: Anchor<Range>) => void;
  storedRevision: () => string;
  storedText: (anchor: Anchor<Range>) => Range | null;
  transitionCtx: CommentTransitionContext;
}>;

const echoVersionOf = (
  entry: InFlightMutation | undefined
): number | undefined =>
  !entry?.echoed
    ? undefined
    : entry.echoed.kind === 'upsert'
      ? entry.echoed.thread.version
      : entry.echoed.version;

const bufferIfMatchingInFlight = (
  inFlight: InFlightMutation | undefined,
  mutationId: string | undefined,
  version: number | undefined,
  echo: EchoPayload
): boolean => {
  if (mutationId === undefined || inFlight?.mutationId !== mutationId) {
    return false;
  }
  const prev = echoVersionOf(inFlight);
  if (prev === undefined || (version !== undefined && version >= prev)) {
    inFlight.echoed = echo;
  }
  return true;
};

export const createExternalCommentSync = (host: ExternalCommentSyncHost) => {
  const { rangesAwaitingMutate, transitionCtx: ctx } = host;
  const { editor, state } = ctx;

  const deletedVersions = new Map<string, number>();
  const localUndoTombstones = new Map<string, number>();
  const inFlightMutations = new Map<string, InFlightMutation>();
  const settledMutationIds = new Set<string>();
  const lastSettledMutationByThread = new Map<string, string>();

  const rememberSettledMutationId = (id: string, mutationId: string) => {
    if (settledMutationIds.has(mutationId)) {
      settledMutationIds.delete(mutationId);
    } else if (settledMutationIds.size >= MAX_SETTLED_MUTATIONS) {
      const oldest = settledMutationIds.values().next().value;
      if (oldest !== undefined) settledMutationIds.delete(oldest);
    }
    settledMutationIds.add(mutationId);
    lastSettledMutationByThread.set(id, mutationId);
  };

  const recordTombstone = (id: string, version: number) => {
    const current = deletedVersions.get(id);
    if (current !== undefined && current >= version) return;
    if (deletedVersions.has(id)) {
      deletedVersions.delete(id);
    } else if (deletedVersions.size >= MAX_TOMBSTONES) {
      const oldest = deletedVersions.keys().next().value;
      if (oldest !== undefined) {
        deletedVersions.delete(oldest);
        localUndoTombstones.delete(oldest);
      }
    }
    deletedVersions.set(id, version);
  };

  const isReplayTombstoneAllowed = (
    id: string,
    version: number | undefined,
    tombstone: number | undefined,
    fromReplay: boolean
  ): boolean => {
    if (tombstone === undefined) return true;
    if (version !== undefined && version > tombstone) return true;
    if (!fromReplay || localUndoTombstones.get(id) !== tombstone) return false;
    return version === undefined || version >= tombstone;
  };

  const commitExternalThread = (
    input: CommentStorageCommitInput
  ): CommentMutationResult => {
    const { afterWrite, canonical, commandEditor, createHistoryStep } = input;
    const wrappedAfterWrite =
      afterWrite || (canonical && createHistoryStep)
        ? () => {
            afterWrite?.(canonical);
            if (canonical && createHistoryStep) {
              const step = createHistoryStep(canonical);
              if (step) ctx.recordHistoryStep(commandEditor, step);
            }
          }
        : undefined;
    commitTransition(
      ctx,
      stageTransition(ctx, [
        buildStorageMutationTransition(input, wrappedAfterWrite),
      ])
    );
    return { status: 'applied', value: undefined };
  };

  const applyRemoteUpdate = (update: CommentRemoteUpdate): boolean => {
    if (state.destroyed) return false;
    if (!record(update)) {
      throw new Error('applyRemote requires an update object');
    }
    const upsertsInput = update.upserts ?? [];
    const deletesInput = update.deletes ?? [];
    if (!Array.isArray(upsertsInput) || !Array.isArray(deletesInput)) {
      throw new Error('applyRemote upserts and deletes must be arrays');
    }

    const preparedUpserts: Array<
      Readonly<{
        anchor?: CommentAnchor;
        mutationId?: string;
        thread: CommentThread;
      }>
    > = [];
    for (const item of upsertsInput) {
      if (!record(item)) throw new Error('Invalid remote comment upsert');
      const thread = prepareCommentThread(item.thread);
      const anchor =
        item.anchor !== undefined
          ? prepareCommentAnchor(item.anchor)
          : undefined;
      if (anchor && thread.target.type !== 'range') {
        throw new Error('Remote comment anchor requires a range target');
      }
      if (
        item.mutationId !== undefined &&
        typeof item.mutationId !== 'string'
      ) {
        throw new Error('Invalid remote comment mutationId');
      }
      preparedUpserts.push({ anchor, mutationId: item.mutationId, thread });
    }

    const preparedDeletes: Array<
      Readonly<{ id: string; mutationId?: string; version?: number }>
    > = [];
    for (const item of deletesInput) {
      if (!record(item) || !isCommentId(item.id)) {
        throw new Error('Invalid remote comment delete');
      }
      if (item.version !== undefined && !isVersion(item.version)) {
        throw new Error('Invalid remote comment delete version');
      }
      if (
        item.mutationId !== undefined &&
        typeof item.mutationId !== 'string'
      ) {
        throw new Error('Invalid remote comment delete mutationId');
      }
      preparedDeletes.push({
        id: item.id,
        mutationId: item.mutationId,
        version: item.version,
      });
    }

    const tx = beginTransition(ctx);
    const streamCache = new Map<string, CommentRootStream | null>();
    let currentRevision: string | undefined;
    const readCurrentRevision = () => {
      currentRevision ??= host.storedRevision();
      return currentRevision;
    };

    const isStaleRemoteVersion = (
      id: string,
      inFlight: InFlightMutation | undefined,
      version: number | undefined
    ): boolean => {
      const echoVer = echoVersionOf(inFlight);
      if (
        echoVer !== undefined &&
        (version === undefined || version <= echoVer)
      ) {
        return true;
      }
      const existing = state.threads.get(id);
      return (
        existing?.version !== undefined &&
        (version === undefined || version < existing.version)
      );
    };

    for (const { anchor: rawAnchor, mutationId, thread } of preparedUpserts) {
      const { id } = thread;
      const inFlight = inFlightMutations.get(id);
      if (
        bufferIfMatchingInFlight(inFlight, mutationId, thread.version, {
          anchor: rawAnchor,
          kind: 'upsert',
          thread,
        })
      ) {
        continue;
      }
      if (mutationId !== undefined && settledMutationIds.has(mutationId)) {
        const settledExisting = state.threads.get(id);
        const settledTombstone = deletedVersions.get(id);
        const advancesVersion =
          settledExisting !== undefined &&
          thread.version !== undefined &&
          (settledTombstone === undefined ||
            thread.version > settledTombstone) &&
          (settledExisting.version !== undefined
            ? thread.version > settledExisting.version
            : !inFlight &&
              lastSettledMutationByThread.get(id) === mutationId &&
              isEqual({ ...settledExisting, version: thread.version }, thread));
        if (!advancesVersion) continue;
      }

      const tombstone = deletedVersions.get(id);
      if (
        (tombstone !== undefined &&
          (thread.version === undefined || thread.version <= tombstone)) ||
        isStaleRemoteVersion(id, inFlight, thread.version)
      ) {
        continue;
      }

      const existing = state.threads.get(id);
      const previousAnchor = state.anchors.get(id);
      const previousOrphan = state.orphans.get(id);
      const matchingComposer =
        state.composer?.id === id ? state.composer : null;
      const hasLiveAnchor = ctx.hasAttachedLiveAnchor(previousAnchor);
      const sameVersionOrBody =
        existing !== undefined &&
        (existing.version !== undefined && thread.version === existing.version
          ? isEqual(existing, thread)
          : existing.version === undefined &&
            thread.version === undefined &&
            isEqual(existing, thread));
      const needsAnchorUpdate =
        thread.target.type === 'range'
          ? !hasLiveAnchor &&
            (Boolean(previousOrphan) ||
              Boolean(matchingComposer) ||
              (Boolean(rawAnchor) &&
                !isEqual(state.unresolvedAnchors.get(id), rawAnchor)))
          : Boolean(
              previousAnchor ||
              previousOrphan ||
              matchingComposer ||
              state.unresolvedAnchors.has(id)
            );
      if (sameVersionOrBody && !needsAnchorUpdate && !matchingComposer) {
        continue;
      }

      if (tombstone !== undefined) deletedVersions.delete(id);
      localUndoTombstones.delete(id);
      lastSettledMutationByThread.delete(id);
      if (inFlight) inFlight.superseded = true;
      if (state.queues.has(id)) {
        state.generations.set(id, (state.generations.get(id) ?? 0) + 1);
      }

      const anchorUpdate = resolveIncomingThreadAnchor(ctx, {
        id,
        matchingComposerAnchor: matchingComposer?.anchor,
        previousAnchor,
        previousOrphan,
        promoteLiveFallback: true,
        rawAnchor,
        readRevision: readCurrentRevision,
        streamCache,
        targetType: thread.target.type,
      });

      stageTransitionEntry(ctx, tx, {
        ...anchorUpdate,
        clearOrphan: true,
        id,
        kind: 'upsert',
        retireComposer: true,
        thread,
      });
    }

    for (const { id, mutationId, version } of preparedDeletes) {
      const inFlight = inFlightMutations.get(id);
      if (
        bufferIfMatchingInFlight(inFlight, mutationId, version, {
          kind: 'delete',
          version,
        })
      ) {
        continue;
      }
      if (mutationId !== undefined && settledMutationIds.has(mutationId)) {
        const settledTombstone = deletedVersions.get(id);
        if (
          !state.threads.has(id) &&
          version !== undefined &&
          (settledTombstone === undefined || version > settledTombstone)
        ) {
          recordTombstone(id, version);
          if (localUndoTombstones.has(id)) localUndoTombstones.set(id, version);
        }
        continue;
      }

      const tombstone = deletedVersions.get(id);
      if (
        (tombstone !== undefined &&
          (version === undefined || version <= tombstone)) ||
        isStaleRemoteVersion(id, inFlight, version)
      ) {
        continue;
      }

      if (version !== undefined) recordTombstone(id, version);
      localUndoTombstones.delete(id);
      lastSettledMutationByThread.delete(id);
      if (inFlight) inFlight.superseded = true;
      rangesAwaitingMutate.delete(id);

      stageTransitionEntry(ctx, tx, { clearOrphan: true, id, kind: 'delete' });
    }

    commitTransition(ctx, tx);
    return true;
  };

  const commitMutation = async (
    id: string,
    operation: CommentOperation,
    proposed: CommentThread | null,
    actorId: string,
    anchor: Anchor<Range> | undefined,
    options: CommitCommentMutationOptions,
    commitStorage: (input: CommentStorageCommitInput) => CommentMutationResult
  ): Promise<CommentMutationResult> => {
    const {
      activateHandoff,
      afterWrite,
      allowEmpty = false,
      commandEditor,
      createHistoryStep,
      fallbackEncodedAnchor = null,
      fromReplay = false,
      isCurrent = () => true,
      signal,
    } = options;

    const previous = state.threads.get(id) ?? null;
    const generation = state.generations.get(id) ?? 0;
    if (signal?.aborted) return { status: 'aborted' };
    if (state.destroyed || !isCurrent()) return { status: 'stale' };
    const location =
      operation === 'createThread'
        ? (anchor ?? state.anchors.get(id))
        : undefined;
    const isStale = () =>
      state.destroyed ||
      !isCurrent() ||
      generation !== (state.generations.get(id) ?? 0) ||
      (state.threads.get(id) ?? null) !== previous;
    const keptByThrownAttempt = state.orphans.get(id);
    const dropUnwritten = () => {
      if (
        location &&
        location !== keptByThrownAttempt &&
        state.orphans.get(id) === location
      ) {
        state.orphans.delete(id);
        ctx.releaseIfUnheld(id, location);
      }
    };
    const mutationId = nanoid();
    const inFlight: InFlightMutation = {
      echoed: null,
      mutationId,
      superseded: false,
    };

    const admitCommit = (
      canonical: CommentThread | null,
      opts: {
        abortedAfterCommit: boolean;
        allowAlreadyPublished: boolean;
        decisionVersion?: number;
        deleteVersion?: number;
      }
    ): (() => void) | null => {
      const currentExisting = state.threads.get(id);
      const currentTombstone = deletedVersions.get(id);
      const isDelete = canonical === null;
      const nextVersion = isDelete ? opts.deleteVersion : canonical.version;

      if (isDelete) {
        if (
          (opts.decisionVersion !== undefined &&
            previous?.version !== undefined &&
            opts.decisionVersion < previous.version) ||
          (currentTombstone !== undefined &&
            nextVersion !== undefined &&
            nextVersion < currentTombstone)
        ) {
          return null;
        }
      } else if (
        !isReplayTombstoneAllowed(id, nextVersion, currentTombstone, fromReplay)
      ) {
        return null;
      }

      if (
        currentExisting?.version !== undefined &&
        (nextVersion === undefined || nextVersion < currentExisting.version)
      ) {
        return null;
      }

      const alreadyPublished =
        !isDelete &&
        opts.allowAlreadyPublished &&
        currentExisting !== undefined &&
        isEqual(currentExisting, canonical);
      const higherWins =
        nextVersion !== undefined &&
        (currentExisting?.version === undefined ||
          (isDelete
            ? nextVersion >= currentExisting.version
            : nextVersion > currentExisting.version)) &&
        (currentTombstone === undefined || nextVersion > currentTombstone);

      const ok = opts.abortedAfterCommit
        ? !inFlight.superseded || higherWins || alreadyPublished
        : !isStale() || (isCurrent() && higherWins) || alreadyPublished;
      if (!ok) return null;

      return () => {
        if (isDelete) {
          if (nextVersion !== undefined) {
            recordTombstone(id, nextVersion);
            if (fromReplay) localUndoTombstones.set(id, nextVersion);
            else localUndoTombstones.delete(id);
          }
        } else if (currentTombstone !== undefined) {
          deletedVersions.delete(id);
          localUndoTombstones.delete(id);
        }
      };
    };

    const resolveEchoWireAnchor = (
      targetType: CommentTarget['type'],
      echoAnchor: CommentAnchor | undefined,
      baseLocation: Anchor<Range> | undefined,
      baseEncoded: CommentAnchor | null
    ): Readonly<{
      nextAnchorRange?: Range;
      nextEncoded: CommentAnchor | null;
      nextLocation: Anchor<Range> | undefined;
      nextUnresolvedAnchor?: CommentAnchor | null;
    }> => {
      const existingLive = state.anchors.get(id);
      const existingAttached = ctx.hasAttachedLiveAnchor(existingLive);
      const nextLocation = baseLocation;
      let nextAnchorRange: Range | undefined;
      let nextEncoded =
        !nextLocation && existingAttached
          ? baseEncoded
          : (echoAnchor ?? baseEncoded);
      let nextUnresolvedAnchor: CommentAnchor | null | undefined;
      if (
        targetType === 'range' &&
        !nextLocation &&
        !existingAttached &&
        echoAnchor
      ) {
        const resolved = ctx.resolveAnchorPayload(echoAnchor, {
          allowTier3: !existingLive,
          currentRevision: host.storedRevision(),
        });
        if (resolved) {
          nextUnresolvedAnchor = null;
          nextAnchorRange = resolved.range;
          nextEncoded = resolved.encoded;
        } else {
          nextUnresolvedAnchor = echoAnchor;
        }
      }
      return {
        nextAnchorRange,
        nextEncoded,
        nextLocation,
        nextUnresolvedAnchor,
      };
    };

    try {
      let encodedAnchor: CommentAnchor | null = null;
      if (location) {
        const written = () =>
          allowEmpty
            ? resolveStoredAnchor(location)
            : host.storedText(location);
        if (!written()) {
          dropUnwritten();
          return { reason: 'anchor-unavailable', status: 'invalid' };
        }
        rangesAwaitingMutate.set(id, location);
        host.announceAnchors();
        if (signal?.aborted) {
          dropUnwritten();
          return { status: 'aborted' };
        }
        if (isStale()) {
          dropUnwritten();
          return { status: 'stale' };
        }
        const resolvedRange = written();
        if (!resolvedRange) {
          dropUnwritten();
          return { reason: 'anchor-unavailable', status: 'invalid' };
        }
        const nonEmpty = withStoredAuthoredRead(
          editor,
          () => !editor.read.ranges.isEmpty(resolvedRange)
        );
        if (nonEmpty) {
          encodedAnchor = ctx.encodeStoredRange(
            resolvedRange,
            host.storedRevision()
          );
          if (!encodedAnchor && !allowEmpty) {
            dropUnwritten();
            return { reason: 'anchor-unavailable', status: 'invalid' };
          }
        } else if (!allowEmpty) {
          dropUnwritten();
          return { reason: 'empty-range', status: 'invalid' };
        } else if (fallbackEncodedAnchor) {
          encodedAnchor = fallbackEncodedAnchor;
        }
      }
      if (signal?.aborted) {
        dropUnwritten();
        return { status: 'aborted' };
      }

      const applyBufferedEcho = (
        echo: EchoPayload,
        runAfterWrite: boolean
      ): CommentMutationResult => {
        if (state.destroyed) return { status: 'stale' };
        const canonical = echo.kind === 'upsert' ? echo.thread : null;
        const applyAdmission = admitCommit(canonical, {
          abortedAfterCommit: true,
          allowAlreadyPublished: false,
          deleteVersion:
            echo.kind === 'delete'
              ? (echo.version ?? previous?.version)
              : undefined,
        });
        if (!applyAdmission) {
          return { status: 'stale' };
        }
        const anchorInfo =
          echo.kind === 'upsert'
            ? resolveEchoWireAnchor(
                echo.thread.target.type,
                echo.anchor,
                location,
                encodedAnchor
              )
            : {
                nextAnchorRange: undefined,
                nextEncoded: undefined,
                nextLocation: undefined,
                nextUnresolvedAnchor: undefined,
              };
        const result = commitStorage({
          activateHandoff: runAfterWrite ? activateHandoff : undefined,
          afterWrite: runAfterWrite ? afterWrite : undefined,
          anchor: anchorInfo.nextLocation,
          anchorRange: anchorInfo.nextAnchorRange,
          canonical,
          commandEditor,
          createHistoryStep: runAfterWrite ? createHistoryStep : undefined,
          encodedAnchor: anchorInfo.nextEncoded,
          id,
          operation,
          previous,
          unresolvedAnchor: anchorInfo.nextUnresolvedAnchor,
        });
        if (result.status === 'applied') {
          applyAdmission();
          rememberSettledMutationId(id, mutationId);
          if (canonical === null) lastSettledMutationByThread.delete(id);
        }
        return result;
      };

      inFlightMutations.set(id, inFlight);
      let decision: CommentMutationDecision;
      try {
        decision = await host.getMutate()(
          Object.freeze({
            actorId,
            ...(encodedAnchor ? { anchor: encodedAnchor } : {}),
            mutationId,
            operation,
            previous,
            proposed,
            ...(signal ? { signal } : {}),
          })
        );
      } catch (error) {
        if (inFlightMutations.get(id) === inFlight) {
          inFlightMutations.delete(id);
        }
        if (inFlight.echoed && !state.destroyed) {
          const echoed = applyBufferedEcho(
            inFlight.echoed,
            !isCallerAbort(signal, error)
          );
          if (echoed.status === 'applied') return echoed;
        }
        if (isCallerAbort(signal, error)) {
          dropUnwritten();
          return { status: 'aborted' };
        }
        if (location && !isStale()) {
          if (encodedAnchor) state.lastEncodedAnchors.set(id, encodedAnchor);
          host.setOrphan(id, location);
        }
        throw error;
      } finally {
        if (inFlightMutations.get(id) === inFlight) {
          inFlightMutations.delete(id);
        }
      }

      if (decision.status === 'reject') {
        if (inFlight.echoed && !state.destroyed) {
          const echoed = applyBufferedEcho(inFlight.echoed, !signal?.aborted);
          if (echoed.status === 'applied') return echoed;
        }
        dropUnwritten();
        if (signal?.aborted) return { status: 'aborted' };
        if (isStale()) return { status: 'stale' };
        return {
          status: 'rejected',
          ...(decision.code === undefined ? {} : { code: decision.code }),
        };
      }
      if (
        decision.status !== 'commit' ||
        (decision.thread === null) !== (proposed === null) ||
        (decision.version !== undefined && !isVersion(decision.version))
      ) {
        throw new Error('Invalid comment mutation decision');
      }
      const rawCanonical =
        decision.thread === null ? null : prepareCommentThread(decision.thread);
      if (
        rawCanonical &&
        (rawCanonical.id !== id ||
          !isEqual(rawCanonical.target, proposed?.target))
      ) {
        throw new Error(
          'Comment mutation cannot replace thread identity or target'
        );
      }

      const echoedUpsert =
        inFlight.echoed?.kind === 'upsert' ? inFlight.echoed : null;
      const echoedDelete =
        inFlight.echoed?.kind === 'delete' ? inFlight.echoed : null;
      const canonical =
        rawCanonical &&
        echoedUpsert &&
        echoedUpsert.thread.version !== undefined &&
        (rawCanonical.version === undefined ||
          echoedUpsert.thread.version > rawCanonical.version)
          ? echoedUpsert.thread
          : rawCanonical;
      const existingAttached = ctx.hasAttachedLiveAnchor(state.anchors.get(id));
      const effectiveEncodedAnchor =
        !location && existingAttached
          ? encodedAnchor
          : (echoedUpsert?.anchor ?? encodedAnchor);
      const deleteVersion =
        canonical === null
          ? (() => {
              const versions = [decision.version, echoedDelete?.version].filter(
                (v): v is number => v !== undefined
              );
              return versions.length > 0
                ? Math.max(...versions)
                : previous?.version;
            })()
          : undefined;

      if (state.destroyed) return { status: 'stale' };

      const abortedAfterCommit = Boolean(signal?.aborted);
      const applyAdmission = admitCommit(canonical, {
        abortedAfterCommit,
        allowAlreadyPublished: true,
        decisionVersion: decision.version,
        deleteVersion,
      });
      if (!applyAdmission) {
        return { status: 'stale' };
      }

      const resolvedCommitAnchor =
        canonical !== null
          ? resolveEchoWireAnchor(
              canonical.target.type,
              echoedUpsert?.anchor,
              existingAttached && !location ? undefined : location,
              effectiveEncodedAnchor
            )
          : {
              nextAnchorRange: undefined,
              nextEncoded: effectiveEncodedAnchor,
              nextLocation: undefined,
              nextUnresolvedAnchor: undefined,
            };

      const result = commitStorage({
        activateHandoff: !abortedAfterCommit ? activateHandoff : undefined,
        afterWrite: !abortedAfterCommit ? afterWrite : undefined,
        anchor: resolvedCommitAnchor.nextLocation,
        anchorRange: resolvedCommitAnchor.nextAnchorRange,
        canonical,
        commandEditor,
        createHistoryStep: !abortedAfterCommit ? createHistoryStep : undefined,
        encodedAnchor: resolvedCommitAnchor.nextEncoded,
        id,
        operation,
        previous,
        unresolvedAnchor: resolvedCommitAnchor.nextUnresolvedAnchor,
      });
      if (result.status === 'applied') {
        applyAdmission();
        rememberSettledMutationId(id, mutationId);
        if (canonical === null) lastSettledMutationByThread.delete(id);
      }
      return result;
    } finally {
      if (location && rangesAwaitingMutate.get(id) === location) {
        rangesAwaitingMutate.delete(id);
      }
      host.announceAnchors();
    }
  };

  const createExternalStorageAdapter = (): CommentStorageAdapter => ({
    commit: commitExternalThread,
    storedRevision: () =>
      withStoredAuthoredRead(editor, () => editor.read.revision()),
  });

  return {
    applyRemoteUpdate,
    commitMutation,
    createExternalStorageAdapter,
    destroy: () => {
      deletedVersions.clear();
      localUndoTombstones.clear();
      lastSettledMutationByThread.clear();
      inFlightMutations.clear();
      settledMutationIds.clear();
    },
    hasInFlightMutation: (id: string) => inFlightMutations.has(id),
  };
};
