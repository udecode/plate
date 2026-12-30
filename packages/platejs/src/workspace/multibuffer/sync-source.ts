import {
  type Editor,
  insertText,
  isElementNode,
  type NodeJSON,
  rootsReplace,
  select,
  valueOf,
} from '../../core';
import type { DocId } from '../types';
import { cloneValue, sameValue } from '../value-utils.internal';
import {
  type CompositeBlockMapping,
  type InternalExcerptState,
  type LensRuntimeLike,
  getBlockId,
  getLensBlocks,
  getRootChildren,
  setNodeId,
} from './projection';
import {
  type MultiBufferEditOptions,
  type MultiBufferEditRefusal,
  type MultiBufferEditResult,
  type MultiBufferPointLocation,
  type MultiBufferRangeEdit,
  type MultiBufferRefusalReason,
  WORKSPACE_MULTIBUFFER_ORIGIN,
} from './types';

function diffSliceRange(
  before: readonly NodeJSON[],
  after: readonly NodeJSON[]
): {
  readonly afterEnd: number;
  readonly beforeEnd: number;
  readonly prefix: number;
} {
  let prefix = 0;
  const minLen = Math.min(before.length, after.length);
  while (prefix < minLen && sameValue(before[prefix], after[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    sameValue(
      before[before.length - 1 - suffix],
      after[after.length - 1 - suffix]
    )
  ) {
    suffix += 1;
  }
  return {
    afterEnd: after.length - suffix,
    beforeEnd: before.length - suffix,
    prefix,
  };
}

export interface SyncSourceContext {
  readonly author?: string;
  readonly blockMap: readonly CompositeBlockMapping[];
  readonly compositeIdToSourceId: ReadonlyMap<string, string>;
  readonly emitRefusal: (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: { readonly docId?: DocId; readonly excerptId?: string }
  ) => MultiBufferEditRefusal;
  readonly excerptStates: readonly InternalExcerptState[];
  readonly getSourceEditor: (docId: DocId) => Editor | null;
  readonly nextTxId: () => string;
  readonly origin?: string;
  readonly reconcile: (writeComposite: boolean) => void;
  readonly setSyncingToSource: (value: boolean) => void;
}

export function syncCompositeCommitToSources(
  ctx: SyncSourceContext,
  beforeChildren: readonly NodeJSON[],
  afterChildren: readonly NodeJSON[]
): void {
  const { blockMap } = ctx;
  if (blockMap.length === 0) return;

  const { afterEnd, beforeEnd, prefix } = diffSliceRange(
    beforeChildren,
    afterChildren
  );
  if (prefix >= beforeEnd && prefix >= afterEnd) return;

  const touchedExcerptIds = new Set<string>();
  const scanStart = Math.min(prefix, blockMap.length - 1);
  const scanEnd = Math.max(prefix + 1, Math.min(beforeEnd, blockMap.length));
  for (let i = scanStart; i < scanEnd; i += 1) {
    const m = blockMap[i];
    if (m) touchedExcerptIds.add(m.excerptId);
  }
  if (touchedExcerptIds.size === 0) return;

  if (
    touchedExcerptIds.size > 1 &&
    beforeChildren.length !== afterChildren.length
  ) {
    ctx.emitRefusal(
      'cross-excerpt-boundary',
      'Edits cannot merge or delete across separate excerpts.'
    );
    ctx.reconcile(true);
    return;
  }

  const deltaLen = afterChildren.length - beforeChildren.length;
  const excerptUpdates: Array<{
    readonly nextSlice: NodeJSON[];
    readonly st: InternalExcerptState;
  }> = [];

  const excerptStateById = new Map(ctx.excerptStates.map((e) => [e.id, e]));
  for (const excerptId of touchedExcerptIds) {
    const st = excerptStateById.get(excerptId);
    if (!st) continue;
    if (!st.writable || st.readOnly) {
      ctx.emitRefusal('read-only', `Excerpt "${st.id}" is read-only.`, {
        docId: st.docId,
        excerptId: st.id,
      });
      ctx.reconcile(true);
      return;
    }

    const lens = st.lens as LensRuntimeLike | undefined;
    const exStart = st.startBlockIndex;
    const exEndBefore = st.endBlockIndex;
    const exEndAfter =
      touchedExcerptIds.size === 1 ? exEndBefore + deltaLen : exEndBefore;

    const lensBlocks = getLensBlocks(lens);
    if (lensBlocks) {
      const srcEd = ctx.getSourceEditor(st.docId);
      const srcKids = srcEd ? getRootChildren(valueOf(srcEd), st.root) : [];
      for (
        let ci = Math.max(exStart, prefix);
        ci < Math.min(exEndBefore, beforeEnd);
        ci += 1
      ) {
        const mapping = blockMap[ci];
        if (!mapping) continue;
        const srcBlock = srcKids[mapping.sourceBlockIndex];
        if (!srcBlock || !isElementNode(srcBlock)) continue;
        if (
          typeof lensBlocks.writable === 'function' &&
          !lensBlocks.writable(srcBlock)
        ) {
          ctx.emitRefusal(
            'lens-denied',
            'Block is not writable under the active excerpt lens.',
            { docId: st.docId, excerptId: st.id }
          );
          ctx.reconcile(true);
          return;
        }
        if (
          exEndAfter < exEndBefore &&
          typeof lensBlocks.canRemove === 'function' &&
          !lensBlocks.canRemove(srcBlock)
        ) {
          ctx.emitRefusal(
            'lens-denied',
            'Block cannot be removed under the active excerpt lens.',
            { docId: st.docId, excerptId: st.id }
          );
          ctx.reconcile(true);
          return;
        }
      }
    }

    const nextSlice: NodeJSON[] = [];
    for (let ci = exStart; ci < exEndAfter; ci += 1) {
      const node = afterChildren[ci];
      if (!node) continue;
      const cloned = cloneValue(node);
      const compId = getBlockId(cloned);
      const sourceId = compId
        ? ctx.compositeIdToSourceId.get(compId)
        : undefined;
      if (sourceId !== undefined) {
        nextSlice.push(setNodeId(cloned, sourceId));
      } else if (compId && compId.startsWith(`${st.id}:`)) {
        nextSlice.push(setNodeId(cloned, null));
      } else {
        nextSlice.push(cloned);
      }
    }
    excerptUpdates.push({ nextSlice, st });
  }

  const txid = excerptUpdates.length > 1 ? ctx.nextTxId() : undefined;
  ctx.setSyncingToSource(true);
  try {
    for (const { nextSlice, st } of excerptUpdates) {
      const srcEd = ctx.getSourceEditor(st.docId);
      if (!srcEd?.update) continue;
      const srcRoot = st.root === 'main' ? undefined : st.root;
      const srcStart = st.sourceStartIndex;
      const removeCount = Math.max(
        0,
        st.sourceEndIndex - st.sourceStartIndex + 1
      );
      const fullChildren = getRootChildren(valueOf(srcEd), st.root);
      const curSlice = fullChildren.slice(srcStart, srcStart + removeCount);
      const sliceDiff = diffSliceRange(curSlice, nextSlice);
      const remSliceCount = sliceDiff.beforeEnd - sliceDiff.prefix;
      const insSlice = nextSlice.slice(sliceDiff.prefix, sliceDiff.afterEnd);
      if (remSliceCount === 0 && insSlice.length === 0) continue;
      const spliced = [
        ...fullChildren.slice(0, srcStart + sliceDiff.prefix),
        ...insSlice,
        ...fullChildren.slice(srcStart + sliceDiff.beforeEnd),
      ];
      srcEd.update(
        (tx) => {
          rootsReplace(tx, srcRoot, spliced);
        },
        {
          merge: false,
          tags: [
            ctx.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN,
            ...(txid !== undefined ? [`txid:${txid}`] : []),
          ],
        }
      );
    }
  } finally {
    ctx.setSyncingToSource(false);
  }

  // Refresh metadata and mappings without clobbering the live composite selection.
  ctx.reconcile(false);
}

export function applyMultiBufferRangeEdits(
  ctx: Readonly<{
    blockCount: number;
    compEd: Editor;
    defaultOrigin?: string;
    disposed: boolean;
    emitRefusal: SyncSourceContext['emitRefusal'];
    locatePoint: (
      point: MultiBufferRangeEdit['range']['anchor']
    ) => MultiBufferPointLocation | null;
    nextTxId: () => string;
  }>,
  edits: readonly MultiBufferRangeEdit[],
  editOptions?: MultiBufferEditOptions
): MultiBufferEditResult {
  if (ctx.disposed) {
    return ctx.emitRefusal('disposed', 'MultiBuffer has been destroyed.');
  }
  if (edits.length === 0) return { status: 'unchanged' };
  if (ctx.blockCount === 0) {
    return ctx.emitRefusal(
      'empty-buffer',
      'MultiBuffer has no projected blocks.'
    );
  }
  const docIds = new Set<DocId>();
  const excerptIds = new Set<string>();
  const sorted = [...edits].sort(
    (a, b) => b.range.anchor.pos - a.range.anchor.pos
  );
  for (const edit of sorted) {
    const startLoc = ctx.locatePoint(edit.range.anchor);
    const endLoc = ctx.locatePoint(edit.range.focus);
    if (!startLoc || !endLoc) {
      return ctx.emitRefusal(
        'invalid-range',
        'Range does not map to a projected block.'
      );
    }
    if (startLoc.excerpt.id !== endLoc.excerpt.id) {
      return ctx.emitRefusal(
        'cross-excerpt-boundary',
        'Range spans multiple excerpts.'
      );
    }
    if (!startLoc.excerpt.writable) {
      return ctx.emitRefusal('read-only', 'Excerpt is read-only.', {
        docId: startLoc.docId,
        excerptId: startLoc.excerpt.id,
      });
    }
    docIds.add(startLoc.docId);
    excerptIds.add(startLoc.excerpt.id);
  }
  const txid = editOptions?.txid ?? ctx.nextTxId();
  ctx.compEd.update(
    (tx) => {
      for (const edit of sorted) {
        select(tx, edit.range);
        insertText(tx, edit.text, edit.range);
      }
    },
    {
      tags: [
        editOptions?.origin ??
          ctx.defaultOrigin ??
          WORKSPACE_MULTIBUFFER_ORIGIN,
        `txid:${txid}`,
      ],
    }
  );
  return {
    docIds: [...docIds],
    excerptIds: [...excerptIds],
    status: 'committed',
    txid,
  };
}
