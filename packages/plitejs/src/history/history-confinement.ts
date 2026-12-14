import { getInternalDocumentChangeRootKeys } from '../core/change/document-change';
import type { DocumentChange } from '../core/document-change';
import { getEditorDocumentValue } from '../core/document-revisions';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import type { LensSession } from '../core/lens-runtime';
import { getEditorSessionRecords } from '../core/owner-store';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { getEffectTypeRuntime } from '../core/state-handles';
import { lookupElementId } from '../core/unique-directory';
import type {
  AnyEditor,
  EditorDocumentValue,
  EditorEffect,
  Value,
} from '../interfaces/editor';
import { getKernelLensSession } from '../kernel/editor-kernel';
import type { Batch } from './history';
import { isSessionStepAllowedInScope } from './history-owners';

const hasSessionEffect = (effects: readonly EditorEffect[]): boolean =>
  effects.some(
    (effect) => getEffectTypeRuntime(effect.type).history === 'session'
  );

/**
 * Check whether an entry's effects are permitted under `lensSession`.
 * Non-passthrough lenses reject all effects; passthrough lenses also require
 * session steps to belong to the caller's scope.
 */
export const isHistoryEffectsConfinedToLens = (
  editor: AnyEditor,
  lensSession: LensSession,
  effects: readonly EditorEffect[],
  stepIdentity?: object
): boolean => {
  if (effects.length === 0) return true;
  if (lensSession.getStateFieldsPolicy() !== 'passthrough') return false;
  if (
    stepIdentity !== undefined &&
    hasSessionEffect(effects) &&
    !isSessionStepAllowedInScope(editor, stepIdentity)
  ) {
    return false;
  }

  return true;
};

/** Check whether a canonical document change stays strictly confined to `lensSession`. */
export const isHistoryChangeConfinedToLens = (
  owner: AnyEditor,
  lensSession: LensSession,
  beforeDoc: EditorDocumentValue,
  afterDoc: EditorDocumentValue,
  change: DocumentChange
): boolean => {
  if (change.empty) return true;
  const currentSession = getEditorSessionRecords(owner);

  return lensSession.isCanonicalChangeConfined(
    beforeDoc,
    afterDoc,
    currentSession,
    currentSession,
    change
  );
};

const readDocRootChildren = (
  doc: EditorDocumentValue,
  root: string
): readonly unknown[] => {
  if (root === MAIN_ROOT_KEY) return doc.children;

  return doc.roots && Object.hasOwn(doc.roots, root)
    ? (doc.roots[root] ?? [])
    : [];
};

/**
 * Verify that any top-level block changed between `baseDoc` and `candidateBase`
 * that still exists in `currentDoc` remains visible under `lensSession` today
 * (catching blocks reclassified from public to restricted after the edit).
 */
const areTouchedBlocksStillVisibleInCurrentDoc = (
  owner: AnyEditor,
  lensSession: LensSession,
  baseDoc: EditorDocumentValue,
  candidateBase: EditorDocumentValue,
  change: DocumentChange
): boolean => {
  const currentProjection = lensSession.projectCurrent('stored');
  const touchedRoots = getInternalDocumentChangeRootKeys(change);

  for (const root of touchedRoots) {
    const beforeBlocks = readDocRootChildren(baseDoc, root);
    const afterBlocks = readDocRootChildren(candidateBase, root);
    const beforeById = new Map<string, unknown>();

    for (const block of beforeBlocks) {
      const id = (block as { id?: unknown } | null)?.id;

      if (typeof id === 'string') beforeById.set(id, block);
    }

    const afterById = new Map<string, unknown>();

    for (const block of afterBlocks) {
      const id = (block as { id?: unknown } | null)?.id;

      if (typeof id === 'string') afterById.set(id, block);
    }

    for (const [id, beforeBlock] of beforeById) {
      if (afterById.get(id) === beforeBlock) continue;

      const currentLoc = lookupElementId(owner, id);

      if (
        currentLoc &&
        lensSession.mapCanonicalPathToView(
          currentLoc.path,
          currentLoc.root,
          currentProjection
        ) === null
      ) {
        return false;
      }
    }

    for (const [id, afterBlock] of afterById) {
      if (beforeById.has(id) && beforeById.get(id) === afterBlock) continue;

      const currentLoc = lookupElementId(owner, id);

      if (
        currentLoc &&
        lensSession.mapCanonicalPathToView(
          currentLoc.path,
          currentLoc.root,
          currentProjection
        ) === null
      ) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Single lens-confinement predicate shared across `read()`, `entries()`,
 * `hasUndo()`/`hasRedo()`, `readHeadRoots()`, and selective replay.
 */
export const isHistoryEntryConfinedToLens = (
  editor: AnyEditor,
  lensSession: LensSession,
  entry: Readonly<{
    base: EditorDocumentValue;
    batch: Batch;
    identity: object;
  }>
): boolean => {
  if (
    !isHistoryEffectsConfinedToLens(
      editor,
      lensSession,
      entry.batch.effects,
      entry.identity
    )
  ) {
    return false;
  }
  if (entry.batch.change.empty) return true;

  const owner = getEditorRuntimeOwner(editor);

  try {
    const currentDoc = getEditorDocumentValue(owner);
    const baseDoc = entry.base;
    const candidateBase = entry.batch.change.apply(baseDoc);

    if (
      !isHistoryChangeConfinedToLens(
        owner,
        lensSession,
        baseDoc,
        candidateBase,
        entry.batch.change
      )
    ) {
      return false;
    }

    if (baseDoc !== currentDoc) {
      return areTouchedBlocksStillVisibleInCurrentDoc(
        owner,
        lensSession,
        baseDoc,
        candidateBase,
        entry.batch.change
      );
    }

    return true;
  } catch {
    return false;
  }
};

/**
 * Return the pending replay direction visible to `editor`. A lens sees a
 * pending replay only when the claimed step belongs to its own scope.
 */
export const readVisiblePendingDirection = (
  editor: AnyEditor,
  pending: Readonly<{ direction: 'redo' | 'undo'; identity: object }> | null
): 'redo' | 'undo' | null => {
  if (!pending) return null;
  if (!getKernelLensSession(editor)) return pending.direction;

  return isSessionStepAllowedInScope(editor, pending.identity)
    ? pending.direction
    : null;
};

/** Build the frozen empty lens-confined history view matching `lens.read.history()`. */
export const createEmptyLensHistory = <V extends Value>(
  owner: AnyEditor,
  lensSession: LensSession
) =>
  Object.freeze({
    redos: Object.freeze([] as ReadonlyArray<Batch<V>>),
    revision: lensSession.getProjectionRevision(),
    schema: owner.read.schema.identity(),
    undos: Object.freeze([] as ReadonlyArray<Batch<V>>),
  });
