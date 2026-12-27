import * as C from '../core';
import { KIT_INJECT_SIBLINGS, kitInjectFlags } from './create-leaf';
import { clampOffset } from './dom-tree';
import * as points from './input/points';
import { getChildAt } from './render/dom-queries';
import { subtreeContainsAnyType } from './render/reconciler-core';
import * as T from './types';

export { kitInjectFlags };
export {
  collectContentDOMChildren,
  collectDirectChildElements,
  collectOwnLeafTextNodes,
  findDescendantEl,
  getContentContainer,
  isEditorChrome,
  resolveLeafTextNode,
  safeRemoveNode,
  type SlicedContentDOM,
} from './render/dom-queries';
export {
  computeTextDiff,
  createEmptyTextSpan,
  ensureMixedEmptyTextSpacers,
  wrapTrailingSoftBreak,
} from './render/leaf-patcher';
export { createLinearSlotView } from './render/linear-slot-view';
export {
  createDomReconcilerCore,
  createSlotPinRegistry,
  resolvePinnedKeys,
} from './render/reconciler-core';

export function toDOMPoint(
  slotView: T.MountedBlockSlotView,
  point: C.Point,
  children?: readonly C.Descendant[] | null,
  getBlock?: (index: number) => C.Descendant | null,
  preferAfterBoundary = false
): readonly [Node, number] | null {
  if (!point.path.length) return null;
  const blockIdx = point.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return null;
  const blockModel = getBlock
    ? (getBlock(blockIdx) ?? undefined)
    : children?.[blockIdx];
  if (
    point.path.length === 2 &&
    !point.path[1] &&
    blockEl.__edTextNode &&
    blockEl.childNodes.length === 1 &&
    blockEl.firstChild === blockEl.__edTextNode
  ) {
    const tn = blockEl.__edTextNode;
    const maxOff =
      C.isElementNode(blockModel) && C.isTextNode(blockModel.children[0])
        ? blockModel.children[0].text.length
        : tn.data.length;
    return [tn, clampOffset(point.offset, maxOff)];
  }
  return points.toDOMPointRich(
    blockEl,
    blockModel,
    point.path.slice(1),
    point.offset,
    preferAfterBoundary
  );
}

export function reconcileCommitToDOM(
  slotView: T.MountedBlockSlotView,
  editor: C.Editor,
  commit: C.Commit,
  root: string | undefined,
  resolveKey: (node: C.Descendant) => C.NodeKey,
  track?: T.DOMSyncTrack,
  deferComposingBlock?: (blockIndex: number) => void
): boolean {
  const nextChunks = C.chunksGet(editor, root);
  const nextChildren = nextChunks ? null : C.childrenGet(editor, root);
  const blockAt = (i: number) => getChildAt(nextChunks, nextChildren, i);
  if (commit.sessionSwapped) {
    slotView.mountAll(nextChildren ?? [], resolveKey, nextChunks);
    return true;
  }
  if (commit.kitChanged) {
    const { affectedNodeTypes, hasNewLeafSpecs } = commit.kitChanged;
    if (!affectedNodeTypes.length && !hasNewLeafSpecs) return false;
    const typeSet = new Set(affectedNodeTypes);
    const flags = hasNewLeafSpecs
      ? T.SLOT_DIRTY_ALL
      : T.SLOT_DIRTY_ALL & ~T.SLOT_DIRTY_MARKS;
    let patched = false;
    const patchIfAffected = (i: number) => {
      const b = blockAt(i);
      if (b && (hasNewLeafSpecs || subtreeContainsAnyType(b, typeSet))) {
        slotView.patchBlock(i, b, flags, resolveKey);
        patched = true;
      }
    };
    const mountedIdx =
      slotView.isVirtualized && slotView.getMountedBlockIndices?.();
    if (mountedIdx) for (const i of mountedIdx) patchIfAffected(i);
    else {
      for (
        let i = 0, len = (nextChunks ?? nextChildren)?.length ?? 0;
        i < len;
        i++
      ) {
        patchIfAffected(i);
      }
    }
    return patched;
  }
  const prevChunks = slotView.getPrevChunks?.() ?? null;
  const pinIdx = slotView.firstPin?.('composition') ?? -1;
  const prev = prevChunks ? null : (slotView.getPrevChildren?.() ?? []);
  const prevList = prev ?? [];
  const spans =
    prevChunks && nextChunks
      ? C.diffChunkedListSpans(
          prevChunks,
          nextChunks,
          C.chunkedGet(prevChunks, pinIdx)
        )
      : C.diffArraySpans(
          prevList,
          nextChildren ?? C.childrenGet(editor, root),
          prevList[pinIdx]
        );
  if (!spans.length) return false;
  const changed =
    slotView.reconcileSpans?.(
      spans,
      nextChildren,
      nextChunks,
      resolveKey,
      track,
      deferComposingBlock
    ) ?? false;
  if (track) track.spans = spans;
  if (kitInjectFlags(editor.state.plugins) & KIT_INJECT_SIBLINGS) {
    for (const i of new Set(
      spans.flatMap((s) => [s.nextStart - 1, s.nextEnd])
    )) {
      const b = i >= 0 && !slotView.isPinned?.(i, 'composition') && blockAt(i);
      if (b) slotView.patchBlock(i, b, T.SLOT_DIRTY_ALL, resolveKey);
    }
  }
  return changed;
}
