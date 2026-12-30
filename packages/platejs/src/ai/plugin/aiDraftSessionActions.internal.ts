import {
  authoredAccept,
  authoredChange,
  authoredPropose,
  authoredReject,
} from '../../authored';
import {
  blockOf,
  elementOf,
  type ElementNode,
  ends,
  hasPlugin,
  insertSlice,
  isCollapsed,
  isElementNode,
  point,
  rangeOf,
  replace,
  select,
  selectionOf,
  span,
  type Span,
} from '../../core';
import { parseMarkdown } from '../../markdown';
import {
  isLensPathPrunedContainer,
  isRefusalLikeError,
  stripIdsForCompare,
} from './aiDraftRuntime.internal';
import {
  type AIDraftActionResult,
  type AIDraftSessionCtx,
  type AIDraftTableCellRecord,
  buildPartialReplacementSlice,
  EMPTY_DRAFT_NODES,
  mapUpdateRefusal,
} from './aiDraftSessionHelpers.internal';
import type { createAIDraftLanding } from './aiDraftSessionLanding.internal';
import { landAIOutput } from './aiOutputLanding.internal';
import { findDisallowedRemoteMediaUrlsInMarkdown } from './aiPolicy.internal';
import {
  blockAtPath,
  cloneJsonValue,
  type IndexPath as Path,
  normalizeRoot,
  pathOfBlock,
} from './aiTree.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

export function createAIDraftActions(
  ctx: AIDraftSessionCtx,
  landing: ReturnType<typeof createAIDraftLanding>
) {
  const {
    abortSpeculativeLane,
    anchorKey,
    authorId,
    confinedEditor,
    editor,
    emit,
    expectedLockedRefs,
    getSnapshot,
    getStream,
    isCellAnchorCurrent,
    isRevisionCurrent,
    isTargetAnchorCurrent,
    mode,
    options,
    partialRangeAnchor,
    pinnedRoot,
    refreshAnchors,
    resetDetachedBuffers,
    resolveOrderedTargets,
    reviseSpeculativeLane,
    sanitizeDraftOutput,
    state,
    tableCellAllowlist,
    targetNodeKeys,
    validateEditableTargets,
    withdrawOwnedChangeGuarded,
  } = ctx;
  const {
    insertAtAnchorInTx,
    landLockedSuggestion,
    landReplaceSuggestion,
    replaceRunInTx,
  } = landing;
  const normalizedRoot = normalizeRoot(pinnedRoot);

  const checkSession = (): AIDraftActionResult | undefined => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });
    if (!confinedEditor) {
      return Object.freeze({
        refusal: { reason: 'lens-denied' },
        status: 'refused',
      });
    }
    return undefined;
  };

  const clearUnchangedDraft = (): AIDraftActionResult => {
    abortSpeculativeLane();
    resetDetachedBuffers();
    emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

    return Object.freeze({ status: 'empty' });
  };

  const finalize = (): AIDraftActionResult => {
    const refusal = checkSession();
    if (refusal) return refusal;

    const rawDisallowedUrls = findDisallowedRemoteMediaUrlsInMarkdown(
      state.rawMarkdown,
      options.allowRemoteMediaUrl
    );
    const activeStream = getStream();

    if (mode === 'detached') {
      const finalResult = activeStream ? activeStream.finish() : null;
      const finalNodes = finalResult
        ? finalResult.ok
          ? finalResult.slice.content
          : []
        : getSnapshot().draftNodes;
      const sanitized = sanitizeDraftOutput(finalNodes);
      const removedUrls = [
        ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
      ];

      if (sanitized.nodes.length === 0) {
        abortSpeculativeLane();
        emit({
          draftNodes: EMPTY_DRAFT_NODES,
          ...(finalResult && !finalResult.ok
            ? { error: finalResult.diagnostics[0].message }
            : {}),
          status: 'idle',
        });

        return removedUrls.length > 0
          ? Object.freeze({
              refusal: { reason: 'remote-media-denied', urls: removedUrls },
              status: 'refused',
            })
          : Object.freeze({ status: 'empty' });
      }

      const frozenNodes = Object.freeze([...sanitized.nodes]);

      reviseSpeculativeLane(frozenNodes, 'final');
      emit({ draftNodes: frozenNodes, status: 'reviewing' });

      return Object.freeze({ status: 'applied' });
    }

    if (!hasPlugin(editor, 'authored')) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }
    if (expectedLockedRefs.length > 0) {
      return landLockedSuggestion(rawDisallowedUrls);
    }
    const existingChangeId = getSnapshot().changeId;

    if (
      state.hasTableCellEdits &&
      state.rawMarkdown.length === 0 &&
      existingChangeId
    ) {
      emit({ status: 'reviewing' });

      return Object.freeze({ changeId: existingChangeId, status: 'applied' });
    }
    if (!isRevisionCurrent()) {
      return Object.freeze({ status: 'stale' });
    }

    const finalResult = activeStream ? activeStream.finish() : null;
    const finalStreamNodes = finalResult
      ? finalResult.ok
        ? finalResult.slice.content
        : []
      : getSnapshot().draftNodes;
    const sanitized = sanitizeDraftOutput(finalStreamNodes);
    const removedUrls = [
      ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
    ];

    if (sanitized.nodes.length === 0) {
      if (existingChangeId) {
        const withdrawn = withdrawOwnedChangeGuarded(existingChangeId);

        if (withdrawn !== 'applied') {
          return Object.freeze({ status: withdrawn });
        }
      }
      state.baselineSourceNodes = null;
      state.baselineLockedSourceRuns = null;
      emit({
        changeId: null,
        draftNodes: EMPTY_DRAFT_NODES,
        ...(finalResult && !finalResult.ok
          ? { error: finalResult.diagnostics[0].message }
          : {}),
        status: 'idle',
      });

      return removedUrls.length > 0
        ? Object.freeze({
            refusal: { reason: 'remote-media-denied', urls: removedUrls },
            status: 'refused',
          })
        : Object.freeze({ status: 'empty' });
    }

    return landReplaceSuggestion(sanitized.nodes, {
      promoteDetachedLane: false,
      reuseChangeId: true,
    });
  };

  const getAnchorEntry = (): readonly [ElementNode, Path] | undefined => {
    const blk = anchorKey ? elementOf(editor, anchorKey) : null;
    if (!blk) return undefined;
    const path = pathOfBlock(editor, blk);
    return path.length > 0 ? [blk.node, path] : undefined;
  };

  const apply = (
    applyOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    const refusal = checkSession();
    if (refusal) return refusal;

    if (editor.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    const sanitized = sanitizeDraftOutput(getSnapshot().draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const applyMode = applyOptions?.mode ?? 'insert-below';
    let livePartialRange: Span | null = null;

    if (applyMode === 'replace') {
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const validated = validateEditableTargets(editor);

      if (!validated.ok) return validated.result;

      if (partialRangeAnchor) {
        livePartialRange = partialRangeAnchor.resolve();

        if (!livePartialRange || isCollapsed(livePartialRange)) {
          return Object.freeze({ status: 'stale' });
        }
      }
    }

    const anchorEntry = getAnchorEntry();
    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = editor.updateResult(
      (tx) => {
        if (applyMode === 'replace') {
          if (livePartialRange) {
            const { from, root } = ends(livePartialRange);
            const slice = buildPartialReplacementSlice(editor, sanitized.nodes);
            insertSlice(tx, slice, livePartialRange);

            const afterRange = rangeOf(selectionOf(tx));
            const endPos = afterRange ? ends(afterRange).to : from;
            if (endPos >= from) {
              select(tx, span(from, endPos, root));
            }
            return true;
          }

          const targets = resolveOrderedTargets(tx);

          if (targets && targets.length > 0) {
            const first = targets[0];
            const last = targets.at(-1);
            const firstBlk = first
              ? blockAtPath(tx, first[1], normalizedRoot)
              : null;
            const lastBlk = last
              ? blockAtPath(tx, last[1], normalizedRoot)
              : null;

            if (first && firstBlk && lastBlk) {
              const landed = cloneJsonValue(
                landAIOutput(editor, tx, sanitized.nodes, {
                  block: first[0],
                  kind: 'replaced',
                })
              );

              const sameAsCurrent =
                targets.length === landed.length &&
                JSON.stringify(targets.map(([n]) => stripIdsForCompare(n))) ===
                  JSON.stringify(landed.map(stripIdsForCompare));
              if (sameAsCurrent) {
                return false;
              }

              replaceRunInTx(tx, targets, landed);
              const lastPath: Path = [
                ...first[1].slice(0, -1),
                (first[1].at(-1) ?? 0) + landed.length - 1,
              ];
              const nextFirst = blockAtPath(tx, first[1], normalizedRoot);
              const nextLast =
                blockAtPath(tx, lastPath, normalizedRoot) ?? nextFirst;
              if (nextFirst && nextLast) {
                select(tx, span(nextFirst.start, nextLast.end, normalizedRoot));
              }
              return true;
            }
          }
        }

        insertAtAnchorInTx(tx, sanitized.nodes, anchorEntry, true);
        return true;
      },
      { merge: false }
    );

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult);
    }
    if (updateResult.status === 'unchanged' || !updateResult.value) {
      return clearUnchangedDraft();
    }

    abortSpeculativeLane();
    resetDetachedBuffers();
    emit({ draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

    return Object.freeze({ status: 'applied' });
  };

  const suggest = (
    suggestOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    const refusal = checkSession();
    if (refusal) return refusal;

    if (!hasPlugin(editor, 'authored')) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    const suggestMode = suggestOptions?.mode ?? 'insert-below';

    if (suggestMode === 'replace') {
      if (expectedLockedRefs.length > 0) {
        return landLockedSuggestion([], {
          promoteDetachedLane: true,
        });
      }
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const sanitized = sanitizeDraftOutput(getSnapshot().draftNodes);

      if (sanitized.nodes.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      return landReplaceSuggestion(sanitized.nodes, {
        promoteDetachedLane: true,
        reuseChangeId: false,
      });
    }

    const sanitized = sanitizeDraftOutput(getSnapshot().draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const anchorEntry = getAnchorEntry();
    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const proposeRes = authoredPropose(
      editor,
      (tx) => {
        insertAtAnchorInTx(tx, sanitized.nodes, anchorEntry, false);
      },
      { data: { authorId } }
    );

    if (proposeRes.status === 'refused') {
      return mapUpdateRefusal(proposeRes);
    }
    if (proposeRes.status === 'unchanged') {
      return clearUnchangedDraft();
    }

    abortSpeculativeLane();
    resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: proposeRes.id,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

    return Object.freeze({ changeId: proposeRes.id, status: 'applied' });
  };

  const pushTableCell = (
    record: AIDraftTableCellRecord
  ): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });

    const cellKey = tableCellAllowlist.get(record.ref);

    if (!cellKey) {
      return Object.freeze({
        refusal: { reason: 'unknown-table-cell-ref', ref: record.ref },
        status: 'refused',
      });
    }

    if (!hasPlugin(editor, 'authored')) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }

    if (editor.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    if (!isCellAnchorCurrent(cellKey)) {
      return Object.freeze({ status: 'stale' });
    }
    const wasTargetAnchorCurrent = isTargetAnchorCurrent();

    const cellBlk = elementOf(editor, cellKey);
    if (!confinedEditor || !cellBlk) {
      return Object.freeze({ status: 'stale' });
    }

    const cellPath = pathOfBlock(editor, cellBlk);

    if (isLensPathPrunedContainer(editor, cellPath, pinnedRoot, options.lens)) {
      return Object.freeze({
        refusal: { reason: 'hidden-content', ref: record.ref },
        status: 'refused',
      });
    }

    if (isAIPathNonWritable(editor, cellPath, normalizedRoot)) {
      return Object.freeze({
        refusal: { reason: 'block-locked', ref: record.ref },
        status: 'refused',
      });
    }

    if (!hasPlugin(editor, 'markdown')) {
      return Object.freeze({
        refusal: { reason: 'markdown-not-installed' },
        status: 'refused',
      });
    }

    const rawDisallowedUrls = findDisallowedRemoteMediaUrlsInMarkdown(
      record.markdown,
      options.allowRemoteMediaUrl
    );
    const parsed = parseMarkdown(record.markdown, editor, {
      lossPolicy: 'allow',
      mode: 'slice',
    });

    if (!parsed.ok) {
      return Object.freeze({
        refusal: { reason: 'invalid-markdown' },
        status: 'refused',
      });
    }

    const sanitized = sanitizeDraftOutput(parsed.slice.content);
    const removedUrls = [
      ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
    ];

    if (sanitized.nodes.length === 0) {
      if (removedUrls.length > 0) {
        return Object.freeze({
          refusal: { reason: 'remote-media-denied', urls: removedUrls },
          status: 'refused',
        });
      }

      return Object.freeze({ status: 'empty' });
    }

    const firstExisting = cellBlk.node.children.find(
      (item): item is ElementNode => isElementNode(item)
    );
    const landed = landAIOutput(editor, editor, sanitized.nodes, {
      block: firstExisting,
      kind: 'replaced',
    });

    const currentChangeId = getSnapshot().changeId;
    const proposeRes = authoredPropose(
      editor,
      (tx) => {
        const liveCell = elementOf(tx, cellKey);
        if (!liveCell) return;
        replace(
          tx,
          liveCell.start,
          liveCell.end,
          liveCell.root,
          cloneJsonValue(landed)
        );
      },
      {
        data: { authorId },
        ...(currentChangeId ? { id: currentChangeId } : {}),
      }
    );

    if (proposeRes.status === 'refused') {
      return mapUpdateRefusal(proposeRes, record.ref);
    }

    if (proposeRes.status === 'unchanged') {
      return clearUnchangedDraft();
    }

    state.hasTableCellEdits = true;
    refreshAnchors({
      onlyCellKey: cellKey,
      refreshTargetAnchor: wasTargetAnchorCurrent,
    });
    emit({
      changeId: proposeRes.id,
      status: 'reviewing',
    });

    return Object.freeze({ changeId: proposeRes.id, status: 'applied' });
  };

  const decideSessionChange = (
    action: 'accept' | 'reject'
  ): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });

    if (editor.readOnly) {
      return Object.freeze({
        refusal: Object.freeze({ reason: 'read-only' }),
        status: 'refused',
      });
    }

    const currentChangeId = getSnapshot().changeId;

    if (!currentChangeId || !hasPlugin(editor, 'authored')) {
      return Object.freeze({ status: 'empty' });
    }

    const pending = authoredChange(editor, currentChangeId);

    if (!pending || pending.state !== 'pending') {
      emit({ changeId: null, status: 'idle' });

      return Object.freeze({ status: 'stale' });
    }

    const touchesLockedBlock = pending.parts.some((part) => {
      const blk = blockOf(editor, part.base.anchor);
      if (!blk) return false;
      const path = pathOfBlock(editor, blk);
      return isAIPathNonWritable(editor, path, blk.root);
    });
    if (touchesLockedBlock) {
      return Object.freeze({
        refusal: Object.freeze({ reason: 'block-locked' }),
        status: 'refused',
      });
    }

    const hadSelection = selectionOf(editor) !== null;
    const prevAnchorKey = targetNodeKeys[0] ?? getSnapshot().anchorKey;
    let result: ReturnType<typeof authoredAccept>;

    try {
      result =
        action === 'accept'
          ? authoredAccept(editor, pending)
          : authoredReject(editor, pending);
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return Object.freeze({
          refusal: error.refusal,
          status: 'refused',
        });
      }

      throw error;
    }

    if (result.status !== 'committed') {
      return Object.freeze({
        refusal: result,
        status:
          result.status === 'refused' && result.code === 'grown'
            ? 'stale'
            : 'refused',
      });
    }

    if (
      hadSelection &&
      selectionOf(editor) === null &&
      prevAnchorKey !== null
    ) {
      const surviving = elementOf(editor, prevAnchorKey) ?? blockOf(editor);
      if (surviving) {
        editor.update(
          (tx) => {
            select(tx, point(surviving.end, surviving.root));
          },
          { save: false }
        );
      }
    }

    state.baselineSourceNodes = null;
    state.baselineLockedSourceRuns = null;
    refreshAnchors();
    emit({
      changeId: null,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

    return Object.freeze({ changeId: currentChangeId, status: 'applied' });
  };

  return {
    apply,
    decideSessionChange,
    finalize,
    pushTableCell,
    suggest,
  };
}
