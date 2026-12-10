import { hasAuthoredRuntime } from '../../core/authored-runtime';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  childPointToStreamOffset,
  mapCanonicalOffsetToView,
  mapViewOffsetToCanonical,
  streamOffsetToChildPoint,
} from '../../core/lens-text-mask';
import { MAIN_ROOT_KEY } from '../../core/public-root';
import type { Editor, RootKey } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import type { Path } from '../../interfaces/path';
import type { Point } from '../../interfaces/point';
import type { Range } from '../../interfaces/range';
import {
  type MultiRangeSelection,
  SelectionApi,
  type TextSelection,
} from '../../interfaces/selection';
import type { DocId } from '../types';
import {
  getElementId,
  getNodeAtChildren,
  type InternalExcerptRecord,
  isValidTextPointInChildren,
  type MultiBufferPointLocation,
  rootChildrenOf,
  storedChildPointToLogicalOffset,
  storedLogicalOffsetToChildPoint,
  toPublicExcerpt,
} from './multibuffer-helpers';
import type {
  MultiBufferProjector,
  MultiBufferRuntimeState,
} from './multibuffer-projection';

const applyCompositeDiffToTx = (
  tx: {
    nodes: {
      replaceChildren: (
        children: readonly Element[],
        options: {
          at: Path;
          count: number;
          index: number;
          preserveKeys?: boolean;
        }
      ) => void;
    };
    selection: { set: (selection: any) => void };
  },
  currentChildren: readonly Descendant[],
  nextBlocks: readonly Element[],
  prevSelection: MultiRangeSelection | TextSelection | Range | null
): void => {
  const currentLen = currentChildren.length;
  const nextLen = nextBlocks.length;
  let prefix = 0;

  while (
    prefix < currentLen &&
    prefix < nextLen &&
    jsonEqual(currentChildren[prefix], nextBlocks[prefix])
  ) {
    prefix += 1;
  }

  let currentEnd = currentLen;
  let nextEnd = nextLen;

  while (
    currentEnd > prefix &&
    nextEnd > prefix &&
    jsonEqual(currentChildren[currentEnd - 1], nextBlocks[nextEnd - 1])
  ) {
    currentEnd -= 1;
    nextEnd -= 1;
  }

  const replacementSlice = nextBlocks
    .slice(prefix, nextEnd)
    .map((block) => cloneJson(block));

  tx.nodes.replaceChildren(replacementSlice, {
    at: [],
    count: currentEnd - prefix,
    index: prefix,
    preserveKeys: true,
  });

  const remapPointAcrossLeafSplit = (pt: Point): Point | null => {
    if (isValidTextPointInChildren(nextBlocks, pt)) return pt;
    const blockIdx = pt.path[0];

    if (
      pt.path.length === 2 &&
      blockIdx !== undefined &&
      blockIdx >= 0 &&
      blockIdx < currentChildren.length &&
      blockIdx < nextBlocks.length
    ) {
      const prevBlock = currentChildren[blockIdx];
      const nextBlock = nextBlocks[blockIdx];

      if (ElementApi.isElement(prevBlock) && ElementApi.isElement(nextBlock)) {
        const streamOffset = childPointToStreamOffset(
          prevBlock.children,
          pt.path[1],
          pt.offset
        );

        if (streamOffset !== null) {
          const mapped = streamOffsetToChildPoint(
            nextBlock.children,
            streamOffset
          );

          if (mapped) {
            return {
              offset: mapped.leafOffset,
              path: [blockIdx, mapped.childIndex],
            };
          }
        }
      }
    }

    return null;
  };

  if (nextBlocks.length === 0) {
    tx.selection.set(null);
  } else if (prevSelection) {
    if (SelectionApi.isMultiRange(prevSelection)) {
      const remapped: Range[] = [];
      let primaryIndex = 0;
      let bestDist = Number.POSITIVE_INFINITY;

      for (let i = 0; i < prevSelection.ranges.length; i += 1) {
        const range = prevSelection.ranges[i];
        const nextAnchor = remapPointAcrossLeafSplit(range.anchor);
        const nextFocus = remapPointAcrossLeafSplit(range.focus);

        if (nextAnchor && nextFocus) {
          const dist = Math.abs(i - prevSelection.primaryIndex);

          if (dist < bestDist) {
            bestDist = dist;
            primaryIndex = remapped.length;
          }
          remapped.push({ anchor: nextAnchor, focus: nextFocus });
        }
      }

      if (remapped.length === 0) {
        tx.selection.set(null);
      } else {
        tx.selection.set(
          SelectionApi.multiRange(
            remapped as unknown as readonly [Range, ...Range[]],
            { primaryIndex }
          )
        );
      }
    } else {
      const nextAnchor = remapPointAcrossLeafSplit(prevSelection.anchor);
      const nextFocus = remapPointAcrossLeafSplit(prevSelection.focus);

      if (nextAnchor && nextFocus) {
        tx.selection.set({
          anchor: nextAnchor,
          focus: nextFocus,
          kind: 'text',
        });
      } else {
        tx.selection.set(null);
      }
    }
  }
};

export const createMultiBufferReconciler = <
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor>,
  projector: MultiBufferProjector
) => {
  const buildCompositeChildren = (): Element[] => {
    const blocks: Element[] = [];

    for (const entry of state.tree.toArray()) {
      for (const block of entry.item.compositeBlocks) {
        blocks.push(block);
      }
    }

    return blocks;
  };

  const syncCompositeIdsFromEditor = (): void => {
    const actualChildren = state.compositeEditor.read.value().children;
    let blockCursor = 0;
    let nextTree = state.tree;

    state.compositeIdOwner.clear();

    for (const entry of state.tree.toArray()) {
      const rec = entry.item;
      const prevCompositeToSource = new Map(rec.compositeToSource);
      const nextCompositeToSource = new Map<string, string>();
      const nextSourceToComposite = new Map<string, string>();

      const updatedBlocks: Element[] = [];

      for (let i = 0; i < rec.compositeBlocks.length; i += 1) {
        const actual = actualChildren[blockCursor + i];
        const sourceId = rec.sourceBlockIds[i] ?? null;

        if (actual && ElementApi.isElement(actual)) {
          updatedBlocks.push(actual);
          const actualId = getElementId(actual);

          if (actualId && sourceId) {
            nextCompositeToSource.set(actualId, sourceId);
            nextSourceToComposite.set(sourceId, actualId);
            state.compositeIdOwner.set(
              actualId,
              Object.freeze({ excerptId: rec.id, sourceId })
            );
          }

          // Recursively bind nested elements by parallel tree position.
          const projectedBlock = rec.compositeBlocks[i];

          if (projectedBlock) {
            const bindNested = (projNode: Element, actNode: Element): void => {
              const len = Math.min(
                projNode.children.length,
                actNode.children.length
              );

              for (let c = 0; c < len; c += 1) {
                const pChild = projNode.children[c];
                const aChild = actNode.children[c];

                if (
                  pChild &&
                  aChild &&
                  ElementApi.isElement(pChild) &&
                  ElementApi.isElement(aChild)
                ) {
                  const pId = getElementId(pChild);
                  const aId = getElementId(aChild);
                  const srcChildId =
                    pId !== null
                      ? (prevCompositeToSource.get(pId) ?? pId)
                      : null;

                  if (aId && srcChildId) {
                    nextCompositeToSource.set(aId, srcChildId);
                    nextSourceToComposite.set(srcChildId, aId);
                    state.compositeIdOwner.set(
                      aId,
                      Object.freeze({ excerptId: rec.id, sourceId: srcChildId })
                    );
                  }
                  bindNested(pChild, aChild);
                }
              }
            };

            bindNested(projectedBlock, actual);
          }
        }
      }

      const nextBlocks =
        updatedBlocks.length === rec.compositeBlocks.length
          ? Object.freeze(updatedBlocks)
          : rec.compositeBlocks;

      nextTree = nextTree.updateByKey(rec.locator, (prev) => ({
        ...prev,
        compositeBlocks: nextBlocks,
        compositeToSource: nextCompositeToSource,
        sourceToComposite: nextSourceToComposite,
      }));
      blockCursor += rec.compositeBlocks.length;
    }

    state.tree = nextTree;
  };

  const reconcileCompositeEditor = (
    reconcileOptions?: Readonly<{ preserveLiveCaret?: boolean }>
  ): void => {
    const nextBlocks = buildCompositeChildren();
    const currentChildren = state.compositeEditor.read.value().children;

    let same = currentChildren.length === nextBlocks.length;

    if (same) {
      for (let i = 0; i < currentChildren.length; i += 1) {
        if (!jsonEqual(currentChildren[i], nextBlocks[i])) {
          same = false;
          break;
        }
      }
    }

    if (same) return;

    const liveSelection = state.compositeEditor.read.selection.value();
    const selectionToPreserve =
      liveSelection &&
      (SelectionApi.isMultiRange(liveSelection) ||
        SelectionApi.isText(liveSelection))
        ? liveSelection
        : null;

    state.reconcilingComposite = true;
    try {
      state.compositeEditor.update({ tags: ['history-skip'] }, (tx) => {
        applyCompositeDiffToTx(
          tx,
          currentChildren,
          nextBlocks,
          reconcileOptions?.preserveLiveCaret || selectionToPreserve !== null
            ? selectionToPreserve
            : null
        );
      });
    } finally {
      state.reconcilingComposite = false;
    }

    syncCompositeIdsFromEditor();
  };

  const reconcileDocIds = (
    docIds: Iterable<DocId>,
    docReconcileOptions?: Readonly<{
      deferCompositeSync?: boolean;
      fromForeignDelta?: boolean;
      preserveLiveCaret?: boolean;
    }>
  ): boolean => {
    const affectedExcerptIds = new Set<string>();

    for (const docId of docIds) {
      const set = state.docToExcerptIds.get(docId);

      if (!set) continue;
      for (const excerptId of set) {
        affectedExcerptIds.add(excerptId);
      }
    }

    if (affectedExcerptIds.size === 0) return false;

    let nextTree = state.tree;
    let blocksChanged = false;
    let metadataChanged = false;

    for (const excerptId of affectedExcerptIds) {
      const locator = state.idToLocator.get(excerptId);

      if (!locator) continue;
      nextTree = nextTree.updateByKey(locator, (prev) => {
        const next = projector.projectExcerptRecord(prev);

        if (
          next.status !== prev.status ||
          next.writable !== prev.writable ||
          next.range !== prev.range ||
          !jsonEqual(next.compositeBlocks, prev.compositeBlocks)
        ) {
          blocksChanged = true;
        }
        if (
          next.effectiveLens !== prev.effectiveLens ||
          !jsonEqual(next.sourcePaths, prev.sourcePaths) ||
          !jsonEqual(next.sourceBlockIds, prev.sourceBlockIds)
        ) {
          metadataChanged = true;
        }

        return next;
      });
    }

    state.tree = nextTree;
    if (blocksChanged && !docReconcileOptions?.deferCompositeSync) {
      reconcileCompositeEditor({
        preserveLiveCaret: docReconcileOptions?.preserveLiveCaret,
      });
    }
    if (
      (blocksChanged || metadataChanged) &&
      !docReconcileOptions?.deferCompositeSync
    ) {
      projector.emitChange();
    }

    return blocksChanged || metadataChanged;
  };

  const flushDeferredDeltas = (
    alreadyReconciled?: ReadonlySet<DocId>
  ): void => {
    if (
      state.disposed ||
      (!state.deferredClearAll && state.deferredDeltaDocIds.size === 0)
    ) {
      return;
    }
    const clearAll = state.deferredClearAll;
    const queued = [...state.deferredDeltaDocIds];

    state.deferredClearAll = false;
    state.deferredDeltaDocIds.clear();

    if (clearAll) {
      reconcileDocIds(state.docToExcerptIds.keys(), {
        fromForeignDelta: true,
        preserveLiveCaret: true,
      });

      return;
    }

    const remaining = alreadyReconciled
      ? queued.filter((id) => !alreadyReconciled.has(id))
      : queued;

    if (remaining.length > 0) {
      reconcileDocIds(remaining, {
        fromForeignDelta: true,
        preserveLiveCaret: true,
      });
    }
  };

  const locateBlockInternal = (
    compositeBlockIndex: number
  ): Readonly<{
    compositeBlockId: string;
    excerptIndex: number;
    localBlockIndex: number;
    rec: InternalExcerptRecord;
    startBlockIndex: number;
  }> | null => {
    if (
      !Number.isSafeInteger(compositeBlockIndex) ||
      compositeBlockIndex < 0 ||
      compositeBlockIndex >= state.tree.summary.blockCount
    ) {
      return null;
    }

    const hit = state.tree.seek((acc) => acc.blockCount > compositeBlockIndex);

    if (!hit) return null;

    const startBlockIndex = hit.prefixSummary.blockCount;
    const localBlockIndex = compositeBlockIndex - startBlockIndex;
    const block = hit.item.compositeBlocks[localBlockIndex];

    if (!block) return null;

    return {
      compositeBlockId: getElementId(block) ?? '',
      excerptIndex: hit.index,
      localBlockIndex,
      rec: hit.item,
      startBlockIndex,
    };
  };

  const mapCompositePointToSource = (
    point: Point
  ): MultiBufferPointLocation | null => {
    if (point.path.length < 2 || point.offset < 0) return null;
    const blockIdx = point.path[0];
    const hit = locateBlockInternal(blockIdx);

    if (!hit) return null;

    const {
      compositeBlockId,
      excerptIndex,
      localBlockIndex,
      rec,
      startBlockIndex,
    } = hit;
    const sourcePath = rec.sourcePaths[localBlockIndex];

    if (!sourcePath) return null;

    const blockNode = rec.compositeBlocks[localBlockIndex];

    if (
      !isValidTextPointInChildren([blockNode], {
        offset: point.offset,
        path: [0, ...point.path.slice(1)],
      })
    ) {
      return null;
    }

    const localTailPath = point.path.slice(1);
    const maskStack = rec.lensSnapshot?.elementTextMasks.get(
      rec.sourceBlockIds[localBlockIndex] ?? ''
    );
    const hasMask = Boolean(maskStack && maskStack.length > 0);
    const handleSnap = state.workspace.doc(rec.docId).snapshot();
    const stripProposeDeletes =
      handleSnap.status === 'ready' &&
      rec.authored?.intent === 'propose' &&
      hasAuthoredRuntime(handleSnap.editor as unknown as Editor);

    let sourcePoint: Point;

    if ((hasMask || stripProposeDeletes) && localTailPath.length === 1) {
      if (handleSnap.status !== 'ready') return null;

      const viewStreamOffset = childPointToStreamOffset(
        blockNode.children,
        localTailPath[0],
        point.offset
      );

      if (viewStreamOffset === null) return null;

      let canonicalOffset = viewStreamOffset;

      if (maskStack && maskStack.length > 0) {
        try {
          canonicalOffset = mapViewOffsetToCanonical(
            maskStack,
            viewStreamOffset,
            'caret'
          );
        } catch {
          return null;
        }
      }

      const sourceDoc = (handleSnap.editor as unknown as Editor).read.value();
      const sourceChildren = rootChildrenOf(sourceDoc, rec.root);
      const sourceBlock = getNodeAtChildren(sourceChildren, sourcePath);

      if (!sourceBlock || !ElementApi.isElement(sourceBlock)) return null;

      const childPoint = stripProposeDeletes
        ? storedLogicalOffsetToChildPoint(sourceBlock.children, canonicalOffset)
        : streamOffsetToChildPoint(sourceBlock.children, canonicalOffset);

      if (!childPoint) return null;

      sourcePoint = {
        offset: childPoint.leafOffset,
        path: [...sourcePath, childPoint.childIndex],
        ...(rec.root !== MAIN_ROOT_KEY ? { root: rec.root } : {}),
      };
    } else {
      sourcePoint = {
        offset: point.offset,
        path: [...sourcePath, ...localTailPath],
        ...(rec.root !== MAIN_ROOT_KEY ? { root: rec.root } : {}),
      };
    }

    return Object.freeze({
      compositeBlockId,
      compositeBlockIndex: blockIdx,
      docId: rec.docId,
      excerpt: toPublicExcerpt(rec, excerptIndex, startBlockIndex),
      localBlockIndex,
      root: rec.root,
      sourceBlockId: rec.sourceBlockIds[localBlockIndex] ?? null,
      sourcePath,
      sourcePoint,
    });
  };

  const mapSourcePointToComposite = (
    excerptId: string,
    sourcePoint: Point
  ): Point | null => {
    const locator = state.idToLocator.get(excerptId);

    if (!locator) return null;
    const hit = state.tree.getByKey(locator);

    if (!hit || hit.item.status !== 'ready') return null;

    const rec = hit.item;
    const pointRoot: RootKey = sourcePoint.root ?? MAIN_ROOT_KEY;

    if (pointRoot !== rec.root) return null;

    let matchedLocalIdx = -1;

    for (let i = 0; i < rec.sourcePaths.length; i += 1) {
      const sp = rec.sourcePaths[i];

      if (
        sourcePoint.path.length > sp.length &&
        sp.every((seg, idx) => sourcePoint.path[idx] === seg)
      ) {
        matchedLocalIdx = i;
        break;
      }
    }

    if (matchedLocalIdx === -1) return null;

    const sp = rec.sourcePaths[matchedLocalIdx];
    const tail = sourcePoint.path.slice(sp.length);
    const compositeBlockIndex = hit.prefixSummary.blockCount + matchedLocalIdx;
    const blockNode = rec.compositeBlocks[matchedLocalIdx];
    const maskStack = rec.lensSnapshot?.elementTextMasks.get(
      rec.sourceBlockIds[matchedLocalIdx] ?? ''
    );
    const hasMask = Boolean(maskStack && maskStack.length > 0);
    const handleSnap = state.workspace.doc(rec.docId).snapshot();
    const stripProposeDeletes =
      handleSnap.status === 'ready' &&
      rec.authored?.intent === 'propose' &&
      hasAuthoredRuntime(handleSnap.editor as unknown as Editor);

    if ((hasMask || stripProposeDeletes) && tail.length === 1) {
      if (handleSnap.status !== 'ready') return null;

      const sourceDoc = (handleSnap.editor as unknown as Editor).read.value();
      const sourceChildren = rootChildrenOf(sourceDoc, rec.root);
      const sourceBlock = getNodeAtChildren(sourceChildren, sp);

      if (!sourceBlock || !ElementApi.isElement(sourceBlock)) return null;

      const canonicalOffset = stripProposeDeletes
        ? storedChildPointToLogicalOffset(
            sourceBlock.children,
            tail[0],
            sourcePoint.offset
          )
        : childPointToStreamOffset(
            sourceBlock.children,
            tail[0],
            sourcePoint.offset
          );

      if (canonicalOffset === null) return null;

      const viewOffset =
        maskStack && maskStack.length > 0
          ? mapCanonicalOffsetToView(maskStack, canonicalOffset)
          : canonicalOffset;

      if (viewOffset === null) return null;

      const childPoint = streamOffsetToChildPoint(
        blockNode.children,
        viewOffset
      );

      if (!childPoint) return null;

      return {
        offset: childPoint.leafOffset,
        path: [compositeBlockIndex, childPoint.childIndex],
      };
    }

    const candidate: Point = {
      offset: sourcePoint.offset,
      path: [compositeBlockIndex, ...tail],
    };

    return isValidTextPointInChildren([blockNode], {
      offset: candidate.offset,
      path: [0, ...tail],
    })
      ? candidate
      : null;
  };

  return {
    applyCompositeDiffToTx,
    buildCompositeChildren,
    flushDeferredDeltas,
    locateBlockInternal,
    mapCompositePointToSource,
    mapSourcePointToComposite,
    reconcileCompositeEditor,
    reconcileDocIds,
    syncCompositeIdsFromEditor,
  };
};

export type MultiBufferReconciler = ReturnType<
  typeof createMultiBufferReconciler
>;
