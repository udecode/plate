import {
  DocumentChange,
  type Editor,
  type EditorDocumentValue,
  type EditorEffectType,
  type EditorSchemaIdentity,
  type SnapshotInput,
  type Value,
} from '..';
import {
  bindV4DocumentChange,
  createV4DocumentChange,
  documentChangeWritesOnlyElementProperties,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
  mapDocumentChangeRecordSteps,
  withoutRetainedRecordSets,
} from '../core/change/document-change';
import { jsonEqual } from '../core/change/json';
import { extractV4Between } from '../core/change/v4/extract';
import {
  parseRecordSetMemberKey,
  parseRecordWriteIdToMeta,
  readRecordExpectedKeyWriteId,
  readRecordFieldBaseWriteId,
  readRecordMeta,
  readRecordWriteId,
} from '../core/change/v4/record-steps';
import type { V4Step } from '../core/change/v4/types';
import {
  getCompiledEditorSchema,
  getPluginRegistry as getInternalPluginRegistry,
} from '../core/plugin-registry';
import { MAIN_ROOT_KEY } from '../core/public-root';
import {
  getRecordEntries,
  getRecordText,
  getValueRecords,
  hasRecord,
  type RecordOps,
  type RecordStore,
} from '../core/record-store';
import {
  areEditorSchemaIdentitiesEqual,
  readEditorSchemaIdentity,
  schemaSetValuedResolver,
} from '../core/schema-compiler';
import {
  assertSelectionSupported,
  decodeEditorSelection,
  encodeEditorSelection,
} from '../core/selection-protocol';
import { isBoundToSharedRoom } from '../core/shared-room';
import { normalizeSnapshotDocumentValue } from '../core/snapshot-replace';
import { getEffectTypeRuntime } from '../core/state-handles';
import { decodeEditorEffect, encodeEditorEffect } from '../core/value-codec';
import type { AnyEditor, SerializedEditorEffect } from '../interfaces/editor';
import type { SchemaRecordSet } from '../interfaces/schema';
import { isDocumentRootKey } from '../internal/root-location';
import { isObject } from '../utils/is-object';
import type { Batch, History, HistoryJSON } from './history';
import { withoutFrozenRedos } from './history-first-write';
import {
  freezeHistoryBatch,
  historyBatchStepId,
  historyFallbackOf,
  withHistoryFallback,
  withHistoryStepId,
} from './history-state';
import {
  copyBatchMeta,
  historyAttributionOf,
  historyRestOf,
  historyStepOf,
  historyUnsettleOf,
  knownHistoryStepId,
  withHistoryAttribution,
  withHistoryRest,
  withHistoryStep,
  withHistoryUnsettle,
} from './history-step-id';
import {
  collectLiveElementIds,
  remintForeignRestoredV4Change,
} from './history-v4-adapters';

type HistoryBatchJSON = Readonly<{
  author?: string;
  change: ReturnType<DocumentChange['toJSON']>;
  effects: readonly SerializedEditorEffect[];
  origin?: string;
  selectionAfter: ReturnType<typeof encodeEditorSelection>;
  selectionAfterRoot?: string;
  selectionBefore: ReturnType<typeof encodeEditorSelection>;
  selectionBeforeRoot?: string;
  timestamp?: number;
  txId?: string;
  unsettle?: ReturnType<DocumentChange['toJSON']>;
  rest?: ReturnType<DocumentChange['toJSON']>;
  fallback?: Omit<HistoryBatchJSON, 'fallback' | 'id'>;
  id?: string;
}>;

export const isHistorySchemaIdentity = (
  value: unknown
): value is EditorSchemaIdentity =>
  readEditorSchemaIdentity(value) !== undefined;

const copyHistorySchemaIdentity = (
  value: EditorSchemaIdentity
): EditorSchemaIdentity => {
  const identity = readEditorSchemaIdentity(value);

  if (!identity) throw new Error('Invalid history schema identity.');

  return identity;
};

const collectRetainedNamedPuts = (
  editor: AnyEditor,
  change: DocumentChange,
  base: EditorDocumentValue
): Readonly<{
  immutable: Record<string, Record<string, string>>;
  mutableSteps: readonly V4Step[];
}> => {
  const { recordSets } = getCompiledEditorSchema(editor);
  const retainedNamed = [...recordSets].filter(
    ([, spec]) => spec.history === 'retain' && spec.namedBy !== undefined
  );

  if (retainedNamed.length === 0) return { immutable: {}, mutableSteps: [] };

  const ops = getInternalDocumentChangeRecords(change);
  const existingPuts = new Set<string>();

  for (const [set, entries] of ops) {
    for (const [id, value] of entries) {
      if (value !== null) existingPuts.add(`${set}\0${id}`);
    }
  }
  for (const step of getV4RecordSteps(change)) {
    if (step.action === 'put') {
      existingPuts.add(`${step.recordSet}\0${step.id}`);
    }
  }

  const beforeStore = getValueRecords(base);
  const afterStore = getValueRecords(change.apply(base));
  const immutable: Record<string, Record<string, string>> = {};
  const mutableSteps: V4Step[] = [];

  for (const [named, spec] of retainedNamed) {
    const { namedBy } = spec;

    if (!namedBy) continue;
    for (const id of changedIdsForSet(change, ops, namedBy.set)) {
      const beforeText = getRecordText(beforeStore, namedBy.set, id);
      const afterText = getRecordText(afterStore, namedBy.set, id);

      // Only carry retained targets for mutable patches on an existing record;
      // recreating a dropped record keeps `addsMissingName` fail-closed.
      if (beforeText === undefined || afterText === undefined) continue;
      const had = namesOf(namedBy.names, beforeText);

      for (const name of namesOf(namedBy.names, afterText)) {
        if (typeof name !== 'string' || had.includes(name)) continue;
        const key = `${named}\0${name}`;

        if (existingPuts.has(key)) continue;

        const targetText = getRecordText(beforeStore, named, name);

        if (targetText === undefined) continue;
        existingPuts.add(key);

        if (spec.mutable) {
          mutableSteps.push({
            action: 'put',
            id: name,
            op: 'patch_record',
            record: JSON.parse(targetText) as Record<string, unknown>,
            recordSet: named,
            writeId: `hist-named:${named}:${name}`,
          });
        } else {
          immutable[named] ??= {};
          immutable[named][name] = targetText;
        }
      }
    }
  }

  return { immutable, mutableSteps };
};

const ensureV4ChangeJson = (
  editor: AnyEditor,
  change: DocumentChange,
  base?: EditorDocumentValue
): ReturnType<DocumentChange['toJSON']> => {
  let json: ReturnType<DocumentChange['toJSON']>;

  if (!change.empty && getV4Steps(change) === null && base !== undefined) {
    const compiled = getCompiledEditorSchema(editor);
    const isSetValued = compiled
      ? schemaSetValuedResolver(compiled)
      : undefined;
    const explicitRegisters = getV4RecordSteps(change);
    const extracted = extractV4Between(base, change.apply(base), {
      isSetValued,
    });
    const derivedSteps =
      explicitRegisters.length > 0
        ? [
            ...extracted.filter((step) => step.op !== 'patch_record'),
            ...explicitRegisters,
          ]
        : extracted;

    json = createV4DocumentChange(derivedSteps, {
      authoritative: false,
      records: getInternalDocumentChangeRecords(change),
    }).toJSON();
  } else {
    json = change.toJSON();
  }

  if (base !== undefined && !change.empty && Array.isArray(json.steps)) {
    const { immutable, mutableSteps } = collectRetainedNamedPuts(
      editor,
      change,
      base
    );
    const immutableSets = Object.keys(immutable);

    if (immutableSets.length > 0 || mutableSteps.length > 0) {
      const nextRecords: Record<string, Record<string, string | null>> = {};

      if (json.records) {
        for (const [set, entries] of Object.entries(json.records)) {
          nextRecords[set] = { ...entries };
        }
      }

      for (const set of immutableSets) {
        nextRecords[set] = {
          ...nextRecords[set],
          ...immutable[set],
        };
      }

      return {
        ...json,
        ...(immutableSets.length > 0 ? { records: nextRecords } : {}),
        ...(mutableSteps.length > 0
          ? { steps: [...mutableSteps, ...json.steps] }
          : {}),
      };
    }
  }

  return json;
};

const encodeBatch = (
  editor: AnyEditor,
  batch: Batch,
  fallback?: Batch | null,
  base?: EditorDocumentValue
): HistoryBatchJSON => {
  const unsettle = historyUnsettleOf(batch);
  const rest = historyRestOf(batch);
  const restBase = base && unsettle ? unsettle.apply(base) : base;

  return {
    change: ensureV4ChangeJson(editor, batch.change, base),
    effects: batch.effects.map(encodeEditorEffect),
    selectionAfter: encodeEditorSelection(editor, batch.selectionAfter, {
      validateDocument: false,
    }),
    ...(batch.selectionAfterRoot
      ? { selectionAfterRoot: batch.selectionAfterRoot }
      : {}),
    selectionBefore: encodeEditorSelection(editor, batch.selectionBefore, {
      validateDocument: false,
    }),
    ...(batch.selectionBeforeRoot
      ? { selectionBeforeRoot: batch.selectionBeforeRoot }
      : {}),
    ...(unsettle
      ? { unsettle: ensureV4ChangeJson(editor, unsettle, base) }
      : {}),
    ...(rest ? { rest: ensureV4ChangeJson(editor, rest, restBase) } : {}),
    ...(fallback
      ? { fallback: encodeBatch(editor, fallback, undefined, base) }
      : {}),
  };
};

const encodeStep = (
  editor: AnyEditor,
  batch: Batch,
  fallback?: Batch | null,
  base?: EditorDocumentValue
): HistoryBatchJSON => {
  const attribution = historyAttributionOf(batch);

  return {
    ...encodeBatch(editor, batch, fallback, base),
    ...(attribution?.author !== undefined
      ? { author: attribution.author }
      : {}),
    id: historyBatchStepId(batch),
    ...(attribution?.origin !== undefined
      ? { origin: attribution.origin }
      : {}),
    ...(attribution?.txId !== undefined ? { txId: attribution.txId } : {}),
  };
};

const isHistoryJSON = (value: unknown): value is HistoryJSON =>
  isObject(value) &&
  value.version === 9 &&
  isHistorySchemaIdentity(value.schema) &&
  Array.isArray(value.redos) &&
  Array.isArray(value.undos);

const describeSchema = (identity: EditorSchemaIdentity) =>
  identity.kind === 'derived'
    ? `derived schema (${identity.fingerprint})`
    : `schema "${identity.id}" version ${identity.version}`;

const assertSchemaIdentity = (
  editor: AnyEditor,
  persisted: EditorSchemaIdentity,
  expected: EditorSchemaIdentity = editor.read.schema.identity()
) => {
  const current = expected;

  if (areEditorSchemaIdentitiesEqual(current, persisted)) return;

  if (
    current.kind === 'named' &&
    persisted.kind === 'named' &&
    current.id === persisted.id &&
    current.version === persisted.version
  ) {
    throw new Error(
      `History schema mismatch for "${current.id}" version ${current.version}: fingerprints differ because schema semantics changed without a version bump.`
    );
  }

  throw new Error(
    `History schema mismatch: history uses ${describeSchema(
      persisted
    )}, but the editor uses ${describeSchema(current)}.`
  );
};

const RETAINED_EMPTY_BATCHES = new WeakSet<object>();

const remintRestoredBatch = <V extends Value>(
  batch: Batch<V>,
  liveIds: ReadonlySet<string>,
  currentScope: string,
  mint: () => string,
  renamed: Map<string, string>
): Batch<V> => {
  const prevUnsettle = historyUnsettleOf(batch);
  const prevRest = historyRestOf(batch);
  const change = remintForeignRestoredV4Change(
    batch.change,
    liveIds,
    currentScope,
    mint,
    renamed
  );
  const unsettle = prevUnsettle
    ? remintForeignRestoredV4Change(
        prevUnsettle,
        liveIds,
        currentScope,
        mint,
        renamed
      )
    : undefined;
  const rest = prevRest
    ? remintForeignRestoredV4Change(
        prevRest,
        liveIds,
        currentScope,
        mint,
        renamed
      )
    : undefined;

  if (
    change === batch.change &&
    unsettle === prevUnsettle &&
    rest === prevRest
  ) {
    return batch;
  }

  const next: Batch<V> = withHistoryRest(
    withHistoryUnsettle(
      freezeHistoryBatch({
        ...batch,
        change,
      }),
      unsettle
    ),
    rest
  );

  const step = historyStepOf(batch);

  if (step) withHistoryStep(next, step);
  const fallback = historyFallbackOf(batch);

  if (fallback !== undefined) withHistoryFallback(next, fallback);
  if (RETAINED_EMPTY_BATCHES.has(batch)) RETAINED_EMPTY_BATCHES.add(next);

  return next;
};

const bindHistoryBatch = <V extends Value>(
  batch: Batch<V>,
  base: EditorDocumentValue,
  rebind = false
): Batch<V> => {
  const prevUnsettle = historyUnsettleOf(batch);
  const prevRest = historyRestOf(batch);
  const bindOptions = rebind ? { rebind: true } : undefined;
  const change = bindV4DocumentChange(batch.change, base, bindOptions);
  const unsettle = prevUnsettle
    ? bindV4DocumentChange(prevUnsettle, base, bindOptions)
    : undefined;
  const restBase = unsettle ? unsettle.apply(base) : base;
  const rest = prevRest
    ? bindV4DocumentChange(prevRest, restBase, bindOptions)
    : undefined;

  if (
    change === batch.change &&
    unsettle === prevUnsettle &&
    rest === prevRest
  ) {
    return batch;
  }

  const rebound: Batch<V> = withHistoryRest(
    withHistoryUnsettle(
      freezeHistoryBatch({
        ...batch,
        change,
      }),
      unsettle
    ),
    rest
  );
  const step = historyStepOf(batch);
  const fallback = historyFallbackOf(batch);

  if (step) withHistoryStep(rebound, step);
  if (fallback !== undefined) withHistoryFallback(rebound, fallback);
  if (RETAINED_EMPTY_BATCHES.has(batch)) RETAINED_EMPTY_BATCHES.add(rebound);

  return rebound;
};

const checkBatch = <V extends Value>(
  editor: Editor<V>,
  batch: Batch<V>,
  direction: 'redo' | 'undo',
  document: EditorDocumentValue,
  recordPrograms: boolean,
  rebind = false
): Readonly<{ after: EditorDocumentValue; batch: Batch<V> }> => {
  let value = document;
  const selectionAtBase =
    direction === 'undo' ? batch.selectionAfter : batch.selectionBefore;
  const selectionAtBaseRoot =
    direction === 'undo' ? batch.selectionAfterRoot : batch.selectionBeforeRoot;
  const selectionAfterChange =
    direction === 'undo' ? batch.selectionBefore : batch.selectionAfter;
  const selectionAfterChangeRoot =
    direction === 'undo' ? batch.selectionBeforeRoot : batch.selectionAfterRoot;

  editor.read.schema.assertDocument(value);
  assertSelectionSupported(
    editor,
    selectionAtBase,
    value,
    selectionAtBaseRoot ?? 'main'
  );

  const bound = bindHistoryBatch(batch, value, rebind);
  const boundUnsettle = historyUnsettleOf(bound);
  const boundRest = historyRestOf(bound);

  if (boundUnsettle) {
    if (
      !boundRest &&
      !documentChangeWritesOnlyElementProperties(boundUnsettle, value)
    ) {
      throw new Error(
        'A history step can take back only element properties its settle stage wrote.'
      );
    }
    editor.read.schema.assertDocument(boundUnsettle.apply(value));
  }
  value = bound.change.apply(value);
  const finalBound = bound;
  editor.read.schema.assertDocument(value);
  assertSelectionSupported(
    editor,
    selectionAfterChange,
    value,
    selectionAfterChangeRoot ?? 'main'
  );

  return { after: value, batch: finalBound };
};

type RecordSets = ReturnType<typeof getCompiledEditorSchema>['recordSets'];

type NamedBy = NonNullable<SchemaRecordSet['namedBy']>;

const namesOf = (
  names: (record: Readonly<Record<string, unknown>>) => unknown,
  text: string | undefined
): readonly unknown[] => {
  try {
    const found = text === undefined ? null : names(JSON.parse(text));

    return Array.isArray(found) ? found : [];
  } catch {
    return [];
  }
};

const changedIdsForSet = (
  change: DocumentChange,
  ops: RecordOps,
  set: string
): ReadonlySet<string> => {
  const ids = new Set<string>(ops.get(set)?.keys());

  for (const step of getV4RecordSteps(change)) {
    if (step.recordSet === set) ids.add(step.id);
  }

  return ids;
};

const addsMissingName = (
  { names, set }: NamedBy,
  named: string,
  change: DocumentChange,
  ops: RecordOps,
  before: RecordStore,
  after: RecordStore
) => {
  for (const id of changedIdsForSet(change, ops, set)) {
    const text = getRecordText(after, set, id);

    if (text === undefined) continue;
    const had = namesOf(names, getRecordText(before, set, id));

    if (
      namesOf(names, text).some(
        (name) =>
          typeof name === 'string' &&
          !had.includes(name) &&
          !hasRecord(after, named, name)
      )
    ) {
      return true;
    }
  }

  return false;
};

const dropsNamedRecord = (
  { names, set }: NamedBy,
  named: string,
  change: DocumentChange,
  ops: RecordOps,
  before: RecordStore,
  after: RecordStore
) => {
  const dropped = new Set<string>();

  for (const id of changedIdsForSet(change, ops, named)) {
    if (!hasRecord(after, named, id) && hasRecord(before, named, id)) {
      dropped.add(id);
    }
  }
  if (dropped.size === 0) return false;
  for (const [, text] of getRecordEntries(after, set)) {
    if (
      namesOf(names, text).some(
        (name) => typeof name === 'string' && dropped.has(name)
      )
    ) {
      return true;
    }
  }

  return false;
};

const breaksNames = (
  sets: RecordSets,
  change: DocumentChange,
  before: RecordStore,
  after: RecordStore
) => {
  const ops = getInternalDocumentChangeRecords(change);

  return [...sets].some(
    ([named, { namedBy }]) =>
      namedBy !== undefined &&
      (addsMissingName(namedBy, named, change, ops, before, after) ||
        dropsNamedRecord(namedBy, named, change, ops, before, after))
  );
};

const validateBatches = <V extends Value>(
  editor: Editor<V>,
  batches: ReadonlyArray<Batch<V>>,
  direction: 'redo' | 'undo',
  document: EditorDocumentValue,
  recordPrograms: boolean,
  fallbacks: Map<Batch<V>, Batch<V>>,
  sets: RecordSets | null = null,
  bases?: Map<Batch<V>, EditorDocumentValue>,
  rebind = false
) => {
  let value = document;
  let keptFrom = 0;
  const breaks = (
    batch: Batch<V>,
    from: EditorDocumentValue,
    to: EditorDocumentValue
  ) =>
    sets !== null &&
    breaksNames(sets, batch.change, getValueRecords(from), getValueRecords(to));

  const rebound = new Array<Batch<V>>(batches.length);
  const replayedRecordWriteIds = new Set<string>();

  const rebindExpectedForStackReplay = (
    change: DocumentChange,
    doc: EditorDocumentValue
  ): DocumentChange => {
    if (replayedRecordWriteIds.size === 0) return change;

    const docRecords = getValueRecords(doc);

    return mapDocumentChangeRecordSteps(change, (step) => {
      if (step.action === 'drop' || step.action === 'put') {
        if (
          step.expectedWriteId === undefined ||
          step.expectedWriteId === null
        ) {
          return step;
        }
        const curWriteId = readRecordWriteId(
          docRecords,
          step.recordSet,
          step.id
        );

        if (curWriteId === null || curWriteId === step.expectedWriteId) {
          return step;
        }

        const expectedMeta = parseRecordWriteIdToMeta(step.expectedWriteId);
        const curMeta = readRecordMeta(docRecords, step.recordSet, step.id);

        if (!curMeta) return step;
        if (
          curMeta.baseWriteId !== expectedMeta.baseWriteId &&
          !replayedRecordWriteIds.has(curMeta.baseWriteId)
        ) {
          return step;
        }

        const curFields = curMeta.fields ?? {};
        const expFields = expectedMeta.fields ?? {};

        for (const [k, v] of Object.entries(curFields)) {
          if (expFields[k] !== v && !replayedRecordWriteIds.has(v)) {
            return step;
          }
        }

        return { ...step, expectedWriteId: curWriteId };
      }

      if (!step.expectedWriteIds) return step;

      const curMeta = readRecordMeta(docRecords, step.recordSet, step.id);

      if (!curMeta) return step;

      let changed = false;
      const nextExpected: Record<string, string | null> = {
        ...step.expectedWriteIds,
      };

      for (const [k, expected] of Object.entries(step.expectedWriteIds)) {
        if (expected === null) continue;
        const isIncrementKey = Object.hasOwn(step.delta.increment ?? {}, k);

        if (isIncrementKey) {
          const curBaseId = readRecordFieldBaseWriteId(
            docRecords,
            step.recordSet,
            step.id,
            k
          );

          if (curBaseId === null || curBaseId === expected) continue;

          const counterPrefix = `${k}\u0002`;
          const curFieldsMap = curMeta.fields ?? {};
          const hasReplayedLocalInc =
            replayedRecordWriteIds.has(curBaseId) ||
            Object.entries(curFieldsMap).some(
              ([mk, mv]) =>
                mk.startsWith(counterPrefix) && replayedRecordWriteIds.has(mv)
            );

          if (hasReplayedLocalInc) {
            nextExpected[k] = curBaseId;
            changed = true;
          }
          continue;
        }

        const curId = readRecordExpectedKeyWriteId(
          docRecords,
          step.recordSet,
          step.id,
          k
        );

        if (curId === null || curId === expected) continue;

        const parsedMember = parseRecordSetMemberKey(k);
        const curRawWriteId =
          curMeta.fields && Object.hasOwn(curMeta.fields, k)
            ? curMeta.fields[k]
            : parsedMember &&
                curMeta.fields &&
                Object.hasOwn(curMeta.fields, parsedMember.field)
              ? curMeta.fields[parsedMember.field]
              : curMeta.baseWriteId;

        if (!curRawWriteId) continue;

        let canRebindField = replayedRecordWriteIds.has(curRawWriteId);

        if (!canRebindField && !parsedMember) {
          const parsedExp = parseRecordWriteIdToMeta(expected);

          if (curRawWriteId === parsedExp.baseWriteId) {
            const prefix = `${k}\u0001`;
            const curFieldsMap = curMeta.fields ?? {};
            const expFieldsMap = parsedExp.fields ?? {};
            let hasReplayedMember = false;
            let allMembersReplayed = true;

            for (const [mk, mv] of Object.entries(curFieldsMap)) {
              if (!mk.startsWith(prefix)) continue;
              if (expFieldsMap[mk] === mv) continue;
              if (replayedRecordWriteIds.has(mv)) {
                hasReplayedMember = true;
              } else {
                allMembersReplayed = false;
                break;
              }
            }
            canRebindField = hasReplayedMember && allMembersReplayed;
          }
        }

        if (canRebindField) {
          nextExpected[k] = curId;
          changed = true;
        }
      }

      return changed ? { ...step, expectedWriteIds: nextExpected } : step;
    });
  };

  for (const [at, batch] of batches.toReversed().entries()) {
    const index = batches.length - 1 - at;
    const fallback = direction === 'redo' ? historyFallbackOf(batch) : null;
    const reboundChange =
      replayedRecordWriteIds.size > 0
        ? rebindExpectedForStackReplay(batch.change, value)
        : batch.change;
    const stackBatch =
      reboundChange === batch.change
        ? batch
        : copyBatchMeta(batch, {
            ...batch,
            change: reboundChange,
          });
    const checked = checkBatch(
      editor,
      stackBatch,
      direction,
      value,
      recordPrograms,
      rebind
    );

    for (const step of getV4RecordSteps(checked.batch.change)) {
      replayedRecordWriteIds.add(step.writeId);
      if (step.action === 'patch' && step.expectedWriteIds) {
        for (const expected of Object.values(step.expectedWriteIds)) {
          if (typeof expected === 'string') {
            replayedRecordWriteIds.add(
              parseRecordWriteIdToMeta(expected).baseWriteId
            );
          }
        }
      }
    }

    bases?.set(batch, value);
    bases?.set(checked.batch, value);
    rebound[index] = checked.batch;
    if (fallback) {
      try {
        const landed = checkBatch(
          editor,
          fallback,
          direction,
          value,
          recordPrograms,
          rebind
        );

        if (!breaks(landed.batch, value, landed.after)) {
          fallbacks.set(checked.batch, landed.batch);
          bases?.set(fallback, value);
          bases?.set(landed.batch, value);
        }
      } catch (error) {
        if (recordPrograms) throw error;
      }
    }

    if (keptFrom === 0 && breaks(checked.batch, value, checked.after)) {
      keptFrom = batches.length - at;
    }
    value = checked.after;
  }

  return rebound.slice(keptFrom);
};

const validateHistory = <V extends Value>(
  editor: Editor<V>,
  history: Pick<History<V>, 'redos' | 'undos'>,
  validateAgainst: EditorDocumentValue | false = editor.read.value(),
  recordPrograms = false,
  fallbacks = new Map<Batch<V>, Batch<V>>(),
  sets: RecordSets | null = null,
  rebind = false
) => {
  const bases = new Map<Batch<V>, EditorDocumentValue>();

  if (!validateAgainst) {
    for (const batch of history.redos) {
      const fallback = historyFallbackOf(batch);

      if (fallback) fallbacks.set(batch, fallback);
    }

    return { bases, fallbacks, redos: history.redos, undos: history.undos };
  }

  const liveIds =
    recordPrograms && isBoundToSharedRoom(editor)
      ? collectLiveElementIds(validateAgainst)
      : null;
  const remint = (batches: ReadonlyArray<Batch<V>>) => {
    if (!liveIds) return batches;

    const { elementIdMint } = getCompiledEditorSchema(editor);
    const currentScope = elementIdMint.scope;
    const renamed = new Map<string, string>();
    const out = new Array<Batch<V>>(batches.length);

    for (let index = batches.length - 1; index >= 0; index -= 1) {
      out[index] = remintRestoredBatch(
        batches[index],
        liveIds,
        currentScope,
        elementIdMint.next,
        renamed
      );
    }

    return out;
  };

  const kept = (batches: ReadonlyArray<Batch<V>>, direction: 'redo' | 'undo') =>
    validateBatches(
      editor,
      remint(batches),
      direction,
      validateAgainst,
      recordPrograms,
      fallbacks,
      sets,
      bases,
      rebind
    );

  return {
    bases,
    fallbacks,
    redos: kept(history.redos, 'redo'),
    undos: kept(history.undos, 'undo'),
  };
};

type HistoryValidationOptions<V extends Value = Value> = Readonly<{
  restore?: boolean;
  validateAgainst?: EditorDocumentValue | false;
  value?: SnapshotInput<V>;
}>;

const decodeBatch = <V extends Value>(
  editor: Editor<V>,
  input: unknown,
  effectTypes: ReadonlyMap<string, { type: EditorEffectType }>,
  direction: 'redo' | 'undo',
  nested = false
): { batch: Batch<V>; emptiedByRetention: boolean } => {
  if (
    !isObject(input) ||
    (input.fallback !== undefined && (direction !== 'redo' || nested)) ||
    (input.unsettle !== undefined && direction === 'redo') ||
    (input.rest !== undefined && input.unsettle === undefined) ||
    (input.id !== undefined &&
      (nested || typeof input.id !== 'string' || input.id.length === 0)) ||
    (input.author !== undefined && typeof input.author !== 'string') ||
    (input.origin !== undefined && typeof input.origin !== 'string') ||
    (input.txId !== undefined && typeof input.txId !== 'string') ||
    (input.timestamp !== undefined &&
      (typeof input.timestamp !== 'number' ||
        !Number.isFinite(input.timestamp))) ||
    !Array.isArray(input.effects) ||
    !Object.hasOwn(input, 'change') ||
    !Object.hasOwn(input, 'selectionAfter') ||
    !Object.hasOwn(input, 'selectionBefore') ||
    (input.selectionAfterRoot !== undefined &&
      (typeof input.selectionAfterRoot !== 'string' ||
        !isDocumentRootKey(input.selectionAfterRoot) ||
        input.selectionAfterRoot === MAIN_ROOT_KEY)) ||
    (input.selectionBeforeRoot !== undefined &&
      (typeof input.selectionBeforeRoot !== 'string' ||
        !isDocumentRootKey(input.selectionBeforeRoot) ||
        input.selectionBeforeRoot === MAIN_ROOT_KEY))
  ) {
    throw new Error('Invalid history batch JSON.');
  }

  if (Object.hasOwn(input, 'carried')) {
    throw new Error('Invalid history batch JSON.');
  }

  const effects = input.effects.map((effect) => {
    if (!isObject(effect) || typeof effect.key !== 'string') {
      throw new Error('Invalid history effect envelope.');
    }

    const registration = effectTypes.get(effect.key);

    if (!registration) {
      throw new Error(
        `Cannot decode history effect "${effect.key}" because its descriptor is not installed.`
      );
    }

    return decodeEditorEffect(registration.type, effect);
  });

  const hasPrimaryRoot = (selection: unknown): boolean => {
    if (!isObject(selection) || !isObject(selection.value)) return false;

    const { value } = selection;

    return (
      value.root === MAIN_ROOT_KEY ||
      (isObject(value.anchor) && value.anchor.root === MAIN_ROOT_KEY) ||
      (isObject(value.focus) && value.focus.root === MAIN_ROOT_KEY)
    );
  };

  if (
    hasPrimaryRoot(input.selectionAfter) ||
    hasPrimaryRoot(input.selectionBefore)
  ) {
    throw new Error('Invalid history batch JSON.');
  }

  const selectionAfter = decodeEditorSelection(editor, input.selectionAfter, {
    validateDocument: false,
  });
  const selectionBefore = decodeEditorSelection(editor, input.selectionBefore, {
    validateDocument: false,
  });

  const { recordSets } = getCompiledEditorSchema(editor);
  const decode = (change: unknown) =>
    withoutRetainedRecordSets(
      DocumentChange.fromJSON(change as ReturnType<DocumentChange['toJSON']>),
      recordSets
    );
  const rawChange = DocumentChange.fromJSON(
    input.change as ReturnType<DocumentChange['toJSON']>
  );
  const mainChange = withoutRetainedRecordSets(rawChange, recordSets);
  const emptiedByRetention = !rawChange.empty && mainChange.empty;
  const batch: Batch<V> = withHistoryRest(
    withHistoryUnsettle(
      {
        change: mainChange,
        effects,
        selectionAfter,
        ...(input.selectionAfterRoot
          ? { selectionAfterRoot: input.selectionAfterRoot }
          : {}),
        selectionBefore,
        ...(input.selectionBeforeRoot
          ? { selectionBeforeRoot: input.selectionBeforeRoot }
          : {}),
      },
      input.unsettle === undefined ? undefined : decode(input.unsettle)
    ),
    input.rest === undefined ? undefined : decode(input.rest)
  );

  const recorded = withHistoryAttribution(
    withHistoryStepId(
      batch,
      typeof input.id === 'string' ? input.id : undefined
    ),
    input.author !== undefined ||
      input.origin !== undefined ||
      input.txId !== undefined ||
      input.timestamp !== undefined
      ? {
          ...(typeof input.author === 'string' ? { author: input.author } : {}),
          ...(typeof input.origin === 'string' ? { origin: input.origin } : {}),
          ...(typeof input.timestamp === 'number'
            ? { timestamp: input.timestamp }
            : {}),
          ...(typeof input.txId === 'string' ? { txId: input.txId } : {}),
        }
      : undefined
  );

  const result =
    input.fallback === undefined
      ? recorded
      : withHistoryFallback(
          recorded,
          freezeHistoryBatch(
            decodeBatch(editor, input.fallback, effectTypes, direction, true)
              .batch
          )
        );

  return { batch: result, emptiedByRetention };
};

export const decodeHistoryValue = <V extends Value>(
  editor: Editor<V>,
  json: unknown,
  options: HistoryValidationOptions<V> = {}
): History<V> => {
  if (!isHistoryJSON(json)) {
    throw new Error(
      'Invalid history JSON or unsupported history version; expected version 9.'
    );
  }

  const schema = copyHistorySchemaIdentity(json.schema);

  assertSchemaIdentity(editor, schema);

  const ids = [...json.redos, ...json.undos].flatMap((step) =>
    isObject(step) && typeof step.id === 'string' ? [step.id] : []
  );

  if (new Set(ids).size !== ids.length) {
    throw new Error('Invalid history JSON: two steps share one id.');
  }

  const { effectTypes } = getInternalPluginRegistry(editor);
  const decodeStack = (direction: 'redo' | 'undo') =>
    json[direction === 'redo' ? 'redos' : 'undos'].flatMap((input) => {
      const decoded = decodeBatch(editor, input, effectTypes, direction);
      const batch = freezeHistoryBatch(decoded.batch);

      if (decoded.emptiedByRetention) {
        RETAINED_EMPTY_BATCHES.add(batch);
      }

      return options.restore &&
        decoded.emptiedByRetention &&
        batch.effects.length === 0 &&
        jsonEqual(batch.selectionBefore, batch.selectionAfter)
        ? []
        : [batch];
    });
  const validateAgainst =
    options.validateAgainst !== undefined
      ? options.validateAgainst
      : options.value !== undefined
        ? normalizeSnapshotDocumentValue(editor, options.value)
        : undefined;
  const { fallbacks, redos, undos } = validateHistory(
    editor,
    { redos: decodeStack('redo'), undos: decodeStack('undo') },
    validateAgainst,
    true,
    undefined,
    options.restore ? getCompiledEditorSchema(editor).recordSets : null
  );

  for (const batch of redos) {
    withHistoryFallback(batch, fallbacks.get(batch) ?? null);
  }

  return Object.freeze({
    redos: Object.freeze(redos),
    revision: 0,
    schema,
    undos: Object.freeze(undos),
  });
};

const hasPrimarySelectionRoot = (
  selection: Batch['selectionAfter']
): boolean => {
  if (!selection) return false;

  switch (selection.kind) {
    case 'node':
    case 'grid':
    case 'record': {
      return false;
    }

    case 'multi-range': {
      return selection.ranges.some(
        (range) =>
          range.anchor.root === MAIN_ROOT_KEY ||
          range.focus.root === MAIN_ROOT_KEY
      );
    }

    case 'text': {
      return (
        selection.anchor.root === MAIN_ROOT_KEY ||
        selection.focus.root === MAIN_ROOT_KEY
      );
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const normalizeRestoredBatch = <V extends Value>(
  batch: Batch<V>,
  effectTypes: ReadonlyMap<string, { type: EditorEffectType }>,
  recordSets: RecordSets,
  direction: 'redo' | 'undo',
  nested = false
): Batch<V> => {
  const fallback =
    direction === 'redo' && !nested ? historyFallbackOf(batch) : null;
  const prevUnsettle = historyUnsettleOf(batch);
  const prevRest = historyRestOf(batch);

  if (
    (prevUnsettle !== undefined && direction === 'redo') ||
    (prevRest !== undefined && prevUnsettle === undefined) ||
    batch.selectionAfterRoot === MAIN_ROOT_KEY ||
    batch.selectionBeforeRoot === MAIN_ROOT_KEY ||
    hasPrimarySelectionRoot(batch.selectionAfter) ||
    hasPrimarySelectionRoot(batch.selectionBefore)
  ) {
    throw new Error('Invalid history batch.');
  }

  const effects = batch.effects.map((effect) => {
    const registration = effectTypes.get(effect.type.key);

    if (!registration) {
      throw new Error(
        `Cannot decode history effect "${effect.type.key}" because its descriptor is not installed.`
      );
    }

    if (registration.type === effect.type) return effect;
    if (
      !getEffectTypeRuntime(effect.type).persist ||
      !getEffectTypeRuntime(registration.type).persist
    ) {
      throw new Error(
        `Editor effect "${effect.type.key}" does not define persistence.`
      );
    }

    return decodeEditorEffect(registration.type, encodeEditorEffect(effect));
  });

  const change = withoutRetainedRecordSets(batch.change, recordSets);
  const unsettle =
    prevUnsettle === undefined
      ? undefined
      : withoutRetainedRecordSets(prevUnsettle, recordSets);
  const rest =
    prevRest === undefined
      ? undefined
      : withoutRetainedRecordSets(prevRest, recordSets);
  const normalizedFallback = fallback
    ? normalizeRestoredBatch(fallback, effectTypes, recordSets, direction, true)
    : null;

  const next: Batch<V> = freezeHistoryBatch({
    change,
    effects,
    selectionAfter: batch.selectionAfter,
    ...(batch.selectionAfterRoot
      ? { selectionAfterRoot: batch.selectionAfterRoot }
      : {}),
    selectionBefore: batch.selectionBefore,
    ...(batch.selectionBeforeRoot
      ? { selectionBeforeRoot: batch.selectionBeforeRoot }
      : {}),
  });

  const step = historyStepOf(batch);
  const stepId = step ? knownHistoryStepId(step) : undefined;
  const attribution = historyAttributionOf(batch);

  if (stepId !== undefined) withHistoryStepId(next, stepId);
  if (attribution !== undefined) withHistoryAttribution(next, attribution);
  if (unsettle) withHistoryUnsettle(next, unsettle);
  if (rest) withHistoryRest(next, rest);
  if (normalizedFallback) withHistoryFallback(next, normalizedFallback);

  return next;
};

const stripSessionEffectsFromBatch = <V extends Value>(
  batch: Batch<V>
): Batch<V> | null => {
  const persistentEffects = batch.effects.filter(
    (effect) => getEffectTypeRuntime(effect.type).history !== 'session'
  );
  const fallback = historyFallbackOf(batch);
  const strippedFallback = fallback
    ? stripSessionEffectsFromBatch(fallback)
    : null;

  if (
    persistentEffects.length === batch.effects.length &&
    strippedFallback === fallback
  ) {
    return batch;
  }

  if (batch.change.empty && persistentEffects.length === 0) {
    return null;
  }

  const stripped = copyBatchMeta(
    batch,
    freezeHistoryBatch({
      ...batch,
      effects: Object.freeze(persistentEffects),
    })
  );

  if (strippedFallback !== fallback) {
    withHistoryFallback(stripped, strippedFallback);
  }

  return stripped;
};

const stripSessionEffects = <V extends Value>(
  batches: ReadonlyArray<Batch<V>>
): Array<Batch<V>> => {
  const kept: Array<Batch<V>> = [];

  for (const batch of batches) {
    const stripped = stripSessionEffectsFromBatch(batch);

    if (stripped) kept.push(stripped);
  }

  return kept;
};

/**
 * Normalize and validate an in-memory `History<V>` directly against `after`
 * for `tx.history.restore`, without a JSON encode/decode round-trip.
 */
export const normalizeRestoredHistory = <V extends Value>(
  editor: Editor<V>,
  value: Pick<History<V>, 'redos' | 'schema' | 'undos'>,
  validateAgainst: EditorDocumentValue,
  expectedSchema?: EditorSchemaIdentity
): History<V> => {
  const history = withoutFrozenRedos(value);
  const schema = copyHistorySchemaIdentity(history.schema);

  assertSchemaIdentity(editor, schema, expectedSchema);

  const { effectTypes } = getInternalPluginRegistry(editor);
  const { recordSets } = getCompiledEditorSchema(editor);
  const seenIds = new Set<string>();
  const seenSteps = new Set<object>();

  const normalizeStack = (
    batches: ReadonlyArray<Batch<V>>,
    direction: 'redo' | 'undo'
  ) =>
    stripSessionEffects(batches).flatMap((raw) => {
      const step = historyStepOf(raw);

      if (step) {
        if (seenSteps.has(step)) {
          throw new Error('Invalid history: two steps share one id.');
        }
        seenSteps.add(step);
      }

      const id = step ? knownHistoryStepId(step) : undefined;

      if (id !== undefined) {
        if (seenIds.has(id)) {
          throw new Error('Invalid history: two steps share one id.');
        }
        seenIds.add(id);
      }

      const batch = normalizeRestoredBatch(
        raw,
        effectTypes,
        recordSets,
        direction
      );
      const emptiedByRetention =
        RETAINED_EMPTY_BATCHES.has(raw) ||
        (!raw.change.empty && batch.change.empty);

      return emptiedByRetention &&
        batch.effects.length === 0 &&
        jsonEqual(batch.selectionBefore, batch.selectionAfter)
        ? []
        : [batch];
    });

  const normalizedRedos = normalizeStack(history.redos, 'redo');
  const normalizedUndos = normalizeStack(history.undos, 'undo');

  let validated: ReturnType<typeof validateHistory<V>>;

  try {
    validated = validateHistory(
      editor,
      { redos: normalizedRedos, undos: normalizedUndos },
      validateAgainst,
      true,
      undefined,
      recordSets,
      true
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(
      `History restore does not match the committed document: ${detail}`,
      { cause: error }
    );
  }

  for (const batch of validated.redos) {
    withHistoryFallback(batch, validated.fallbacks.get(batch) ?? null);
  }

  return Object.freeze({
    redos: Object.freeze(validated.redos),
    revision: 0,
    schema,
    undos: Object.freeze(validated.undos),
  });
};

export const encodeHistoryValue = <V extends Value>(
  editor: Editor<V>,
  value: Pick<History<V>, 'redos' | 'schema' | 'undos'>,
  options: HistoryValidationOptions = {}
): HistoryJSON => {
  const history = withoutFrozenRedos(value);
  const schema = copyHistorySchemaIdentity(history.schema);

  assertSchemaIdentity(editor, schema);

  const stripped = {
    redos: stripSessionEffects(history.redos),
    undos: stripSessionEffects(history.undos),
  };
  const checked = validateHistory(editor, stripped, options.validateAgainst);

  return {
    redos: checked.redos.map((batch) =>
      encodeStep(
        editor,
        batch,
        checked.fallbacks.get(batch),
        checked.bases.get(batch)
      )
    ),
    schema,
    undos: checked.undos.map((batch) =>
      encodeStep(editor, batch, undefined, checked.bases.get(batch))
    ),
    version: 9,
  };
};
