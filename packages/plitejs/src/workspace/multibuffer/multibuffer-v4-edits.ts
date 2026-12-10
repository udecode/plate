import type { JsonElementNode } from '../../core/change/tokens';
import type { V4Place, V4Step } from '../../core/change/v4/types';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  childPointToStreamOffset,
  streamOffsetToChildPoint,
} from '../../core/lens-text-mask';
import { isEditorDryRun } from '../../core/owner-store';
import { MAIN_ROOT_KEY } from '../../core/public-root';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import { type Path, PathApi } from '../../interfaces/path';
import { type Point, PointApi } from '../../interfaces/point';
import { type Range, RangeApi } from '../../interfaces/range';
import {
  type MultiRangeSelection,
  SelectionApi,
  type TextSelection,
} from '../../interfaces/selection';
import { TextApi } from '../../interfaces/text';
import type { MultiBufferEditDeps } from './multibuffer-edits';
import {
  AROUND_RECONCILE_ANNOTATION,
  COMMAND_OWNER_ANNOTATION,
  collectTextPointsInElement,
  firstTextPointInElement,
  getElementId,
  getNodeAtChildren,
  type InternalExcerptRecord,
  isValidTextPointInChildren,
  lastTextPointInElement,
  type MultiBufferEditOptions,
  type MultiBufferEditRefusal,
  type MultiBufferEditResult,
  type MultiBufferRangeEdit,
  stepUtf16Backward,
  stepUtf16Forward,
} from './multibuffer-helpers';

export const createMultiBufferV4EditHelpers = <
  TEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  deps: MultiBufferEditDeps<TEditor, TCompositeEditor>,
  replaceRangesImpl: (
    edits: readonly MultiBufferRangeEdit[],
    editOptions?: MultiBufferEditOptions,
    deferCompositeSync?: boolean,
    dryRun?: boolean
  ) => MultiBufferEditResult
) => {
  const {
    applyCompositeDiffToTx,
    buildCompositeChildren,
    compositeIdOwner,
    getCompositeEditor,
    getTree,
    idToLocator,
    isDisposed,
    locateBlockInternal,
    makeRefusal,
    mapCompositeIdToSource,
    mapCompositePointToSource,
    notifyRefusal,
    remapNodeCompositeToSource,
  } = deps;

  const remapV4PlaceForExcerpt = (
    place: V4Place,
    rec: InternalExcerptRecord,
    exStartBlock: number,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): V4Place => {
    if ('root' in place) {
      return {
        index: Math.max(0, place.index - exStartBlock),
        root: place.root === MAIN_ROOT_KEY ? rec.root : place.root,
      };
    }

    const mappedId = mapCompositeIdToSource(
      rec,
      place.id,
      newIdMap,
      existingSourceIds
    );

    if ('offset' in place) {
      return { id: mappedId, offset: place.offset };
    }

    return { id: mappedId, index: place.index };
  };

  const resolveStepOwnerExcerptIds = (
    steps: readonly V4Step[],
    beforeDoc: EditorDocumentValue,
    commandOwnerExcerptId?: string
  ): Readonly<{
    boundaryError: boolean;
    excerptIds: Set<string>;
  }> => {
    const excerptIds = new Set<string>();
    let boundaryError = false;

    const addId = (id: string): void => {
      const owner = compositeIdOwner.get(id);

      if (owner) excerptIds.add(owner.excerptId);
    };

    const addPlace = (place: V4Place): void => {
      if ('id' in place) {
        addId(place.id);

        return;
      }

      const idx = place.index;
      const rightHit = locateBlockInternal(idx);
      const leftHit = idx > 0 ? locateBlockInternal(idx - 1) : null;

      if (commandOwnerExcerptId) {
        const atBoundary =
          rightHit === null ||
          leftHit === null ||
          rightHit.rec.id !== leftHit.rec.id;

        if (
          atBoundary &&
          (rightHit?.rec.id === commandOwnerExcerptId ||
            leftHit?.rec.id === commandOwnerExcerptId)
        ) {
          excerptIds.add(commandOwnerExcerptId);

          return;
        }
      }

      const hit = rightHit ?? leftHit;

      if (hit) excerptIds.add(hit.rec.id);
    };

    for (const step of steps) {
      switch (step.op) {
        case 'join_nodes': {
          const srcOwner = compositeIdOwner.get(step.source);
          const tgtOwner = compositeIdOwner.get(step.target);

          if (srcOwner) excerptIds.add(srcOwner.excerptId);
          if (tgtOwner) excerptIds.add(tgtOwner.excerptId);
          if (
            srcOwner &&
            tgtOwner &&
            srcOwner.excerptId !== tgtOwner.excerptId
          ) {
            boundaryError = true;
          }
          break;
        }
        case 'split_node': {
          addId(step.id);
          break;
        }
        case 'insert_node': {
          addPlace(step.to);
          break;
        }
        case 'move_node': {
          addId(step.id);
          addPlace(step.to);
          break;
        }
        case 'remove_node':
        case 'set_props': {
          addId(step.id);
          break;
        }
        case 'insert_text':
        case 'delete_text':
        case 'format_text':
        case 'wrap_inline': {
          addId(step.target);
          break;
        }
        case 'unwrap_inline': {
          addId(step.id);
          addId(step.parent);
          break;
        }
        default: {
          if (commandOwnerExcerptId) {
            excerptIds.add(commandOwnerExcerptId);
          } else if (beforeDoc.children.length > 0) {
            const sel = getCompositeEditor().read.selection();

            if (sel && RangeApi.isRange(sel)) {
              const hit = locateBlockInternal(sel.anchor.path[0]);

              if (hit) excerptIds.add(hit.rec.id);
            }
          }
          break;
        }
      }
    }

    return { boundaryError, excerptIds };
  };

  const remapV4StepsForExcerpt = (
    steps: readonly V4Step[],
    rec: InternalExcerptRecord,
    exStartBlock: number,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): V4Step[] =>
    steps.map((step): V4Step => {
      switch (step.op) {
        case 'insert_text':
        case 'delete_text':
        case 'format_text': {
          return {
            ...step,
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'set_props':
        case 'remove_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'unwrap_inline': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            parent: mapCompositeIdToSource(
              rec,
              step.parent,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'split_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            newId: mapCompositeIdToSource(
              rec,
              step.newId,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'join_nodes': {
          return {
            ...step,
            source: mapCompositeIdToSource(
              rec,
              step.source,
              newIdMap,
              existingSourceIds
            ),
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'insert_node': {
          return {
            ...step,
            node: remapNodeCompositeToSource(
              rec,
              step.node as unknown as Descendant,
              newIdMap,
              existingSourceIds
            ) as unknown as JsonElementNode,
            to: remapV4PlaceForExcerpt(
              step.to,
              rec,
              exStartBlock,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'move_node': {
          return {
            ...step,
            id: mapCompositeIdToSource(
              rec,
              step.id,
              newIdMap,
              existingSourceIds
            ),
            to: remapV4PlaceForExcerpt(
              step.to,
              rec,
              exStartBlock,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        case 'wrap_inline': {
          return {
            ...step,
            node: remapNodeCompositeToSource(
              rec,
              step.node as unknown as Descendant,
              newIdMap,
              existingSourceIds
            ) as unknown as JsonElementNode,
            target: mapCompositeIdToSource(
              rec,
              step.target,
              newIdMap,
              existingSourceIds
            ),
          };
        }
        default: {
          return step;
        }
      }
    });

  const isCollapsedAtExcerptBoundary = (
    selection: Range,
    direction: 'backward' | 'forward',
    draftChildren: readonly Descendant[]
  ): MultiBufferEditRefusal | null => {
    if (!RangeApi.isCollapsed(selection)) return null;
    const pt = selection.anchor;
    const blockIdx = pt.path[0];

    if (
      blockIdx === undefined ||
      blockIdx < 0 ||
      blockIdx >= draftChildren.length
    ) {
      return null;
    }

    const curBlock = draftChildren[blockIdx];

    if (!curBlock || !ElementApi.isElement(curBlock)) return null;

    const ownerOfBlock = (node: Descendant | undefined): string | null => {
      if (!node || !ElementApi.isElement(node)) return null;
      const id = getElementId(node);

      return id ? (compositeIdOwner.get(id)?.excerptId ?? null) : null;
    };

    const curExcerptId = ownerOfBlock(curBlock);

    if (!curExcerptId) return null;

    const curLocator = idToLocator.get(curExcerptId);
    const curHit = curLocator ? getTree().getByKey(curLocator) : null;

    if (!curHit) return null;

    if (direction === 'backward' && blockIdx > 0) {
      const prevExcerptId = ownerOfBlock(draftChildren[blockIdx - 1]);

      if (prevExcerptId && prevExcerptId !== curExcerptId) {
        const startPt = firstTextPointInElement(curBlock, [blockIdx]);

        if (startPt && PointApi.equals(pt, startPt)) {
          return makeRefusal(
            'cross-excerpt-boundary',
            `Cannot delete backward across leading boundary of excerpt "${curHit.item.id}".`,
            { docId: curHit.item.docId, excerptId: curHit.item.id }
          );
        }
      }
    }

    if (direction === 'forward' && blockIdx + 1 < draftChildren.length) {
      const nextExcerptId = ownerOfBlock(draftChildren[blockIdx + 1]);

      if (nextExcerptId && nextExcerptId !== curExcerptId) {
        const endPt = lastTextPointInElement(curBlock, [blockIdx]);

        if (endPt && PointApi.equals(pt, endPt)) {
          return makeRefusal(
            'cross-excerpt-boundary',
            `Cannot delete forward across trailing boundary of excerpt "${curHit.item.id}".`,
            { docId: curHit.item.docId, excerptId: curHit.item.id }
          );
        }
      }
    }

    return null;
  };

  const spansMultipleExcerpts = (range: Range): boolean => {
    const startHit = locateBlockInternal(RangeApi.start(range).path[0] ?? -1);
    const endHit = locateBlockInternal(RangeApi.end(range).path[0] ?? -1);

    return Boolean(startHit && endHit && startHit.rec.id !== endHit.rec.id);
  };

  const withCommandOwner = (
    state: {
      transaction: (fn: (tx: any) => void) => any;
    },
    selection: Range | null,
    next: {
      (): any;
      after: (prefix: any) => any;
    }
  ) => {
    if (selection) {
      const anchorPt = RangeApi.start(selection);
      const hit = locateBlockInternal(anchorPt.path[0] ?? -1);

      if (hit) {
        const prefix = state.transaction((tx) => {
          tx.annotations.set(COMMAND_OWNER_ANNOTATION, hit.rec.id);
        });

        return next.after(prefix);
      }
    }

    return next();
  };

  const clampCompositePoint = (
    blocks: readonly Element[],
    point: Point
  ): Point | null => {
    if (blocks.length === 0) return null;
    if (isValidTextPointInChildren(blocks, point)) return point;

    const blockIdx = Math.max(
      0,
      Math.min(blocks.length - 1, point.path[0] ?? 0)
    );
    const block = blocks[blockIdx];
    const targetNode = getNodeAtChildren(blocks, [
      blockIdx,
      ...point.path.slice(1),
    ]);

    if (targetNode && TextApi.isText(targetNode)) {
      return {
        offset: Math.max(0, Math.min(targetNode.text.length, point.offset)),
        path: [blockIdx, ...point.path.slice(1)],
      };
    }

    return (
      firstTextPointInElement(block, [blockIdx]) ??
      lastTextPointInElement(block, [blockIdx])
    );
  };

  const computePostEditCarets = (
    currentChildren: readonly Descendant[],
    edits: readonly MultiBufferRangeEdit[]
  ): ReadonlyArray<
    Readonly<{
      blockStreamOffset: number | null;
      excerptId: string;
      localBlockIndex: number;
      nextOffset: number;
      sourceBlockId: string | null;
      tailPath: Path;
    }>
  > => {
    const descriptors = edits.map((edit, idx) => {
      const start = RangeApi.start(edit.range);
      const end = RangeApi.end(edit.range);
      const startLoc = mapCompositePointToSource(start);
      const endLoc = mapCompositePointToSource(end);
      const startBlock = currentChildren[start.path[0]];
      const endBlock = currentChildren[end.path[0]];
      const sameCompositeBlock =
        start.path[0] === end.path[0] &&
        start.path.length === 2 &&
        end.path.length === 2 &&
        startBlock !== undefined &&
        ElementApi.isElement(startBlock) &&
        endBlock !== undefined &&
        ElementApi.isElement(endBlock);
      const startStreamOffset =
        start.path.length === 2 &&
        startBlock !== undefined &&
        ElementApi.isElement(startBlock)
          ? childPointToStreamOffset(
              startBlock.children,
              start.path[1],
              start.offset
            )
          : null;
      const endStreamOffset =
        sameCompositeBlock && ElementApi.isElement(endBlock)
          ? childPointToStreamOffset(endBlock.children, end.path[1], end.offset)
          : null;
      const sourceBlockKey =
        startLoc && startLoc.sourceBlockId !== null
          ? `${startLoc.docId}\0${startLoc.root}\0${startLoc.sourceBlockId}`
          : '';
      const sameSourceBlock = Boolean(
        startLoc &&
        endLoc &&
        startLoc.docId === endLoc.docId &&
        startLoc.root === endLoc.root &&
        startLoc.sourceBlockId !== null &&
        startLoc.sourceBlockId === endLoc.sourceBlockId
      );

      return {
        endStreamOffset,
        excerptId: startLoc?.excerpt.id ?? '',
        idx,
        localBlockIndex: startLoc?.localBlockIndex ?? 0,
        sameSourceBlock,
        sourceBlockId: startLoc?.sourceBlockId ?? null,
        sourceBlockKey,
        sourceStartOffset: startStreamOffset ?? start.offset,
        startOffset: start.offset,
        startStreamOffset,
        tailPath: start.path.slice(1),
        textLength: edit.text.length,
      };
    });

    const sorted = descriptors.slice().sort((a, b) => {
      if (a.sourceBlockKey !== b.sourceBlockKey) {
        return a.sourceBlockKey < b.sourceBlockKey ? -1 : 1;
      }

      return a.sourceStartOffset - b.sourceStartOffset;
    });

    const deltaByBlock = new Map<string, number>();
    const results = new Array<
      Readonly<{
        blockStreamOffset: number | null;
        excerptId: string;
        localBlockIndex: number;
        nextOffset: number;
        sourceBlockId: string | null;
        tailPath: Path;
      }>
    >(descriptors.length);

    for (const d of sorted) {
      const priorDelta =
        d.sourceBlockKey.length > 0
          ? (deltaByBlock.get(d.sourceBlockKey) ?? 0)
          : 0;
      const nextStreamOffset =
        d.startStreamOffset !== null
          ? Math.max(0, d.startStreamOffset + priorDelta + d.textLength)
          : null;
      const nextOffset = Math.max(0, d.startOffset + priorDelta + d.textLength);

      results[d.idx] = {
        blockStreamOffset: nextStreamOffset,
        excerptId: d.excerptId,
        localBlockIndex: d.localBlockIndex,
        nextOffset,
        sourceBlockId: d.sourceBlockId,
        tailPath: d.tailPath,
      };

      if (
        d.sourceBlockKey.length > 0 &&
        d.sameSourceBlock &&
        d.startStreamOffset !== null &&
        d.endStreamOffset !== null
      ) {
        const deletedLen = Math.max(0, d.endStreamOffset - d.startStreamOffset);

        deltaByBlock.set(
          d.sourceBlockKey,
          priorDelta + d.textLength - deletedLen
        );
      }
    }

    return results;
  };

  const runAroundReplaceRanges = (
    state: {
      selection: { value: () => unknown };
      transaction: (fn: (tx: any) => void) => any;
      value: () => EditorDocumentValue;
    },
    edits: readonly MultiBufferRangeEdit[],
    isMultiCursor: boolean
  ) => {
    const dryRun = isEditorDryRun(getCompositeEditor());

    if (dryRun) {
      const preview = replaceRangesImpl(edits, undefined, true, true);

      if (preview.status !== 'committed') return false;

      return state.transaction((tx) => {
        tx.annotations.set(AROUND_RECONCILE_ANNOTATION, true);
      });
    }

    const currentChildren = state.value().children;
    const prevSel = state.selection.value();
    const prevPrimaryIndex =
      prevSel && SelectionApi.isMultiRange(prevSel) ? prevSel.primaryIndex : 0;
    const plannedCarets = computePostEditCarets(currentChildren, edits);
    const result = replaceRangesImpl(edits, undefined, true, false);

    if (result.status !== 'committed') return false;

    const nextBlocks = buildCompositeChildren();
    const remappedRanges: Range[] = [];

    for (const caret of plannedCarets) {
      const locator = idToLocator.get(caret.excerptId);
      const hit = locator ? getTree().getByKey(locator) : null;

      if (!hit || hit.item.compositeBlocks.length === 0) continue;

      const resolvedById =
        caret.sourceBlockId !== null
          ? hit.item.sourceBlockIds.indexOf(caret.sourceBlockId)
          : -1;
      const localIdx =
        resolvedById !== -1
          ? resolvedById
          : Math.min(
              caret.localBlockIndex,
              hit.item.compositeBlocks.length - 1
            );
      const compBlockIdx = hit.prefixSummary.blockCount + localIdx;
      const targetBlock = nextBlocks[compBlockIdx];
      let targetPoint: Point | null = null;

      if (caret.blockStreamOffset !== null && targetBlock) {
        const mapped = streamOffsetToChildPoint(
          targetBlock.children,
          caret.blockStreamOffset
        );

        if (mapped) {
          targetPoint = {
            offset: mapped.leafOffset,
            path: [compBlockIdx, mapped.childIndex],
          };
        }
      }

      const clamped =
        targetPoint && isValidTextPointInChildren(nextBlocks, targetPoint)
          ? targetPoint
          : clampCompositePoint(nextBlocks, {
              offset: caret.nextOffset,
              path: [compBlockIdx, ...caret.tailPath],
            });

      if (clamped) {
        remappedRanges.push({ anchor: clamped, focus: clamped });
      }
    }

    const clampedPrimaryIdx =
      remappedRanges.length > 0
        ? Math.max(0, Math.min(remappedRanges.length - 1, prevPrimaryIndex))
        : 0;
    const nextSelection: MultiRangeSelection | TextSelection | null =
      remappedRanges.length > 0
        ? isMultiCursor
          ? SelectionApi.multiRange(
              remappedRanges as unknown as readonly [Range, ...Range[]],
              { primaryIndex: clampedPrimaryIdx }
            )
          : SelectionApi.text(remappedRanges[0])
        : null;

    return state.transaction((tx) => {
      tx.tags.add('history-skip');
      tx.annotations.set(AROUND_RECONCILE_ANNOTATION, true);
      applyCompositeDiffToTx(tx, currentChildren, nextBlocks, nextSelection);
    });
  };

  const rejectAroundUnavailable = (dryRun: boolean): boolean => {
    if (isDisposed()) {
      if (!dryRun) {
        notifyRefusal(
          makeRefusal('disposed', 'MultiBuffer has been disposed.')
        );
      }

      return true;
    }
    if (getTree().summary.blockCount === 0) {
      if (!dryRun) {
        notifyRefusal(
          makeRefusal(
            'empty-buffer',
            'MultiBuffer has no ready blocks to edit.'
          )
        );
      }

      return true;
    }

    return false;
  };

  const buildMultiCursorDeleteRange = (
    children: readonly Descendant[],
    pt: Point,
    direction: 'backward' | 'forward'
  ): Range | null => {
    const hit = locateBlockInternal(pt.path[0] ?? -1);

    if (!hit) return null;

    const leaf = getNodeAtChildren(children, pt.path);

    if (!leaf || !TextApi.isText(leaf)) return null;

    if (direction === 'backward' && pt.offset > 0) {
      return {
        anchor: {
          offset: stepUtf16Backward(leaf.text, pt.offset),
          path: pt.path,
        },
        focus: pt,
      };
    }
    if (direction === 'forward' && pt.offset < leaf.text.length) {
      return {
        anchor: pt,
        focus: {
          offset: stepUtf16Forward(leaf.text, pt.offset),
          path: pt.path,
        },
      };
    }

    const exStart = hit.startBlockIndex;
    const exEnd = exStart + hit.rec.compositeBlocks.length;
    const allLeaves: Array<Readonly<{ length: number; path: Path }>> = [];

    for (let b = exStart; b < exEnd; b += 1) {
      const block = children[b];

      if (block && ElementApi.isElement(block)) {
        collectTextPointsInElement(block, [b], allLeaves);
      }
    }

    const curIdx = allLeaves.findIndex((entry) =>
      PathApi.equals(entry.path, pt.path)
    );

    if (curIdx === -1) return null;

    if (direction === 'backward' && curIdx > 0) {
      const prevLeafEntry = allLeaves[curIdx - 1];
      const prevLeafNode = getNodeAtChildren(children, prevLeafEntry.path);
      const prevText =
        prevLeafNode && TextApi.isText(prevLeafNode) ? prevLeafNode.text : '';
      const sameBlock = prevLeafEntry.path[0] === pt.path[0];

      return {
        anchor: {
          offset:
            sameBlock && prevLeafEntry.length > 0
              ? stepUtf16Backward(prevText, prevLeafEntry.length)
              : prevLeafEntry.length,
          path: prevLeafEntry.path,
        },
        focus: pt,
      };
    }
    if (direction === 'forward' && curIdx + 1 < allLeaves.length) {
      const nextLeafEntry = allLeaves[curIdx + 1];
      const nextLeafNode = getNodeAtChildren(children, nextLeafEntry.path);
      const nextText =
        nextLeafNode && TextApi.isText(nextLeafNode) ? nextLeafNode.text : '';
      const sameBlock = nextLeafEntry.path[0] === pt.path[0];

      return {
        anchor: pt,
        focus: {
          offset:
            sameBlock && nextLeafEntry.length > 0
              ? stepUtf16Forward(nextText, 0)
              : 0,
          path: nextLeafEntry.path,
        },
      };
    }

    return null;
  };

  return {
    buildMultiCursorDeleteRange,
    isCollapsedAtExcerptBoundary,
    rejectAroundUnavailable,
    remapV4StepsForExcerpt,
    resolveStepOwnerExcerptIds,
    runAroundReplaceRanges,
    spansMultipleExcerpts,
    withCommandOwner,
  };
};
