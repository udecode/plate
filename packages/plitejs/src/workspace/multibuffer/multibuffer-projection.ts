import { hasAuthoredRuntime } from '../../core/authored-runtime';
import { cloneJson } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { defineLens } from '../../core/lens-bootstrap';
import { projectDocumentWithLens } from '../../core/lens-change-project';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { EditorLens, EditorLensErrorCode } from '../../interfaces/lens';
import type { Descendant } from '../../interfaces/node';
import type { Path } from '../../interfaces/path';
import type { SumTree } from '../../layout/sum-tree';
import type { WorkspaceUndoManager } from '../history/undo-types';
import type { DocId, Workspace } from '../types';
import {
  composeOptionalLenses,
  type WorkspaceRuntimeHost,
} from '../workspace-host';
import {
  type DocPinEntry,
  type ExcerptStatus,
  type ExcerptTreeSummary,
  getElementId,
  type InternalExcerptRecord,
  isLensMarkedReadOnly,
  type MultiBufferEditRefusal,
  type MultiBufferRefusalReason,
  type MultiBufferSnapshot,
  rootChildrenOf,
  stripPendingDeleteLeavesFromNode,
} from './multibuffer-helpers';

export type MultiBufferRuntimeState<
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
> = {
  activeOwnMerge: boolean;
  readonly autoOpen: boolean;
  readonly autoOpenedDocs: Set<DocId>;
  readonly bufferReadOnly: boolean;
  cachedSnapshot: MultiBufferSnapshot | null;
  compositeEditor: TCompositeEditor;
  readonly compositeIdOwner: Map<
    string,
    Readonly<{ excerptId: string; sourceId: string }>
  >;
  compositeIdSeq: number;
  readonly defaultAuthor: string | undefined;
  readonly defaultOrigin: string;
  deferredClearAll: boolean;
  readonly deferredDeltaDocIds: Set<DocId>;
  disposed: boolean;
  readonly docPins: Map<DocId, DocPinEntry<TSourceEditor>>;
  readonly docToExcerptIds: Map<DocId, Set<string>>;
  excerptIdSeq: number;
  readonly idToLocator: Map<string, string>;
  readonly listeners: Set<() => void>;
  readonly maxAutoOpen: number;
  readonly onEditRefused:
    | ((refusal: MultiBufferEditRefusal) => void)
    | undefined;
  pluginInstalled: boolean;
  reconcilingComposite: boolean;
  revision: number;
  tree: SumTree<InternalExcerptRecord, ExcerptTreeSummary>;
  txSeq: number;
  readonly undoManager: WorkspaceUndoManager | undefined;
  readonly workspace: Workspace<TSourceEditor>;
  workspaceAlive: boolean;
  readonly workspaceHost: WorkspaceRuntimeHost<TSourceEditor> | undefined;
};

const compileRangeLens = (
  rec: InternalExcerptRecord,
  resolvedBlockIds: readonly string[],
  beforeAnchorId: string | null,
  afterAnchorId: string | null,
  hasBefore: boolean,
  hasAfter: boolean
): EditorLens => {
  const allowedSet = new Set(resolvedBlockIds);

  if (rec.range.kind === 'full') {
    return defineLens({
      name: `multibuffer-root:${rec.id}`,
      roots: { allow: [rec.root] },
    });
  }

  return defineLens({
    blocks: {
      select: (children) => {
        if (children.length === 0) return [];

        let lo = 0;
        let hi = children.length - 1;

        if (beforeAnchorId !== null) {
          const beforeIdx = children.findIndex(
            (child) => getElementId(child) === beforeAnchorId
          );

          if (beforeIdx !== -1) {
            lo = beforeIdx + 1;
          } else {
            const firstAllowed = children.findIndex((child) => {
              const id = getElementId(child);

              return id !== null && allowedSet.has(id);
            });

            if (firstAllowed === -1) return [];
            lo = firstAllowed;
          }
        } else if (hasBefore) {
          const firstAllowed = children.findIndex((child) => {
            const id = getElementId(child);

            return id !== null && allowedSet.has(id);
          });

          if (firstAllowed === -1) return [];
          lo = firstAllowed;
        }

        if (afterAnchorId !== null) {
          const afterIdx = children.findIndex(
            (child) => getElementId(child) === afterAnchorId
          );

          if (afterIdx !== -1) {
            hi = afterIdx - 1;
          } else {
            let lastAllowed = -1;

            for (let i = children.length - 1; i >= 0; i -= 1) {
              const id = getElementId(children[i]);

              if (id !== null && allowedSet.has(id)) {
                lastAllowed = i;
                break;
              }
            }
            if (lastAllowed === -1) return [];
            hi = lastAllowed;
          }
        } else if (hasAfter) {
          let lastAllowed = -1;

          for (let i = children.length - 1; i >= 0; i -= 1) {
            const id = getElementId(children[i]);

            if (id !== null && allowedSet.has(id)) {
              lastAllowed = i;
              break;
            }
          }
          if (lastAllowed === -1) return [];
          hi = lastAllowed;
        }

        if (lo > hi) return [];

        const indices: number[] = [];

        for (let i = lo; i <= hi; i += 1) {
          indices.push(i);
        }

        return indices;
      },
    },
    name: `multibuffer-range:${rec.id}`,
    roots: { allow: [rec.root] },
  });
};

export const createMultiBufferProjector = <
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor>
) => {
  const nextTxid = (override?: string): string => {
    if (override) return override;
    state.txSeq += 1;

    return `mb-tx-${state.txSeq}`;
  };

  const notifyRefusal = (
    refusal: MultiBufferEditRefusal
  ): MultiBufferEditRefusal => {
    state.onEditRefused?.(refusal);

    return refusal;
  };

  const makeRefusal = (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: Readonly<{
      docId?: DocId;
      excerptId?: string;
      lensCode?: EditorLensErrorCode;
    }>
  ): MultiBufferEditRefusal =>
    Object.freeze({
      ...(extra?.docId !== undefined ? { docId: extra.docId } : {}),
      ...(extra?.excerptId !== undefined ? { excerptId: extra.excerptId } : {}),
      ...(extra?.lensCode !== undefined ? { lensCode: extra.lensCode } : {}),
      message,
      reason,
      status: 'refused' as const,
    });

  const emitChange = (): void => {
    state.revision += 1;
    state.cachedSnapshot = null;
    for (const listener of [...state.listeners]) {
      if (state.listeners.has(listener)) listener();
    }
  };

  const allocateCompositeId = (excerptId: string, sourceId: string): string => {
    const base = `mb:${excerptId.length}:${excerptId}:${sourceId}`;

    if (!state.compositeIdOwner.has(base)) return base;
    state.compositeIdSeq += 1;

    return `mb:${excerptId.length}:${excerptId}:${state.compositeIdSeq}:${sourceId}`;
  };

  const unregisterExcerptCompositeIds = (rec: InternalExcerptRecord): void => {
    for (const compositeId of rec.compositeToSource.keys()) {
      const owner = state.compositeIdOwner.get(compositeId);

      if (owner && owner.excerptId === rec.id) {
        state.compositeIdOwner.delete(compositeId);
      }
    }
    rec.compositeToSource.clear();
    rec.sourceToComposite.clear();
  };

  const remapElementSourceToComposite = (
    rec: InternalExcerptRecord,
    node: Element,
    activeCompositeIds: Set<string>
  ): Element => {
    const sourceId = getElementId(node);
    let compositeId: string | undefined;

    if (sourceId !== null) {
      compositeId = rec.sourceToComposite.get(sourceId);
      if (!compositeId) {
        compositeId = allocateCompositeId(rec.id, sourceId);
        rec.sourceToComposite.set(sourceId, compositeId);
        rec.compositeToSource.set(compositeId, sourceId);
        state.compositeIdOwner.set(
          compositeId,
          Object.freeze({ excerptId: rec.id, sourceId })
        );
      }
      activeCompositeIds.add(compositeId);
    }

    const nextChildren = node.children.map((child) =>
      ElementApi.isElement(child)
        ? remapElementSourceToComposite(rec, child, activeCompositeIds)
        : cloneJson(child)
    );
    const cloned = cloneJson(node) as Record<string, unknown>;

    if (compositeId !== undefined) {
      cloned.id = compositeId;
    }
    cloned.children = nextChildren;

    return cloned as unknown as Element;
  };

  const mapCompositeIdToSource = (
    rec: InternalExcerptRecord,
    compositeId: string,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): string => {
    const known = rec.compositeToSource.get(compositeId);

    if (known !== undefined) return known;
    let minted = newIdMap.get(compositeId);

    if (!minted) {
      if (existingSourceIds.has(compositeId)) {
        state.compositeIdSeq += 1;
        minted = `mbn-${state.compositeIdSeq}-${compositeId}`;
      } else {
        minted = compositeId;
      }
      while (existingSourceIds.has(minted)) {
        state.compositeIdSeq += 1;
        minted = `mbn-${state.compositeIdSeq}`;
      }
      existingSourceIds.add(minted);
      newIdMap.set(compositeId, minted);
    }

    return minted;
  };

  const remapNodeCompositeToSource = (
    rec: InternalExcerptRecord,
    node: Descendant,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): Descendant => {
    if (!ElementApi.isElement(node)) return cloneJson(node);

    const compositeId = getElementId(node);
    const mappedId =
      compositeId !== null
        ? mapCompositeIdToSource(rec, compositeId, newIdMap, existingSourceIds)
        : undefined;

    const nextChildren = node.children.map((child) =>
      remapNodeCompositeToSource(rec, child, newIdMap, existingSourceIds)
    );
    const cloned = cloneJson(node) as Record<string, unknown>;

    if (mappedId !== undefined) {
      cloned.id = mappedId;
    }
    cloned.children = nextChildren;

    return cloned as unknown as Descendant;
  };

  const projectExcerptRecord = (
    rec: InternalExcerptRecord
  ): InternalExcerptRecord => {
    if (state.disposed || !state.workspaceAlive) {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens: null,
        lensSnapshot: null,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: 'unavailable',
        writable: false,
      };
    }

    const handle = state.workspace.doc(rec.docId);
    const snap = handle.snapshot();

    if (snap.status !== 'ready') {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens: null,
        lensSnapshot: null,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: snap.status,
        writable: false,
      };
    }

    const sourceEditor = snap.editor as unknown as Editor;
    const rawDoc = sourceEditor.read.value();
    const handleLens = state.workspaceHost?.getHandleLens(rec.docId);
    const baseDocLens = composeOptionalLenses(handleLens, rec.lens);
    const preRangeDoc = baseDocLens
      ? (projectDocumentWithLens(sourceEditor, rawDoc, baseDocLens)
          .document as unknown as EditorDocumentValue)
      : rawDoc;

    const visibleRootChildren = rootChildrenOf(preRangeDoc, rec.root).filter(
      (child): child is Element => ElementApi.isElement(child)
    );

    let nextRange = rec.range;
    let selectedIndices: number[] = [];
    let status: ExcerptStatus = 'ready';

    if (nextRange.kind === 'full') {
      selectedIndices = visibleRootChildren.map((_, i) => i);
      status = selectedIndices.length === 0 ? 'empty' : 'ready';
    } else {
      const idToIdx = new Map<string, number>();

      for (let i = 0; i < visibleRootChildren.length; i += 1) {
        const id = getElementId(visibleRootChildren[i]);

        if (id) idToIdx.set(id, i);
      }

      let startIdx = idToIdx.get(nextRange.startBlockId);
      const targetEndId = nextRange.endBlockId ?? nextRange.startBlockId;
      let endIdx = idToIdx.get(targetEndId);

      // Shrink ONLY against coreTrackedBlockIds (never context blocks) so deleting
      // an endpoint never widens the excerpt into contextBefore/contextAfter neighbors.
      if (
        (startIdx === undefined || endIdx === undefined) &&
        rec.coreTrackedBlockIds.length > 0
      ) {
        const survivingIds = rec.coreTrackedBlockIds.filter((id) =>
          idToIdx.has(id)
        );

        if (survivingIds.length > 0) {
          const nextStartId = survivingIds[0];
          const nextEndId = survivingIds.at(-1) ?? nextStartId;

          nextRange = Object.freeze({
            ...nextRange,
            endBlockId: nextEndId,
            startBlockId: nextStartId,
          });
          startIdx = idToIdx.get(nextStartId);
          endIdx = idToIdx.get(nextEndId);
        }
      }

      if (startIdx === undefined || endIdx === undefined) {
        status = 'missing-range';
        selectedIndices = [];
      } else {
        const lo = Math.min(startIdx, endIdx);
        const hi = Math.max(startIdx, endIdx);
        const sliceStart = Math.max(0, lo - (nextRange.contextBefore ?? 0));
        const sliceEnd = Math.min(
          visibleRootChildren.length - 1,
          hi + (nextRange.contextAfter ?? 0)
        );

        for (let i = sliceStart; i <= sliceEnd; i += 1) {
          selectedIndices.push(i);
        }
        status = selectedIndices.length === 0 ? 'empty' : 'ready';
      }
    }

    if (status !== 'ready') {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        coreTrackedBlockIds:
          status === 'missing-range'
            ? Object.freeze([])
            : rec.coreTrackedBlockIds,
        effectiveLens: null,
        lensSnapshot: null,
        range: nextRange,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status,
        trackedBlockIds:
          status === 'missing-range' ? Object.freeze([]) : rec.trackedBlockIds,
        writable: false,
      };
    }

    const selectedBlockIds: string[] = [];

    for (const idx of selectedIndices) {
      const id = getElementId(visibleRootChildren[idx]);

      if (id) selectedBlockIds.push(id);
    }

    const firstSelectedIdx = selectedIndices[0];
    const lastSelectedIdx = selectedIndices.at(-1) ?? firstSelectedIdx;
    const hasBefore = firstSelectedIdx > 0;
    const hasAfter = lastSelectedIdx + 1 < visibleRootChildren.length;
    const beforeAnchorId = hasBefore
      ? getElementId(visibleRootChildren[firstSelectedIdx - 1])
      : null;
    const afterAnchorId = hasAfter
      ? getElementId(visibleRootChildren[lastSelectedIdx + 1])
      : null;

    const rangeLens = compileRangeLens(
      rec,
      selectedBlockIds,
      beforeAnchorId,
      afterAnchorId,
      hasBefore,
      hasAfter
    );
    const effectiveLens =
      composeOptionalLenses(baseDocLens, rangeLens) ?? rangeLens;
    const projected = projectDocumentWithLens(
      sourceEditor,
      rawDoc,
      effectiveLens
    );
    const projectedRootChildren = rootChildrenOf(
      projected.document,
      rec.root
    ).filter((child): child is Element => ElementApi.isElement(child));
    const rootMapping = projected.snapshot.rootMappings.get(rec.root);

    if (projectedRootChildren.length === 0) {
      unregisterExcerptCompositeIds(rec);

      return {
        ...rec,
        compositeBlocks: Object.freeze([]),
        effectiveLens,
        lensSnapshot: projected.snapshot,
        range: nextRange,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        status: 'empty',
        trackedBlockIds: Object.freeze([]),
        writable: false,
      };
    }

    const activeCompositeIds = new Set<string>();
    const compositeBlocks: Element[] = [];
    const sourceBlockIds: Array<string | null> = [];
    const sourcePaths: Path[] = [];

    const stripProposeDeletes =
      rec.authored?.intent === 'propose' && hasAuthoredRuntime(sourceEditor);

    for (let i = 0; i < projectedRootChildren.length; i += 1) {
      const rawBlock = projectedRootChildren[i];
      const block = stripProposeDeletes
        ? stripPendingDeleteLeavesFromNode(rawBlock)
        : rawBlock;

      compositeBlocks.push(
        remapElementSourceToComposite(rec, block, activeCompositeIds)
      );
      sourceBlockIds.push(getElementId(rawBlock));

      const canonicalIdx = rootMapping?.viewToCanonical[i] ?? i;
      const basePath = rootMapping?.basePath ?? [];

      sourcePaths.push([...basePath, canonicalIdx]);
    }

    for (const [compositeId, sourceId] of [...rec.compositeToSource]) {
      if (!activeCompositeIds.has(compositeId)) {
        rec.compositeToSource.delete(compositeId);
        rec.sourceToComposite.delete(sourceId);
        const owner = state.compositeIdOwner.get(compositeId);

        if (owner && owner.excerptId === rec.id) {
          state.compositeIdOwner.delete(compositeId);
        }
      }
    }

    const missingAuthored =
      rec.authored?.intent === 'propose' && !hasAuthoredRuntime(sourceEditor);
    const effectiveReadOnly =
      state.bufferReadOnly ||
      rec.readOnly ||
      isLensMarkedReadOnly(effectiveLens) ||
      missingAuthored;

    const coreTrackedIds = (() => {
      if (nextRange.kind === 'full') {
        return sourceBlockIds.filter((id): id is string => id !== null);
      }
      const startCoreIdx = sourceBlockIds.indexOf(nextRange.startBlockId);
      const endCoreId = nextRange.endBlockId ?? nextRange.startBlockId;
      const endCoreIdx = sourceBlockIds.indexOf(endCoreId);

      if (startCoreIdx === -1 || endCoreIdx === -1) {
        return sourceBlockIds.filter((id): id is string => id !== null);
      }
      const lo = Math.min(startCoreIdx, endCoreIdx);
      const hi = Math.max(startCoreIdx, endCoreIdx);

      return sourceBlockIds
        .slice(lo, hi + 1)
        .filter((id): id is string => id !== null);
    })();

    return {
      ...rec,
      compositeBlocks: Object.freeze(compositeBlocks),
      coreTrackedBlockIds: Object.freeze(coreTrackedIds),
      effectiveLens,
      lensSnapshot: projected.snapshot,
      range: nextRange,
      sourceBlockIds: Object.freeze(sourceBlockIds),
      sourcePaths: Object.freeze(sourcePaths),
      status: 'ready',
      trackedBlockIds: Object.freeze(
        sourceBlockIds.filter((id): id is string => id !== null)
      ),
      writable: !effectiveReadOnly,
    };
  };

  return {
    emitChange,
    makeRefusal,
    mapCompositeIdToSource,
    nextTxid,
    notifyRefusal,
    projectExcerptRecord,
    remapNodeCompositeToSource,
    unregisterExcerptCompositeIds,
  };
};

export type MultiBufferProjector = ReturnType<
  typeof createMultiBufferProjector
>;
