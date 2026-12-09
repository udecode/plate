import {
  hasAuthoredRuntime,
  withAuthoredPreLiftedProposal,
} from '../core/authored-runtime';
import {
  type DocumentChange,
  createV4DocumentChange,
  getV4Steps,
} from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import { editorCommands } from '../core/editor-commands';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  fractionalKeyBetween,
  fractionalKeysBetween,
} from '../core/fractional-index';
import { defineLens } from '../core/lens-bootstrap';
import {
  liftLensChange,
  projectDocumentWithLens,
} from '../core/lens-change-project';
import {
  childPointToStreamOffset,
  mapCanonicalOffsetToView,
  mapViewOffsetToCanonical,
  streamOffsetToChildPoint,
} from '../core/lens-text-mask';
import {
  isEditorDryRun,
  peekOwnerStore,
  registerEditorMergeBoundaryGuard,
} from '../core/owner-store';
import { definePlugin } from '../core/plugin-definition';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { getChildList } from '../core/public-state';
import { EditorReadOnlyError, EditorRefusalError } from '../core/refusal';
import {
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
} from '../core/transaction-runner';
import { createEditor } from '../create-editor';
import type {
  Editor,
  EditorDocumentValue,
  PluginInput,
  RootKey,
} from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import {
  type EditorLens,
  EditorLensError,
  type EditorLensErrorCode,
} from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import {
  type MultiRangeSelection,
  SelectionApi,
  type TextSelection,
} from '../interfaces/selection';
import { SumTree } from '../layout/sum-tree';
import { WorkspaceError } from './errors';
import { createMultiBufferEditHelpers } from './multibuffer-edits';
import {
  AROUND_RECONCILE_ANNOTATION,
  collectAllIdsInDoc,
  COMMAND_OWNER_ANNOTATION,
  type CreateMultiBufferOptions,
  DEFAULT_MAX_AUTO_OPEN,
  type DocPinEntry,
  EMPTY_META,
  EXCERPT_TREE_MONOID,
  type ExcerptInput,
  type ExcerptRange,
  type ExcerptStatus,
  type ExcerptTreeSummary,
  getElementId,
  getNodeAtChildren,
  type InternalExcerptRecord,
  isLensMarkedReadOnly,
  isNonNegativeInt,
  isValidTextPointInChildren,
  type MultiBuffer,
  type MultiBufferEditRefusal,
  type MultiBufferExcerpt,
  type MultiBufferExcerptPatch,
  type MultiBufferPointLocation,
  type MultiBufferRangeEdit,
  type MultiBufferRefusalReason,
  type MultiBufferSnapshot,
  resolveInputDoc,
  rootChildrenOf,
  storedChildPointToLogicalOffset,
  storedLogicalOffsetToChildPoint,
  stripPendingDeleteLeavesFromNode,
  toPublicExcerpt,
  validateExcerptRange,
  WORKSPACE_MULTIBUFFER_ORIGIN,
} from './multibuffer-helpers';
import type {
  DocId,
  Workspace,
  WorkspaceDelta,
  WorkspaceUndoManager,
} from './types';
import {
  composeOptionalLenses,
  getWorkspaceHost,
  registerMultiBufferWorkspace,
} from './workspace-host';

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
  const workspaceHost = getWorkspaceHost(workspace);
  const autoOpen = options.autoOpen ?? true;
  const maxAutoOpen = options.maxAutoOpen ?? DEFAULT_MAX_AUTO_OPEN;

  if (!isNonNegativeInt(maxAutoOpen)) {
    throw new RangeError(
      `Expected non-negative integer maxAutoOpen, received ${String(maxAutoOpen)}.`
    );
  }

  const bufferReadOnly = options.readOnly === true;
  const defaultAuthor = options.author;
  const defaultOrigin = options.origin ?? WORKSPACE_MULTIBUFFER_ORIGIN;
  const { onEditRefused } = options;
  const { undoManager } = options;

  let disposed = false;
  let workspaceAlive = workspaceHost ? workspaceHost.isAlive() : true;
  let revision = 0;
  let excerptIdSeq = 0;
  let compositeIdSeq = 0;
  let txSeq = 0;
  let tree: SumTree<InternalExcerptRecord, ExcerptTreeSummary> =
    SumTree.empty(EXCERPT_TREE_MONOID);

  const idToLocator = new Map<string, string>();
  const docToExcerptIds = new Map<DocId, Set<string>>();
  const docPins = new Map<DocId, DocPinEntry<TSourceEditor>>();
  const autoOpenedDocs = new Set<DocId>();
  const compositeIdOwner = new Map<
    string,
    Readonly<{ excerptId: string; sourceId: string }>
  >();
  const listeners = new Set<() => void>();

  let cachedSnapshot: MultiBufferSnapshot | null = null;
  let reconcilingComposite = false;
  let activeOwnMerge = false;
  let deferredClearAll = false;
  const deferredDeltaDocIds = new Set<DocId>();
  let pluginInstalled = false;

  const nextTxid = (override?: string): string => {
    if (override) return override;
    txSeq += 1;

    return `mb-tx-${txSeq}`;
  };

  const notifyRefusal = (
    refusal: MultiBufferEditRefusal
  ): MultiBufferEditRefusal => {
    onEditRefused?.(refusal);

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
    revision += 1;
    cachedSnapshot = null;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  };

  const allocateCompositeId = (excerptId: string, sourceId: string): string => {
    const base = `mb:${excerptId.length}:${excerptId}:${sourceId}`;

    if (!compositeIdOwner.has(base)) return base;
    compositeIdSeq += 1;

    return `mb:${excerptId.length}:${excerptId}:${compositeIdSeq}:${sourceId}`;
  };

  const unregisterExcerptCompositeIds = (rec: InternalExcerptRecord): void => {
    for (const compositeId of rec.compositeToSource.keys()) {
      const owner = compositeIdOwner.get(compositeId);

      if (owner && owner.excerptId === rec.id) {
        compositeIdOwner.delete(compositeId);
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
        compositeIdOwner.set(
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

  const remapNodeCompositeToSource = (
    rec: InternalExcerptRecord,
    node: Descendant,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ): Descendant => {
    if (!ElementApi.isElement(node)) return cloneJson(node);

    const compositeId = getElementId(node);
    let mappedId: string | undefined;

    if (compositeId !== null) {
      const known = rec.compositeToSource.get(compositeId);

      if (known !== undefined) {
        mappedId = known;
      } else {
        let minted = newIdMap.get(compositeId);

        if (!minted) {
          if (existingSourceIds.has(compositeId)) {
            compositeIdSeq += 1;
            minted = `mbn-${compositeIdSeq}-${compositeId}`;
          } else {
            minted = compositeId;
          }
          while (existingSourceIds.has(minted)) {
            compositeIdSeq += 1;
            minted = `mbn-${compositeIdSeq}`;
          }
          existingSourceIds.add(minted);
          newIdMap.set(compositeId, minted);
        }
        mappedId = minted;
      }
    }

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
        compositeIdSeq += 1;
        minted = `mbn-${compositeIdSeq}-${compositeId}`;
      } else {
        minted = compositeId;
      }
      while (existingSourceIds.has(minted)) {
        compositeIdSeq += 1;
        minted = `mbn-${compositeIdSeq}`;
      }
      existingSourceIds.add(minted);
      newIdMap.set(compositeId, minted);
    }

    return minted;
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

  const projectExcerptRecord = (
    rec: InternalExcerptRecord
  ): InternalExcerptRecord => {
    if (disposed || !workspaceAlive) {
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

    const handle = workspace.doc(rec.docId);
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
    const handleLens = workspaceHost?.getHandleLens(rec.docId);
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
        const owner = compositeIdOwner.get(compositeId);

        if (owner && owner.excerptId === rec.id) {
          compositeIdOwner.delete(compositeId);
        }
      }
    }

    const missingAuthored =
      rec.authored?.intent === 'propose' && !hasAuthoredRuntime(sourceEditor);
    const effectiveReadOnly =
      bufferReadOnly ||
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

  const buildCompositeChildren = (): Element[] => {
    const blocks: Element[] = [];

    for (const entry of tree.toArray()) {
      for (const block of entry.item.compositeBlocks) {
        blocks.push(block);
      }
    }

    return blocks;
  };

  const syncCompositeIdsFromEditor = (): void => {
    const actualChildren = compositeEditor.read.value().children;
    let blockCursor = 0;
    let nextTree = tree;

    compositeIdOwner.clear();

    for (const entry of tree.toArray()) {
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
            compositeIdOwner.set(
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
                    compositeIdOwner.set(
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

    tree = nextTree;
  };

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

        if (
          ElementApi.isElement(prevBlock) &&
          ElementApi.isElement(nextBlock)
        ) {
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

  const reconcileCompositeEditor = (
    reconcileOptions?: Readonly<{ preserveLiveCaret?: boolean }>
  ): void => {
    const nextBlocks = buildCompositeChildren();
    const currentChildren = compositeEditor.read.value().children;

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

    const liveSelection = compositeEditor.read.selection.value();
    const selectionToPreserve =
      liveSelection &&
      (SelectionApi.isMultiRange(liveSelection) ||
        SelectionApi.isText(liveSelection))
        ? liveSelection
        : null;

    reconcilingComposite = true;
    try {
      compositeEditor.update({ tags: ['history-skip'] }, (tx) => {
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
      reconcilingComposite = false;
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
      const set = docToExcerptIds.get(docId);

      if (!set) continue;
      for (const excerptId of set) {
        affectedExcerptIds.add(excerptId);
      }
    }

    if (affectedExcerptIds.size === 0) return false;

    let nextTree = tree;
    let blocksChanged = false;
    let metadataChanged = false;

    for (const excerptId of affectedExcerptIds) {
      const locator = idToLocator.get(excerptId);

      if (!locator) continue;
      nextTree = nextTree.updateByKey(locator, (prev) => {
        const next = projectExcerptRecord(prev);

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

    tree = nextTree;
    if (blocksChanged && !docReconcileOptions?.deferCompositeSync) {
      reconcileCompositeEditor({
        preserveLiveCaret: docReconcileOptions?.preserveLiveCaret,
      });
    }
    if (
      (blocksChanged || metadataChanged) &&
      !docReconcileOptions?.deferCompositeSync
    ) {
      emitChange();
    }

    return blocksChanged || metadataChanged;
  };

  const flushDeferredDeltas = (
    alreadyReconciled?: ReadonlySet<DocId>
  ): void => {
    if (disposed || (!deferredClearAll && deferredDeltaDocIds.size === 0)) {
      return;
    }
    const clearAll = deferredClearAll;
    const queued = [...deferredDeltaDocIds];

    deferredClearAll = false;
    deferredDeltaDocIds.clear();

    if (clearAll) {
      reconcileDocIds(docToExcerptIds.keys(), {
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

  const retainDocRef = (docId: DocId): void => {
    const existing = docPins.get(docId);

    if (existing) {
      existing.refCount += 1;

      return;
    }

    if (!workspaceAlive) return;

    const handle = workspace.doc(docId);
    const releasePin = handle.retain();
    const abortController = new AbortController();
    const entry: DocPinEntry<TSourceEditor> = {
      abortController,
      generation: 1,
      handle,
      refCount: 1,
      releasePin,
      stopHandleSub: () => {},
    };

    entry.stopHandleSub = handle.subscribe(() => {
      if (disposed) return;
      if (docPins.get(docId) !== entry) return;
      if (activeOwnMerge) {
        deferredDeltaDocIds.add(docId);

        return;
      }
      reconcileDocIds([docId], { fromForeignDelta: true });
    });

    docPins.set(docId, entry);

    if (
      autoOpen &&
      handle.status() === 'idle' &&
      autoOpenedDocs.size < maxAutoOpen
    ) {
      autoOpenedDocs.add(docId);
      const gen = entry.generation;

      void workspace
        .open(docId, { signal: abortController.signal })
        .then(() => {
          if (disposed || !workspaceAlive) return;
          const current = docPins.get(docId);

          if (!current || current !== entry || current.generation !== gen) {
            return;
          }
          reconcileDocIds([docId], { fromForeignDelta: false });
        })
        .catch(() => {
          // Expected when removed, disposed, or aborted before hydration settles.
        });
    }
  };

  const releaseDocRef = (docId: DocId): void => {
    const entry = docPins.get(docId);

    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount > 0) return;

    entry.generation += 1;
    entry.abortController.abort();
    entry.stopHandleSub();
    entry.releasePin();
    docPins.delete(docId);
    autoOpenedDocs.delete(docId);
  };

  const locateBlockInternal = (
    compositeBlockIndex: number
  ): Readonly<{
    compositeBlockId: string;
    localBlockIndex: number;
    rec: InternalExcerptRecord;
    startBlockIndex: number;
    excerptIndex: number;
  }> | null => {
    if (
      !Number.isSafeInteger(compositeBlockIndex) ||
      compositeBlockIndex < 0 ||
      compositeBlockIndex >= tree.summary.blockCount
    ) {
      return null;
    }

    const hit = tree.seek((acc) => acc.blockCount > compositeBlockIndex);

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
    const handleSnap = workspace.doc(rec.docId).snapshot();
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
    const locator = idToLocator.get(excerptId);

    if (!locator) return null;
    const hit = tree.getByKey(locator);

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
    const handleSnap = workspace.doc(rec.docId).snapshot();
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

  const {
    buildMultiCursorDeleteRange,
    isCollapsedAtExcerptBoundary,
    rejectAroundUnavailable,
    remapV4StepsForExcerpt,
    replaceRangesImpl,
    resolveStepOwnerExcerptIds,
    runAroundReplaceRanges,
    spansMultipleExcerpts,
    withCommandOwner,
  } = createMultiBufferEditHelpers({
    applyCompositeDiffToTx,
    buildCompositeChildren,
    compositeIdOwner,
    defaultAuthor,
    defaultOrigin,
    flushDeferredDeltas,
    getCompositeEditor: () => compositeEditor,
    getTree: () => tree,
    idToLocator,
    isDisposed: () => disposed,
    locateBlockInternal,
    makeRefusal,
    mapCompositeIdToSource,
    mapCompositePointToSource,
    nextTxid,
    notifyRefusal,
    reconcileDocIds,
    remapNodeCompositeToSource,
    setActiveOwnMerge: (value) => {
      activeOwnMerge = value;
    },
    workspace,
  });

  const multiBufferPlugin = definePlugin('workspaceMultiBuffer', {
    activate() {
      pluginInstalled = true;
    },
    commands: ({ around }) => [
      around(editorCommands.delete, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection.value();

        if (sel && SelectionApi.isMultiRange(sel)) {
          const edits: MultiBufferRangeEdit[] = [];
          const { children } = state.value();

          for (const range of sel.ranges) {
            if (RangeApi.isExpanded(range)) {
              edits.push({ range, text: '' });
            } else {
              const boundary = isCollapsedAtExcerptBoundary(
                range,
                input.direction,
                children
              );

              if (boundary) {
                if (!dryRun) notifyRefusal(boundary);

                return false;
              }
              const deleteRange = buildMultiCursorDeleteRange(
                children,
                range.anchor,
                input.direction
              );

              if (deleteRange) {
                edits.push({ range: deleteRange, text: '' });
              }
            }
          }
          if (edits.length > 0) {
            return runAroundReplaceRanges(state, edits, true);
          }

          return false;
        }

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              state,
              [{ range: sel, text: '' }],
              false
            );
          }
          const boundary = isCollapsedAtExcerptBoundary(
            sel,
            input.direction,
            state.value().children
          );

          if (boundary) {
            if (!dryRun) notifyRefusal(boundary);

            return false;
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.deleteSlice, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection();
        const explicitAt = input.at;
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            state,
            [{ range: target, text: '' }],
            false
          );
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertText, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const explicitAt = input.options?.at;
        const sel = state.selection.value();

        if (explicitAt === undefined && sel && SelectionApi.isMultiRange(sel)) {
          return runAroundReplaceRanges(
            state,
            sel.ranges.map((range) => ({
              range,
              text: input.text,
            })),
            true
          );
        }

        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : explicitAt === undefined && sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            state,
            [{ range: target, text: input.text }],
            false
          );
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertBreak, ({ next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection();

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            if (!dryRun) {
              notifyRefusal(
                makeRefusal(
                  'cross-excerpt-boundary',
                  'Cannot split across excerpt boundaries.'
                )
              );
            }

            return false;
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.insertSoftBreak, ({ next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = state.selection.value();

        if (sel && SelectionApi.isMultiRange(sel)) {
          return runAroundReplaceRanges(
            state,
            sel.ranges.map((range) => ({
              range,
              text: '\n',
            })),
            true
          );
        }

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              state,
              [{ range: sel, text: '\n' }],
              false
            );
          }

          return withCommandOwner(state, sel, next);
        }

        return next();
      }),
      around(editorCommands.replaceSlice, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const explicitAt = input.options?.at;
        const sel = state.selection();
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : explicitAt === undefined && sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          if (!dryRun) {
            notifyRefusal(
              makeRefusal(
                'cross-excerpt-boundary',
                'Cannot replace a slice spanning multiple excerpts.'
              )
            );
          }

          return false;
        }

        return withCommandOwner(
          state,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertNodes, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = state.selection();

        return withCommandOwner(
          state,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
      around(editorCommands.removeNodes, ({ input, next, state }) => {
        if (reconcilingComposite) return next();
        const dryRun = isEditorDryRun(compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = state.selection();

        return withCommandOwner(
          state,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
    ],
  });

  const mapWorkspaceUndoResult = (
    result: Awaited<ReturnType<WorkspaceUndoManager['undo']>>
  ) => {
    switch (result.status) {
      case 'applied': {
        return Object.freeze({ status: 'applied' as const });
      }
      case 'empty': {
        return Object.freeze({ status: 'empty' as const });
      }
      case 'busy': {
        return Object.freeze({ status: 'busy' as const });
      }
      case 'blocked': {
        return Object.freeze({
          reason: 'workspace-undo-blocked',
          status: 'blocked' as const,
        });
      }
      default: {
        return Object.freeze({ status: 'failed' as const });
      }
    }
  };

  const bridgePlugins: PluginInput[] = [multiBufferPlugin];

  if (undoManager) {
    bridgePlugins.push(
      definePlugin('history', {
        api: () => ({
          canRedo: () => !disposed && undoManager.canRedo(),
          canUndo: () => !disposed && undoManager.canUndo(),
          redo: () => {
            if (disposed || !undoManager.canRedo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.redo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
          undo: () => {
            if (disposed || !undoManager.canUndo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.undo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
        }),
      })
    );
  }

  let compositeEditor: TCompositeEditor;

  try {
    compositeEditor = (
      options.createEditor
        ? options.createEditor({ plugins: Object.freeze(bridgePlugins) })
        : createEditor({ plugins: bridgePlugins })
    ) as TCompositeEditor;
  } catch (error) {
    if (
      undoManager &&
      error instanceof Error &&
      error.message.includes('plugin "history"')
    ) {
      throw new WorkspaceError(
        'invalid-shape',
        'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
      );
    }
    throw error;
  }

  if (!pluginInstalled) {
    throw new WorkspaceError(
      'invalid-shape',
      'CreateMultiBufferOptions.createEditor must include context.plugins in createEditor({ plugins: [...plugins, ...] }).'
    );
  }

  if (peekOwnerStore(compositeEditor)?.historyRuntime) {
    throw new WorkspaceError(
      'invalid-shape',
      'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
    );
  }

  // Resolve excerpt ownership from live draft block IDs so compound transactions
  // that shift indices (remove + merge, or split + merge) check real draft boundaries.
  const resolveDraftBlockExcerptId = (blockIdx: number): string | null => {
    if (blockIdx < 0) return null;
    const draftChildren = getChildList(compositeEditor);
    const block = draftChildren.at(blockIdx);
    const id =
      block && ElementApi.isElement(block) ? getElementId(block) : null;

    return id ? (compositeIdOwner.get(id)?.excerptId ?? null) : null;
  };

  // Enforce cross-excerpt merge refusal directly inside mergeNodes and collapsed
  // empty-block delete fast-paths before removesPrev can delete another excerpt's block.
  const stopMergeGuard = registerEditorMergeBoundaryGuard(
    compositeEditor,
    (prevPath, nextPath) => {
      if (reconcilingComposite) return;
      const prevExcerptId = resolveDraftBlockExcerptId(prevPath[0] ?? -1);
      const nextExcerptId = resolveDraftBlockExcerptId(nextPath[0] ?? -1);

      if (prevExcerptId && nextExcerptId && prevExcerptId !== nextExcerptId) {
        const nextLocator = idToLocator.get(nextExcerptId);
        const nextHit = nextLocator ? tree.getByKey(nextLocator) : null;
        const refusal = makeRefusal(
          'cross-excerpt-boundary',
          `Cannot merge across excerpt boundary between "${prevExcerptId}" and "${nextExcerptId}".`,
          {
            ...(nextHit ? { docId: nextHit.item.docId } : {}),
            excerptId: nextExcerptId,
          }
        );

        if (!isEditorDryRun(compositeEditor)) {
          notifyRefusal(refusal);
        }
        throw new EditorRefusalError(refusal, refusal.message);
      }
    }
  );

  // Validate dry-run editor.can() probes against MultiBuffer admission rules
  // without mutating Workspace docs or emitting onEditRefused.
  const stopAdmissionCheck = registerEditorAdmissionCheck(
    compositeEditor,
    (ctx) => {
      if (!isEditorDryRun(compositeEditor) || reconcilingComposite) return;
      if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
        return;
      }
      if (ctx.change.empty) return;

      if (disposed) {
        const refusal = makeRefusal(
          'disposed',
          'MultiBuffer has been disposed.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (tree.summary.blockCount === 0) {
        const refusal = makeRefusal(
          'empty-buffer',
          'MultiBuffer has no ready blocks to edit.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const steps = getV4Steps(ctx.change);

      if (!steps) {
        const refusal = makeRefusal(
          'invalid-range',
          'Direct edit could not be represented as V4 steps.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const commandOwnerId = ctx.commit.annotations[
        COMMAND_OWNER_ANNOTATION.key
      ] as string | undefined;
      const { boundaryError, excerptIds } = resolveStepOwnerExcerptIds(
        steps,
        ctx.before,
        commandOwnerId
      );

      if (boundaryError || excerptIds.size > 1) {
        const refusal = makeRefusal(
          'cross-excerpt-boundary',
          'Direct edit cannot cross or join across excerpt boundaries.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (excerptIds.size === 0) {
        const refusal = makeRefusal(
          'invalid-range',
          'Edit target does not resolve to any excerpt.'
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const [excerptId] = excerptIds;
      const locator = idToLocator.get(excerptId);
      const hit = locator ? tree.getByKey(locator) : null;
      const effectiveLens = hit?.item.effectiveLens ?? null;

      if (!hit || hit.item.status !== 'ready' || !effectiveLens) {
        const refusal = makeRefusal(
          'excerpt-unavailable',
          `Excerpt "${excerptId}" is not ready.`
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const rec = hit.item;

      if (!rec.writable) {
        const refusal = makeRefusal(
          'read-only',
          `Excerpt "${rec.id}" is read-only.`,
          { docId: rec.docId, excerptId: rec.id }
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const handleSnap = workspace.doc(rec.docId).snapshot();

      if (handleSnap.status !== 'ready') {
        const refusal = makeRefusal(
          'excerpt-unavailable',
          `Document "${rec.docId}" is not ready.`,
          { docId: rec.docId, excerptId: rec.id }
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      const sourceEditor = handleSnap.editor as unknown as Editor;
      const baseDoc = sourceEditor.read.value();
      const existingSourceIds = collectAllIdsInDoc(baseDoc);
      const newIdMap = new Map<string, string>();
      const remappedSteps = remapV4StepsForExcerpt(
        steps,
        rec,
        hit.prefixSummary.blockCount,
        newIdMap,
        existingSourceIds
      );
      const localChange = createV4DocumentChange(remappedSteps);

      if (localChange.empty) return;

      let lifted: DocumentChange;

      try {
        lifted = liftLensChange({
          ...(rec.authored ? { authored: rec.authored } : {}),
          base: baseDoc,
          change: localChange,
          editor: sourceEditor,
          lens: effectiveLens,
        });
      } catch (error) {
        if (error instanceof EditorReadOnlyError) {
          const refusal = makeRefusal('read-only', error.message, {
            docId: rec.docId,
            excerptId: rec.id,
          });

          throw new EditorRefusalError(refusal, refusal.message);
        }
        if (error instanceof EditorLensError) {
          const refusal = makeRefusal('lens-denied', error.message, {
            docId: rec.docId,
            excerptId: rec.id,
            lensCode: error.code,
          });

          throw new EditorRefusalError(refusal, refusal.message);
        }
        throw error;
      }

      if (lifted.empty) return;

      const branch = workspace.branch();

      try {
        const stagedEditor = branch.doc(rec.docId) as unknown as Editor;

        if (rec.authored?.intent === 'propose') {
          withAuthoredPreLiftedProposal(stagedEditor, () => {
            stagedEditor.update((tx) => {
              tx.changes.apply(lifted);
            });
          });
        } else {
          stagedEditor.update((tx) => {
            tx.changes.apply(lifted);
          });
        }

        const preview = branch.merge({
          ...(defaultAuthor !== undefined ? { author: defaultAuthor } : {}),
          dryRun: true,
          origin: defaultOrigin,
        });

        if (preview.status === 'conflict' || preview.status === 'blocked') {
          const refusal = makeRefusal(
            preview.status === 'conflict'
              ? 'branch-conflict'
              : 'branch-blocked',
            preview.status === 'blocked'
              ? preview.message
              : `WorkspaceBranch merge conflicted on "${rec.docId}".`,
            { docId: rec.docId, excerptId: rec.id }
          );

          throw new EditorRefusalError(refusal, refusal.message);
        }
      } finally {
        branch.destroy();
      }
    }
  );

  // Register pre-publication transaction guard so EVERY direct editor.update()
  // or native input mutation settles atomically into WorkspaceBranch BEFORE
  // publishing to the composite editor (rolling back cleanly via EditorRefusalError).
  const stopGuard = registerEditorTransactionGuard(compositeEditor, (ctx) => {
    if (reconcilingComposite) return undefined;
    if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
      const expectedBlocks = buildCompositeChildren();
      const afterChildren = ctx.after.children;
      let matchesReconciled = afterChildren.length === expectedBlocks.length;

      if (matchesReconciled) {
        for (let i = 0; i < afterChildren.length; i += 1) {
          if (!jsonEqual(afterChildren[i], expectedBlocks[i])) {
            matchesReconciled = false;
            break;
          }
        }
      }
      if (!matchesReconciled) {
        const refusal = notifyRefusal(
          makeRefusal(
            'cross-excerpt-boundary',
            'Cannot mix additional composite edits in the same transaction as a cross-excerpt or multi-cursor command.'
          )
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }

      return () => {
        syncCompositeIdsFromEditor();
        emitChange();
      };
    }

    if (ctx.change.empty) {
      return () => {
        emitChange();
      };
    }

    if (disposed) {
      const refusal = notifyRefusal(
        makeRefusal('disposed', 'MultiBuffer has been disposed.')
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    if (tree.summary.blockCount === 0) {
      const refusal = notifyRefusal(
        makeRefusal('empty-buffer', 'MultiBuffer has no ready blocks to edit.')
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const steps = getV4Steps(ctx.change);

    if (!steps) {
      const refusal = notifyRefusal(
        makeRefusal(
          'invalid-range',
          'Direct edit could not be represented as V4 steps.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const commandOwnerId = ctx.commit.annotations[
      COMMAND_OWNER_ANNOTATION.key
    ] as string | undefined;
    const { boundaryError, excerptIds } = resolveStepOwnerExcerptIds(
      steps,
      ctx.before,
      commandOwnerId
    );

    if (boundaryError || excerptIds.size > 1) {
      const refusal = notifyRefusal(
        makeRefusal(
          'cross-excerpt-boundary',
          'Direct edit cannot cross or join across excerpt boundaries.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    if (excerptIds.size === 0) {
      const refusal = notifyRefusal(
        makeRefusal(
          'invalid-range',
          'Edit target does not resolve to any excerpt.'
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const [excerptId] = excerptIds;
    const locator = idToLocator.get(excerptId);
    const hit = locator ? tree.getByKey(locator) : null;
    const effectiveLens = hit?.item.effectiveLens ?? null;

    if (!hit || hit.item.status !== 'ready' || !effectiveLens) {
      const refusal = notifyRefusal(
        makeRefusal(
          'excerpt-unavailable',
          `Excerpt "${excerptId}" is not ready.`,
          { ...(hit ? { docId: hit.item.docId } : {}), excerptId }
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const rec = hit.item;

    if (!rec.writable) {
      const refusal = notifyRefusal(
        makeRefusal('read-only', `Excerpt "${rec.id}" is read-only.`, {
          docId: rec.docId,
          excerptId: rec.id,
        })
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const handleSnap = workspace.doc(rec.docId).snapshot();

    if (handleSnap.status !== 'ready') {
      const refusal = notifyRefusal(
        makeRefusal(
          'excerpt-unavailable',
          `Document "${rec.docId}" is not ready.`,
          { docId: rec.docId, excerptId: rec.id }
        )
      );

      throw new EditorRefusalError(refusal, refusal.message);
    }

    const sourceEditor = handleSnap.editor as unknown as Editor;
    const baseDoc = sourceEditor.read.value();
    const existingSourceIds = collectAllIdsInDoc(baseDoc);
    const newIdMap = new Map<string, string>();
    const remappedSteps = remapV4StepsForExcerpt(
      steps,
      rec,
      hit.prefixSummary.blockCount,
      newIdMap,
      existingSourceIds
    );
    const localChange = createV4DocumentChange(remappedSteps);

    if (localChange.empty) return undefined;

    let lifted: DocumentChange;

    try {
      lifted = liftLensChange({
        ...(rec.authored ? { authored: rec.authored } : {}),
        base: baseDoc,
        change: localChange,
        editor: sourceEditor,
        lens: effectiveLens,
      });
    } catch (error) {
      const refusal =
        error instanceof EditorReadOnlyError
          ? notifyRefusal(
              makeRefusal('read-only', error.message, {
                docId: rec.docId,
                excerptId: rec.id,
              })
            )
          : error instanceof EditorLensError
            ? notifyRefusal(
                makeRefusal('lens-denied', error.message, {
                  docId: rec.docId,
                  excerptId: rec.id,
                  lensCode: error.code,
                })
              )
            : null;

      if (refusal) {
        throw new EditorRefusalError(refusal, refusal.message);
      }
      throw error;
    }

    if (lifted.empty) return undefined;

    const branch = workspace.branch();
    const txid = nextTxid();

    try {
      const staged = branch.doc(rec.docId);
      const stagedEditor = staged as unknown as Editor;

      if (rec.authored?.intent === 'propose') {
        withAuthoredPreLiftedProposal(stagedEditor, () => {
          stagedEditor.update((tx) => {
            tx.changes.apply(lifted);
          });
        });
      } else {
        stagedEditor.update((tx) => {
          tx.changes.apply(lifted);
        });
      }

      activeOwnMerge = true;
      let merged;

      try {
        merged = branch.merge({
          ...(defaultAuthor !== undefined ? { author: defaultAuthor } : {}),
          origin: defaultOrigin,
          txid,
        });
      } finally {
        activeOwnMerge = false;
      }

      if (merged.status === 'conflict') {
        flushDeferredDeltas();
        const refusal = notifyRefusal(
          makeRefusal(
            'branch-conflict',
            `WorkspaceBranch merge conflicted on "${rec.docId}".`,
            { docId: rec.docId, excerptId: rec.id }
          )
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
      if (merged.status === 'blocked') {
        flushDeferredDeltas();
        const refusal = notifyRefusal(
          makeRefusal('branch-blocked', merged.message, {
            docId: merged.docId ?? rec.docId,
            excerptId: rec.id,
          })
        );

        throw new EditorRefusalError(refusal, refusal.message);
      }
    } finally {
      branch.destroy();
    }

    // Preserve composite NodeKeys on newly split/inserted blocks by recording
    // (compositeId <-> canonicalId) in the excerpt's bijective table.
    for (const [compositeId, canonicalId] of newIdMap) {
      rec.sourceToComposite.set(canonicalId, compositeId);
      rec.compositeToSource.set(compositeId, canonicalId);
      compositeIdOwner.set(
        compositeId,
        Object.freeze({ excerptId: rec.id, sourceId: canonicalId })
      );
    }

    // Evolve explicit kind:'blocks' endpoints when this excerpt's own split/insert
    // creates a block immediately after endBlockId or before startBlockId.
    if (rec.range.kind === 'blocks') {
      const targetEndId = rec.range.endBlockId ?? rec.range.startBlockId;
      let nextEndId = targetEndId;
      let nextStartId = rec.range.startBlockId;
      let rangeEvolved = false;

      for (const step of remappedSteps) {
        if (step.op === 'split_node' && step.id === targetEndId) {
          nextEndId = step.newId;
          rangeEvolved = true;
        } else if (step.op === 'insert_node' && 'root' in step.to) {
          const insertedId = getElementId(step.node);

          if (insertedId) {
            if (step.to.index === 0 && (rec.range.contextBefore ?? 0) === 0) {
              nextStartId = insertedId;
              rangeEvolved = true;
            } else if (
              step.to.index >= rec.compositeBlocks.length &&
              (rec.range.contextAfter ?? 0) === 0
            ) {
              nextEndId = insertedId;
              rangeEvolved = true;
            }
          }
        }
      }

      if (rangeEvolved) {
        const evolvedRange: ExcerptRange = Object.freeze({
          ...rec.range,
          endBlockId: nextEndId,
          startBlockId: nextStartId,
        });

        tree = tree.updateByKey(rec.locator, (prev) => ({
          ...prev,
          range: evolvedRange,
        }));
      }
    }

    const committedDocId = rec.docId;

    return () => {
      reconcileDocIds([committedDocId], {
        fromForeignDelta: false,
        preserveLiveCaret: true,
      });
      flushDeferredDeltas(new Set([committedDocId]));
    };
  });

  // Subscribe once to workspace.subscribeDeltas (single channel; never suppress by global origin).
  const stopWorkspaceDeltaSub = workspaceAlive
    ? workspace.subscribeDeltas((delta: WorkspaceDelta) => {
        if (disposed) return;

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
            docToExcerptIds.has(entry.docId)
          ) {
            affected.add(entry.docId);
          }
        }

        if (activeOwnMerge) {
          if (clearAll) {
            deferredClearAll = true;
          } else {
            for (const docId of affected) {
              deferredDeltaDocIds.add(docId);
            }
          }

          return;
        }

        if (clearAll) {
          reconcileDocIds(docToExcerptIds.keys(), { fromForeignDelta: true });
        } else if (affected.size > 0) {
          reconcileDocIds(affected, { fromForeignDelta: true });
        }
      })
    : () => {};

  const stopWorkspaceDestroySub = workspaceHost
    ? workspaceHost.subscribeDestroy(() => {
        workspaceAlive = false;
        if (disposed) return;
        reconcileDocIds(docToExcerptIds.keys(), { fromForeignDelta: true });
      })
    : () => {};

  const insertExcerptsImpl = (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ): readonly string[] => {
    if (disposed) {
      throw new WorkspaceError('destroyed', 'MultiBuffer has been disposed.');
    }
    if (inputs.length === 0) return Object.freeze([]);

    const currentCount = tree.size;
    const insertIdx =
      atIndex === undefined
        ? currentCount
        : Math.max(0, Math.min(currentCount, Math.floor(atIndex)));

    if (atIndex !== undefined && !Number.isFinite(atIndex)) {
      throw new RangeError(
        `Expected finite atIndex for insertExcerpts, received ${String(atIndex)}.`
      );
    }

    // Validate every input before mutating tree or retain counts.
    const plannedIds = new Set<string>();
    const prepared: Array<{
      authored?: Readonly<{ authorId: string; intent: 'propose' }>;
      docId: DocId;
      id: string;
      lens?: EditorLens;
      meta: Readonly<Record<string, EditorJsonValue>>;
      range: ExcerptRange;
      readOnly: boolean;
      root: RootKey;
    }> = [];

    for (const input of inputs) {
      const resolved = resolveInputDoc(input);
      let id: string;

      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.length === 0) {
          throw new TypeError('ExcerptInput.id must be a non-empty string.');
        }
        if (idToLocator.has(input.id) || plannedIds.has(input.id)) {
          throw new WorkspaceError(
            'doc-exists',
            `Duplicate MultiBuffer excerpt ID "${input.id}".`
          );
        }
        ({ id } = input);
      } else {
        do {
          excerptIdSeq += 1;
          id = `ex-${excerptIdSeq}`;
        } while (idToLocator.has(id) || plannedIds.has(id));
      }

      plannedIds.add(id);
      prepared.push({
        ...(input.authored
          ? { authored: Object.freeze({ ...input.authored }) }
          : {}),
        docId: resolved.docId,
        id,
        ...(input.lens ? { lens: input.lens } : {}),
        meta: input.meta ? Object.freeze(cloneJson(input.meta)) : EMPTY_META,
        range: resolved.range,
        readOnly: input.readOnly === true,
        root: resolved.root,
      });
    }

    const beforeLocator =
      insertIdx > 0 ? (tree.getAt(insertIdx - 1)?.key ?? null) : null;
    const afterLocator =
      insertIdx < currentCount ? (tree.getAt(insertIdx)?.key ?? null) : null;
    const locators =
      prepared.length === 1
        ? [fractionalKeyBetween(beforeLocator, afterLocator)]
        : fractionalKeysBetween(beforeLocator, afterLocator, prepared.length);

    let nextTree = tree;
    const insertedIds: string[] = [];

    for (let i = 0; i < prepared.length; i += 1) {
      const spec = prepared[i];
      const locator = locators[i];

      retainDocRef(spec.docId);

      let docExcerpts = docToExcerptIds.get(spec.docId);

      if (!docExcerpts) {
        docExcerpts = new Set();
        docToExcerptIds.set(spec.docId, docExcerpts);
      }
      docExcerpts.add(spec.id);
      idToLocator.set(spec.id, locator);

      const baseRecord: InternalExcerptRecord = {
        ...(spec.authored ? { authored: spec.authored } : {}),
        compositeBlocks: Object.freeze([]),
        compositeToSource: new Map(),
        coreTrackedBlockIds: Object.freeze([]),
        docId: spec.docId,
        effectiveLens: null,
        id: spec.id,
        ...(spec.lens ? { lens: spec.lens } : {}),
        lensSnapshot: null,
        locator,
        meta: spec.meta,
        range: spec.range,
        readOnly: spec.readOnly,
        root: spec.root,
        sourceBlockIds: Object.freeze([]),
        sourcePaths: Object.freeze([]),
        sourceToComposite: new Map(),
        status: 'idle',
        trackedBlockIds: Object.freeze([]),
        writable: false,
      };
      const projectedRecord = projectExcerptRecord(baseRecord);

      nextTree = nextTree.insert(locator, projectedRecord);
      insertedIds.push(spec.id);
    }

    tree = nextTree;
    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    return Object.freeze(insertedIds);
  };

  const removeExcerptsImpl = (ids: readonly string[]): number => {
    if (disposed || ids.length === 0) return 0;

    let removed = 0;
    let nextTree = tree;

    for (const id of ids) {
      const locator = idToLocator.get(id);

      if (!locator) continue;
      const hit = nextTree.getByKey(locator);

      if (!hit) {
        idToLocator.delete(id);
        continue;
      }

      const rec = hit.item;

      unregisterExcerptCompositeIds(rec);
      nextTree = nextTree.removeByKey(locator);
      idToLocator.delete(id);

      const docSet = docToExcerptIds.get(rec.docId);

      if (docSet) {
        docSet.delete(id);
        if (docSet.size === 0) {
          docToExcerptIds.delete(rec.docId);
        }
      }
      releaseDocRef(rec.docId);
      removed += 1;
    }

    if (removed > 0) {
      tree = nextTree;
      reconcileCompositeEditor({ preserveLiveCaret: true });
      emitChange();
    }

    return removed;
  };

  const setExcerptsImpl = (
    inputs: readonly ExcerptInput[]
  ): readonly string[] => {
    if (disposed) {
      throw new WorkspaceError('destroyed', 'MultiBuffer has been disposed.');
    }

    // Validate every new input BEFORE mutating existing excerpts or doc pins.
    const plannedIds = new Set<string>();
    const prepared: Array<{
      authored?: Readonly<{ authorId: string; intent: 'propose' }>;
      docId: DocId;
      id: string;
      lens?: EditorLens;
      meta: Readonly<Record<string, EditorJsonValue>>;
      range: ExcerptRange;
      readOnly: boolean;
      root: RootKey;
    }> = [];

    for (const input of inputs) {
      const resolved = resolveInputDoc(input);
      let id: string;

      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.length === 0) {
          throw new TypeError('ExcerptInput.id must be a non-empty string.');
        }
        if (plannedIds.has(input.id)) {
          throw new WorkspaceError(
            'doc-exists',
            `Duplicate MultiBuffer excerpt ID "${input.id}".`
          );
        }
        ({ id } = input);
      } else {
        do {
          excerptIdSeq += 1;
          id = `ex-${excerptIdSeq}`;
        } while (plannedIds.has(id));
      }

      plannedIds.add(id);
      prepared.push({
        ...(input.authored
          ? { authored: Object.freeze({ ...input.authored }) }
          : {}),
        docId: resolved.docId,
        id,
        ...(input.lens ? { lens: input.lens } : {}),
        meta: input.meta ? Object.freeze(cloneJson(input.meta)) : EMPTY_META,
        range: resolved.range,
        readOnly: input.readOnly === true,
        root: resolved.root,
      });
    }

    const oldEntries = tree.toArray();
    const oldDocIds = oldEntries.map((entry) => entry.item.docId);
    const retainedNew: DocId[] = [];
    const projectedRecords: Array<
      Readonly<{
        locator: string;
        record: InternalExcerptRecord;
        spec: (typeof prepared)[number];
      }>
    > = [];

    const locators =
      prepared.length > 0
        ? fractionalKeysBetween(null, null, prepared.length)
        : [];

    // Retain and project all new excerpts BEFORE clearing existing state so
    // any throwing lens rolls back newly retained pins without losing old excerpts.
    try {
      for (let i = 0; i < prepared.length; i += 1) {
        const spec = prepared[i];
        const locator = locators[i];

        retainDocRef(spec.docId);
        retainedNew.push(spec.docId);

        const rawRecord: InternalExcerptRecord = {
          ...(spec.authored ? { authored: spec.authored } : {}),
          compositeBlocks: Object.freeze([]),
          compositeToSource: new Map(),
          coreTrackedBlockIds: Object.freeze([]),
          docId: spec.docId,
          effectiveLens: null,
          id: spec.id,
          ...(spec.lens ? { lens: spec.lens } : {}),
          lensSnapshot: null,
          locator,
          meta: spec.meta,
          range: spec.range,
          readOnly: spec.readOnly,
          root: spec.root,
          sourceBlockIds: Object.freeze([]),
          sourcePaths: Object.freeze([]),
          sourceToComposite: new Map(),
          status: 'opening',
          trackedBlockIds: Object.freeze([]),
          writable: false,
        };
        const projected = projectExcerptRecord(rawRecord);

        projectedRecords.push({ locator, record: projected, spec });
      }
    } catch (error) {
      for (const { record } of projectedRecords) {
        unregisterExcerptCompositeIds(record);
      }
      for (const docId of retainedNew) {
        releaseDocRef(docId);
      }
      throw error;
    }

    for (const entry of oldEntries) {
      unregisterExcerptCompositeIds(entry.item);
    }
    idToLocator.clear();
    docToExcerptIds.clear();
    let nextTree: SumTree<InternalExcerptRecord, ExcerptTreeSummary> =
      SumTree.empty(EXCERPT_TREE_MONOID);
    const createdIds: string[] = [];

    for (const { locator, record, spec } of projectedRecords) {
      nextTree = nextTree.insert(locator, record);
      idToLocator.set(spec.id, locator);

      let set = docToExcerptIds.get(spec.docId);

      if (!set) {
        set = new Set();
        docToExcerptIds.set(spec.docId, set);
      }
      set.add(spec.id);
      createdIds.push(spec.id);
    }

    tree = nextTree;
    for (const oldDocId of oldDocIds) {
      releaseDocRef(oldDocId);
    }

    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    return Object.freeze(createdIds);
  };

  const updateExcerptImpl = (
    id: string,
    patch: MultiBufferExcerptPatch
  ): MultiBufferExcerpt | null => {
    if (disposed) return null;
    const locator = idToLocator.get(id);

    if (!locator) return null;
    const existing = tree.getByKey(locator);

    if (!existing) return null;

    const prev = existing.item;
    const nextRange =
      patch.range !== undefined
        ? validateExcerptRange(patch.range)
        : prev.range;
    const nextLens =
      patch.lens === null ? undefined : (patch.lens ?? prev.lens);
    const nextAuthored =
      patch.authored === null
        ? undefined
        : patch.authored !== undefined
          ? Object.freeze({ ...patch.authored })
          : prev.authored;
    const nextMeta =
      patch.meta !== undefined
        ? Object.freeze(cloneJson(patch.meta))
        : prev.meta;
    const nextReadOnly =
      patch.readOnly !== undefined ? patch.readOnly : prev.readOnly;

    const updatedBase: InternalExcerptRecord = {
      ...prev,
      ...(nextAuthored ? { authored: nextAuthored } : { authored: undefined }),
      ...(nextLens ? { lens: nextLens } : { lens: undefined }),
      meta: nextMeta,
      range: nextRange,
      readOnly: nextReadOnly,
    };

    const projected = projectExcerptRecord(updatedBase);

    tree = tree.updateByKey(locator, () => projected);
    reconcileCompositeEditor({ preserveLiveCaret: true });
    emitChange();

    const hit = tree.getByKey(locator);

    return hit
      ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
      : null;
  };

  const expandExcerptImpl = (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ): MultiBufferExcerpt | null => {
    if (disposed) return null;
    const locator = idToLocator.get(id);

    if (!locator) return null;
    const hit = tree.getByKey(locator);

    if (!hit) return null;

    const rec = hit.item;

    if (rec.range.kind === 'full') {
      return toPublicExcerpt(rec, hit.index, hit.prefixSummary.blockCount);
    }

    const deltaBefore = delta.before ?? 0;
    const deltaAfter = delta.after ?? 0;

    if (
      !Number.isSafeInteger(deltaBefore) ||
      !Number.isSafeInteger(deltaAfter)
    ) {
      throw new RangeError('expandExcerpt delta values must be safe integers.');
    }

    const nextBefore = Math.max(
      0,
      (rec.range.contextBefore ?? 0) + deltaBefore
    );
    const nextAfter = Math.max(0, (rec.range.contextAfter ?? 0) + deltaAfter);

    return updateExcerptImpl(id, {
      range: Object.freeze({
        ...rec.range,
        contextAfter: nextAfter,
        contextBefore: nextBefore,
      }),
    });
  };

  const readCompositeSelection = ():
    | MultiRangeSelection
    | TextSelection
    | null => {
    if (disposed || tree.summary.blockCount === 0) return null;
    const sel = compositeEditor.read.selection.value();

    if (!sel) return null;
    if (SelectionApi.isMultiRange(sel) || SelectionApi.isText(sel)) return sel;

    return null;
  };

  const setSelectionImpl = (
    input: MultiRangeSelection | TextSelection | Range | null
  ): MultiRangeSelection | TextSelection | null => {
    if (disposed || input === null || tree.summary.blockCount === 0) {
      reconcilingComposite = true;
      try {
        compositeEditor.update.selection.set(null);
      } finally {
        reconcilingComposite = false;
      }
      emitChange();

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
      reconcilingComposite = true;
      try {
        compositeEditor.update.selection.set(null);
      } finally {
        reconcilingComposite = false;
      }
      emitChange();

      return null;
    }

    const nextSelection = SelectionApi.multiRange(
      validRanges as unknown as readonly [Range, ...Range[]],
      { primaryIndex: mappedPrimaryIndex }
    );

    reconcilingComposite = true;
    try {
      compositeEditor.update.selection.set(nextSelection);
    } finally {
      reconcilingComposite = false;
    }
    emitChange();

    return nextSelection;
  };

  if (options.excerpts && options.excerpts.length > 0) {
    insertExcerptsImpl(options.excerpts, 0);
  }

  const multiBufferObj: MultiBuffer<TCompositeEditor> = Object.freeze({
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopMergeGuard();
      stopAdmissionCheck();
      stopGuard();
      stopWorkspaceDeltaSub();
      stopWorkspaceDestroySub();
      autoOpenedDocs.clear();
      deferredDeltaDocIds.clear();
      deferredClearAll = false;

      for (const entry of tree.toArray()) {
        unregisterExcerptCompositeIds(entry.item);
      }
      for (const pin of docPins.values()) {
        pin.generation += 1;
        pin.abortController.abort();
        pin.stopHandleSub();
        pin.releasePin();
      }
      docPins.clear();
      docToExcerptIds.clear();
      idToLocator.clear();
      compositeIdOwner.clear();
      tree = SumTree.empty(EXCERPT_TREE_MONOID);
      cachedSnapshot = null;
      listeners.clear();
      try {
        (compositeEditor as unknown as Editor).destroy();
      } catch {
        // Ignore composite editor teardown errors.
      }
    },
    editor: compositeEditor,
    excerpt: (id) => {
      const locator = idToLocator.get(id);

      if (!locator) return null;
      const hit = tree.getByKey(locator);

      return hit
        ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
        : null;
    },
    excerpts: () => {
      const out: MultiBufferExcerpt[] = [];
      let blockCursor = 0;
      const entries = tree.toArray();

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
      const hit = locateBlockInternal(compositeBlockIndex);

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
    locatePoint: mapCompositePointToSource,
    removeExcerpts: removeExcerptsImpl,
    replaceRanges: replaceRangesImpl,
    setExcerpts: setExcerptsImpl,
    setSelection: setSelectionImpl,
    snapshot: () => {
      if (cachedSnapshot === null) {
        const s = tree.summary;

        cachedSnapshot = Object.freeze({
          blockCount: s.blockCount,
          excerptCount: s.excerptCount,
          readyCount: s.readyCount,
          revision,
          selection: readCompositeSelection(),
          writableCount: s.writableCount,
        });
      }

      return cachedSnapshot;
    },
    subscribe: (listener) => {
      if (disposed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    toCompositeBlockIndex: (excerptId, target) => {
      const locator = idToLocator.get(excerptId);

      if (!locator) return null;
      const hit = tree.getByKey(locator);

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
    toCompositePoint: mapSourcePointToComposite,
    updateExcerpt: updateExcerptImpl,
  });

  registerMultiBufferWorkspace(multiBufferObj, workspace);

  return multiBufferObj;
};
