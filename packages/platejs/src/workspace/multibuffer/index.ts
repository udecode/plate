import {
  type Descendant,
  type Editor,
  type PortToken,
  type Range,
  type Selection,
  childrenGet,
  createEditor,
  sameValue,
  selectionGet,
  valueReplace,
} from '../../core';
import type { Workspace } from '../client-types';
import type { DocId } from '../types';
import {
  type CompositeBlockMapping,
  type InternalExcerptState,
  computeMultiBufferProjection,
  findCompositeBlockIndex,
  findCompositePoint,
  locateCompositeBlock,
  locateCompositePoint,
  normalizeDocId,
  toPublicExcerpt,
} from './projection';
import {
  applyMultiBufferRangeEdits,
  syncCompositeCommitToSources,
} from './sync-source';
import type {
  CreateMultiBufferOptions,
  ExcerptInput,
  MultiBuffer,
  MultiBufferEditRefusal,
  MultiBufferExcerpt,
  MultiBufferRefusalReason,
  MultiBufferSnapshot,
} from './types';

export * from './types';

/** Creates a live `MultiBuffer` projecting excerpts from a `Workspace`. */
export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  options?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;

/** Creates a standalone `MultiBuffer` from configuration options without a workspace. */
export function createMultiBuffer<TCompositeEditor = Editor>(
  options: CreateMultiBufferOptions<Editor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;

export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspaceOrOptions:
    | Workspace<TSourceEditor>
    | CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
  maybeOptions?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor> {
  const isWorkspace =
    typeof workspaceOrOptions === 'object' &&
    workspaceOrOptions !== null &&
    'doc' in workspaceOrOptions;
  const workspace = isWorkspace ? workspaceOrOptions : null;
  const options = isWorkspace ? (maybeOptions ?? {}) : workspaceOrOptions;

  const compositeEditor = (
    options.createEditor
      ? options.createEditor({ plugins: [] })
      : createEditor({
          initialValue: {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          },
          plugins: [],
        })
  ) as TCompositeEditor;
  const compEd = compositeEditor as unknown as Editor;

  let revision = 0;
  let seq = 0;
  let txSeq = 0;
  let disposed = false;
  let reconciling = false;
  let syncingToSource = false;

  let excerptStates: InternalExcerptState[] = [];
  let publicExcerpts: MultiBufferExcerpt[] = [];
  let blockMap: CompositeBlockMapping[] = [];
  let compositeIdToSourceId = new Map<string, string>();
  const listeners = new Set<() => void>();
  const docHandleUnsubs = new Map<DocId, () => void>();

  const nextTxId = () => {
    txSeq += 1;
    return `mb-tx-${txSeq}`;
  };

  const buildSnapshot = (): MultiBufferSnapshot =>
    Object.freeze({
      blockCount: blockMap.length,
      excerptCount: publicExcerpts.length,
      readyCount: publicExcerpts.filter((e) => e.status === 'ready').length,
      revision,
      selection: blockMap.length > 0 ? (selectionGet(compEd) ?? null) : null,
      writableCount: publicExcerpts.filter((e) => e.writable).length,
    });

  let cachedSnapshot = buildSnapshot();

  const notify = () => {
    revision += 1;
    cachedSnapshot = buildSnapshot();
    for (const l of [...listeners]) l();
  };

  const emitRefusal = (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: { readonly docId?: DocId; readonly excerptId?: string }
  ): MultiBufferEditRefusal => {
    const refusal: MultiBufferEditRefusal = Object.freeze({
      ...(extra?.docId !== undefined ? { docId: extra.docId } : {}),
      ...(extra?.excerptId !== undefined ? { excerptId: extra.excerptId } : {}),
      message,
      reason,
      status: 'refused',
    });
    options.onEditRefused?.(refusal);
    return refusal;
  };

  const getSourceEditor = (docId: DocId): Editor | null => {
    if (!workspace) return null;
    return (workspace.doc(docId).editor() as unknown as Editor | null) ?? null;
  };

  const refreshDocSubscriptions = () => {
    if (!workspace) return;
    const needed = new Set(excerptStates.map((e) => e.docId));
    for (const [docId, unsub] of docHandleUnsubs.entries()) {
      if (!needed.has(docId)) {
        unsub();
        docHandleUnsubs.delete(docId);
      }
    }
    for (const docId of needed) {
      if (docHandleUnsubs.has(docId)) continue;
      const unsub = workspace.doc(docId).subscribe(() => {
        if (disposed || syncingToSource) return;
        reconcile(true);
      });
      docHandleUnsubs.set(docId, unsub);
    }
  };

  const replaceCompositeChildren = (nextBlocks: readonly Descendant[]) => {
    if (!compEd?.tx) return;
    const targetChildren =
      nextBlocks.length > 0
        ? nextBlocks
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    const currentChildren = childrenGet(compEd) ?? [];
    if (sameValue(currentChildren, targetChildren)) return;
    reconciling = true;
    try {
      compEd.tx(
        (tx) => {
          valueReplace(tx, targetChildren);
        },
        { merge: false, origin: 'multibuffer:reconcile', save: false }
      );
    } finally {
      reconciling = false;
    }
  };

  const reconcile = (writeComposite: boolean, emit = true) => {
    if (disposed) return;
    const { blocks, idMap, map } = computeMultiBufferProjection(
      workspace,
      excerptStates
    );
    blockMap = map;
    compositeIdToSourceId = idMap;
    publicExcerpts = excerptStates.map(toPublicExcerpt);
    if (writeComposite) {
      replaceCompositeChildren(blocks);
    }
    if (emit) notify();
    else cachedSnapshot = buildSnapshot();
  };

  const makeExcerptState = (
    input: ExcerptInput,
    excerptIndex: number
  ): InternalExcerptState => {
    seq += 1;
    const docId = normalizeDocId(input.doc);
    const readOnly = input.readOnly ?? options.readOnly ?? false;
    return {
      ...(input.authored ? { authored: input.authored } : {}),
      blockCount: 0,
      docId,
      endBlockIndex: 0,
      excerptIndex,
      id: input.id ?? `excerpt-${seq}`,
      ...(input.lens ? { lens: input.lens } : {}),
      meta: input.meta ?? {},
      range: input.range ?? { kind: 'full' },
      readOnly,
      root: input.root ?? 'main',
      sourceEndIndex: -1,
      sourceStartIndex: 0,
      startBlockIndex: 0,
      status: 'ready',
      writable: !readOnly,
    };
  };

  const stopCompositeSub =
    typeof compEd?.subscribeCommit === 'function'
      ? compEd.subscribeCommit((commit) => {
          if (disposed || reconciling || !commit.docChanged || !workspace) {
            return;
          }
          syncCompositeCommitToSources(
            {
              author: options.author,
              blockMap,
              compositeIdToSourceId,
              emitRefusal,
              excerptStates,
              getSourceEditor,
              nextTxId,
              origin: options.origin,
              reconcile,
              setSyncingToSource: (value) => {
                syncingToSource = value;
              },
            },
            commit.before.children,
            commit.after.children
          );
        })
      : null;

  const LOCK_REFUSAL_PORT: PortToken<
    (
      listener: (event: {
        readonly path?: readonly number[];
        readonly reason?: string;
      }) => void
    ) => () => void
  > = {
    description: 'lock.onRefusal',
    id: Symbol.for('platejs.port.lock.onRefusal'),
  };
  const onLockRefusal = compEd?.getPort?.(LOCK_REFUSAL_PORT);
  const stopLockRefusalSub =
    typeof onLockRefusal === 'function'
      ? onLockRefusal((event) => {
          if (disposed || reconciling) return;
          const blockIdx =
            Array.isArray(event.path) && typeof event.path[0] === 'number'
              ? event.path[0]
              : -1;
          const mapping = blockIdx >= 0 ? blockMap[blockIdx] : undefined;
          const st = mapping
            ? excerptStates.find((e) => e.id === mapping.excerptId)
            : undefined;
          if (st && (!st.writable || st.readOnly)) {
            emitRefusal('read-only', `Excerpt "${st.id}" is read-only.`, {
              docId: st.docId,
              excerptId: st.id,
            });
          } else {
            emitRefusal(
              'lens-denied',
              'Block is not writable under the active excerpt lens.',
              st ? { docId: st.docId, excerptId: st.id } : undefined
            );
          }
        })
      : null;

  const stopWorkspaceDeltaSub = workspace
    ? workspace.subscribeDeltas((delta) => {
        if (disposed || syncingToSource) return;
        const trackedDocs = new Set(excerptStates.map((e) => e.docId));
        const affectsExcerpt = delta.entries.some(
          (entry) =>
            entry.kind === 'clear' ||
            ((entry.kind === 'remove' ||
              entry.kind === 'invalidate-content' ||
              (entry.kind === 'upsert' && entry.bodyChanged)) &&
              trackedDocs.has(entry.docId))
        );
        if (affectsExcerpt) {
          reconcile(true);
        }
      })
    : null;

  if (options.excerpts?.length) {
    excerptStates = options.excerpts.map((inp, idx) =>
      makeExcerptState(inp, idx)
    );
    refreshDocSubscriptions();
    reconcile(true, false);
  }

  const locateBlock = (compositeBlockIndex: number) =>
    locateCompositeBlock(blockMap, publicExcerpts, compositeBlockIndex);

  const locatePoint = (point: Parameters<MultiBuffer['locatePoint']>[0]) =>
    locateCompositePoint(blockMap, publicExcerpts, point);

  const setSelection = (
    selection: Selection | Range | null
  ): Selection | null => {
    if (disposed || selection === null || blockMap.length === 0) {
      reconciling = true;
      try {
        compEd.tx?.((tx) => tx.setSelection(null), { save: false });
      } finally {
        reconciling = false;
      }
      notify();
      return null;
    }
    const normalized: Selection =
      'kind' in selection
        ? selection
        : {
            anchor: selection.anchor,
            focus: selection.focus,
            kind: 'text',
          };
    reconciling = true;
    try {
      compEd.tx?.((tx) => tx.setSelection(normalized), { save: false });
    } finally {
      reconciling = false;
    }
    notify();
    return selectionGet(compEd) ?? normalized;
  };

  return {
    destroy: () => {
      if (disposed) return;
      disposed = true;
      stopCompositeSub?.();
      stopLockRefusalSub?.();
      stopWorkspaceDeltaSub?.();
      for (const unsub of docHandleUnsubs.values()) unsub();
      docHandleUnsubs.clear();
      listeners.clear();
      excerptStates = [];
      publicExcerpts = [];
      blockMap = [];
      compEd?.destroy?.();
    },
    editor: compositeEditor,
    excerpt: (id) => publicExcerpts.find((e) => e.id === id) ?? null,
    excerpts: () => publicExcerpts,
    expandExcerpt: (id, delta) => {
      const st = excerptStates.find((e) => e.id === id);
      if (!st) return null;
      if (st.range.kind === 'blocks') {
        st.range = {
          ...st.range,
          contextAfter: Math.max(
            0,
            (st.range.contextAfter ?? 0) + (delta.after ?? 0)
          ),
          contextBefore: Math.max(
            0,
            (st.range.contextBefore ?? 0) + (delta.before ?? 0)
          ),
        };
      }
      reconcile(true);
      return publicExcerpts.find((e) => e.id === id) ?? null;
    },
    insertExcerpts: (inputs, atIndex) => {
      const idx = Math.max(
        0,
        Math.min(atIndex ?? excerptStates.length, excerptStates.length)
      );
      const created = inputs.map((inp, i) => makeExcerptState(inp, idx + i));
      excerptStates.splice(idx, 0, ...created);
      refreshDocSubscriptions();
      reconcile(true);
      return created.map((e) => e.id);
    },
    locateBlock,
    locatePoint,
    removeExcerpts: (ids) => {
      const removeSet = new Set(ids);
      const before = excerptStates.length;
      excerptStates = excerptStates.filter((e) => !removeSet.has(e.id));
      const removed = before - excerptStates.length;
      if (removed > 0) {
        refreshDocSubscriptions();
        reconcile(true);
      }
      return removed;
    },
    replaceRanges: (edits, editOptions) =>
      applyMultiBufferRangeEdits(
        {
          blockCount: blockMap.length,
          compEd,
          defaultOrigin: options.origin,
          disposed,
          emitRefusal,
          locatePoint,
          nextTxId,
        },
        edits,
        editOptions
      ),
    setExcerpts: (inputs) => {
      excerptStates = inputs.map((inp, i) => makeExcerptState(inp, i));
      refreshDocSubscriptions();
      reconcile(true);
      return publicExcerpts.map((e) => e.id);
    },
    setSelection,
    snapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toCompositeBlockIndex: (excerptId, target) =>
      findCompositeBlockIndex(blockMap, publicExcerpts, excerptId, target),
    toCompositePoint: (excerptId, sourcePoint) =>
      findCompositePoint(blockMap, excerptId, sourcePoint),
    updateExcerpt: (id, patch) => {
      const st = excerptStates.find((e) => e.id === id);
      if (!st) return null;
      if (patch.authored !== undefined) {
        st.authored = patch.authored ?? undefined;
      }
      if (patch.lens !== undefined) {
        st.lens = patch.lens ?? undefined;
      }
      if (patch.meta !== undefined) st.meta = patch.meta;
      if (patch.range !== undefined) st.range = patch.range;
      if (patch.readOnly !== undefined) st.readOnly = patch.readOnly;
      reconcile(true);
      return publicExcerpts.find((e) => e.id === id) ?? null;
    },
  };
}
