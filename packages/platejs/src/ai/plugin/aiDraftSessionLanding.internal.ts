import {
  authoredChange,
  authoredPropose,
  authoredWithdraw,
} from '../../authored';
import {
  cloneValue,
  contentSliceFromJSON,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementList,
  isTextNode,
  nodesGet,
  nodesInsert,
  nodesRemove,
  type Path,
  pathEquals,
  pathNext,
  pointsEnd,
  pointsStart,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  sameValue,
  sliceReplace,
  textDelete,
  textInsert,
  type Transaction,
} from '../../core';
import { parseMarkdown, serializeMarkdown } from '../../markdown';
import { parseMarkdownPlaceholders } from '../../markdown/parse';
import { EditorRefusalError } from './aiDraftRuntime.internal';
import {
  AI_INTERNAL_REFUSAL_HIDDEN,
  AI_INTERNAL_REFUSAL_LOCKED,
  AI_INTERNAL_REFUSAL_STALE,
  AI_INTERNAL_REFUSAL_WITHDRAW,
  type AIDraftActionResult,
  type AIDraftSessionCtx,
  buildPartialReplacementSlice,
  EMPTY_DRAFT_NODES,
  extractTextMarks,
  insertAtAnchorInTx as insertAtAnchorInTxHelper,
  isInlineBearingBlock,
  mapUpdateRefusal,
  projectBlocksForRoot,
} from './aiDraftSessionHelpers.internal';
import {
  applyMinimalTextBlockEdits,
  normalizeUnlockedListRun,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from './contracts/selection-context';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
} from './lockedContext.internal';

export function createAIDraftLanding(ctx: AIDraftSessionCtx) {
  const {
    abortSpeculativeLane,
    baselinePartialBlock,
    baselinePartialRelRange,
    editor,
    emit,
    expectedLockedRefs,
    isRevisionCurrent,
    lockedBlockKeys,
    partialRangeAnchor,
    pinnedRoot,
    refreshAnchors,
    resetDetachedBuffers,
    resolveOrderedTargetsFromNodes,
    runProposeUpdate,
    runWithOptionalLanePromote,
    sanitizeDraftOutput,
    state,
    validateEditableTargets,
    withdrawOwnedChangeGuarded,
    getSnapshot,
    hasHiddenEditableTarget,
  } = ctx;

  const fitSuggestionRun = (
    proposeView: Editor,
    sourceNodes: readonly ElementNode[],
    answerNodes: readonly ElementNode[]
  ): ElementNode[] => {
    const hasMarkdown = Boolean(
      editor.getPort(EditorMarkdownApiPort) || hasPlugin(editor, 'markdown')
    );
    const serialized = hasMarkdown
      ? serializeMarkdown(editor, {
          document: { children: sourceNodes },
          lossPolicy: 'allow',
          projection: 'proposed',
        })
      : null;
    const reparsed =
      serialized?.ok && hasMarkdown
        ? parseMarkdown(serialized.data, editor, {
            lossPolicy: 'allow',
            mode: 'slice',
          })
        : undefined;
    const roundTrip =
      reparsed?.ok && isElementList(reparsed.slice.content)
        ? reparsed.slice.content
        : null;

    return suggestionBlocks(editor, proposeView, {
      answer: answerNodes,
      roundTrip,
      source: sourceNodes,
    });
  };

  const replaceRunInTx = (
    tx: Transaction,
    sourceRun: ReadonlyArray<readonly [ElementNode, Path]>,
    nextRun: readonly ElementNode[]
  ): void => {
    const minimal = applyMinimalTextBlockEdits(
      tx,
      sourceRun.map(([, path]) => path),
      nextRun
    );

    if (minimal !== null) return;

    const first = sourceRun[0];
    const last = sourceRun.at(-1);

    if (!first || !last) return;

    const startPoint = pointsStart(tx, first[1]);
    const endPoint = pointsEnd(tx, last[1]);

    if (startPoint && endPoint) {
      sliceReplace(
        tx,
        contentSliceFromJSON({
          content: cloneValue(nextRun),
          openEnd: 0,
          openStart: 0,
        }),
        { at: { anchor: startPoint, focus: endPoint } }
      );
    }
  };

  const resolvePartialRangeInTx = (
    view: Editor,
    activeTx: Transaction,
    blockPath: Path,
    preferAnchor: boolean
  ): Range | null => {
    if (preferAnchor && partialRangeAnchor) {
      const resolved = partialRangeAnchor.resolve(view);

      if (resolved && !rangeIsCollapsed(resolved)) return resolved;
    }
    if (!baselinePartialRelRange) return null;

    const anchorPath = [...blockPath, ...baselinePartialRelRange.anchorRelPath];
    const focusPath = [...blockPath, ...baselinePartialRelRange.focusRelPath];
    const anchorLeaf = nodesGet(activeTx, anchorPath, {
      match: isTextNode,
    });
    const focusLeaf = nodesGet(activeTx, focusPath, {
      match: isTextNode,
    });

    if (
      !anchorLeaf ||
      !focusLeaf ||
      !isTextNode(anchorLeaf[0]) ||
      !isTextNode(focusLeaf[0])
    ) {
      return null;
    }

    const anchorOffset = Math.min(
      baselinePartialRelRange.anchorOffset,
      anchorLeaf[0].text.length
    );
    const focusOffset = Math.min(
      baselinePartialRelRange.focusOffset,
      focusLeaf[0].text.length
    );

    if (pathEquals(anchorPath, focusPath) && anchorOffset >= focusOffset) {
      return null;
    }

    return {
      anchor: { offset: anchorOffset, path: anchorPath },
      focus: { offset: focusOffset, path: focusPath },
    };
  };

  const replacePartialInTx = (
    view: Editor,
    activeTx: Transaction,
    liveRange: Range,
    sanitizedNodes: readonly ElementNode[]
  ): void => {
    const [start, end] = rangeEdges(liveRange);
    const singleBlock =
      sanitizedNodes.length === 1 ? sanitizedNodes[0] : undefined;
    const singleLeaf =
      singleBlock &&
      isInlineBearingBlock(view, singleBlock) &&
      singleBlock.children.length === 1 &&
      isTextNode(singleBlock.children[0])
        ? singleBlock.children[0]
        : null;

    if (singleLeaf && pathEquals(start.path, end.path)) {
      const leafEntry = nodesGet(activeTx, start.path, {
        match: isTextNode,
      });

      if (
        leafEntry &&
        isTextNode(leafEntry[0]) &&
        sameValue(extractTextMarks(leafEntry[0]), extractTextMarks(singleLeaf))
      ) {
        const beforeSlice = leafEntry[0].text.slice(start.offset, end.offset);
        const edits = textEdits(beforeSlice, singleLeaf.text);

        for (const { from, text, to } of edits.toReversed()) {
          const absFrom = start.offset + from;
          const absTo = start.offset + to;

          if (absTo > absFrom) {
            textDelete(activeTx, {
              at: {
                anchor: { offset: absFrom, path: start.path },
                focus: { offset: absTo, path: start.path },
              },
            });
          }
          if (text) {
            textInsert(activeTx, text, {
              at: { offset: absFrom, path: start.path },
            });
          }
        }

        return;
      }
    }

    sliceReplace(activeTx, buildPartialReplacementSlice(view, sanitizedNodes), {
      at: liveRange,
    });
  };

  const insertAtAnchorInTx = (
    view: Editor,
    tx: Transaction,
    sanitizedNodes: readonly ElementNode[],
    anchorEntry: readonly [ElementNode, Path] | undefined,
    selectInserted: boolean
  ): void =>
    insertAtAnchorInTxHelper(
      editor,
      view,
      tx,
      sanitizedNodes,
      anchorEntry,
      selectInserted
    );

  const landLockedSuggestion = (
    proposeView: Editor,
    rawDisallowedUrls: readonly string[],
    landOptions?: Readonly<{ promoteDetachedLane?: boolean }>
  ): AIDraftActionResult => {
    if (
      !editor.getPort(EditorMarkdownApiPort) &&
      !hasPlugin(editor, 'markdown')
    ) {
      return Object.freeze({
        refusal: { reason: 'markdown-not-installed' },
        status: 'refused',
      });
    }
    if (!isRevisionCurrent()) {
      return Object.freeze({ status: 'stale' });
    }

    const parsedPlaceholders = parseMarkdownPlaceholders(
      editor,
      state.rawMarkdown,
      {
        lossPolicy: 'allow',
        tag: LOCKED_BLOCK_PLACEHOLDER_TAG,
      }
    );

    if (!parsedPlaceholders.ok) {
      return Object.freeze({
        refusal: { reason: 'invalid-locked-placeholders' },
        status: 'refused',
      });
    }

    const actualRefs = parsedPlaceholders.segments.flatMap((segment) =>
      segment.kind === 'placeholder' ? [segment.ref] : []
    );

    if (
      actualRefs.length !== expectedLockedRefs.length ||
      actualRefs.some((ref, index) => ref !== expectedLockedRefs[index])
    ) {
      return Object.freeze({
        refusal: { reason: 'locked-placeholder-mismatch' },
        status: 'refused',
      });
    }

    const answerRuns: ElementNode[][] = Array.from(
      { length: expectedLockedRefs.length + 1 },
      () => []
    );
    const removedUrls: string[] = [...rawDisallowedUrls];
    let slotEmptiedByRemoteMedia = false;
    let slotIndex = 0;

    for (const segment of parsedPlaceholders.segments) {
      if (segment.kind === 'placeholder') {
        slotIndex += 1;
      } else {
        const sanitized = sanitizeDraftOutput(segment.nodes);

        removedUrls.push(...sanitized.removedUrls);
        if (
          segment.nodes.length > 0 &&
          sanitized.nodes.length === 0 &&
          sanitized.removedUrls.length > 0
        ) {
          slotEmptiedByRemoteMedia = true;
        }
        answerRuns[slotIndex]?.push(...sanitized.nodes);
      }
    }

    const uniqueRemovedUrls = [...new Set(removedUrls)];

    if (
      slotEmptiedByRemoteMedia ||
      (uniqueRemovedUrls.length > 0 &&
        answerRuns.every((run) => run.length === 0))
    ) {
      return Object.freeze({
        refusal: { reason: 'remote-media-denied', urls: uniqueRemovedUrls },
        status: 'refused',
      });
    }

    const resolveLockedLayout = (host: Editor | Transaction = proposeView) => {
      const ordered = resolveOrderedTargetsFromNodes(host);

      if (!ordered) return { kind: 'stale' as const };
      if (hasHiddenEditableTarget(ordered)) return { kind: 'hidden' as const };
      if (!areAIBlockTargetsContiguous(proposeView, ordered)) {
        return { kind: 'stale' as const };
      }

      const lockedEntries: Array<readonly [ElementNode, Path]> = [];
      const lockedIndices: number[] = [];

      for (const ref of expectedLockedRefs) {
        const key = lockedBlockKeys.get(ref);
        const index = key
          ? ordered.findIndex(([node]) => proposeView.key(node) === key)
          : -1;
        const previousIndex = lockedIndices.at(-1) ?? -1;
        const lockedEntry = index >= 0 ? ordered[index] : undefined;

        if (!lockedEntry || index <= previousIndex) {
          return { kind: 'stale' as const };
        }
        lockedIndices.push(index);
        lockedEntries.push(lockedEntry);
      }

      const sourceRuns: Array<Array<readonly [ElementNode, Path]>> = [];
      let cursor = 0;

      for (const lockedIndex of lockedIndices) {
        sourceRuns.push(ordered.slice(cursor, lockedIndex));
        cursor = lockedIndex + 1;
      }
      sourceRuns.push(ordered.slice(cursor));

      if (
        sourceRuns.some((run) =>
          run.some(([, path]) => isAIPathNonWritable(proposeView, path))
        )
      ) {
        return { kind: 'locked' as const };
      }

      return { kind: 'ok' as const, lockedEntries, sourceRuns };
    };

    const preLayout = resolveLockedLayout();

    if (preLayout.kind !== 'ok') {
      if (preLayout.kind === 'stale') return Object.freeze({ status: 'stale' });

      return Object.freeze({
        refusal: {
          reason:
            preLayout.kind === 'hidden' ? 'hidden-content' : 'block-locked',
        },
        status: 'refused',
      });
    }

    if (
      uniqueRemovedUrls.length > 0 &&
      answerRuns.some(
        (run, index) =>
          run.length === 0 && (preLayout.sourceRuns[index]?.length ?? 0) > 0
      )
    ) {
      return Object.freeze({
        refusal: { reason: 'remote-media-denied', urls: uniqueRemovedUrls },
        status: 'refused',
      });
    }

    const currentChangeId = getSnapshot().changeId;
    const previousChange = currentChangeId
      ? authoredChange(editor, currentChangeId)
      : null;

    if (currentChangeId && !previousChange) {
      return Object.freeze({ status: 'stale' });
    }

    const prepareLockedRuns = (
      sourceRuns: ReadonlyArray<ReadonlyArray<readonly [ElementNode, Path]>>
    ) =>
      sourceRuns.map((sourceRun, index) => {
        const answerRun = answerRuns[index] ?? [];

        if (sourceRun.length === 0 || answerRun.length === 0) return answerRun;
        const sourceNodes = sourceRun.map(([node]) => node);

        return normalizeUnlockedListRun(
          sourceNodes,
          fitSuggestionRun(proposeView, sourceNodes, answerRun)
        );
      });

    const firstProjectedLockedRuns = !currentChangeId
      ? preLayout.sourceRuns.map((run) =>
          projectBlocksForRoot(editor, pinnedRoot, run)
        )
      : null;
    const prePreparedRuns = firstProjectedLockedRuns
      ? prepareLockedRuns(
          firstProjectedLockedRuns.map((nodes, runIndex) => {
            const sourceRun = preLayout.sourceRuns[runIndex] ?? [];

            return nodes.map(
              (node, i) => [node, sourceRun[i]?.[1] ?? []] as const
            );
          })
        )
      : null;

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      if (previousChange) {
        const withdrawOutcome = authoredWithdraw(proposeView, [previousChange]);

        if (withdrawOutcome?.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome?.status === 'stale'
                  ? AI_INTERNAL_REFUSAL_STALE
                  : AI_INTERNAL_REFUSAL_WITHDRAW,
            },
            'AI draft withdraw failed.'
          );
        }
      }

      const postLayout = currentChangeId ? resolveLockedLayout(tx) : preLayout;

      if (postLayout.kind !== 'ok') {
        throw new EditorRefusalError(
          {
            reason:
              postLayout.kind === 'stale'
                ? AI_INTERNAL_REFUSAL_STALE
                : postLayout.kind === 'hidden'
                  ? AI_INTERNAL_REFUSAL_HIDDEN
                  : AI_INTERNAL_REFUSAL_LOCKED,
          },
          'AI locked layout invalid after withdraw.'
        );
      }

      const { lockedEntries, sourceRuns } = postLayout;
      const savedLockedBaseline = state.baselineLockedSourceRuns;
      const preparedRuns =
        prePreparedRuns ??
        prepareLockedRuns(
          savedLockedBaseline !== null &&
            savedLockedBaseline.length === sourceRuns.length
            ? savedLockedBaseline.map((nodes, runIndex) => {
                const sourceRun = sourceRuns[runIndex] ?? [];

                return nodes.map(
                  (node, i) =>
                    [
                      node,
                      sourceRun[i]?.[1] ?? sourceRun.at(-1)?.[1] ?? [],
                    ] as const
                );
              })
            : sourceRuns
        );

      const changeId = authoredPropose(
        proposeView,
        currentChangeId ? { changeId: currentChangeId } : undefined
      );

      const mutateRuns = (activeTx: Transaction) => {
        for (let index = sourceRuns.length - 1; index >= 0; index -= 1) {
          const sourceRun = sourceRuns[index] ?? [];
          const nextRun = preparedRuns[index] ?? [];
          const lockedAfter = lockedEntries[index];
          const lastLocked = lockedEntries.at(-1);

          if (sourceRun.length === 0) {
            const insertAt = lockedAfter
              ? lockedAfter[1]
              : lastLocked
                ? pathNext(lastLocked[1])
                : null;

            if (nextRun.length > 0 && insertAt) {
              nodesInsert(activeTx, cloneValue(nextRun), { at: insertAt });
            }
            continue;
          }

          if (nextRun.length === 0) {
            for (const [, path] of sourceRun.toReversed()) {
              nodesRemove(activeTx, { at: path });
            }
            continue;
          }

          replaceRunInTx(activeTx, sourceRun, nextRun);
        }
      };

      if (landOptions?.promoteDetachedLane) {
        runWithOptionalLanePromote(tx, proposeView, mutateRuns);
      } else {
        mutateRuns(tx);
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      state.baselineLockedSourceRuns = null;
      if (landOptions?.promoteDetachedLane) abortSpeculativeLane();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    const landedLockedChangeId =
      updateResult.value && authoredChange(editor, updateResult.value)
        ? updateResult.value
        : null;

    if (!landedLockedChangeId) {
      state.baselineLockedSourceRuns = null;
      if (landOptions?.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      }
      refreshAnchors();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    if (firstProjectedLockedRuns) {
      state.baselineLockedSourceRuns = cloneValue(firstProjectedLockedRuns);
    }
    if (landOptions?.promoteDetachedLane) resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: landedLockedChangeId,
      draftNodes: EMPTY_DRAFT_NODES,
      status: landOptions?.promoteDetachedLane ? 'idle' : 'reviewing',
    });

    return Object.freeze({
      changeId: landedLockedChangeId,
      status: 'applied',
    });
  };

  const landReplaceSuggestion = (
    proposeView: Editor,
    sanitizedNodes: readonly ElementNode[],
    landOptions: Readonly<{
      promoteDetachedLane: boolean;
      reuseChangeId: boolean;
    }>
  ): AIDraftActionResult => {
    const validated = validateEditableTargets(proposeView);

    if (!validated.ok) return validated.result;
    const ordered = validated.entries;

    const currentChangeId = landOptions.reuseChangeId
      ? getSnapshot().changeId
      : null;
    const isPartialReplace =
      partialRangeAnchor !== null && baselinePartialBlock !== null;
    const sourceNodes = isPartialReplace
      ? [baselinePartialBlock]
      : currentChangeId && state.baselineSourceNodes
        ? state.baselineSourceNodes
        : projectBlocksForRoot(editor, pinnedRoot, ordered);
    const fitted = isPartialReplace
      ? [...sanitizedNodes]
      : fitSuggestionRun(proposeView, sourceNodes, sanitizedNodes);
    const isUnchanged = isPartialReplace
      ? fitted.length === 1 &&
        isInlineBearingBlock(proposeView, fitted[0]) &&
        sameValue(baselinePartialBlock.children, fitted[0].children)
      : sameValue(sourceNodes, fitted);

    if (isUnchanged) {
      if (currentChangeId) {
        const withdrawn = withdrawOwnedChangeGuarded(
          proposeView,
          currentChangeId
        );

        if (withdrawn !== 'applied') {
          return Object.freeze({ status: withdrawn });
        }
      }
      if (landOptions.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      } else {
        state.baselineSourceNodes = null;
      }
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    const captureBaselineSource =
      !isPartialReplace && landOptions.reuseChangeId && !currentChangeId;

    const previousChange = currentChangeId
      ? authoredChange(editor, currentChangeId)
      : null;

    if (currentChangeId && !previousChange) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      if (previousChange) {
        const withdrawOutcome = authoredWithdraw(proposeView, [previousChange]);

        if (withdrawOutcome?.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome?.status === 'stale'
                  ? AI_INTERNAL_REFUSAL_STALE
                  : AI_INTERNAL_REFUSAL_WITHDRAW,
            },
            'AI draft withdraw failed.'
          );
        }
      }

      const targetEntries = resolveOrderedTargetsFromNodes(tx);

      if (!targetEntries || targetEntries.length === 0) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI target blocks missing during suggestion landing.'
        );
      }

      const partialRange = isPartialReplace
        ? resolvePartialRangeInTx(
            proposeView,
            tx,
            targetEntries[0][1],
            !previousChange
          )
        : null;

      if (isPartialReplace && !partialRange) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI partial selection range missing during suggestion landing.'
        );
      }

      const changeId = authoredPropose(
        proposeView,
        currentChangeId ? { changeId: currentChangeId } : undefined
      );

      const mutate = (activeTx: Transaction) => {
        if (partialRange) {
          replacePartialInTx(proposeView, activeTx, partialRange, fitted);
        } else {
          replaceRunInTx(activeTx, targetEntries, fitted);
        }
      };

      if (landOptions.promoteDetachedLane) {
        runWithOptionalLanePromote(tx, proposeView, mutate);
      } else {
        mutate(tx);
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      if (landOptions.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      } else {
        state.baselineSourceNodes = null;
      }
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    const landedReplaceChangeId =
      updateResult.value && authoredChange(editor, updateResult.value)
        ? updateResult.value
        : null;

    if (!landedReplaceChangeId) {
      if (landOptions.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      } else {
        state.baselineSourceNodes = null;
      }
      refreshAnchors();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    if (captureBaselineSource) {
      state.baselineSourceNodes = cloneValue(sourceNodes);
    }
    if (landOptions.promoteDetachedLane) resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: landedReplaceChangeId,
      draftNodes: EMPTY_DRAFT_NODES,
      status: landOptions.promoteDetachedLane ? 'idle' : 'reviewing',
    });

    return Object.freeze({
      changeId: landedReplaceChangeId,
      status: 'applied',
    });
  };

  return {
    fitSuggestionRun,
    insertAtAnchorInTx,
    landLockedSuggestion,
    landReplaceSuggestion,
    replacePartialInTx,
    replaceRunInTx,
    resolvePartialRangeInTx,
  };
}
