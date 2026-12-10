import { AuthoredPlugin } from '../../authored';
import {
  createEditorView,
  type Editor,
  type EditorDocumentValue,
  ElementApi,
} from '../../core';
import type { DocId } from '../../workspace';
import {
  type CheckpointRestoreMode,
  createDocumentCheckpoints,
  type DocumentCheckpointCompareResult,
  type DocumentCheckpointRestoreResult,
  type DocumentCheckpoints,
  type DocumentCheckpointsOptions,
  type NamedCheckpoint,
} from '../../workspace/history';
import {
  type AgentArtifactDescriptor,
  type AgentPermissionTier,
  type ArtifactReviewComment,
  type ArtifactTurnChunk,
  type ArtifactTurnHandler,
  type ArtifactTurnRecord,
  type ArtifactTurnResult,
  type ArtifactTurnStopReason,
  canonicalizeWorkspaceJson,
  computeStreamedWordDiff,
  countArtifactWords,
  describeTarget,
  diffWords,
  formatArtifactTurnStopMessage,
  formatReviewCommentChip,
  listTargets,
  type PermissionResolution,
  pointAtOffset,
  resolveArtifactTurnFinalStatus,
  resolvePermissionTier,
  selectArtifactTarget,
  spansToHunks,
  type WordDiffSpan,
} from '../artifacts';

/** Input describing one tracked-suggestion proposal write on a target block. */
export type WriteArtifactProposalOptions = Readonly<{
  agentId: string;
  blockId: string;
  changeId: string;
  reason?: string;
  spans: readonly WordDiffSpan[];
}>;

/** Configuration for `createArtifactTurnController`. */
export type ArtifactTurnControllerOptions = Readonly<{
  agentId?: string;
  artifact: AgentArtifactDescriptor;
  /** Optional pre-existing `DocumentCheckpoints` store; created automatically when omitted. */
  checkpoints?: DocumentCheckpoints;
  /** Options forwarded when the controller creates its own `DocumentCheckpoints` store. */
  checkpointsOptions?: DocumentCheckpointsOptions;
  defaultTier?: AgentPermissionTier;
  editor?: Editor | null;
  managedPolicyCap?: AgentPermissionTier;
  onSubmitTurn: ArtifactTurnHandler;
  /** Delay between revealed words for one-shot turn results (defaults to `0`). */
  streamIntervalMs?: number;
  userId?: string;
}>;

/** Immutable snapshot of the artifact turn controller state (`useSyncExternalStore`-safe). */
export type ArtifactTurnControllerState = Readonly<{
  activeTurnId: string | null;
  artifact: AgentArtifactDescriptor;
  baseline: EditorDocumentValue | null;
  checkpoints: readonly NamedCheckpoint[];
  managedPolicyCap: AgentPermissionTier;
  requestedTier: AgentPermissionTier;
  streaming: boolean;
  tier: AgentPermissionTier;
  turns: readonly ArtifactTurnRecord[];
}>;

/** Input for starting one artifact rewrite turn through the controller. */
export type RunArtifactTurnInput = Readonly<{
  blockId?: string;
  comments?: readonly ArtifactReviewComment[];
  prompt: string;
  /** Optional override for the turn handler on this turn only. */
  submitTurn?: ArtifactTurnHandler;
}>;

/** Result returned once a turn completes, halts, fails, or is refused before starting. */
export type RunArtifactTurnOutcome =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      ok: true;
      turn: ArtifactTurnRecord;
    }>
  | Readonly<{
      error?: string;
      ok: false;
      reason: ArtifactTurnStopReason;
      turn: ArtifactTurnRecord;
    }>
  | Readonly<{
      ok: false;
      reason: 'empty-input' | 'no-editor' | 'no-target';
    }>;

/** Result of accepting or rejecting a turn's tracked proposal. */
export type DecideArtifactTurnResult =
  | Readonly<{
      ok: true;
      status: 'approved' | 'rejected';
      turn: ArtifactTurnRecord;
    }>
  | Readonly<{
      ok: false;
      reason: 'already-reviewed' | 'no-editor' | 'not-found';
      turn?: ArtifactTurnRecord;
    }>;

/** Options controlling `controller.rewind(checkpointId)`. */
export type RewindArtifactOptions = Readonly<{
  author?: string;
  mode?: CheckpointRestoreMode;
  origin?: string;
  /** Record a forward rewind checkpoint after restoring (defaults to `true`). */
  recordCheckpoint?: boolean;
}>;

/** Result returned by `controller.rewind(checkpointId)`. */
export type RewindArtifactResult =
  | Readonly<{
      checkpoint?: NamedCheckpoint;
      ok: true;
      restored: Extract<
        DocumentCheckpointRestoreResult,
        { status: 'restored' }
      >;
    }>
  | Readonly<{
      ok: false;
      result: Exclude<DocumentCheckpointRestoreResult, { status: 'restored' }>;
    }>;

/** Headless controller coordinating artifact turns, tracked diffs, and workspace checkpoints. */
export type ArtifactTurnController = Readonly<{
  attachEditor: (editor: Editor | null) => void;
  bookmarkCheckpoint: (
    checkpointId: string,
    bookmarked?: boolean
  ) => Promise<NamedCheckpoint | undefined>;
  checkpoints: DocumentCheckpoints;
  compareCheckpoints: (
    fromId: string | null,
    toId?: string | null
  ) => Promise<DocumentCheckpointCompareResult>;
  decideTurn: (
    turnIdOrChangeId: string,
    action: 'accept' | 'reject'
  ) => DecideArtifactTurnResult;
  dispose: () => void;
  getState: () => ArtifactTurnControllerState;
  requestTier: (tier: AgentPermissionTier) => PermissionResolution;
  rewind: (
    checkpointId: string,
    options?: RewindArtifactOptions
  ) => Promise<RewindArtifactResult>;
  runTurn: (input: RunArtifactTurnInput) => Promise<RunArtifactTurnOutcome>;
  setArtifact: (artifact: AgentArtifactDescriptor) => void;
  stopTurn: (reason?: ArtifactTurnStopReason) => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

type ActiveTurnRun = {
  changeId: string;
  controller: AbortController;
  reason: ArtifactTurnStopReason | null;
};

function isAsyncIterable(
  value:
    | ArtifactTurnResult
    | AsyncIterable<ArtifactTurnChunk>
    | Promise<ArtifactTurnResult>
): value is AsyncIterable<ArtifactTurnChunk> {
  return (
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value
  );
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();

  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);

    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

function withdrawChange(
  editor: Editor,
  agentId: string,
  changeId: string
): boolean {
  const existing = editor.plugin(AuthoredPlugin).read.change(changeId);
  if (!existing) return false;

  createEditorView(editor, { authorId: agentId }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).withdraw([existing]);
  });

  return true;
}

/**
 * Replaces an artifact turn's pending authored suggestion with the tracked diff
 * described by `options.spans`. Withdraws any prior partial proposal for
 * `options.changeId` before applying hunks end-to-start so `before` offsets stay
 * exact across streaming ticks without polluting undo history.
 */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  const hunks = spansToHunks(options.spans);
  const existing = editor.plugin(AuthoredPlugin).read.change(options.changeId);

  if (hunks.length === 0 && !existing) return false;

  let mutated = false;

  createEditorView(editor, { authorId: options.agentId }).update((tx) => {
    tx.history.skip();

    if (existing) {
      tx.plugin(AuthoredPlugin).withdraw([existing]);
      mutated = true;
    }
    if (hunks.length === 0) return;

    const initialEntry = tx.nodes.byId(options.blockId);
    if (!initialEntry || !ElementApi.isElement(initialEntry.node)) return;

    tx.plugin(AuthoredPlugin).propose({
      changeId: options.changeId,
      ...(options.reason ? { data: { reason: options.reason } } : {}),
    });

    for (const hunk of [...hunks].reverse()) {
      const entry = tx.nodes.byId(options.blockId);
      if (!entry || !ElementApi.isElement(entry.node)) break;

      const anchor = pointAtOffset(entry.node, entry.path, hunk.start);
      const focus = pointAtOffset(entry.node, entry.path, hunk.end);
      if (!anchor || !focus) continue;

      const anchorPoint = { offset: anchor.offset, path: [...anchor.path] };
      const focusPoint = { offset: focus.offset, path: [...focus.path] };

      if (hunk.deleteText) {
        tx.text.delete({ at: { anchor: anchorPoint, focus: focusPoint } });
      }
      if (hunk.insertText) {
        tx.text.insert(hunk.insertText, { at: anchorPoint });
      }
      mutated = true;
    }
  });

  return mutated;
}

/**
 * Accepts or rejects a pending `AuthoredPlugin` change as a single undoable
 * history batch. Returns `false` when the change no longer exists.
 */
export function decideChange(
  editor: Editor,
  changeId: string,
  action: 'accept' | 'reject'
): boolean {
  const change = editor.plugin(AuthoredPlugin).read.change(changeId);
  if (!change) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }]);
  });

  return true;
}

/**
 * Creates a headless, zero-AI-SDK-peer-dep controller that coordinates streamed
 * artifact rewrites, mid-stream edit detection, permission-tier clamping,
 * tracked proposal accept/reject, and `platejs/workspace` checkpoint rewind.
 */
export function createArtifactTurnController(
  options: ArtifactTurnControllerOptions
): ArtifactTurnController {
  const agentId = options.agentId ?? 'agent';
  const userId = options.userId ?? 'you';
  const managedPolicyCap = options.managedPolicyCap ?? 'auto';
  const streamIntervalMs =
    options.streamIntervalMs !== undefined &&
    Number.isFinite(options.streamIntervalMs) &&
    options.streamIntervalMs > 0
      ? Math.floor(options.streamIntervalMs)
      : 0;

  let activeEditor: Editor | null = options.editor ?? null;
  let { artifact } = options;
  let requestedTier: AgentPermissionTier = options.defaultTier ?? 'supervised';
  let baseline: EditorDocumentValue | null = activeEditor
    ? activeEditor.read.value()
    : null;
  let turns: readonly ArtifactTurnRecord[] = [];
  let activeRun: ActiveTurnRun | null = null;
  let activeTurnId: string | null = null;
  let seq = 0;
  let cachedState: ArtifactTurnControllerState | null = null;

  const checkpoints =
    options.checkpoints ??
    createDocumentCheckpoints(activeEditor, {
      docId: (options.checkpointsOptions?.docId ?? artifact.id) as DocId,
      ...options.checkpointsOptions,
    });

  const listeners = new Set<() => void>();

  const invalidateAndNotify = (): void => {
    cachedState = null;
    for (const listener of listeners) listener();
  };

  const unsubscribeCheckpoints = checkpoints.subscribe(() => {
    invalidateAndNotify();
  });

  const effectiveTier = (): AgentPermissionTier =>
    resolvePermissionTier(requestedTier, managedPolicyCap).effective;

  const nextId = (prefix: string): string => {
    seq += 1;

    return `${prefix}-${seq}`;
  };

  const nextTurnIndex = (): number => {
    let maxTurn = 0;

    for (const item of turns) {
      if (item.artifactId === artifact.id && item.turnIndex > maxTurn) {
        maxTurn = item.turnIndex;
      }
    }
    for (const cp of checkpoints.list()) {
      const cpTurn = cp.metadata?.turnIndex;
      if (
        typeof cpTurn === 'number' &&
        Number.isFinite(cpTurn) &&
        cpTurn > maxTurn
      ) {
        maxTurn = Math.floor(cpTurn);
      }
    }

    return maxTurn + 1;
  };

  const patchTurn = (
    turnId: string,
    patch: Partial<ArtifactTurnRecord>
  ): ArtifactTurnRecord | undefined => {
    let updated: ArtifactTurnRecord | undefined;

    turns = turns.map((item) => {
      if (item.id !== turnId) return item;
      updated = Object.freeze({ ...item, ...patch });

      return updated;
    });
    if (updated) invalidateAndNotify();

    return updated;
  };

  const stopTurn = (reason: ArtifactTurnStopReason = 'stopped'): boolean => {
    if (!activeRun) return false;
    const current = activeRun;

    current.reason = reason;
    activeRun = null;
    activeTurnId = null;
    current.controller.abort();
    invalidateAndNotify();

    return true;
  };

  const getState = (): ArtifactTurnControllerState => {
    if (cachedState === null) {
      cachedState = Object.freeze({
        activeTurnId,
        artifact,
        baseline,
        checkpoints: checkpoints.list(),
        managedPolicyCap,
        requestedTier,
        streaming: activeRun !== null,
        tier: effectiveTier(),
        turns,
      });
    }

    return cachedState;
  };

  const attachEditor = (editor: Editor | null): void => {
    activeEditor = editor;
    checkpoints.attachEditor(editor);
    if (editor && baseline === null) {
      baseline = editor.read.value();
    }
    invalidateAndNotify();
  };

  const setArtifact = (nextArtifact: AgentArtifactDescriptor): void => {
    if (nextArtifact.id !== artifact.id) {
      stopTurn('switched');
    }
    artifact = nextArtifact;
    invalidateAndNotify();
  };

  const requestTier = (nextTier: AgentPermissionTier): PermissionResolution => {
    const resolution = resolvePermissionTier(nextTier, managedPolicyCap);
    if (!resolution.escalated) {
      requestedTier = resolution.effective;
      invalidateAndNotify();
    }

    return resolution;
  };

  const runTurn = async (
    input: RunArtifactTurnInput
  ): Promise<RunArtifactTurnOutcome> => {
    const editor = activeEditor;
    if (!editor) {
      return Object.freeze({
        ok: false as const,
        reason: 'no-editor' as const,
      });
    }

    const prompt = input.prompt.trim();
    const attached = (input.comments ?? []).filter(
      (item) => item.artifactId === artifact.id
    );
    if (!prompt && attached.length === 0) {
      return Object.freeze({
        ok: false as const,
        reason: 'empty-input' as const,
      });
    }

    const targets = listTargets(editor.read.value());
    const target = selectArtifactTarget(
      targets,
      input.blockId ?? attached[0]?.blockId
    );
    if (!target) {
      return Object.freeze({
        ok: false as const,
        reason: 'no-target' as const,
      });
    }

    stopTurn('replaced');

    const turnArtifact = artifact;
    const turnTier = effectiveTier();
    const turnIndex = nextTurnIndex();
    const changeId = nextId(`agent-${turnArtifact.id}`);
    const turnId = nextId('turn');

    const run: ActiveTurnRun = {
      changeId,
      controller: new AbortController(),
      reason: null,
    };
    activeRun = run;
    activeTurnId = turnId;

    baseline = editor.read.value();

    // Withdraw any superseded pending proposals on the same artifact block
    // before reading `before`, so diff offsets match the clean block text.
    const superseded = turns.flatMap((item) => {
      if (
        item.artifactId !== turnArtifact.id ||
        item.blockId !== target.id ||
        (item.status !== 'approval' && item.status !== 'review')
      ) {
        return [];
      }
      const existingChange = editor
        .plugin(AuthoredPlugin)
        .read.change(item.changeId);

      return existingChange ? [existingChange] : [];
    });

    if (superseded.length > 0) {
      createEditorView(editor, { authorId: agentId }).update((tx) => {
        tx.history.skip();
        tx.plugin(AuthoredPlugin).withdraw(superseded);
      });
    }

    const before =
      listTargets(editor.read.value()).find((item) => item.id === target.id)
        ?.text ?? target.text;

    const sentComments = attached.map((item) => ({
      ...item,
      body: item.body || prompt || 'Rewrite this block.',
    }));
    const chips = sentComments.map((item) => formatReviewCommentChip(item));

    const initialTurn: ArtifactTurnRecord = Object.freeze({
      artifactId: turnArtifact.id,
      blockId: target.id,
      changeId,
      id: turnId,
      prompt,
      reply: '',
      status: 'streaming',
      tier: turnTier,
      totalWords: 0,
      turnIndex,
      words: 0,
    });
    turns = [...turns, initialTurn];
    invalidateAndNotify();

    const reason = truncateText(
      `Turn ${turnIndex}: ${prompt || 'Rewrite'}`,
      80
    );
    let fingerprint = canonicalizeWorkspaceJson(editor.read.value());
    let appliedProposal = false;
    let reply = '';
    let errorMessage: string | undefined;

    const apply = (
      spans: readonly WordDiffSpan[],
      words: number,
      totalWords: number
    ): boolean => {
      if (run.controller.signal.aborted || run.reason !== null) return false;
      if (canonicalizeWorkspaceJson(editor.read.value()) !== fingerprint) {
        run.reason = 'edited';
        if (activeRun === run) {
          activeRun = null;
          activeTurnId = null;
        }
        run.controller.abort();

        return false;
      }

      const mutated = writeProposal(editor, {
        agentId,
        blockId: target.id,
        changeId,
        reason,
        spans,
      });
      if (mutated) {
        appliedProposal = true;
        fingerprint = canonicalizeWorkspaceJson(editor.read.value());
      }
      patchTurn(turnId, { totalWords, words });

      return true;
    };

    try {
      const handler = input.submitTurn ?? options.onSubmitTurn;
      const output = handler({
        artifact: turnArtifact,
        before,
        blockId: target.id,
        chips,
        prompt,
        signal: run.controller.signal,
        text: [...chips.map((chip) => chip.safeText), prompt]
          .filter(Boolean)
          .join('\n'),
        tier: turnTier,
        turnIndex,
      });

      if (isAsyncIterable(output)) {
        let text = '';

        for await (const chunk of output) {
          if (run.controller.signal.aborted || run.reason !== null) break;
          if (chunk.type === 'reply') {
            reply += chunk.text;
            patchTurn(turnId, { reply });
            continue;
          }
          text = chunk.type === 'delta' ? text + chunk.text : chunk.text;
          const words = countArtifactWords(text);
          if (!apply(diffWords(before, text), words, words)) break;
        }
      } else {
        const result = await output;
        reply = result.reply ?? '';

        if (!run.controller.signal.aborted && run.reason === null) {
          const initialDiff = computeStreamedWordDiff(
            before,
            result.rewrite,
            0
          );
          const { totalWords } = initialDiff;

          if (streamIntervalMs <= 0 || totalWords === 0) {
            apply(diffWords(before, result.rewrite), totalWords, totalWords);
          } else {
            for (let words = 1; words <= totalWords; words += 1) {
              await waitWithAbort(streamIntervalMs, run.controller.signal);
              const step = computeStreamedWordDiff(
                before,
                result.rewrite,
                words
              );
              if (!apply(step.spans, step.visibleWordCount, step.totalWords)) {
                break;
              }
            }
          }
        }
      }
    } catch (error) {
      errorMessage =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : 'The agent turn failed.';
      run.reason ??= 'failed';
    }

    if (activeRun === run) {
      activeRun = null;
      activeTurnId = null;
    }

    const stoppedReason = run.reason;

    if (stoppedReason !== null) {
      if (
        appliedProposal &&
        stoppedReason !== 'switched' &&
        stoppedReason !== 'rewound'
      ) {
        withdrawChange(editor, agentId, changeId);
      }

      if (stoppedReason === 'failed') {
        const finalTurn =
          patchTurn(turnId, {
            ...(errorMessage !== undefined ? { error: errorMessage } : {}),
            reply:
              errorMessage || reply || formatArtifactTurnStopMessage('failed'),
            status: 'failed',
            stopReason: 'failed',
          }) ?? initialTurn;

        return Object.freeze({
          ...(errorMessage !== undefined ? { error: errorMessage } : {}),
          ok: false as const,
          reason: 'failed' as const,
          turn: finalTurn,
        });
      }

      const finalTurn =
        patchTurn(turnId, {
          reply: formatArtifactTurnStopMessage(stoppedReason),
          status: 'stopped',
          stopReason: stoppedReason,
        }) ?? initialTurn;

      return Object.freeze({
        ok: false as const,
        reason: stoppedReason,
        turn: finalTurn,
      });
    }

    let finalStatus = appliedProposal
      ? resolveArtifactTurnFinalStatus(turnTier)
      : ('applied' as const);

    if (
      appliedProposal &&
      turnTier === 'auto' &&
      !decideChange(editor, changeId, 'accept')
    ) {
      finalStatus = 'review';
    }

    const checkpoint = await checkpoints.create(`Turn ${turnIndex}`, {
      author: userId,
      metadata: {
        artifactId: turnArtifact.id,
        permissionTier: turnTier,
        turnIndex,
      },
      origin: 'artifact-turn',
    });

    const finalReply =
      reply || `Rewrote ${describeTarget(target)} in ${turnArtifact.title}.`;
    const finalTurn =
      patchTurn(turnId, {
        checkpointId: checkpoint.id,
        reply: finalReply,
        status: finalStatus,
      }) ?? initialTurn;

    return Object.freeze({
      checkpoint,
      ok: true as const,
      turn: finalTurn,
    });
  };

  const decideTurn = (
    turnIdOrChangeId: string,
    action: 'accept' | 'reject'
  ): DecideArtifactTurnResult => {
    const editor = activeEditor;
    if (!editor) {
      return Object.freeze({
        ok: false as const,
        reason: 'no-editor' as const,
      });
    }

    const targetTurn = turns.find(
      (item) =>
        item.id === turnIdOrChangeId || item.changeId === turnIdOrChangeId
    );
    if (!targetTurn) {
      return Object.freeze({
        ok: false as const,
        reason: 'not-found' as const,
      });
    }

    if (decideChange(editor, targetTurn.changeId, action)) {
      const status = action === 'accept' ? 'approved' : 'rejected';
      const updated = patchTurn(targetTurn.id, { status }) ?? targetTurn;

      return Object.freeze({ ok: true as const, status, turn: updated });
    }

    const updated =
      patchTurn(targetTurn.id, { status: 'review' }) ?? targetTurn;

    return Object.freeze({
      ok: false as const,
      reason: 'already-reviewed' as const,
      turn: updated,
    });
  };

  const rewind = async (
    checkpointId: string,
    rewindOptions?: RewindArtifactOptions
  ): Promise<RewindArtifactResult> => {
    stopTurn('rewound');

    const restored = await checkpoints.restore(checkpointId, {
      author: rewindOptions?.author ?? userId,
      ...(rewindOptions?.mode !== undefined
        ? { mode: rewindOptions.mode }
        : {}),
      origin: rewindOptions?.origin ?? 'artifact-rewind',
    });

    if (restored.status !== 'restored') {
      return Object.freeze({ ok: false as const, result: restored });
    }

    baseline = restored.document;
    turns = turns.map((item) =>
      item.artifactId === artifact.id &&
      (item.status === 'approval' || item.status === 'review')
        ? Object.freeze({ ...item, status: 'rewound' as const })
        : item
    );

    let rewindCheckpoint: NamedCheckpoint | undefined;

    if (rewindOptions?.recordCheckpoint !== false) {
      const turnIndex = nextTurnIndex();
      rewindCheckpoint = await checkpoints.create(
        `Turn ${turnIndex} · rewind to ${restored.checkpoint.name}`,
        {
          author: rewindOptions?.author ?? userId,
          metadata: {
            artifactId: artifact.id,
            permissionTier: effectiveTier(),
            targetCheckpointId: restored.checkpoint.id,
            turnIndex,
          },
          origin: 'artifact-rewind',
        }
      );
    } else {
      invalidateAndNotify();
    }

    return Object.freeze({
      ...(rewindCheckpoint !== undefined
        ? { checkpoint: rewindCheckpoint }
        : {}),
      ok: true as const,
      restored,
    });
  };

  const dispose = (): void => {
    stopTurn('switched');
    unsubscribeCheckpoints();
    listeners.clear();
  };

  return Object.freeze({
    attachEditor,
    bookmarkCheckpoint: (checkpointId, bookmarked) =>
      checkpoints.bookmark(checkpointId, bookmarked),
    checkpoints,
    compareCheckpoints: (fromId, toId) => checkpoints.compare(fromId, toId),
    decideTurn,
    dispose,
    getState,
    requestTier,
    rewind,
    runTurn,
    setArtifact,
    stopTurn,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });
}
