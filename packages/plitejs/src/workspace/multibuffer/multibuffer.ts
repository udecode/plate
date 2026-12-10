import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import type { Range } from '../../interfaces/range';
import {
  type MultiRangeSelection,
  SelectionApi,
  type TextSelection,
} from '../../interfaces/selection';
import { SumTree } from '../../layout/sum-tree';
import type { DocId, Workspace, WorkspaceDelta } from '../types';
import {
  getWorkspaceHost,
  registerMultiBufferWorkspace,
} from '../workspace-host';
import { createMultiBufferCompositeEditor } from './multibuffer-bridge';
import { createMultiBufferEditHelpers } from './multibuffer-edits';
import { createMultiBufferExcerptOps } from './multibuffer-excerpts';
import { registerMultiBufferGuards } from './multibuffer-guards';
import {
  type CreateMultiBufferOptions,
  DEFAULT_MAX_AUTO_OPEN,
  EXCERPT_TREE_MONOID,
  isNonNegativeInt,
  isValidTextPointInChildren,
  type MultiBuffer,
  type MultiBufferExcerpt,
  toPublicExcerpt,
  WORKSPACE_MULTIBUFFER_ORIGIN,
} from './multibuffer-helpers';
import {
  createMultiBufferProjector,
  type MultiBufferRuntimeState,
} from './multibuffer-projection';
import { createMultiBufferReconciler } from './multibuffer-reconcile';

export {
  WORKSPACE_MULTIBUFFER_ORIGIN,
  type CreateMultiBufferOptions,
  type ExcerptInput,
  type ExcerptRange,
  type ExcerptStatus,
  type MultiBuffer,
  type MultiBufferCreateEditorContext,
  type MultiBufferEditOptions,
  type MultiBufferEditRefusal,
  type MultiBufferEditResult,
  type MultiBufferExcerpt,
  type MultiBufferExcerptPatch,
  type MultiBufferLocation,
  type MultiBufferPointLocation,
  type MultiBufferRangeEdit,
  type MultiBufferRefusalReason,
  type MultiBufferSnapshot,
} from './multibuffer-helpers';

/**
 * Creates a live multi-document `MultiBuffer` stitching excerpts from one or
 * more workspace documents into one continuous `Editor` with lens-enforced
 * atomic `WorkspaceBranch` commits.
 */
export const createMultiBuffer = <
  TSourceEditor extends EditorRuntimeCarrier = Editor,
  TCompositeEditor extends Editor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  options: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor> = {}
): MultiBuffer<TCompositeEditor> => {
  const workspaceHost = getWorkspaceHost<TSourceEditor>(workspace);
  const autoOpen = options.autoOpen ?? true;
  const maxAutoOpen = options.maxAutoOpen ?? DEFAULT_MAX_AUTO_OPEN;

  if (!isNonNegativeInt(maxAutoOpen)) {
    throw new RangeError(
      `Expected non-negative integer maxAutoOpen, received ${String(maxAutoOpen)}.`
    );
  }

  const state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor> = {
    activeOwnMerge: false,
    autoOpen,
    autoOpenedDocs: new Set(),
    bufferReadOnly: options.readOnly === true,
    cachedSnapshot: null,
    compositeEditor: undefined as unknown as TCompositeEditor,
    compositeIdOwner: new Map(),
    compositeIdSeq: 0,
    defaultAuthor: options.author,
    defaultOrigin: options.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN,
    deferredClearAll: false,
    deferredDeltaDocIds: new Set(),
    disposed: false,
    docPins: new Map(),
    docToExcerptIds: new Map(),
    excerptIdSeq: 0,
    idToLocator: new Map(),
    listeners: new Set(),
    maxAutoOpen,
    onEditRefused: options.onEditRefused,
    pluginInstalled: false,
    reconcilingComposite: false,
    revision: 0,
    tree: SumTree.empty(EXCERPT_TREE_MONOID),
    txSeq: 0,
    undoManager: options.undoManager,
    workspace,
    workspaceAlive: workspaceHost ? workspaceHost.isAlive() : true,
    workspaceHost,
  };

  const projector = createMultiBufferProjector(state);
  const reconciler = createMultiBufferReconciler(state, projector);

  const editHelpers = createMultiBufferEditHelpers({
    applyCompositeDiffToTx: reconciler.applyCompositeDiffToTx,
    buildCompositeChildren: reconciler.buildCompositeChildren,
    compositeIdOwner: state.compositeIdOwner,
    defaultAuthor: state.defaultAuthor,
    defaultOrigin: state.defaultOrigin,
    flushDeferredDeltas: reconciler.flushDeferredDeltas,
    getCompositeEditor: () => state.compositeEditor,
    getTree: () => state.tree,
    idToLocator: state.idToLocator,
    isDisposed: () => state.disposed,
    locateBlockInternal: reconciler.locateBlockInternal,
    makeRefusal: projector.makeRefusal,
    mapCompositeIdToSource: projector.mapCompositeIdToSource,
    mapCompositePointToSource: reconciler.mapCompositePointToSource,
    nextTxid: projector.nextTxid,
    notifyRefusal: projector.notifyRefusal,
    reconcileDocIds: reconciler.reconcileDocIds,
    remapNodeCompositeToSource: projector.remapNodeCompositeToSource,
    setActiveOwnMerge: (value) => {
      state.activeOwnMerge = value;
    },
    workspace,
  });

  const { compositeEditor, destroyCompositeEditorSafe } =
    createMultiBufferCompositeEditor(state, options, projector, editHelpers);

  const { stopAdmissionCheck, stopGuard, stopMergeGuard } =
    registerMultiBufferGuards(state, projector, reconciler, editHelpers);

  // Subscribe once to workspace.subscribeDeltas (single channel; never suppress by global origin).
  const stopWorkspaceDeltaSub = state.workspaceAlive
    ? workspace.subscribeDeltas((delta: WorkspaceDelta) => {
        if (state.disposed) return;

        const affected = new Set<DocId>();
        let clearAll = false;

        for (const entry of delta.entries) {
          if (entry.kind === 'clear') {
            clearAll = true;
            break;
          }
          if (
            (entry.kind === 'remove' ||
              entry.kind === 'invalidate-content' ||
              (entry.kind === 'upsert' && entry.bodyChanged)) &&
            state.docToExcerptIds.has(entry.docId)
          ) {
            affected.add(entry.docId);
          }
        }

        if (state.activeOwnMerge) {
          if (clearAll) {
            state.deferredClearAll = true;
          } else {
            for (const docId of affected) {
              state.deferredDeltaDocIds.add(docId);
            }
          }

          return;
        }

        if (clearAll) {
          reconciler.reconcileDocIds(state.docToExcerptIds.keys(), {
            fromForeignDelta: true,
          });
        } else if (affected.size > 0) {
          reconciler.reconcileDocIds(affected, { fromForeignDelta: true });
        }
      })
    : () => {};

  const stopWorkspaceDestroySub = workspaceHost
    ? workspaceHost.subscribeDestroy(() => {
        state.workspaceAlive = false;
        if (state.disposed) return;
        reconciler.reconcileDocIds(state.docToExcerptIds.keys(), {
          fromForeignDelta: true,
        });
      })
    : () => {};

  const {
    expandExcerptImpl,
    insertExcerptsImpl,
    removeExcerptsImpl,
    setExcerptsImpl,
    updateExcerptImpl,
  } = createMultiBufferExcerptOps(state, projector, reconciler);

  const readCompositeSelection = ():
    | MultiRangeSelection
    | TextSelection
    | null => {
    if (state.disposed || state.tree.summary.blockCount === 0) return null;
    const sel = compositeEditor.read.selection.value();

    if (!sel) return null;
    if (SelectionApi.isMultiRange(sel) || SelectionApi.isText(sel)) return sel;

    return null;
  };

  const setSelectionImpl = (
    input: MultiRangeSelection | TextSelection | Range | null
  ): MultiRangeSelection | TextSelection | null => {
    if (
      state.disposed ||
      input === null ||
      state.tree.summary.blockCount === 0
    ) {
      state.reconcilingComposite = true;
      try {
        compositeEditor.update.selection.set(null);
      } finally {
        state.reconcilingComposite = false;
      }
      projector.emitChange();

      return null;
    }

    const rawRanges = SelectionApi.isMultiRange(input)
      ? input.ranges
      : ([input] as readonly [Range, ...Range[]]);
    const rawPrimaryIndex = SelectionApi.isMultiRange(input)
      ? Math.max(0, Math.min(rawRanges.length - 1, input.primaryIndex))
      : 0;

    const { children } = compositeEditor.read.value();
    const validRanges: Range[] = [];
    let mappedPrimaryIndex = 0;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let index = 0; index < rawRanges.length; index += 1) {
      const r = rawRanges[index];

      if (
        isValidTextPointInChildren(children, r.anchor) &&
        isValidTextPointInChildren(children, r.focus)
      ) {
        const dist = Math.abs(index - rawPrimaryIndex);

        if (dist < bestDist) {
          bestDist = dist;
          mappedPrimaryIndex = validRanges.length;
        }
        validRanges.push(
          Object.freeze({
            anchor: Object.freeze({
              offset: r.anchor.offset,
              path: Object.freeze([...r.anchor.path]),
            }),
            focus: Object.freeze({
              offset: r.focus.offset,
              path: Object.freeze([...r.focus.path]),
            }),
          })
        );
      }
    }

    if (validRanges.length === 0) {
      state.reconcilingComposite = true;
      try {
        compositeEditor.update.selection.set(null);
      } finally {
        state.reconcilingComposite = false;
      }
      projector.emitChange();

      return null;
    }

    const nextSelection = SelectionApi.multiRange(
      validRanges as unknown as readonly [Range, ...Range[]],
      { primaryIndex: mappedPrimaryIndex }
    );

    state.reconcilingComposite = true;
    try {
      compositeEditor.update.selection.set(nextSelection);
    } finally {
      state.reconcilingComposite = false;
    }
    projector.emitChange();

    return nextSelection;
  };

  const disposeImpl = (): void => {
    if (state.disposed) return;
    state.disposed = true;
    stopMergeGuard();
    stopAdmissionCheck();
    stopGuard();
    stopWorkspaceDeltaSub();
    stopWorkspaceDestroySub();
    state.autoOpenedDocs.clear();
    state.deferredDeltaDocIds.clear();
    state.deferredClearAll = false;

    for (const entry of state.tree.toArray()) {
      projector.unregisterExcerptCompositeIds(entry.item);
    }
    for (const pin of state.docPins.values()) {
      pin.generation += 1;
      pin.abortController.abort();
      pin.stopHandleSub();
      pin.releasePin();
    }
    state.docPins.clear();
    state.docToExcerptIds.clear();
    state.idToLocator.clear();
    state.compositeIdOwner.clear();
    state.tree = SumTree.empty(EXCERPT_TREE_MONOID);
    state.cachedSnapshot = null;
    state.listeners.clear();
    destroyCompositeEditorSafe();
  };

  if (options.excerpts && options.excerpts.length > 0) {
    try {
      insertExcerptsImpl(options.excerpts, 0);
    } catch (error) {
      disposeImpl();
      throw error;
    }
  }

  const multiBufferObj: MultiBuffer<TCompositeEditor> = Object.freeze({
    destroy: disposeImpl,
    editor: compositeEditor,
    excerpt: (id) => {
      const locator = state.idToLocator.get(id);

      if (!locator) return null;
      const hit = state.tree.getByKey(locator);

      return hit
        ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
        : null;
    },
    excerpts: () => {
      const out: MultiBufferExcerpt[] = [];
      let blockCursor = 0;
      const entries = state.tree.toArray();

      for (let i = 0; i < entries.length; i += 1) {
        const rec = entries[i].item;

        out.push(toPublicExcerpt(rec, i, blockCursor));
        blockCursor += rec.compositeBlocks.length;
      }

      return Object.freeze(out);
    },
    expandExcerpt: expandExcerptImpl,
    insertExcerpts: insertExcerptsImpl,
    locateBlock: (compositeBlockIndex) => {
      const hit = reconciler.locateBlockInternal(compositeBlockIndex);

      if (!hit) return null;

      return Object.freeze({
        compositeBlockId: hit.compositeBlockId,
        compositeBlockIndex,
        docId: hit.rec.docId,
        excerpt: toPublicExcerpt(
          hit.rec,
          hit.excerptIndex,
          hit.startBlockIndex
        ),
        localBlockIndex: hit.localBlockIndex,
        root: hit.rec.root,
        sourceBlockId: hit.rec.sourceBlockIds[hit.localBlockIndex] ?? null,
        sourcePath: hit.rec.sourcePaths[hit.localBlockIndex] ?? [],
      });
    },
    locatePoint: reconciler.mapCompositePointToSource,
    removeExcerpts: removeExcerptsImpl,
    replaceRanges: editHelpers.replaceRangesImpl,
    setExcerpts: setExcerptsImpl,
    setSelection: setSelectionImpl,
    snapshot: () => {
      if (state.cachedSnapshot === null) {
        const s = state.tree.summary;

        state.cachedSnapshot = Object.freeze({
          blockCount: s.blockCount,
          excerptCount: s.excerptCount,
          readyCount: s.readyCount,
          revision: state.revision,
          selection: readCompositeSelection(),
          writableCount: s.writableCount,
        });
      }

      return state.cachedSnapshot;
    },
    subscribe: (listener) => {
      if (state.disposed) return () => {};
      state.listeners.add(listener);

      return () => {
        state.listeners.delete(listener);
      };
    },
    toCompositeBlockIndex: (excerptId, target) => {
      const locator = state.idToLocator.get(excerptId);

      if (!locator) return null;
      const hit = state.tree.getByKey(locator);

      if (!hit || hit.item.status !== 'ready') return null;

      if (typeof target === 'number') {
        if (
          !Number.isSafeInteger(target) ||
          target < 0 ||
          target >= hit.item.compositeBlocks.length
        ) {
          return null;
        }

        return hit.prefixSummary.blockCount + target;
      }

      const localIdx = hit.item.sourceBlockIds.indexOf(target);

      return localIdx === -1 ? null : hit.prefixSummary.blockCount + localIdx;
    },
    toCompositePoint: reconciler.mapSourcePointToComposite,
    updateExcerpt: updateExcerptImpl,
  });

  registerMultiBufferWorkspace(multiBufferObj, workspace);

  return multiBufferObj;
};
