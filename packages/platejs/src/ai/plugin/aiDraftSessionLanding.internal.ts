import {
  authoredChange,
  authoredPropose,
  authoredWithdraw,
} from '../../authored';
import {
  deleteRange,
  type Editor,
  type ElementNode,
  ends,
  hasPlugin,
  insertBlocks,
  insertSlice,
  insertText,
  isCollapsed,
  isElementNode,
  isTextNode,
  removeNode,
  replace,
  span,
  type Span,
  textOf,
  type Transaction,
} from '../../core';
import { parseMarkdown, serializeMarkdown } from '../../markdown';
import { parseMarkdownPlaceholders } from '../../markdown/parse';
import { isRefusalLikeError } from './aiDraftRuntime.internal';
import {
  AI_INTERNAL_REFUSAL_HIDDEN,
  AI_INTERNAL_REFUSAL_LOCKED,
  AI_INTERNAL_REFUSAL_STALE,
  type AIDraftActionResult,
  type AIDraftSessionCtx,
  buildPartialReplacementSlice,
  EMPTY_DRAFT_NODES,
  insertAtAnchorInTx as insertAtAnchorInTxHelper,
  isInlineBearingBlock,
  mapUpdateRefusal,
  projectBlocksForRoot,
  resolveBlockTextPoint,
} from './aiDraftSessionHelpers.internal';
import {
  applyMinimalTextBlockEdits,
  normalizeUnlockedListRun,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import {
  blockAtPath,
  cloneJsonValue,
  type IndexPath as Path,
  normalizeRoot,
  pathEquals,
  pathParent,
  sameJsonValue,
} from './aiTree.internal';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from './contracts/selection-context';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
} from './lockedContext.internal';

export function createAIDraftLanding(ctx: AIDraftSessionCtx) {
  const {
    abortSpeculativeLane,
    authorId,
    baselinePartialBlock,
    baselinePartialOffsets,
    editor,
    emit,
    expectedLockedRefs,
    getSnapshot,
    hasHiddenEditableTarget,
    isRevisionCurrent,
    lockedBlockKeys,
    partialRangeAnchor,
    pinnedRoot,
    refreshAnchors,
    resetDetachedBuffers,
    resolveOrderedTargets,
    sanitizeDraftOutput,
    state,
    validateEditableTargets,
    withdrawOwnedChangeGuarded,
  } = ctx;

  const normalizedRoot = normalizeRoot(pinnedRoot);

  const fitSuggestionRun = (
    sourceNodes: readonly ElementNode[],
    answerNodes: readonly ElementNode[]
  ): ElementNode[] => {
    const hasMarkdown = hasPlugin(editor, 'markdown');
    const serialized = hasMarkdown
      ? serializeMarkdown(editor, {
          document: { children: sourceNodes },
          lossPolicy: 'allow',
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
      reparsed?.ok && reparsed.slice.content.every((n) => isElementNode(n))
        ? (reparsed.slice.content as ElementNode[])
        : null;

    return suggestionBlocks(editor, editor, {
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
      nextRun,
      normalizedRoot
    );

    if (minimal !== null) return;

    const first = sourceRun[0];
    const last = sourceRun.at(-1);

    if (!first || !last) return;

    const firstBlk = blockAtPath(tx, first[1], normalizedRoot);
    const lastBlk = blockAtPath(tx, last[1], normalizedRoot);

    if (firstBlk && lastBlk) {
      if (pathEquals(pathParent(first[1]), pathParent(last[1]))) {
        replace(
          tx,
          firstBlk.at,
          lastBlk.end + 1,
          normalizedRoot,
          cloneJsonValue(nextRun)
        );
        return;
      }

      const cloned = cloneJsonValue(nextRun);
      const rest = cloned.slice(1);
      for (let i = sourceRun.length - 1; i >= 1; i -= 1) {
        const entry = sourceRun[i];
        if (!entry) continue;
        const blk = blockAtPath(tx, entry[1], normalizedRoot);
        if (!blk) continue;
        if (i === sourceRun.length - 1 && rest.length > 0) {
          replace(tx, blk.at, blk.end + 1, normalizedRoot, rest);
        } else {
          removeNode(tx, blk.key);
        }
      }
      const liveFirst = blockAtPath(tx, first[1], normalizedRoot);
      if (liveFirst) {
        if (cloned[0]) {
          replace(tx, liveFirst.at, liveFirst.end + 1, normalizedRoot, [
            cloned[0],
          ]);
        } else {
          removeNode(tx, liveFirst.key);
        }
      }
    }
  };

  const resolvePartialRangeInTx = (
    activeTx: Transaction,
    blockPath: Path,
    preferAnchor: boolean
  ): Span | null => {
    if (preferAnchor && partialRangeAnchor) {
      const resolved = partialRangeAnchor.resolve();
      if (resolved && !isCollapsed(resolved)) return resolved;
    }
    if (!baselinePartialOffsets) return null;
    const blk = blockAtPath(activeTx, blockPath, normalizedRoot);
    if (!blk) return null;
    const startPt = resolveBlockTextPoint(
      activeTx,
      blk.key,
      baselinePartialOffsets.start
    );
    const endPt = resolveBlockTextPoint(
      activeTx,
      blk.key,
      baselinePartialOffsets.end
    );
    if (!startPt || !endPt || startPt.pos >= endPt.pos) return null;
    return span(startPt.pos, endPt.pos, blk.root);
  };

  const replacePartialInTx = (
    activeTx: Transaction,
    liveRange: Span,
    sanitizedNodes: readonly ElementNode[]
  ): void => {
    const { from, root, to } = ends(liveRange);
    const singleBlock =
      sanitizedNodes.length === 1 ? sanitizedNodes[0] : undefined;
    const singleLeaf =
      singleBlock &&
      isInlineBearingBlock(editor, singleBlock) &&
      singleBlock.children.length === 1 &&
      isTextNode(singleBlock.children[0])
        ? singleBlock.children[0]
        : null;

    if (singleLeaf) {
      const hasMarks = Object.keys(singleLeaf).some((k) => k !== 'text');
      if (!hasMarks) {
        const beforeSlice = textOf(activeTx, span(from, to, root));
        const edits = textEdits(beforeSlice, singleLeaf.text);
        for (const { from: editFrom, text, to: editTo } of edits.toReversed()) {
          const absFrom = from + editFrom;
          const absTo = from + editTo;
          if (text && absTo > absFrom) {
            insertText(activeTx, text, span(absFrom, absTo, root));
          } else if (absTo > absFrom) {
            deleteRange(activeTx, span(absFrom, absTo, root));
          } else if (text) {
            insertText(activeTx, text, span(absFrom, absFrom, root));
          }
        }
        return;
      }
    }

    insertSlice(
      activeTx,
      buildPartialReplacementSlice(editor, sanitizedNodes),
      span(from, to, root)
    );
  };

  const insertAtAnchorInTx = (
    tx: Transaction,
    sanitizedNodes: readonly ElementNode[],
    anchorEntry: readonly [ElementNode, Path] | undefined,
    selectInserted: boolean
  ): void =>
    insertAtAnchorInTxHelper(
      editor,
      tx,
      sanitizedNodes,
      anchorEntry,
      selectInserted,
      normalizedRoot
    );

  const landLockedSuggestion = (
    rawDisallowedUrls: readonly string[],
    landOptions?: Readonly<{ promoteDetachedLane?: boolean }>
  ): AIDraftActionResult => {
    if (!hasPlugin(editor, 'markdown')) {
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

    const resolveLockedLayout = (host: Editor | Transaction = editor) => {
      const ordered = resolveOrderedTargets(host);

      if (!ordered) return { kind: 'stale' as const };
      if (hasHiddenEditableTarget(ordered)) return { kind: 'hidden' as const };
      if (!areAIBlockTargetsContiguous(editor, ordered, normalizedRoot)) {
        return { kind: 'stale' as const };
      }

      const lockedEntries: Array<readonly [ElementNode, Path]> = [];
      const lockedIndices: number[] = [];

      for (const ref of expectedLockedRefs) {
        const key = lockedBlockKeys.get(ref);
        const index = key
          ? ordered.findIndex(([, p]) => {
              const blk = blockAtPath(host, p, normalizedRoot);
              return blk?.key === key;
            })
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
          run.some(([, path]) =>
            isAIPathNonWritable(editor, path, normalizedRoot)
          )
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
          fitSuggestionRun(sourceNodes, answerRun)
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

    if (previousChange) {
      const withdrew = authoredWithdraw(editor, previousChange.id);
      if (!withdrew.ok) {
        return Object.freeze({ status: 'refused' });
      }
    }

    let proposeRes: ReturnType<typeof authoredPropose>;
    try {
      proposeRes = authoredPropose(
        editor,
        (tx) => {
          const postLayout = currentChangeId
            ? resolveLockedLayout(tx)
            : preLayout;

          if (postLayout.kind !== 'ok') {
            tx.refuse(
              postLayout.kind === 'stale'
                ? AI_INTERNAL_REFUSAL_STALE
                : postLayout.kind === 'hidden'
                  ? AI_INTERNAL_REFUSAL_HIDDEN
                  : AI_INTERNAL_REFUSAL_LOCKED
            );
            return;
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

          for (let index = sourceRuns.length - 1; index >= 0; index -= 1) {
            const sourceRun = sourceRuns[index] ?? [];
            const nextRun = preparedRuns[index] ?? [];
            const lockedAfter = lockedEntries[index];
            const lastLocked = lockedEntries.at(-1);

            if (sourceRun.length === 0) {
              if (nextRun.length > 0) {
                if (lockedAfter) {
                  const blk = blockAtPath(tx, lockedAfter[1], normalizedRoot);
                  if (blk) {
                    insertBlocks(
                      tx,
                      cloneJsonValue(nextRun),
                      blk.key,
                      'before'
                    );
                  }
                } else if (lastLocked) {
                  const blk = blockAtPath(tx, lastLocked[1], normalizedRoot);
                  if (blk) {
                    insertBlocks(tx, cloneJsonValue(nextRun), blk.key, 'after');
                  }
                }
              }
              continue;
            }

            if (nextRun.length === 0) {
              for (const [, path] of sourceRun.toReversed()) {
                const blk = blockAtPath(tx, path, normalizedRoot);
                if (blk) removeNode(tx, blk.key);
              }
              continue;
            }

            replaceRunInTx(tx, sourceRun, nextRun);
          }
        },
        {
          data: { authorId },
          ...(currentChangeId ? { id: currentChangeId } : {}),
        }
      );
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return Object.freeze({ refusal: error.refusal, status: 'refused' });
      }
      throw error;
    }

    if (proposeRes.status === 'refused') {
      return mapUpdateRefusal(proposeRes);
    }

    if (proposeRes.status === 'unchanged') {
      state.baselineLockedSourceRuns = null;
      if (landOptions?.promoteDetachedLane) abortSpeculativeLane();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    const landedLockedChangeId =
      proposeRes.id && authoredChange(editor, proposeRes.id)
        ? proposeRes.id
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
      state.baselineLockedSourceRuns = cloneJsonValue(firstProjectedLockedRuns);
    }
    if (landOptions?.promoteDetachedLane) {
      abortSpeculativeLane();
      resetDetachedBuffers();
    }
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
    sanitizedNodes: readonly ElementNode[],
    landOptions: Readonly<{
      promoteDetachedLane: boolean;
      reuseChangeId: boolean;
    }>
  ): AIDraftActionResult => {
    const validated = validateEditableTargets(editor);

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
      : fitSuggestionRun(sourceNodes, sanitizedNodes);
    const isUnchanged = isPartialReplace
      ? fitted.length === 1 &&
        isInlineBearingBlock(editor, fitted[0]) &&
        sameJsonValue(baselinePartialBlock.children, fitted[0].children)
      : sameJsonValue(sourceNodes, fitted);

    if (isUnchanged) {
      if (currentChangeId) {
        const withdrawn = withdrawOwnedChangeGuarded(currentChangeId);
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

    if (previousChange) {
      const withdrew = authoredWithdraw(editor, previousChange.id);
      if (!withdrew.ok) {
        return Object.freeze({ status: 'refused' });
      }
    }

    let proposeRes: ReturnType<typeof authoredPropose>;
    try {
      proposeRes = authoredPropose(
        editor,
        (tx) => {
          const targetEntries = resolveOrderedTargets(tx);

          if (!targetEntries || targetEntries.length === 0) {
            tx.refuse(AI_INTERNAL_REFUSAL_STALE);
            return;
          }

          const partialRange = isPartialReplace
            ? resolvePartialRangeInTx(tx, targetEntries[0][1], !previousChange)
            : null;

          if (isPartialReplace && !partialRange) {
            tx.refuse(AI_INTERNAL_REFUSAL_STALE);
            return;
          }

          if (partialRange) {
            replacePartialInTx(tx, partialRange, fitted);
          } else {
            replaceRunInTx(tx, targetEntries, fitted);
          }
        },
        {
          data: { authorId },
          ...(currentChangeId ? { id: currentChangeId } : {}),
        }
      );
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return Object.freeze({ refusal: error.refusal, status: 'refused' });
      }
      throw error;
    }

    if (proposeRes.status === 'refused') {
      return mapUpdateRefusal(proposeRes);
    }

    if (proposeRes.status === 'unchanged') {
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
      proposeRes.id && authoredChange(editor, proposeRes.id)
        ? proposeRes.id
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
      state.baselineSourceNodes = cloneJsonValue(sourceNodes);
    }
    if (landOptions.promoteDetachedLane) {
      abortSpeculativeLane();
      resetDetachedBuffers();
    }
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
    insertAtAnchorInTx,
    landLockedSuggestion,
    landReplaceSuggestion,
    replaceRunInTx,
  };
}
