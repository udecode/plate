import {
  authoredChange,
  authoredDecide,
  authoredPropose,
} from '../../authored';
import {
  cloneValue,
  contentSliceFromJSON,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementNode,
  nodesBlock,
  nodesGet,
  nodesReplaceChildren,
  type Path,
  pathNext,
  type Point,
  pointCompare,
  pointsEnd,
  pointsStart,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  selectionSet,
  sliceReplace,
  textString,
  updateResult as runUpdateResult,
} from '../../core';
import { markdownParseSlice } from '../../markdown';
import {
  isLensPathPrunedContainer,
  isRefusalLikeError,
} from './aiDraftRuntime.internal';
import {
  type AIDraftActionResult,
  type AIDraftSessionCtx,
  type AIDraftTableCellRecord,
  buildPartialReplacementSlice,
  EMPTY_DRAFT_NODES,
  mapUpdateRefusal,
  resolveBlockTextPoint,
} from './aiDraftSessionHelpers.internal';
import type { createAIDraftLanding } from './aiDraftSessionLanding.internal';
import { landAIOutput } from './aiOutputLanding.internal';
import { findDisallowedRemoteMediaUrlsInMarkdown } from './aiPolicy.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

export function createAIDraftActions(
  ctx: AIDraftSessionCtx,
  landing: ReturnType<typeof createAIDraftLanding>
) {
  const {
    abortSpeculativeLane,
    anchorKey,
    confinedEditor,
    editor,
    emit,
    expectedLockedRefs,
    getProposeView,
    getRootView,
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
    runProposeUpdate,
    runWithOptionalLanePromote,
    sanitizeDraftOutput,
    state,
    tableCellAllowlist,
    targetNodeKeys,
    validateEditableTargets,
    withdrawOwnedChangeGuarded,
  } = ctx;
  const { insertAtAnchorInTx, landLockedSuggestion, landReplaceSuggestion } =
    landing;

  const finalize = (): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });
    if (!confinedEditor) {
      return Object.freeze({
        refusal: { reason: 'lens-denied' },
        status: 'refused',
      });
    }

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

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.state.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }
    if (expectedLockedRefs.length > 0) {
      return landLockedSuggestion(proposeView, rawDisallowedUrls);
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
        const withdrawn = withdrawOwnedChangeGuarded(
          proposeView,
          existingChangeId
        );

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

    return landReplaceSuggestion(proposeView, sanitized.nodes, {
      promoteDetachedLane: false,
      reuseChangeId: true,
    });
  };

  const apply = (
    applyOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });
    if (!confinedEditor) {
      return Object.freeze({
        refusal: { reason: 'lens-denied' },
        status: 'refused',
      });
    }

    const rootView = getRootView();

    if (rootView.state.readOnly) {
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
    let livePartialRange: Range | null = null;

    if (applyMode === 'replace') {
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const validated = validateEditableTargets(rootView);

      if (!validated.ok) return validated.result;

      if (partialRangeAnchor) {
        livePartialRange = partialRangeAnchor.resolve(rootView);

        if (!livePartialRange || rangeIsCollapsed(livePartialRange)) {
          return Object.freeze({ status: 'stale' });
        }
      }
    }

    const rawAnchorEntry = anchorKey
      ? nodesGet(rootView, anchorKey, { match: isElementNode })
      : undefined;
    const anchorEntry: readonly [ElementNode, Path] | undefined =
      rawAnchorEntry && isElementNode(rawAnchorEntry[0])
        ? [rawAnchorEntry[0], rawAnchorEntry[1]]
        : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = runUpdateResult(rootView, (tx) => {
      tx.history.newBatch();

      runWithOptionalLanePromote(tx, rootView, (activeTx) => {
        if (applyMode === 'replace') {
          if (livePartialRange) {
            const [rangeStart] = rangeEdges(livePartialRange);
            const startBlockEntry = nodesBlock(activeTx, { at: rangeStart });
            const startBlockPath = startBlockEntry?.[1] ?? null;
            const startBlockStart = startBlockPath
              ? pointsStart(activeTx, startBlockPath)
              : null;
            const prefixLength = startBlockStart
              ? textString(activeTx, {
                  anchor: startBlockStart,
                  focus: rangeStart,
                }).length
              : null;
            const slice = buildPartialReplacementSlice(
              rootView,
              sanitized.nodes
            );

            sliceReplace(activeTx, slice, { at: livePartialRange });

            const afterSelection = activeTx.selection();
            const endPoint = afterSelection
              ? rangeEdges(afterSelection)[1]
              : null;

            if (endPoint && startBlockPath && prefixLength !== null) {
              let startPoint: Point | null = null;

              if (slice.openStart === 0 && prefixLength > 0) {
                startPoint =
                  pointsStart(activeTx, pathNext(startBlockPath)) ?? null;
              } else {
                const afterBlock = nodesGet(activeTx, startBlockPath, {
                  match: isElementNode,
                });

                startPoint =
                  afterBlock && isElementNode(afterBlock[0])
                    ? resolveBlockTextPoint(
                        rootView,
                        activeTx,
                        afterBlock[0],
                        afterBlock[1],
                        prefixLength
                      )
                    : null;
              }

              if (startPoint && pointCompare(startPoint, endPoint) <= 0) {
                selectionSet(activeTx, {
                  anchor: startPoint,
                  focus: endPoint,
                });
              }
            }

            return;
          }

          const targets = resolveOrderedTargets(rootView);

          if (targets && targets.length > 0) {
            const first = targets[0];
            const last = targets.at(-1);
            const anchor = first ? pointsStart(activeTx, first[1]) : null;
            const focus = last ? pointsEnd(activeTx, last[1]) : null;

            if (first && anchor && focus) {
              const landed = cloneValue(
                landAIOutput(editor, activeTx, sanitized.nodes, {
                  block: first[0],
                  kind: 'replaced',
                })
              );

              const stripIds = (value: unknown): unknown => {
                if (Array.isArray(value)) return value.map(stripIds);
                if (value && typeof value === 'object') {
                  const out: Record<string, unknown> = {};
                  for (const k of Object.keys(value).sort()) {
                    if (k === 'id') continue;
                    const entry = (value as Record<string, unknown>)[k];
                    if (entry !== undefined) out[k] = stripIds(entry);
                  }
                  return out;
                }
                return value;
              };
              const sameAsCurrent =
                targets.length === landed.length &&
                JSON.stringify(targets.map(([n]) => stripIds(n))) ===
                  JSON.stringify(landed.map((n) => stripIds(n)));
              if (sameAsCurrent) {
                return;
              }

              sliceReplace(
                activeTx,
                contentSliceFromJSON({
                  content: landed,
                  openEnd: 0,
                  openStart: 0,
                }),
                { at: { anchor, focus } }
              );
              const lastPath: Path = [
                ...first[1].slice(0, -1),
                (first[1].at(-1) ?? 0) + landed.length - 1,
              ];
              const startPoint = pointsStart(activeTx, first[1]);
              const endPoint =
                pointsEnd(activeTx, lastPath) ?? pointsEnd(activeTx, first[1]);

              if (startPoint && endPoint) {
                selectionSet(activeTx, {
                  anchor: startPoint,
                  focus: endPoint,
                });
              } else if (endPoint) {
                selectionSet(activeTx, { anchor: endPoint, focus: endPoint });
              }

              return;
            }
          }
        }

        insertAtAnchorInTx(
          rootView,
          activeTx,
          sanitized.nodes,
          anchorEntry,
          true
        );
      });

      return true;
    });

    if (updateResult.status === 'refused') {
      return Object.freeze({
        refusal: updateResult.refusal,
        status: 'refused',
      });
    }
    if (updateResult.status === 'unchanged') {
      abortSpeculativeLane();
      resetDetachedBuffers();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    resetDetachedBuffers();
    emit({ draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

    return Object.freeze({ status: 'applied' });
  };

  const suggest = (
    suggestOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });
    if (!confinedEditor) {
      return Object.freeze({
        refusal: { reason: 'lens-denied' },
        status: 'refused',
      });
    }

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.state.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    const suggestMode = suggestOptions?.mode ?? 'insert-below';

    if (suggestMode === 'replace') {
      if (expectedLockedRefs.length > 0) {
        return landLockedSuggestion(proposeView, [], {
          promoteDetachedLane: true,
        });
      }
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const sanitized = sanitizeDraftOutput(getSnapshot().draftNodes);

      if (sanitized.nodes.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      return landReplaceSuggestion(proposeView, sanitized.nodes, {
        promoteDetachedLane: true,
        reuseChangeId: false,
      });
    }

    const sanitized = sanitizeDraftOutput(getSnapshot().draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const rawAnchorEntry = anchorKey
      ? nodesGet(proposeView, anchorKey, { match: isElementNode })
      : undefined;
    const anchorEntry: readonly [ElementNode, Path] | undefined =
      rawAnchorEntry && isElementNode(rawAnchorEntry[0])
        ? [rawAnchorEntry[0], rawAnchorEntry[1]]
        : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      const changeId = authoredPropose(proposeView);

      runWithOptionalLanePromote(tx, proposeView, (activeTx) => {
        insertAtAnchorInTx(
          proposeView,
          activeTx,
          sanitized.nodes,
          anchorEntry,
          false
        );
      });

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }
    if (updateResult.status === 'unchanged') {
      abortSpeculativeLane();
      resetDetachedBuffers();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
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

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }

    if (editor.state.readOnly) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    if (!isCellAnchorCurrent(cellKey)) {
      return Object.freeze({ status: 'stale' });
    }
    const wasTargetAnchorCurrent = isTargetAnchorCurrent();

    const cellEntry = nodesGet(proposeView, cellKey, {
      match: isElementNode,
    });

    if (!confinedEditor || !cellEntry || !isElementNode(cellEntry[0])) {
      return Object.freeze({ status: 'stale' });
    }

    if (isLensPathPrunedContainer(proposeView, cellEntry[1], pinnedRoot)) {
      return Object.freeze({
        refusal: { reason: 'hidden-content', ref: record.ref },
        status: 'refused',
      });
    }

    if (isAIPathNonWritable(proposeView, cellEntry[1])) {
      return Object.freeze({
        refusal: { reason: 'block-locked', ref: record.ref },
        status: 'refused',
      });
    }

    if (
      !editor.getPort(EditorMarkdownApiPort) &&
      !hasPlugin(editor, 'markdown')
    ) {
      return Object.freeze({
        refusal: { reason: 'markdown-not-installed' },
        status: 'refused',
      });
    }

    const rawDisallowedUrls = findDisallowedRemoteMediaUrlsInMarkdown(
      record.markdown,
      options.allowRemoteMediaUrl
    );
    const parsed = markdownParseSlice(editor, record.markdown, {
      lossPolicy: 'allow',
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

    const firstExisting = cellEntry[0].children.find(
      (item): item is ElementNode => isElementNode(item)
    );
    const landed = landAIOutput(editor, proposeView, sanitized.nodes, {
      block: firstExisting,
      kind: 'replaced',
    });

    const currentChangeId = getSnapshot().changeId;
    const updateResult = runProposeUpdate(proposeView, (tx) => {
      const changeId = authoredPropose(
        proposeView,
        currentChangeId ? { changeId: currentChangeId } : undefined
      );

      nodesReplaceChildren(tx, cloneValue(landed), { at: cellEntry[1] });

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal, record.ref);
    }

    if (updateResult.status === 'unchanged') {
      abortSpeculativeLane();
      resetDetachedBuffers();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    state.hasTableCellEdits = true;
    refreshAnchors({
      onlyCellKey: cellKey,
      refreshTargetAnchor: wasTargetAnchorCurrent,
    });
    emit({
      changeId: updateResult.value,
      status: 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const decideSessionChange = (
    action: 'accept' | 'reject'
  ): AIDraftActionResult => {
    if (state.disposed) return Object.freeze({ status: 'aborted' });

    if (editor.state.readOnly) {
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

    if (!pending) {
      emit({ changeId: null, status: 'idle' });

      return Object.freeze({ status: 'stale' });
    }

    const hadSelection = selectionGet(getRootView()) !== null;
    const prevAnchorKey = targetNodeKeys[0] ?? getSnapshot().anchorKey;
    let result: ReturnType<typeof authoredDecide>;

    try {
      result = authoredDecide(editor, {
        action,
        changes: [pending],
      });
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return Object.freeze({
          refusal: error.refusal,
          status: 'refused',
        });
      }

      throw error;
    }

    if (!result || result.status !== 'applied') {
      return Object.freeze({
        refusal: result,
        status: result?.status === 'stale' ? 'stale' : 'refused',
      });
    }

    if (
      hadSelection &&
      selectionGet(getRootView()) === null &&
      prevAnchorKey !== null
    ) {
      const surviving = nodesGet(getRootView(), prevAnchorKey, {
        match: isElementNode,
      });
      if (surviving) {
        const endPt = pointsEnd(getRootView(), surviving[1]);
        if (endPt) {
          getRootView().update((tx) => {
            selectionSet(tx, {
              anchor: endPt,
              focus: endPt,
            });
          });
        }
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
