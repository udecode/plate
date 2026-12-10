import { cloneJson } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  fractionalKeyBetween,
  fractionalKeysBetween,
} from '../../core/fractional-index';
import type { Editor, RootKey } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import type { EditorLens } from '../../interfaces/lens';
import { SumTree } from '../../layout/sum-tree';
import { WorkspaceError } from '../errors';
import type { DocId } from '../types';
import {
  type DocPinEntry,
  EMPTY_META,
  EXCERPT_TREE_MONOID,
  type ExcerptInput,
  type ExcerptRange,
  type ExcerptTreeSummary,
  type InternalExcerptRecord,
  type MultiBufferExcerpt,
  type MultiBufferExcerptPatch,
  resolveInputDoc,
  toPublicExcerpt,
  validateExcerptRange,
} from './multibuffer-helpers';
import type {
  MultiBufferProjector,
  MultiBufferRuntimeState,
} from './multibuffer-projection';
import type { MultiBufferReconciler } from './multibuffer-reconcile';

export const createMultiBufferExcerptOps = <
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor>,
  projector: MultiBufferProjector,
  reconciler: MultiBufferReconciler
) => {
  const retainDocRef = (docId: DocId): void => {
    const existing = state.docPins.get(docId);

    if (existing) {
      existing.refCount += 1;

      return;
    }

    if (!state.workspaceAlive) return;

    const handle = state.workspace.doc(docId);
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
      if (state.disposed) return;
      if (state.docPins.get(docId) !== entry) return;
      if (state.activeOwnMerge) {
        state.deferredDeltaDocIds.add(docId);

        return;
      }
      reconciler.reconcileDocIds([docId], { fromForeignDelta: true });
    });

    state.docPins.set(docId, entry);

    if (
      state.autoOpen &&
      handle.status() === 'idle' &&
      state.autoOpenedDocs.size < state.maxAutoOpen
    ) {
      state.autoOpenedDocs.add(docId);
      const gen = entry.generation;

      void state.workspace
        .open(docId, { signal: abortController.signal })
        .then(() => {
          if (state.disposed || !state.workspaceAlive) return;
          const current = state.docPins.get(docId);

          if (!current || current !== entry || current.generation !== gen) {
            return;
          }
          reconciler.reconcileDocIds([docId], { fromForeignDelta: false });
        })
        .catch(() => {
          // Expected when removed, disposed, or aborted before hydration settles.
        });
    }
  };

  const releaseDocRef = (docId: DocId): void => {
    const entry = state.docPins.get(docId);

    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount > 0) return;

    entry.generation += 1;
    entry.abortController.abort();
    entry.stopHandleSub();
    entry.releasePin();
    state.docPins.delete(docId);
    state.autoOpenedDocs.delete(docId);
  };

  const insertExcerptsImpl = (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ): readonly string[] => {
    if (state.disposed) {
      throw new WorkspaceError('destroyed', 'MultiBuffer has been disposed.');
    }
    if (inputs.length === 0) return Object.freeze([]);

    const currentCount = state.tree.size;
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
        if (state.idToLocator.has(input.id) || plannedIds.has(input.id)) {
          throw new WorkspaceError(
            'doc-exists',
            `Duplicate MultiBuffer excerpt ID "${input.id}".`
          );
        }
        ({ id } = input);
      } else {
        do {
          state.excerptIdSeq += 1;
          id = `ex-${state.excerptIdSeq}`;
        } while (state.idToLocator.has(id) || plannedIds.has(id));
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
      insertIdx > 0 ? (state.tree.getAt(insertIdx - 1)?.key ?? null) : null;
    const afterLocator =
      insertIdx < currentCount
        ? (state.tree.getAt(insertIdx)?.key ?? null)
        : null;
    const locators =
      prepared.length === 1
        ? [fractionalKeyBetween(beforeLocator, afterLocator)]
        : fractionalKeysBetween(beforeLocator, afterLocator, prepared.length);

    let nextTree = state.tree;
    const insertedIds: string[] = [];

    for (let i = 0; i < prepared.length; i += 1) {
      const spec = prepared[i];
      const locator = locators[i];

      retainDocRef(spec.docId);

      let docExcerpts = state.docToExcerptIds.get(spec.docId);

      if (!docExcerpts) {
        docExcerpts = new Set();
        state.docToExcerptIds.set(spec.docId, docExcerpts);
      }
      docExcerpts.add(spec.id);
      state.idToLocator.set(spec.id, locator);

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
      const projectedRecord = projector.projectExcerptRecord(baseRecord);

      nextTree = nextTree.insert(locator, projectedRecord);
      insertedIds.push(spec.id);
    }

    state.tree = nextTree;
    reconciler.reconcileCompositeEditor({ preserveLiveCaret: true });
    projector.emitChange();

    return Object.freeze(insertedIds);
  };

  const removeExcerptsImpl = (ids: readonly string[]): number => {
    if (state.disposed || ids.length === 0) return 0;

    let removed = 0;
    let nextTree = state.tree;

    for (const id of ids) {
      const locator = state.idToLocator.get(id);

      if (!locator) continue;
      const hit = nextTree.getByKey(locator);

      if (!hit) {
        state.idToLocator.delete(id);
        continue;
      }

      const rec = hit.item;

      projector.unregisterExcerptCompositeIds(rec);
      nextTree = nextTree.removeByKey(locator);
      state.idToLocator.delete(id);

      const docSet = state.docToExcerptIds.get(rec.docId);

      if (docSet) {
        docSet.delete(id);
        if (docSet.size === 0) {
          state.docToExcerptIds.delete(rec.docId);
        }
      }
      releaseDocRef(rec.docId);
      removed += 1;
    }

    if (removed > 0) {
      state.tree = nextTree;
      reconciler.reconcileCompositeEditor({ preserveLiveCaret: true });
      projector.emitChange();
    }

    return removed;
  };

  const setExcerptsImpl = (
    inputs: readonly ExcerptInput[]
  ): readonly string[] => {
    if (state.disposed) {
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
          state.excerptIdSeq += 1;
          id = `ex-${state.excerptIdSeq}`;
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

    const oldEntries = state.tree.toArray();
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
        const projected = projector.projectExcerptRecord(rawRecord);

        projectedRecords.push({ locator, record: projected, spec });
      }
    } catch (error) {
      for (const { record } of projectedRecords) {
        projector.unregisterExcerptCompositeIds(record);
      }
      for (const docId of retainedNew) {
        releaseDocRef(docId);
      }
      throw error;
    }

    for (const entry of oldEntries) {
      projector.unregisterExcerptCompositeIds(entry.item);
    }
    state.idToLocator.clear();
    state.docToExcerptIds.clear();
    let nextTree: SumTree<InternalExcerptRecord, ExcerptTreeSummary> =
      SumTree.empty(EXCERPT_TREE_MONOID);
    const createdIds: string[] = [];

    for (const { locator, record, spec } of projectedRecords) {
      nextTree = nextTree.insert(locator, record);
      state.idToLocator.set(spec.id, locator);

      let set = state.docToExcerptIds.get(spec.docId);

      if (!set) {
        set = new Set();
        state.docToExcerptIds.set(spec.docId, set);
      }
      set.add(spec.id);
      createdIds.push(spec.id);
    }

    state.tree = nextTree;
    for (const oldDocId of oldDocIds) {
      releaseDocRef(oldDocId);
    }

    reconciler.reconcileCompositeEditor({ preserveLiveCaret: true });
    projector.emitChange();

    return Object.freeze(createdIds);
  };

  const updateExcerptImpl = (
    id: string,
    patch: MultiBufferExcerptPatch
  ): MultiBufferExcerpt | null => {
    if (state.disposed) return null;
    const locator = state.idToLocator.get(id);

    if (!locator) return null;
    const existing = state.tree.getByKey(locator);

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

    const projected = projector.projectExcerptRecord(updatedBase);

    state.tree = state.tree.updateByKey(locator, () => projected);
    reconciler.reconcileCompositeEditor({ preserveLiveCaret: true });
    projector.emitChange();

    const hit = state.tree.getByKey(locator);

    return hit
      ? toPublicExcerpt(hit.item, hit.index, hit.prefixSummary.blockCount)
      : null;
  };

  const expandExcerptImpl = (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ): MultiBufferExcerpt | null => {
    if (state.disposed) return null;
    const locator = state.idToLocator.get(id);

    if (!locator) return null;
    const hit = state.tree.getByKey(locator);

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

  return {
    expandExcerptImpl,
    insertExcerptsImpl,
    removeExcerptsImpl,
    setExcerptsImpl,
    updateExcerptImpl,
  };
};
