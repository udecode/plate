import { authoredChange, authoredWithdraw } from '../../authored';
import {
  blockOf,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  hasPlugin,
  isCollapsed,
  type NodeJSON,
  type NodeKey,
  rangeOf,
  selectionOf,
  type Span,
  textOf,
  type Transaction,
} from '../../core';
import { type MarkdownStream, markdownStream } from '../../markdown';
import {
  getParagraphType,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import { createAIDraftActions } from './aiDraftSessionActions.internal';
import { findDraftCommentRange } from './aiDraftSessionComment.internal';
import {
  type AIDraftActionResult,
  type AIDraftCommentMatch,
  type AIDraftMode,
  type AIDraftMutableState,
  type AIDraftSession,
  type AIDraftSessionCtx,
  type AIDraftSessionOptions,
  type AIDraftSnapshot,
  type AIDraftSpeculativeLane,
  type AIDraftTableCellRecord,
  type AIPluginStatus,
  captureTargetAnchor as captureTargetAnchorHelper,
  createDraftRangeAnchor,
  EMPTY_DRAFT_NODES,
  openDetachedDraftSpeculativeLane,
  projectBlocksForRoot,
  projectSingleBlock,
  readNodeAnchor,
  type SessionBlockAnchor,
  toElementValue,
  trimTrailingEmptyParagraphs,
  type Value,
} from './aiDraftSessionHelpers.internal';
import { createAIDraftLanding } from './aiDraftSessionLanding.internal';
import {
  getEditorEffectiveLens,
  sanitizeRemoteMediaNodes,
  tryResolveAILensView,
} from './aiPolicy.internal';
import {
  blockAtPath,
  cloneJsonValue,
  type IndexPath as Path,
  normalizeRoot,
  pathCompare,
  pathOfBlock,
  selectionRootOf,
} from './aiTree.internal';
import { extractAIPlainText } from './contracts/draft-and-proposals';
import { projectBlocksForTarget } from './contracts/workspace-projection';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
  resolveAISelectedBlocks,
  resolvePartialBlockSelection,
} from './lockedContext.internal';

export type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftMode,
  AIDraftSession,
  AIDraftSessionOptions,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
  AIPluginStatus,
};

export const createAIDraftSession = (
  rawEditor: Editor,
  options: AIDraftSessionOptions
): AIDraftSession => {
  if (
    typeof options.authorId !== 'string' ||
    options.authorId.trim().length === 0
  ) {
    throw new TypeError('createAIDraftSession requires a non-empty authorId.');
  }

  const confinedEditor = tryResolveAILensView(
    rawEditor,
    options.lens,
    'createAIDraftSession'
  );
  const editor = confinedEditor ?? rawEditor;
  const { authorId, mode } = options;
  const effectiveLens = getEditorEffectiveLens(rawEditor, options.lens);
  const currentSelection = confinedEditor ? selectionOf(editor) : null;
  const pinnedRoot = selectionRootOf(currentSelection);
  const normalizedRoot = normalizeRoot(pinnedRoot);
  const baselineRevision = editor.state.version;

  const rawSelectedEntries = resolveAISelectedBlocks(rawEditor).entries;
  const { byRawIndex } = projectBlocksForTarget(
    rawEditor,
    options.lens,
    normalizedRoot
  );
  const visibleEntries = confinedEditor
    ? effectiveLens
      ? rawSelectedEntries.filter(([, path]) => {
          const topIdx = path[0];
          return topIdx !== undefined && byRawIndex.has(topIdx);
        })
      : rawSelectedEntries
    : ([] as ReadonlyArray<readonly [ElementNode, Path]>);

  const selectionContainsHiddenBlocks =
    !confinedEditor ||
    visibleEntries.length < rawSelectedEntries.length ||
    visibleEntries.some(([, path]) =>
      isLensPathPrunedContainer(editor, path, normalizedRoot, options.lens)
    );

  const currentRange = rangeOf(currentSelection);
  const selectionAnchor =
    confinedEditor && currentRange && !isCollapsed(currentRange)
      ? createDraftRangeAnchor(editor, currentRange)
      : null;

  const targetNodeKeys: NodeKey[] = [];

  for (const [, path] of visibleEntries) {
    const blk = blockAtPath(editor, path, normalizedRoot);
    if (blk) targetNodeKeys.push(blk.key);
  }

  if (confinedEditor && targetNodeKeys.length === 0 && currentRange) {
    const currentBlock = blockOf(editor, currentRange.focus);
    if (currentBlock) targetNodeKeys.push(currentBlock.key);
  }

  const lockedBlockKeys = new Map<string, NodeKey>();
  const expectedLockedRefs: string[] = [];

  for (const lockedRef of options.lockedBlocks ?? []) {
    const blk = confinedEditor
      ? blockAtPath(editor, lockedRef.path, normalizedRoot)
      : null;

    if (blk) {
      lockedBlockKeys.set(lockedRef.ref, blk.key);
      expectedLockedRefs.push(lockedRef.ref);
    }
  }

  const tableCellAllowlist = new Map<string, NodeKey>();

  for (const cellRef of options.tableCells ?? []) {
    if (!confinedEditor) continue;

    const blk = blockAtPath(editor, cellRef.path, normalizedRoot);
    if (blk) {
      tableCellAllowlist.set(cellRef.ref, blk.key);
    }
  }

  const lockedBlockPathKeys = new Set(
    (options.lockedBlocks ?? []).map((entry) => entry.path.join(','))
  );
  const candidatePartial =
    confinedEditor && !selectionContainsHiddenBlocks
      ? resolvePartialBlockSelection(editor, undefined, options.lens)
      : null;
  const partialSelection =
    candidatePartial &&
    !lockedBlockPathKeys.has(candidatePartial.blockPath.join(','))
      ? candidatePartial
      : null;
  const partialRangeAnchor = partialSelection
    ? createDraftRangeAnchor(editor, partialSelection.trimmedRange)
    : null;
  const projectedPartialBlock = partialSelection
    ? projectSingleBlock(editor, partialSelection.slicedBlock)
    : null;
  const baselinePartialBlock = projectedPartialBlock
    ? cloneJsonValue(projectedPartialBlock)
    : null;
  const baselinePartialOffsets = (() => {
    if (!partialSelection) return null;
    const blk = blockAtPath(editor, partialSelection.blockPath, normalizedRoot);
    if (!blk) return null;
    const { from } = ends(partialSelection.trimmedRange);
    const prefixText = textOf(editor, {
      anchor: {
        assoc: 1,
        pos: blk.start,
        ...(blk.root ? { root: blk.root } : {}),
      },
      focus: { assoc: -1, pos: from, ...(blk.root ? { root: blk.root } : {}) },
    });
    const selectedText = textOf(editor, partialSelection.trimmedRange);
    return {
      end: prefixText.length + selectedText.length,
      start: prefixText.length,
    };
  })();

  const anchorKey: NodeKey | null = targetNodeKeys.at(-1) ?? null;
  const sourceText = projectedPartialBlock
    ? extractAIPlainText([projectedPartialBlock])
    : visibleEntries.length > 0
      ? extractAIPlainText(
          projectBlocksForRoot(editor, pinnedRoot, visibleEntries)
        )
      : '';

  const state: AIDraftMutableState = {
    baselineLockedSourceRuns: null,
    baselineSourceNodes: null,
    disposed: false,
    hasTableCellEdits: false,
    rawMarkdown: '',
  };
  let stream: MarkdownStream | null = null;
  let lastCommittedRevision: number | null = null;
  let speculativeLane: AIDraftSpeculativeLane | null = null;

  const captureTargetAnchor = (view: Editor): SessionBlockAnchor[] | null =>
    captureTargetAnchorHelper(view, targetNodeKeys);

  let targetAnchor: SessionBlockAnchor[] | null = captureTargetAnchor(editor);
  const cellAnchorRevisions = new Map<NodeKey, string | null>();

  for (const key of tableCellAllowlist.values()) {
    cellAnchorRevisions.set(key, readNodeAnchor(editor, key)?.revision ?? null);
  }

  const refreshAnchors = (
    refreshOptions?: Readonly<{
      onlyCellKey?: NodeKey;
      refreshTargetAnchor?: boolean;
    }>
  ) => {
    lastCommittedRevision = editor.state.version;
    if (refreshOptions?.onlyCellKey !== undefined) {
      const { onlyCellKey, refreshTargetAnchor } = refreshOptions;

      cellAnchorRevisions.set(
        onlyCellKey,
        readNodeAnchor(editor, onlyCellKey)?.revision ?? null
      );
      if (refreshTargetAnchor) {
        targetAnchor = captureTargetAnchor(editor);
      }

      return;
    }
    targetAnchor = captureTargetAnchor(editor);
    for (const key of tableCellAllowlist.values()) {
      cellAnchorRevisions.set(
        key,
        readNodeAnchor(editor, key)?.revision ?? null
      );
    }
  };

  let snapshot: AIDraftSnapshot = Object.freeze({
    anchorKey,
    changeId: null,
    draftNodes: EMPTY_DRAFT_NODES,
    error: null,
    mode,
    root: pinnedRoot,
    sourceText,
    status: 'streaming',
  });

  const listeners = new Set<(next: AIDraftSnapshot) => void>();

  const emit = (patch: Partial<AIDraftSnapshot>): AIDraftSnapshot => {
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });

    for (const listener of [...listeners]) {
      listener(snapshot);
    }

    return snapshot;
  };

  const ensureStream = (): MarkdownStream | null => {
    if (!hasPlugin(editor, 'markdown')) {
      return null;
    }

    if (!stream) {
      stream = markdownStream(editor, {
        lossPolicy: 'allow',
        mode: 'blocks',
      });
    }

    return stream;
  };

  const sanitizeDraftOutput = (
    nodes: readonly NodeJSON[]
  ): Readonly<{ nodes: Value; removedUrls: readonly string[] }> => {
    const sanitized = sanitizeRemoteMediaNodes(
      nodes,
      options.allowRemoteMediaUrl
    );

    return {
      nodes: trimTrailingEmptyParagraphs(
        editor,
        toElementValue(sanitized.nodes)
      ),
      removedUrls: sanitized.removedUrls,
    };
  };

  const openDetachedSpeculativeLane = () =>
    openDetachedDraftSpeculativeLane(
      editor,
      targetNodeKeys,
      pinnedRoot,
      authorId,
      mode
    );

  const reviseSpeculativeLane = (
    nodes: Value,
    _phase: 'final' | 'streaming'
  ) => {
    if (!speculativeLane) return;

    const laneSnap = speculativeLane.snapshot();
    if (laneSnap.status !== 'active') return;
    speculativeLane.revise({ tail: nodes });
  };

  const abortSpeculativeLane = () => {
    if (!speculativeLane) return;
    speculativeLane.abort();
    speculativeLane = null;
  };

  speculativeLane = openDetachedSpeculativeLane();

  const updateStreamPreview = (nextNodes: readonly NodeJSON[]) => {
    const sanitized = sanitizeDraftOutput(nextNodes);
    const frozenNodes = Object.freeze([...sanitized.nodes]);

    reviseSpeculativeLane(frozenNodes, 'streaming');

    return emit({
      draftNodes: frozenNodes,
      error: null,
      status: 'streaming',
    });
  };

  const resolveOrderedTargets = (
    host: Editor | Transaction = editor
  ): Array<readonly [ElementNode, Path]> | null => {
    if (targetNodeKeys.length === 0) return null;

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const key of targetNodeKeys) {
      const blk = elementOf(host, key);
      if (!blk) return null;
      const path = pathOfBlock(host, blk);
      if (path.length === 0) return null;
      entries.push([blk.node, path]);
    }

    entries.sort(([, left], [, right]) => pathCompare(left, right));

    return entries;
  };

  const isTargetAnchorCurrent = (): boolean => {
    if (targetAnchor === null) {
      return (
        editor.state.version === (lastCommittedRevision ?? baselineRevision)
      );
    }

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const expected of targetAnchor) {
      const current = readNodeAnchor(editor, expected.key);

      if (
        !current ||
        current.revision !== expected.revision ||
        current.parentKey !== expected.parentKey
      ) {
        return false;
      }

      const blk = elementOf(editor, expected.key);
      if (!blk) return false;
      const path = pathOfBlock(editor, blk);
      if (path.length === 0) return false;
      entries.push([blk.node, path]);
    }

    if (entries.length > 1 && !selectionContainsHiddenBlocks) {
      for (let i = 1; i < entries.length; i += 1) {
        const prev = entries[i - 1];
        const curr = entries[i];

        if (!prev || !curr || pathCompare(prev[1], curr[1]) >= 0) {
          return false;
        }
      }
      if (!areAIBlockTargetsContiguous(editor, entries, normalizedRoot)) {
        return false;
      }
    }

    return true;
  };

  const isCellAnchorCurrent = (cellKey: NodeKey): boolean => {
    const expected = cellAnchorRevisions.get(cellKey);

    if (expected === undefined || expected === null) return false;

    const current = readNodeAnchor(editor, cellKey);

    return current !== null && current.revision === expected;
  };

  const withdrawOwnedChangeGuarded = (
    currentChangeId: string
  ): 'applied' | 'refused' | 'stale' => {
    if (!isTargetAnchorCurrent()) return 'stale';

    const previous = authoredChange(editor, currentChangeId);

    if (!previous || previous.state !== 'pending') return 'stale';

    const result = authoredWithdraw(editor, previous.id);

    if (!result.ok) {
      return 'refused';
    }

    refreshAnchors();

    return 'applied';
  };

  const updateStreamMarkdown = (
    nextChunk: string,
    op: 'append' | 'set'
  ): AIDraftSnapshot => {
    if (state.disposed) return snapshot;

    state.rawMarkdown =
      op === 'append' ? state.rawMarkdown + nextChunk : nextChunk;

    if (expectedLockedRefs.length > 0) {
      return emit({ status: 'streaming' });
    }

    const activeStream = ensureStream();

    if (!activeStream) {
      const paragraphType = getParagraphType(editor);

      return updateStreamPreview([
        { children: [{ text: state.rawMarkdown }], type: paragraphType },
      ]);
    }

    const streamSnapshot =
      op === 'append'
        ? activeStream.append(nextChunk)
        : activeStream.set(nextChunk);

    if (!streamSnapshot.ok) {
      return emit({
        error: streamSnapshot.diagnostics[0].message,
        status: 'streaming',
      });
    }

    return updateStreamPreview(streamSnapshot.nodes);
  };

  const push = (markdownDelta: string): AIDraftSnapshot =>
    updateStreamMarkdown(markdownDelta, 'append');

  const set = (accumulatedMarkdown: string): AIDraftSnapshot =>
    updateStreamMarkdown(accumulatedMarkdown, 'set');

  const hasHiddenEditableTarget = (
    entries: ReadonlyArray<readonly [ElementNode, Path]>
  ): boolean =>
    selectionContainsHiddenBlocks ||
    !confinedEditor ||
    entries.some(([, path]) =>
      isLensPathPrunedContainer(editor, path, normalizedRoot, options.lens)
    );

  const isRevisionCurrent = (): boolean => isTargetAnchorCurrent();

  const validateEditableTargets = (
    view: Editor
  ):
    | Readonly<{ entries: Array<readonly [ElementNode, Path]>; ok: true }>
    | Readonly<{ ok: false; result: AIDraftActionResult }> => {
    if (selectionContainsHiddenBlocks || !confinedEditor) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        }),
      };
    }

    const ordered = resolveOrderedTargets(view);

    if (!ordered || ordered.length === 0) {
      return { ok: false, result: Object.freeze({ status: 'stale' }) };
    }
    if (hasHiddenEditableTarget(ordered)) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        }),
      };
    }
    if (!areAIBlockTargetsContiguous(view, ordered, normalizedRoot)) {
      return { ok: false, result: Object.freeze({ status: 'stale' }) };
    }
    if (
      ordered.some(([, path]) =>
        isAIPathNonWritable(view, path, normalizedRoot)
      )
    ) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'block-locked' },
          status: 'refused',
        }),
      };
    }

    return { entries: ordered, ok: true };
  };

  const resetDetachedBuffers = () => {
    speculativeLane = null;
    stream?.reset();
    state.rawMarkdown = '';
  };

  const sessionCtx: AIDraftSessionCtx = {
    abortSpeculativeLane,
    anchorKey,
    authorId,
    baselinePartialBlock,
    baselinePartialOffsets,
    confinedEditor,
    editor,
    emit,
    expectedLockedRefs,
    getSnapshot: () => snapshot,
    getStream: () => stream,
    hasHiddenEditableTarget,
    isCellAnchorCurrent,
    isRevisionCurrent,
    isTargetAnchorCurrent,
    lockedBlockKeys,
    mode,
    options,
    partialRangeAnchor,
    partialSelection,
    pinnedRoot,
    refreshAnchors,
    resetDetachedBuffers,
    resolveOrderedTargets,
    reviseSpeculativeLane,
    sanitizeDraftOutput,
    selectionAnchor,
    selectionContainsHiddenBlocks,
    state,
    tableCellAllowlist,
    targetNodeKeys,
    validateEditableTargets,
    withdrawOwnedChangeGuarded,
  };

  const landing = createAIDraftLanding(sessionCtx);
  const { apply, decideSessionChange, finalize, pushTableCell, suggest } =
    createAIDraftActions(sessionCtx, landing);
  const findCommentRange = (match: AIDraftCommentMatch): Span | null =>
    findDraftCommentRange(sessionCtx, match);

  const discard = () => {
    abortSpeculativeLane();
    stream?.reset();
    state.rawMarkdown = '';
    emit({
      draftNodes: EMPTY_DRAFT_NODES,
      error: null,
      status: 'idle',
    });
  };

  return Object.freeze({
    accept: () => decideSessionChange('accept'),
    apply,
    discard,
    dispose: () => {
      state.disposed = true;
      abortSpeculativeLane();
      selectionAnchor?.release();
      partialRangeAnchor?.release();
      stream?.reset();
      stream = null;
      listeners.clear();
    },
    findCommentRange,
    finish: finalize,
    getSnapshot: () => snapshot,
    push,
    pushTableCell,
    reject: () => decideSessionChange('reject'),
    set,
    stop: finalize,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    suggest,
  });
};
