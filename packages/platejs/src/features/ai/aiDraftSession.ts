import { authoredChange, authoredWithdraw } from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodesBlock,
  nodesGet,
  type Path,
  pathCompare,
  pathRelative,
  type Range,
  rangeIsExpanded,
  selectionGet,
  type Transaction,
  updateResult as runUpdateResult,
} from '../../core';
import { type MarkdownStream, markdownStream } from '../../markdown';
import {
  createAIEditorView,
  createAuthoredEditorView,
  getParagraphType,
  isLensPathPrunedContainer,
  isRefusalLikeError,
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
  sanitizeRemoteMediaNodes,
  tryResolveAILensView,
} from './aiPolicy.internal';
import { extractAIPlainText } from './contracts/draft-and-proposals';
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
  const pinnedRoot = rawEditor.state.root;
  const baselineRevision = editor.state.version;
  const currentSelection = confinedEditor ? selectionGet(editor) : null;
  const capturedSelection = currentSelection
    ? cloneValue(currentSelection)
    : null;
  const rawSelectedEntries = resolveAISelectedBlocks(rawEditor).entries;
  const resolvedSelection = confinedEditor
    ? resolveAISelectedBlocks(editor)
    : {
        entries: [] as ReadonlyArray<readonly [ElementNode, Path]>,
        partialLockedContainer: false,
      };
  const selectionContainsHiddenBlocks =
    !confinedEditor ||
    resolvedSelection.entries.length < rawSelectedEntries.length ||
    resolvedSelection.entries.some(([, path]) =>
      isLensPathPrunedContainer(editor, path, pinnedRoot)
    );
  const visibleEntries = resolvedSelection.entries;

  const selectionAnchor =
    confinedEditor && capturedSelection && rangeIsExpanded(capturedSelection)
      ? editor.anchor(capturedSelection, {
          association: 'inward',
          deletion: 'drop',
        })
      : null;

  const targetNodeKeys: NodeKey[] = [];

  for (const [node] of visibleEntries) {
    const key = editor.key(node);

    if (key) targetNodeKeys.push(key);
  }

  if (confinedEditor && targetNodeKeys.length === 0 && capturedSelection) {
    const currentBlock = nodesBlock(editor, { at: capturedSelection });

    if (currentBlock) {
      const key = editor.key(currentBlock[0]);

      if (key) targetNodeKeys.push(key);
    }
  }

  const lockedBlockKeys = new Map<string, NodeKey>();
  const expectedLockedRefs: string[] = [];

  for (const lockedRef of options.lockedBlocks ?? []) {
    const entry = confinedEditor
      ? nodesGet(editor, lockedRef.path, {
          match: isElementNode,
        })
      : undefined;
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      lockedBlockKeys.set(lockedRef.ref, key);
      expectedLockedRefs.push(lockedRef.ref);
    }
  }

  const tableCellAllowlist = new Map<string, NodeKey>();

  for (const cellRef of options.tableCells ?? []) {
    if (!confinedEditor) continue;

    const entry = nodesGet(editor, cellRef.path, {
      match: isElementNode,
    });
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      tableCellAllowlist.set(cellRef.ref, key);
    }
  }

  const lockedBlockPathKeys = new Set(
    (options.lockedBlocks ?? []).map((entry) => entry.path.join(','))
  );
  const candidatePartial =
    confinedEditor && !selectionContainsHiddenBlocks
      ? resolvePartialBlockSelection(editor)
      : null;
  const partialSelection =
    candidatePartial &&
    !lockedBlockPathKeys.has(candidatePartial.blockPath.join(','))
      ? candidatePartial
      : null;
  const partialRangeAnchor = partialSelection
    ? editor.anchor(partialSelection.trimmedRange, {
        association: 'inward',
        deletion: 'drop',
      })
    : null;
  const projectedPartialBlock = partialSelection
    ? projectSingleBlock(editor, partialSelection.slicedBlock)
    : null;
  const baselinePartialBlock = projectedPartialBlock
    ? cloneValue(projectedPartialBlock)
    : null;
  const baselinePartialRelRange = partialSelection
    ? {
        anchorOffset: partialSelection.trimmedRange.anchor.offset,
        anchorRelPath: pathRelative(
          partialSelection.trimmedRange.anchor.path,
          partialSelection.blockPath
        ),
        focusOffset: partialSelection.trimmedRange.focus.offset,
        focusRelPath: pathRelative(
          partialSelection.trimmedRange.focus.path,
          partialSelection.blockPath
        ),
      }
    : null;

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
  let cachedProposeView: Editor | null = null;
  let cachedRootView: Editor | null = null;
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
        readNodeAnchor(getRootView(), onlyCellKey)?.revision ?? null
      );
      if (refreshTargetAnchor) {
        targetAnchor = captureTargetAnchor(getRootView());
      }

      return;
    }
    targetAnchor = captureTargetAnchor(getRootView());
    for (const key of tableCellAllowlist.values()) {
      cellAnchorRevisions.set(
        key,
        readNodeAnchor(getRootView(), key)?.revision ?? null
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

  const getRootView = (): Editor => {
    if (!cachedRootView) {
      cachedRootView =
        pinnedRoot !== undefined
          ? createAIEditorView(editor, { root: pinnedRoot })
          : editor;
    }

    return cachedRootView;
  };

  const getProposeView = (): Editor | null => {
    if (!hasPlugin(editor, 'authored')) return null;

    if (!cachedProposeView) {
      cachedProposeView = createAuthoredEditorView(editor, {
        authorId,
        authored: { intent: 'propose' },
        writePolicy: 'propose-only',
        ...(pinnedRoot !== undefined ? { root: pinnedRoot } : {}),
      });
    }

    return cachedProposeView;
  };

  const ensureStream = (): MarkdownStream | null => {
    if (
      !editor.getPort(EditorMarkdownApiPort) &&
      !hasPlugin(editor, 'markdown')
    ) {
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
    nodes: readonly Descendant[]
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
      getRootView(),
      targetNodeKeys,
      pinnedRoot,
      authorId,
      mode
    );

  const reviseSpeculativeLane = (
    nodes: Value,
    phase: 'final' | 'streaming'
  ) => {
    if (!speculativeLane) return;

    const laneSnap = speculativeLane.snapshot(getRootView());

    if (laneSnap.status !== 'active') return;

    if (phase === 'final') {
      speculativeLane.revise({
        hypothesisTail: [],
        stablePrefix: nodes,
      });
    } else {
      speculativeLane.revise({
        hypothesisTail: nodes,
        stablePrefix: [],
      });
    }
  };

  const abortSpeculativeLane = () => {
    if (!speculativeLane) return;
    speculativeLane.abort();
    speculativeLane = null;
  };

  const runWithOptionalLanePromote = (
    tx: Transaction,
    targetView: Editor,
    performMutation: (activeTx: Transaction) => void
  ): void => {
    if (
      speculativeLane &&
      speculativeLane.snapshot(targetView).status === 'active'
    ) {
      let mutated = false;
      const promoted = speculativeLane.promote({
        apply: (promoteTx) => {
          mutated = true;
          performMutation(promoteTx);

          return true;
        },
        tx,
      });

      if (promoted.status !== 'staged') {
        speculativeLane.abort({ tx });
        if (!mutated) performMutation(tx);
      }

      return;
    }

    performMutation(tx);
  };

  speculativeLane = openDetachedSpeculativeLane();

  const updateStreamPreview = (nextNodes: readonly Descendant[]) => {
    const sanitized = sanitizeDraftOutput(nextNodes);
    const frozenNodes = Object.freeze([...sanitized.nodes]);

    reviseSpeculativeLane(frozenNodes, 'streaming');

    return emit({
      draftNodes: frozenNodes,
      error: null,
      status: 'streaming',
    });
  };

  const resolveOrderedTargetsFromNodes = (
    host: Editor | Transaction
  ): Array<readonly [ElementNode, Path]> | null => {
    if (targetNodeKeys.length === 0) return null;

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const key of targetNodeKeys) {
      const entry = nodesGet(host, key, { match: isElementNode });

      if (!entry || !isElementNode(entry[0])) return null;
      entries.push([entry[0], entry[1]]);
    }

    entries.sort(([, left], [, right]) => pathCompare(left, right));

    return entries;
  };

  const resolveOrderedTargets = (
    view: Editor
  ): Array<readonly [ElementNode, Path]> | null =>
    resolveOrderedTargetsFromNodes(view);

  const isTargetAnchorCurrent = (view: Editor = getRootView()): boolean => {
    if (targetAnchor === null) {
      return (
        editor.state.version === (lastCommittedRevision ?? baselineRevision)
      );
    }

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const expected of targetAnchor) {
      const current = readNodeAnchor(view, expected.key);

      if (
        !current ||
        current.revision !== expected.revision ||
        current.parentKey !== expected.parentKey
      ) {
        return false;
      }

      const entry = nodesGet(view, expected.key, {
        match: isElementNode,
      });

      if (!entry || !isElementNode(entry[0])) return false;
      entries.push([entry[0], entry[1]]);
    }

    if (entries.length > 1 && !selectionContainsHiddenBlocks) {
      for (let i = 1; i < entries.length; i += 1) {
        const prev = entries[i - 1];
        const curr = entries[i];

        if (!prev || !curr || pathCompare(prev[1], curr[1]) >= 0) {
          return false;
        }
      }
      if (!areAIBlockTargetsContiguous(view, entries)) return false;
    }

    return true;
  };

  const isCellAnchorCurrent = (cellKey: NodeKey): boolean => {
    const expected = cellAnchorRevisions.get(cellKey);

    if (expected === undefined || expected === null) return false;

    const current = readNodeAnchor(getRootView(), cellKey);

    return current !== null && current.revision === expected;
  };

  const runProposeUpdate = <T>(
    proposeView: Editor,
    fn: (tx: Transaction) => T
  ) => {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
      | undefined;
    const exec = () => {
      try {
        return runUpdateResult(proposeView, fn);
      } catch (error) {
        if (isRefusalLikeError(error)) {
          return {
            refusal: error.refusal,
            status: 'refused' as const,
          };
        }
        throw error;
      }
    };
    return typeof authoredPort?.withAuthor === 'function'
      ? authoredPort.withAuthor(authorId, exec)
      : exec();
  };

  const withdrawOwnedChangeGuarded = (
    proposeView: Editor,
    currentChangeId: string
  ): 'applied' | 'refused' | 'stale' => {
    if (!isTargetAnchorCurrent(getRootView())) return 'stale';

    const previous = authoredChange(editor, currentChangeId);

    if (!previous) return 'stale';

    const result = runProposeUpdate(proposeView, () =>
      authoredWithdraw(proposeView, [previous])
    );

    if (result.status !== 'committed' || result.value?.status !== 'applied') {
      return result.status === 'committed' && result.value?.status === 'stale'
        ? 'stale'
        : 'refused';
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
      isLensPathPrunedContainer(editor, path, pinnedRoot)
    );

  const isRevisionCurrent = (): boolean => isTargetAnchorCurrent(getRootView());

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
    if (!areAIBlockTargetsContiguous(view, ordered)) {
      return { ok: false, result: Object.freeze({ status: 'stale' }) };
    }
    if (ordered.some(([, path]) => isAIPathNonWritable(view, path))) {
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
    baselinePartialRelRange,
    confinedEditor,
    editor,
    emit,
    expectedLockedRefs,
    getProposeView,
    getRootView,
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
    resolveOrderedTargetsFromNodes,
    reviseSpeculativeLane,
    runProposeUpdate,
    runWithOptionalLanePromote,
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
  const findCommentRange = (match: AIDraftCommentMatch): Range | null =>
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
      cachedProposeView = null;
      cachedRootView = null;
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
