import {
  hasAuthoredRuntime,
  withAuthoredPreLiftedProposal,
} from '../../core/authored-runtime';
import { createDetachedEditorAt } from '../../core/branch';
import { DocumentChange } from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import {
  liftLensChange,
  projectDocumentWithLens,
} from '../../core/lens-change-project';
import { diffProjectedDocuments } from '../../core/lens-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { MAIN_ROOT_KEY, toPublicRoot } from '../../core/public-root';
import { EditorReadOnlyError } from '../../core/refusal';
import { createEditorView } from '../../editor-runtime-view';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import {
  EditorLensError,
  type EditorLensErrorCode,
} from '../../interfaces/lens';
import type { Descendant } from '../../interfaces/node';
import type { Path } from '../../interfaces/path';
import type { Point } from '../../interfaces/point';
import { type Range, RangeApi } from '../../interfaces/range';
import type {
  MultiRangeSelection,
  TextSelection,
} from '../../interfaces/selection';
import type { SumTree } from '../../layout/sum-tree';
import { createWorkspaceBranch } from '../history/workspace-branch';
import type { DocId, Workspace } from '../types';
import {
  buildDocWithRootChildren,
  type CanonicalAnchorRange,
  compareRangesByStart,
  type ExcerptTreeSummary,
  firstTextPointInElement,
  type InternalExcerptRecord,
  isValidTextPointInChildren,
  lastTextPointInElement,
  type MultiBufferEditOptions,
  type MultiBufferEditRefusal,
  type MultiBufferEditResult,
  type MultiBufferPointLocation,
  type MultiBufferRangeEdit,
  type MultiBufferRefusalReason,
  rangesOverlap,
  rootChildrenOf,
  stripPendingDeleteLeavesFromNode,
} from './multibuffer-helpers';
import { createMultiBufferV4EditHelpers } from './multibuffer-v4-edits';

export type MultiBufferEditDeps<
  TEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
> = Readonly<{
  applyCompositeDiffToTx: (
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
  ) => void;
  buildCompositeChildren: () => Element[];
  compositeIdOwner: Map<
    string,
    Readonly<{ excerptId: string; sourceId: string }>
  >;
  defaultAuthor: string | undefined;
  defaultOrigin: string;
  flushDeferredDeltas: (alreadyReconciled?: ReadonlySet<DocId>) => void;
  getCompositeEditor: () => TCompositeEditor;
  getTree: () => SumTree<InternalExcerptRecord, ExcerptTreeSummary>;
  idToLocator: Map<string, string>;
  isDisposed: () => boolean;
  locateBlockInternal: (compositeBlockIndex: number) => Readonly<{
    compositeBlockId: string;
    localBlockIndex: number;
    rec: InternalExcerptRecord;
    startBlockIndex: number;
  }> | null;
  makeRefusal: (
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: Readonly<{
      docId?: DocId;
      excerptId?: string;
      lensCode?: EditorLensErrorCode;
      range?: Range;
    }>
  ) => MultiBufferEditRefusal;
  mapCompositeIdToSource: (
    rec: InternalExcerptRecord,
    compositeId: string,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ) => string;
  mapCompositePointToSource: (point: Point) => MultiBufferPointLocation | null;
  nextTxid: (override?: string) => string;
  notifyRefusal: (refusal: MultiBufferEditRefusal) => MultiBufferEditRefusal;
  reconcileDocIds: (
    docIds: Iterable<DocId>,
    docReconcileOptions?: Readonly<{
      deferCompositeSync?: boolean;
      fromForeignDelta?: boolean;
      preserveLiveCaret?: boolean;
    }>
  ) => void;
  remapNodeCompositeToSource: (
    rec: InternalExcerptRecord,
    node: Descendant,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ) => Descendant;
  setActiveOwnMerge: (value: boolean) => void;
  workspace: Workspace<TEditor>;
}>;

export const createMultiBufferEditHelpers = <
  TEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  deps: MultiBufferEditDeps<TEditor, TCompositeEditor>
) => {
  const {
    defaultAuthor,
    defaultOrigin,
    flushDeferredDeltas,
    getTree,
    idToLocator,
    isDisposed,
    locateBlockInternal,
    makeRefusal,
    mapCompositePointToSource,
    nextTxid,
    notifyRefusal,
    reconcileDocIds,
    setActiveOwnMerge,
    workspace,
  } = deps;

  const applyLocalTextRangeEdit = (
    rec: InternalExcerptRecord,
    stagedDoc: EditorDocumentValue,
    sourceEditor: Editor,
    localRange: Range,
    text: string
  ): DocumentChange => {
    if (!rec.effectiveLens) {
      throw new EditorLensError(
        'confinement-violation',
        `Excerpt "${rec.id}" has no active lens.`
      );
    }

    if (RangeApi.isCollapsed(localRange) && text.length === 0) {
      return DocumentChange.empty;
    }

    const projected = projectDocumentWithLens(
      sourceEditor,
      stagedDoc,
      rec.effectiveLens
    );
    const projectedDoc = projected.document as unknown as EditorDocumentValue;
    const stripProposeDeletes =
      rec.authored?.intent === 'propose' && hasAuthoredRuntime(sourceEditor);
    const projectedRootBlocks = rootChildrenOf(projectedDoc, rec.root)
      .filter((child): child is Element => ElementApi.isElement(child))
      .map((block) =>
        stripProposeDeletes ? stripPendingDeleteLeavesFromNode(block) : block
      );

    if (projectedRootBlocks.length === 0) {
      throw new EditorLensError(
        'hidden-target',
        `Excerpt "${rec.id}" has no visible blocks.`
      );
    }

    const start = RangeApi.start(localRange);
    const end = RangeApi.end(localRange);

    if (
      !isValidTextPointInChildren(projectedRootBlocks, start) ||
      !isValidTextPointInChildren(projectedRootBlocks, end)
    ) {
      throw new EditorLensError(
        'hidden-target',
        `Local range out of bounds for excerpt "${rec.id}".`
      );
    }

    // Preserve the source editor's real main-root content when editing a named root
    // so scratch editor initialization satisfies arbitrary custom main-root schemas.
    const scratchInitialDoc: EditorDocumentValue =
      rec.root === MAIN_ROOT_KEY
        ? { children: cloneJson(projectedRootBlocks) }
        : {
            children: cloneJson(stagedDoc.children),
            roots: {
              [rec.root]: cloneJson(projectedRootBlocks),
            },
          };
    const scratch = createDetachedEditorAt(sourceEditor, scratchInitialDoc);
    let afterRootBlocks: Element[];

    try {
      const rootEditor =
        rec.root === MAIN_ROOT_KEY
          ? scratch
          : (createEditorView(scratch, {
              root: toPublicRoot(rec.root),
            }) as Editor);

      withAuthoredPreLiftedProposal(scratch, () => {
        getEditorRuntime(rootEditor).update(
          (tx) => {
            tx.selection.set({
              anchor: start,
              focus: end,
              kind: 'text',
            });
            if (text.length > 0) {
              tx.text.insert(text);
            } else {
              tx.text.delete();
            }
          },
          { skipCorrections: true, tags: ['history-skip'] }
        );
      });

      afterRootBlocks = rootChildrenOf(scratch.read.value(), rec.root).filter(
        (child): child is Element => ElementApi.isElement(child)
      );
    } catch (error) {
      if (
        error instanceof EditorReadOnlyError ||
        error instanceof EditorLensError
      ) {
        throw error;
      }
      throw new EditorLensError(
        'hidden-target',
        error instanceof Error
          ? error.message
          : `Failed to apply range edit in excerpt "${rec.id}".`
      );
    } finally {
      try {
        scratch.destroy();
      } catch {
        // Ignore scratch teardown errors.
      }
    }

    const beforeProjectedDoc = buildDocWithRootChildren(
      rec.root,
      projectedRootBlocks
    );
    const afterProjectedDoc = buildDocWithRootChildren(
      rec.root,
      afterRootBlocks
    );

    if (jsonEqual(beforeProjectedDoc, afterProjectedDoc)) {
      return DocumentChange.empty;
    }

    const schema = getCompiledEditorSchema(getEditorRuntimeOwner(sourceEditor));
    const localChange = diffProjectedDocuments(
      beforeProjectedDoc,
      afterProjectedDoc,
      schema
    );

    if (localChange.empty) return DocumentChange.empty;

    return liftLensChange({
      ...(rec.authored ? { authored: rec.authored } : {}),
      base: stagedDoc,
      change: localChange,
      editor: sourceEditor,
      lens: rec.effectiveLens,
    });
  };

  const partitionCrossExcerptEdit = (
    range: Range,
    text: string
  ):
    | Readonly<{ edits: readonly MultiBufferRangeEdit[]; ok: true }>
    | Readonly<{ ok: false; refusal: MultiBufferEditRefusal }> => {
    const start = RangeApi.start(range);
    const end = RangeApi.end(range);
    const startBlockIdx = start.path[0];
    const endBlockIdx = end.path[0];
    const startHit = locateBlockInternal(startBlockIdx);
    const endHit = locateBlockInternal(endBlockIdx);

    if (!startHit || !endHit) {
      return {
        ok: false,
        refusal: makeRefusal(
          'invalid-range',
          'Range endpoint does not resolve to an active excerpt.'
        ),
      };
    }

    if (startHit.rec.id === endHit.rec.id) {
      return { edits: [{ range, text }], ok: true };
    }

    const subEdits: MultiBufferRangeEdit[] = [];
    const entries = getTree().toArray();
    let blockCursor = 0;

    for (const { item: rec } of entries) {
      const exStart = blockCursor;
      const exEnd = blockCursor + rec.compositeBlocks.length;

      blockCursor = exEnd;
      if (rec.compositeBlocks.length === 0) continue;
      if (exEnd <= startBlockIdx || exStart > endBlockIdx) continue;

      if (rec.id === startHit.rec.id) {
        const lastIdx = exEnd - 1;
        const lastBlock = rec.compositeBlocks.at(-1);
        const lastPt = lastBlock
          ? lastTextPointInElement(lastBlock, [lastIdx])
          : null;

        if (!lastPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve trailing boundary of excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: start, focus: lastPt },
          text,
        });
      } else if (rec.id === endHit.rec.id) {
        const firstPt = firstTextPointInElement(rec.compositeBlocks[0], [
          exStart,
        ]);

        if (!firstPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve leading boundary of excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: firstPt, focus: end },
          text: '',
        });
      } else {
        const firstPt = firstTextPointInElement(rec.compositeBlocks[0], [
          exStart,
        ]);
        const lastBlock = rec.compositeBlocks.at(-1);
        const lastPt = lastBlock
          ? lastTextPointInElement(lastBlock, [exEnd - 1])
          : null;

        if (!firstPt || !lastPt) {
          return {
            ok: false,
            refusal: makeRefusal(
              'invalid-range',
              `Cannot resolve span of middle excerpt "${rec.id}".`,
              { docId: rec.docId, excerptId: rec.id }
            ),
          };
        }
        subEdits.push({
          range: { anchor: firstPt, focus: lastPt },
          text: '',
        });
      }
    }

    return { edits: subEdits, ok: true };
  };

  const replaceRangesImpl = (
    edits: readonly MultiBufferRangeEdit[],
    editOptions?: MultiBufferEditOptions,
    deferCompositeSync = false,
    dryRun = false
  ): MultiBufferEditResult => {
    const refuse = (refusal: MultiBufferEditRefusal): MultiBufferEditRefusal =>
      dryRun ? refusal : notifyRefusal(refusal);

    if (isDisposed()) {
      return refuse(makeRefusal('disposed', 'MultiBuffer has been disposed.'));
    }
    if (getTree().summary.blockCount === 0) {
      return refuse(
        makeRefusal('empty-buffer', 'MultiBuffer has no ready blocks to edit.')
      );
    }
    if (edits.length === 0) {
      return Object.freeze({ status: 'unchanged' as const });
    }

    const expandedEdits: MultiBufferRangeEdit[] = [];

    for (const edit of edits) {
      const partitioned = partitionCrossExcerptEdit(edit.range, edit.text);

      if (!partitioned.ok) {
        return refuse(partitioned.refusal);
      }
      for (const sub of partitioned.edits) {
        expandedEdits.push(sub);
      }
    }

    const resolved: CanonicalAnchorRange[] = [];
    const touchedExcerptIds = new Set<string>();

    for (const edit of expandedEdits) {
      const start = RangeApi.start(edit.range);
      const end = RangeApi.end(edit.range);
      const startLoc = mapCompositePointToSource(start);
      const endLoc = mapCompositePointToSource(end);

      if (!startLoc || !endLoc) {
        return refuse(
          makeRefusal(
            'invalid-range',
            'Edit range does not map to a valid visible source position.'
          )
        );
      }
      if (startLoc.excerpt.id !== endLoc.excerpt.id) {
        return refuse(
          makeRefusal(
            'cross-excerpt-boundary',
            'Edit cannot cross excerpt boundaries.'
          )
        );
      }

      const locator = idToLocator.get(startLoc.excerpt.id);
      const hit = locator ? getTree().getByKey(locator) : null;

      if (!hit || hit.item.status !== 'ready') {
        return refuse(
          makeRefusal(
            'excerpt-unavailable',
            `Excerpt "${startLoc.excerpt.id}" is not ready.`,
            { docId: startLoc.docId, excerptId: startLoc.excerpt.id }
          )
        );
      }
      if (!hit.item.writable) {
        return refuse(
          makeRefusal('read-only', `Excerpt "${hit.item.id}" is read-only.`, {
            docId: hit.item.docId,
            excerptId: hit.item.id,
          })
        );
      }

      const exStartBlock = hit.prefixSummary.blockCount;
      const localRange: Range = {
        anchor: {
          offset: start.offset,
          path: [start.path[0] - exStartBlock, ...start.path.slice(1)],
        },
        focus: {
          offset: end.offset,
          path: [end.path[0] - exStartBlock, ...end.path.slice(1)],
        },
      };

      resolved.push({
        docId: hit.item.docId,
        excerptId: hit.item.id,
        localRange,
        root: hit.item.root,
        sourceRange: {
          anchor: startLoc.sourcePoint,
          focus: endLoc.sourcePoint,
        },
        text: edit.text,
      });
      touchedExcerptIds.add(hit.item.id);
    }

    const byDocRoot = new Map<string, CanonicalAnchorRange[]>();

    for (const item of resolved) {
      const key = `${item.docId}\0${item.root}`;
      const list = byDocRoot.get(key) ?? [];

      list.push(item);
      byDocRoot.set(key, list);
    }

    for (const group of byDocRoot.values()) {
      const ascending = group
        .slice()
        .sort((a, b) => compareRangesByStart(a.sourceRange, b.sourceRange));

      for (let i = 1; i < ascending.length; i += 1) {
        if (
          rangesOverlap(ascending[i - 1].sourceRange, ascending[i].sourceRange)
        ) {
          const cur = ascending[i];

          return refuse(
            makeRefusal(
              'overlapping-edit',
              `Multiple ranges overlap the same canonical span in document "${cur.docId}".`,
              { docId: cur.docId, excerptId: cur.excerptId }
            )
          );
        }
      }
    }

    const txid = nextTxid(editOptions?.txid);
    const author = editOptions?.author ?? defaultAuthor;
    const origin = editOptions?.origin ?? defaultOrigin;
    const touchedDocIds = new Set<DocId>();
    const branch = createWorkspaceBranch(workspace);

    try {
      for (const group of byDocRoot.values()) {
        // Strict descending source order keeps earlier offsets stable across sequential lifts.
        const descending = group
          .slice()
          .sort((a, b) => compareRangesByStart(b.sourceRange, a.sourceRange));

        for (const item of descending) {
          const handleSnap = workspace.doc(item.docId).snapshot();

          if (handleSnap.status !== 'ready') {
            return refuse(
              makeRefusal(
                'excerpt-unavailable',
                `Document "${item.docId}" became unavailable.`,
                { docId: item.docId, excerptId: item.excerptId }
              )
            );
          }

          const sourceEditor = handleSnap.editor as unknown as Editor;
          const locator = idToLocator.get(item.excerptId);
          const rec = locator ? getTree().getByKey(locator)?.item : null;

          if (!rec || !rec.effectiveLens) {
            return refuse(
              makeRefusal(
                'excerpt-unavailable',
                `Excerpt "${item.excerptId}" is unavailable.`,
                { docId: item.docId, excerptId: item.excerptId }
              )
            );
          }

          const staged = branch.doc(item.docId);
          const stagedValue = (staged as unknown as Editor).read.value();

          let lifted: DocumentChange;

          try {
            lifted = applyLocalTextRangeEdit(
              rec,
              stagedValue,
              sourceEditor,
              item.localRange,
              item.text
            );
          } catch (error) {
            if (error instanceof EditorReadOnlyError) {
              return refuse(
                makeRefusal('read-only', error.message, {
                  docId: item.docId,
                  excerptId: item.excerptId,
                })
              );
            }
            if (error instanceof EditorLensError) {
              return refuse(
                makeRefusal('lens-denied', error.message, {
                  docId: item.docId,
                  excerptId: item.excerptId,
                  lensCode: error.code,
                })
              );
            }
            throw error;
          }

          if (!lifted.empty) {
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
            touchedDocIds.add(item.docId);
          }
        }
      }

      if (touchedDocIds.size === 0) {
        return Object.freeze({ status: 'unchanged' as const });
      }

      if (dryRun) {
        const preview = branch.merge({
          ...(author !== undefined ? { author } : {}),
          dryRun: true,
          origin,
          txid,
        });

        if (preview.status === 'unchanged') {
          return Object.freeze({ status: 'unchanged' as const });
        }
        if (preview.status === 'conflict') {
          return refuse(
            makeRefusal(
              'branch-conflict',
              `WorkspaceBranch merge conflicted on ${preview.conflicts.length} document(s).`,
              { docId: preview.conflicts[0].docId }
            )
          );
        }
        if (preview.status === 'blocked') {
          return refuse(
            makeRefusal('branch-blocked', preview.message, {
              ...(preview.docId !== undefined ? { docId: preview.docId } : {}),
            })
          );
        }

        return Object.freeze({
          docIds: Object.freeze([...touchedDocIds]),
          excerptIds: Object.freeze([...touchedExcerptIds]),
          status: 'committed' as const,
          txid,
        });
      }

      setActiveOwnMerge(true);
      let merged;

      try {
        merged = branch.merge({
          ...(author !== undefined ? { author } : {}),
          origin,
          txid,
        });
      } finally {
        setActiveOwnMerge(false);
      }

      if (merged.status === 'unchanged') {
        flushDeferredDeltas();

        return Object.freeze({ status: 'unchanged' as const });
      }
      if (merged.status === 'conflict') {
        flushDeferredDeltas();

        return refuse(
          makeRefusal(
            'branch-conflict',
            `WorkspaceBranch merge conflicted on ${merged.conflicts.length} document(s).`,
            { docId: merged.conflicts[0].docId }
          )
        );
      }
      if (merged.status === 'blocked') {
        flushDeferredDeltas();

        return refuse(
          makeRefusal('branch-blocked', merged.message, {
            ...(merged.docId !== undefined ? { docId: merged.docId } : {}),
          })
        );
      }

      reconcileDocIds(touchedDocIds, {
        deferCompositeSync,
        fromForeignDelta: false,
        preserveLiveCaret: false,
      });
      flushDeferredDeltas(touchedDocIds);

      return Object.freeze({
        docIds: Object.freeze([...touchedDocIds]),
        excerptIds: Object.freeze([...touchedExcerptIds]),
        status: 'committed' as const,
        txid,
      });
    } finally {
      branch.destroy();
    }
  };

  const v4Helpers = createMultiBufferV4EditHelpers(deps, replaceRangesImpl);

  return {
    ...v4Helpers,
    replaceRangesImpl,
  };
};
