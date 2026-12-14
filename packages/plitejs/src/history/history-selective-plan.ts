import {
  DocumentChange,
  type Editor,
  type EditorDocumentValue,
  type EditorEffect,
  type HistoryMissingParentPolicy,
  type HistoryRevertTarget,
  type HistoryScopeFilter,
  type RootKey,
  type Value,
} from '..';
import {
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getV4Steps,
} from '../core/change/document-change';
import { extractV4Between } from '../core/change/v4/extract';
import { gridSchemaSpecOf } from '../core/change/v4/grid';
import { getEditorDocumentValue } from '../core/document-revisions';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import type { EditorHistoryHeadRoots } from '../core/owner-store';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { getEffectTypeRuntime } from '../core/state-handles';
import { lookupElementId } from '../core/unique-directory';
import { countCoreWork } from '../core/work';
import { getKernelLensSession } from '../kernel/editor-kernel';
import { isHistoryEntryConfinedToLens } from './history-confinement';
import { isRedoFrozen } from './history-first-write';
import { historyReplaySchemaOf } from './history-replay';
import {
  buildInitialSelectiveForwards,
  cancelSelectiveForwardDiamond,
  hasOrphanedVerdictDrop,
  matchesRevertTarget,
  rebaseSalvagedRefusalChange,
  rebaseSelectiveEntryToHead,
  type SelectiveForwardStep,
  stepsOfChange,
} from './history-selective';
import { resolveHistoryStackEntries } from './history-selective-state';
import {
  peekHistoryEntry,
  type ResolvedHistoryEntry,
  withPublishedHistoryState,
} from './history-state';
import {
  historyRefusalOf,
  matchesHistoryScopeFilter,
  stepAttributionOf,
} from './history-step-id';
import {
  HEAD_ROOTS,
  type HistoryAction,
  hasScopeFilter,
  keptHistoryChange,
} from './history-tokens';

const rootsOfChange = (change: DocumentChange): readonly RootKey[] =>
  Object.freeze(
    [
      ...new Set([
        ...getInternalDocumentChangeRootKeys(change),
        ...change.deleteRoots,
      ]),
    ].filter((root) => !change.createRoots.has(root))
  );

export type SelectiveEntryResolution =
  | Readonly<{
      change: DocumentChange;
      missingParents: readonly string[];
      ok: true;
      stillMissing: readonly string[];
    }>
  | Readonly<{
      missingParents: readonly string[];
      ok: false;
      reason: string;
    }>;

/**
 * Single authority resolving one selective history entry against `simDoc`,
 * handling preserved refusals, salvaged refusal rebasing, and head rebasing.
 */
export const resolveSelectiveEntryChange = ({
  effectiveForwards,
  entries,
  extraForward = [],
  index,
  isSetValued,
  mode,
  owner,
  simDoc,
}: Readonly<{
  effectiveForwards?: Array<SelectiveForwardStep | null>;
  entries: ReadonlyArray<ResolvedHistoryEntry<Value>>;
  extraForward?: readonly SelectiveForwardStep[];
  index: number;
  isSetValued: ReturnType<typeof historyReplaySchemaOf>['isSetValued'];
  mode: HistoryMissingParentPolicy;
  owner: Editor;
  simDoc: EditorDocumentValue;
}>): SelectiveEntryResolution => {
  const entry = entries[index];
  const preservedRefusal = historyRefusalOf(entry.batch);
  const stillMissing = preservedRefusal
    ? preservedRefusal.missingParents.filter(
        (id) => lookupElementId(owner, id) === null
      )
    : [];

  if (preservedRefusal?.reason === 'root-content-diverged') {
    return {
      missingParents: [],
      ok: false,
      reason: preservedRefusal.reason,
    };
  }
  if (preservedRefusal && stillMissing.length > 0 && mode === 'block') {
    return {
      missingParents: stillMissing,
      ok: false,
      reason: preservedRefusal.reason,
    };
  }
  if (preservedRefusal && stillMissing.length > 0 && entry.batch.change.empty) {
    return {
      change: DocumentChange.empty,
      missingParents: stillMissing,
      ok: true,
      stillMissing,
    };
  }

  const gridSpec = gridSchemaSpecOf(getCompiledEditorSchema(owner));
  const rebased =
    preservedRefusal &&
    stillMissing.length === 0 &&
    preservedRefusal.salvagedBase &&
    preservedRefusal.salvagedChange
      ? rebaseSalvagedRefusalChange(
          preservedRefusal.salvagedBase,
          preservedRefusal.salvagedChange,
          simDoc,
          isSetValued,
          mode
        )
      : rebaseSelectiveEntryToHead(entries, index, simDoc, isSetValued, mode, {
          effectiveForwards,
          extraForwardChanges: extraForward,
          gridSpec,
          hasPreservedRefusal: Boolean(
            preservedRefusal && stillMissing.length > 0
          ),
        });

  const mergedMissing =
    stillMissing.length > 0
      ? [...new Set([...stillMissing, ...rebased.missingParents])]
      : rebased.missingParents;

  if (!rebased.ok) {
    return {
      missingParents: mergedMissing,
      ok: false,
      reason: rebased.reason,
    };
  }

  return {
    change: rebased.change,
    missingParents: mergedMissing,
    ok: true,
    stillMissing,
  };
};

export type SelectiveRevertSimulation =
  | Readonly<{
      allMissing: ReadonlySet<string>;
      collectedEffects: readonly EditorEffect[];
      netChange: DocumentChange;
      ok: true;
      roots: readonly RootKey[];
      simDoc: EditorDocumentValue;
    }>
  | Readonly<{
      missingParents: readonly string[];
      ok: false;
      reason: string;
    }>;

/**
 * Shared multi-entry forward simulation loop for both `readRevertRoots` and
 * `revertEntries`, keeping diamond cancellation and step accumulation in lockstep.
 */
export const simulateSelectiveRevert = ({
  currentDoc,
  editor,
  entries,
  isSetValued,
  matchedIndices,
  mode,
  owner,
  useDirectV4Extract = false,
}: Readonly<{
  currentDoc: EditorDocumentValue;
  editor: Editor;
  entries: ReadonlyArray<ResolvedHistoryEntry<Value>>;
  isSetValued: ReturnType<typeof historyReplaySchemaOf>['isSetValued'];
  matchedIndices: readonly number[];
  mode: HistoryMissingParentPolicy;
  owner: Editor;
  useDirectV4Extract?: boolean;
}>): SelectiveRevertSimulation => {
  let simDoc = currentDoc;
  let netChange = DocumentChange.empty;
  const maxMatchedIndex = matchedIndices.at(-1) ?? 0;
  const effectiveForwards =
    matchedIndices.length > 1
      ? buildInitialSelectiveForwards(entries, maxMatchedIndex, isSetValued)
      : undefined;

  if (effectiveForwards === null) {
    return { missingParents: [], ok: false, reason: 'rebase-failed' };
  }

  const extraForward: SelectiveForwardStep[] = [];
  const allMissing = new Set<string>();
  const collectedEffects: EditorEffect[] = [];
  const roots = new Set<RootKey>();

  for (const index of matchedIndices) {
    const entry = entries[index];
    const resolved = resolveSelectiveEntryChange({
      effectiveForwards,
      entries,
      extraForward,
      index,
      isSetValued,
      mode,
      owner,
      simDoc,
    });

    if (!resolved.ok) {
      const mergedMissing = [
        ...new Set([...allMissing, ...resolved.missingParents]),
      ];

      return {
        missingParents: mergedMissing,
        ok: false,
        reason: resolved.reason,
      };
    }

    for (const missing of resolved.missingParents) allMissing.add(missing);
    for (const effect of entry.batch.effects) collectedEffects.push(effect);

    const stepChange = keptHistoryChange(editor, resolved.change);

    for (const root of rootsOfChange(stepChange)) {
      roots.add(root);
    }

    if (!stepChange.empty) {
      const nextSimDoc = stepChange.apply(simDoc);

      if (matchedIndices.length > 1) {
        const diamondCancelled =
          effectiveForwards &&
          resolved.missingParents.length === 0 &&
          resolved.stillMissing.length === 0 &&
          cancelSelectiveForwardDiamond(
            effectiveForwards,
            extraForward,
            index,
            entry,
            nextSimDoc,
            isSetValued,
            keptHistoryChange(editor, entry.batch.change),
            getInternalDocumentChangeRecords(stepChange),
            gridSchemaSpecOf(getCompiledEditorSchema(owner))
          );

        if (!diamondCancelled) {
          const stepSteps = useDirectV4Extract
            ? (getV4Steps(stepChange) ??
              extractV4Between(simDoc, nextSimDoc, { isSetValued }))
            : (stepsOfChange(simDoc, stepChange, isSetValued) ?? []);
          const stepRecords = getInternalDocumentChangeRecords(stepChange);

          extraForward.push({
            after: nextSimDoc,
            base: simDoc,
            ...(stepRecords.size > 0 ? { records: stepRecords } : {}),
            steps: stepSteps,
          });
        }
      }
      netChange = netChange.empty
        ? stepChange
        : netChange.compose(stepChange, currentDoc);
      simDoc = nextSimDoc;
    }
  }

  return {
    allMissing,
    collectedEffects,
    netChange,
    ok: true,
    roots: [...roots],
    simDoc,
  };
};

export const readHeadRoots = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  filter?: HistoryScopeFilter,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  withPublishedHistoryState(editor, () => {
    if (direction === 'redo' && isRedoFrozen(editor)) return null;

    const lensSession = getKernelLensSession(editor);

    if (!hasScopeFilter(filter) && onMissingParent === undefined) {
      let entry: ReturnType<typeof peekHistoryEntry>;

      try {
        entry = peekHistoryEntry(
          editor,
          direction === 'undo' ? 'undos' : 'redos'
        );
      } catch {
        return 'broken';
      }
      if (!entry) return null;
      if (
        lensSession &&
        !isHistoryEntryConfinedToLens(editor, lensSession, entry)
      ) {
        return null;
      }

      const known = HEAD_ROOTS.get(entry.batch);

      if (known) return known;
      countCoreWork('historyHeadRootReads');
      const roots = rootsOfChange(entry.batch.change);

      HEAD_ROOTS.set(entry.batch, roots);

      return roots;
    }

    const owner = getEditorRuntimeOwner(editor);
    const stack = direction === 'undo' ? 'undos' : 'redos';

    let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

    try {
      ({ entries } = resolveHistoryStackEntries(owner, stack));
    } catch {
      return 'broken';
    }

    const targetIndex = entries.findIndex(
      (entry) =>
        matchesHistoryScopeFilter(stepAttributionOf(entry.identity), filter) &&
        (!lensSession ||
          isHistoryEntryConfinedToLens(editor, lensSession, entry))
    );

    if (targetIndex === -1) return null;

    const targetEntry = entries[targetIndex];
    const preservedRefusal = historyRefusalOf(targetEntry.batch);
    const mode = onMissingParent ?? 'block';
    const schema = historyReplaySchemaOf(owner);
    const orphanedHeadVerdict =
      targetIndex === 0 &&
      hasOrphanedVerdictDrop(
        targetEntry.base,
        targetEntry.batch.change,
        schema.isSetValued
      );

    if (
      targetIndex === 0 &&
      !preservedRefusal &&
      !orphanedHeadVerdict &&
      onMissingParent === undefined
    ) {
      const known = HEAD_ROOTS.get(targetEntry.batch);

      if (known) return known;
      countCoreWork('historyHeadRootReads');
      const roots = rootsOfChange(targetEntry.batch.change);

      HEAD_ROOTS.set(targetEntry.batch, roots);

      return roots;
    }

    try {
      const resolved = resolveSelectiveEntryChange({
        entries,
        index: targetIndex,
        isSetValued: schema.isSetValued,
        mode,
        owner,
        simDoc: getEditorDocumentValue(owner),
      });

      if (!resolved.ok) return null;

      return rootsOfChange(keptHistoryChange(owner, resolved.change));
    } catch {
      return 'broken';
    }
  });

export const readRevertRoots = (
  editor: Editor,
  target: HistoryRevertTarget,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  withPublishedHistoryState(editor, () => {
    const owner = getEditorRuntimeOwner(editor);

    let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

    try {
      ({ entries } = resolveHistoryStackEntries(owner, 'undos'));
    } catch {
      return 'broken';
    }

    const matchedIndices: number[] = [];

    for (let i = 0; i < entries.length; i += 1) {
      if (matchesRevertTarget(entries[i], target)) {
        matchedIndices.push(i);
      }
    }

    if (matchedIndices.length === 0) return null;

    const lensSession = getKernelLensSession(editor);

    for (const index of matchedIndices) {
      if (
        lensSession &&
        !isHistoryEntryConfinedToLens(editor, lensSession, entries[index])
      ) {
        return 'blocked';
      }
      if (
        entries[index].batch.effects.some(
          (effect) => getEffectTypeRuntime(effect.type).history === 'session'
        )
      ) {
        return 'blocked';
      }
    }

    const mode = onMissingParent ?? 'block';
    const currentDoc = getEditorDocumentValue(owner);
    const schema = historyReplaySchemaOf(owner);

    try {
      const simulated = simulateSelectiveRevert({
        currentDoc,
        editor: owner,
        entries,
        isSetValued: schema.isSetValued,
        matchedIndices,
        mode,
        owner,
      });

      return simulated.ok ? [...simulated.roots] : 'blocked';
    } catch {
      return 'broken';
    }
  });
