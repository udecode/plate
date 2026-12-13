import { withAuthoredPreLiftedProposal } from '../../core/authored-runtime';
import {
  type DocumentChange,
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  getV4Steps,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { V4Step } from '../../core/change/v4/types';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { liftLensChange } from '../../core/lens-change-project';
import {
  isEditorDryRun,
  registerEditorMergeBoundaryGuard,
} from '../../core/owner-store';
import {
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
} from '../../core/record-commit-enforcement';
import { EditorReadOnlyError, EditorRefusalError } from '../../core/refusal';
import { getChildList } from '../../core/state-live-queries';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { ElementApi } from '../../interfaces/element';
import {
  EditorLensError,
  type EditorLensErrorCode,
} from '../../interfaces/lens';
import { createWorkspaceBranch } from '../history/workspace-branch';
import type { DocId } from '../types';
import {
  AROUND_RECONCILE_ANNOTATION,
  collectAllIdsInDoc,
  COMMAND_OWNER_ANNOTATION,
  type ExcerptRange,
  getElementId,
  type InternalExcerptRecord,
  type MultiBufferRefusalReason,
} from './multibuffer-helpers';
import type {
  MultiBufferProjector,
  MultiBufferRuntimeState,
} from './multibuffer-projection';
import type { MultiBufferReconciler } from './multibuffer-reconcile';

type MultiBufferGuardEditHelpers = Readonly<{
  remapV4StepsForExcerpt: (
    steps: readonly V4Step[],
    rec: InternalExcerptRecord,
    exStartBlock: number,
    newIdMap: Map<string, string>,
    existingSourceIds: Set<string>
  ) => V4Step[];
  resolveStepOwnerExcerptIds: (
    steps: readonly V4Step[],
    beforeDoc: EditorDocumentValue,
    commandOwnerExcerptId?: string
  ) => Readonly<{
    boundaryError: boolean;
    excerptIds: Set<string>;
  }>;
}>;

export const registerMultiBufferGuards = <
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor>,
  projector: MultiBufferProjector,
  reconciler: MultiBufferReconciler,
  editHelpers: MultiBufferGuardEditHelpers
) => {
  const { compositeEditor } = state;

  // Resolve excerpt ownership from live draft block IDs so compound transactions
  // that shift indices (remove + merge, or split + merge) check real draft boundaries.
  const resolveDraftBlockExcerptId = (blockIdx: number): string | null => {
    if (blockIdx < 0) return null;
    const draftChildren = getChildList(compositeEditor);
    const block = draftChildren.at(blockIdx);
    const id =
      block && ElementApi.isElement(block) ? getElementId(block) : null;

    return id ? (state.compositeIdOwner.get(id)?.excerptId ?? null) : null;
  };

  // Enforce cross-excerpt merge refusal directly inside mergeNodes and collapsed
  // empty-block delete fast-paths before removesPrev can delete another excerpt's block.
  const stopMergeGuard = registerEditorMergeBoundaryGuard(
    compositeEditor,
    (prevPath, nextPath) => {
      if (state.reconcilingComposite) return;
      const prevExcerptId = resolveDraftBlockExcerptId(prevPath[0] ?? -1);
      const nextExcerptId = resolveDraftBlockExcerptId(nextPath[0] ?? -1);

      if (prevExcerptId && nextExcerptId && prevExcerptId !== nextExcerptId) {
        const nextLocator = state.idToLocator.get(nextExcerptId);
        const nextHit = nextLocator ? state.tree.getByKey(nextLocator) : null;
        const refusal = projector.makeRefusal(
          'cross-excerpt-boundary',
          `Cannot merge across excerpt boundary between "${prevExcerptId}" and "${nextExcerptId}".`,
          {
            ...(nextHit ? { docId: nextHit.item.docId } : {}),
            excerptId: nextExcerptId,
          }
        );

        if (!isEditorDryRun(compositeEditor)) {
          projector.notifyRefusal(refusal);
        }
        throw new EditorRefusalError(refusal, refusal.message);
      }
    }
  );

  const createRefusalError = (
    dryRun: boolean,
    reason: MultiBufferRefusalReason,
    message: string,
    extra?: Readonly<{
      docId?: DocId;
      excerptId?: string;
      lensCode?: EditorLensErrorCode;
    }>
  ): EditorRefusalError => {
    const raw = projector.makeRefusal(reason, message, extra);
    const refusal = dryRun ? raw : projector.notifyRefusal(raw);

    return new EditorRefusalError(refusal, refusal.message);
  };

  const applyDirectCompositeEdit = (
    ctx: Readonly<{
      before: EditorDocumentValue;
      change: DocumentChange;
      commit: Readonly<{ annotations: Readonly<Record<string, unknown>> }>;
    }>,
    dryRun: boolean
  ): (() => void) | undefined => {
    if (state.disposed) {
      throw createRefusalError(
        dryRun,
        'disposed',
        'MultiBuffer has been disposed.'
      );
    }
    if (state.tree.summary.blockCount === 0) {
      throw createRefusalError(
        dryRun,
        'empty-buffer',
        'MultiBuffer has no ready blocks to edit.'
      );
    }

    const steps = getV4Steps(ctx.change);

    if (!steps) {
      throw createRefusalError(
        dryRun,
        'invalid-range',
        'Direct edit could not be represented as V4 steps.'
      );
    }

    const commandOwnerId = ctx.commit.annotations[
      COMMAND_OWNER_ANNOTATION.key
    ] as string | undefined;
    const { boundaryError, excerptIds } =
      editHelpers.resolveStepOwnerExcerptIds(steps, ctx.before, commandOwnerId);

    if (boundaryError || excerptIds.size > 1) {
      throw createRefusalError(
        dryRun,
        'cross-excerpt-boundary',
        'Direct edit cannot cross or join across excerpt boundaries.'
      );
    }
    if (excerptIds.size === 0) {
      throw createRefusalError(
        dryRun,
        'invalid-range',
        'Edit target does not resolve to any excerpt.'
      );
    }

    const [excerptId] = excerptIds;
    const locator = state.idToLocator.get(excerptId);
    const hit = locator ? state.tree.getByKey(locator) : null;
    const effectiveLens = hit?.item.effectiveLens ?? null;

    if (!hit || hit.item.status !== 'ready' || !effectiveLens) {
      throw createRefusalError(
        dryRun,
        'excerpt-unavailable',
        `Excerpt "${excerptId}" is not ready.`,
        { ...(hit ? { docId: hit.item.docId } : {}), excerptId }
      );
    }

    const rec = hit.item;

    if (!rec.writable) {
      throw createRefusalError(
        dryRun,
        'read-only',
        `Excerpt "${rec.id}" is read-only.`,
        {
          docId: rec.docId,
          excerptId: rec.id,
        }
      );
    }

    const handleSnap = state.workspace.doc(rec.docId).snapshot();

    if (handleSnap.status !== 'ready') {
      throw createRefusalError(
        dryRun,
        'excerpt-unavailable',
        `Document "${rec.docId}" is not ready.`,
        { docId: rec.docId, excerptId: rec.id }
      );
    }

    const sourceEditor = handleSnap.editor as unknown as Editor;
    const baseDoc = sourceEditor.read.value();
    const existingSourceIds = collectAllIdsInDoc(baseDoc);
    const newIdMap = new Map<string, string>();
    const remappedSteps = editHelpers.remapV4StepsForExcerpt(
      steps,
      rec,
      hit.prefixSummary.blockCount,
      newIdMap,
      existingSourceIds
    );
    const localChange = createV4DocumentChange(remappedSteps, {
      authoritative: hasAuthoritativeV4Source(ctx.change),
    });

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
      if (error instanceof EditorReadOnlyError) {
        throw createRefusalError(dryRun, 'read-only', error.message, {
          docId: rec.docId,
          excerptId: rec.id,
        });
      }
      if (error instanceof EditorLensError) {
        throw createRefusalError(dryRun, 'lens-denied', error.message, {
          docId: rec.docId,
          excerptId: rec.id,
          lensCode: error.code,
        });
      }
      throw error;
    }

    if (lifted.empty) return undefined;

    const branch = createWorkspaceBranch(state.workspace);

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

      let merged;

      if (dryRun) {
        merged = branch.merge({
          ...(state.defaultAuthor !== undefined
            ? { author: state.defaultAuthor }
            : {}),
          dryRun: true,
          origin: state.defaultOrigin,
        });
      } else {
        const txid = projector.nextTxid();

        state.activeOwnMerge = true;
        try {
          merged = branch.merge({
            ...(state.defaultAuthor !== undefined
              ? { author: state.defaultAuthor }
              : {}),
            origin: state.defaultOrigin,
            txid,
          });
        } finally {
          state.activeOwnMerge = false;
        }
      }

      if (merged.status === 'conflict') {
        if (!dryRun) reconciler.flushDeferredDeltas();
        throw createRefusalError(
          dryRun,
          'branch-conflict',
          `WorkspaceBranch merge conflicted on "${rec.docId}".`,
          { docId: rec.docId, excerptId: rec.id }
        );
      }
      if (merged.status === 'blocked') {
        if (!dryRun) reconciler.flushDeferredDeltas();
        throw createRefusalError(dryRun, 'branch-blocked', merged.message, {
          docId: merged.docId ?? rec.docId,
          excerptId: rec.id,
        });
      }
    } finally {
      branch.destroy();
    }

    if (dryRun) return undefined;

    // Preserve composite NodeKeys on newly split/inserted blocks by recording
    // (compositeId <-> canonicalId) in the excerpt's bijective table.
    for (const [compositeId, canonicalId] of newIdMap) {
      rec.sourceToComposite.set(canonicalId, compositeId);
      rec.compositeToSource.set(compositeId, canonicalId);
      state.compositeIdOwner.set(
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

        state.tree = state.tree.updateByKey(rec.locator, (prev) => ({
          ...prev,
          range: evolvedRange,
        }));
      }
    }

    const committedDocId = rec.docId;

    return () => {
      reconciler.reconcileDocIds([committedDocId], {
        fromForeignDelta: false,
        preserveLiveCaret: true,
      });
      reconciler.flushDeferredDeltas(new Set([committedDocId]));
    };
  };

  // Validate dry-run editor.can() probes against MultiBuffer admission rules
  // without mutating Workspace docs or emitting onEditRefused.
  const stopAdmissionCheck = registerEditorAdmissionCheck(
    compositeEditor,
    (ctx) => {
      if (!isEditorDryRun(compositeEditor) || state.reconcilingComposite) {
        return;
      }
      if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
        return;
      }
      if (ctx.change.empty) return;
      applyDirectCompositeEdit(ctx, true);
    }
  );

  // Register pre-publication transaction guard so EVERY direct editor.update()
  // or native input mutation settles atomically into WorkspaceBranch BEFORE
  // publishing to the composite editor (rolling back cleanly via EditorRefusalError).
  const stopGuard = registerEditorTransactionGuard(compositeEditor, (ctx) => {
    if (state.reconcilingComposite) return undefined;
    if (ctx.commit.annotations[AROUND_RECONCILE_ANNOTATION.key] === true) {
      const expectedBlocks = reconciler.buildCompositeChildren();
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
        throw createRefusalError(
          false,
          'cross-excerpt-boundary',
          'Cannot mix additional composite edits in the same transaction as a cross-excerpt or multi-cursor command.'
        );
      }

      return () => {
        reconciler.syncCompositeIdsFromEditor();
        projector.emitChange();
      };
    }

    if (ctx.change.empty) {
      return () => {
        projector.emitChange();
      };
    }

    return applyDirectCompositeEdit(ctx, false);
  });

  return {
    stopAdmissionCheck,
    stopGuard,
    stopMergeGuard,
  };
};
