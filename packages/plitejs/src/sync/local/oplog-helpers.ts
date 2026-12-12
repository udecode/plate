import { canonicalJsonString } from '../../core/canonical-digest';
import {
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  DocumentChange,
  getV4RecordSteps,
  getV4Steps,
} from '../../core/change/document-change';
import { cloneJson, isRecord, jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import {
  collectAllValueElementIds,
  remintIntroducedV4Steps,
} from '../../core/change/v4/ids';
import {
  applyRecordPropDelta,
  composeRecordPropDeltas,
  isEmptyRecordPropDelta,
  stripOverriddenRecordPropDelta,
} from '../../core/change/v4/record-delta';
import {
  applyV4RecordSteps,
  filterDeltaByExpected,
  readRecordWriteId,
} from '../../core/change/v4/record-steps';
import {
  type V4RecordPropDelta,
  type V4Step,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
} from '../../core/change/v4/types';
import {
  applyRecordCrdtOp,
  createRecordCrdtState,
  createRecordStamp,
  materializeRecordCrdtState,
  type RecordCrdtOp,
  type RecordCrdtState,
} from '../../core/record-crdt';
import {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordStoreFromJson,
  recordStoreToJson,
  showValueRecords,
} from '../../core/record-store';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import {
  compareOpId,
  formatOpId,
  type Frontiers,
  type VersionVector,
} from './coordinates';
import {
  type EncryptedEnvelope,
  isValidDekId,
  isValidKeyEpochId,
  isValidRetentionBucket,
  isWithinRevokedCutoff,
} from './crypto';
import type { OplogEntry, OplogWirePayload } from './oplog-format';

export const compareCanonicalEntries = (
  a: OplogEntry,
  b: OplogEntry
): number => {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;

  return compareOpId(a.id, b.id);
};

export const frontiersKey = (frontiers: Frontiers): string =>
  frontiers.map(formatOpId).join('|');

export const buildV4Change = (
  steps: readonly V4Step[],
  jsonRecords?: Readonly<
    Record<string, Readonly<Record<string, string | null>>>
  >,
  authoritative = true
): DocumentChange => {
  const hasRecords =
    jsonRecords !== undefined && Object.keys(jsonRecords).length > 0;

  if (steps.length === 0 && !hasRecords) return DocumentChange.empty;
  if (!hasRecords) return createV4DocumentChange(steps, { authoritative });

  const records = new Map<string, Map<string, string | null>>();

  for (const [setName, entries] of Object.entries(jsonRecords)) {
    const bucket = new Map<string, string | null>();

    for (const [key, value] of Object.entries(entries)) {
      bucket.set(key, value);
    }
    if (bucket.size > 0) records.set(setName, bucket);
  }

  return createV4DocumentChange(steps, { authoritative, records });
};

export const diffPlainRecords = (
  beforeDoc: JsonEditorValue,
  afterDoc: JsonEditorValue,
  mutableSets: ReadonlySet<string>
): Record<string, Record<string, string | null>> | undefined => {
  const beforeRecs = recordStoreToJson(getValueRecords(beforeDoc));
  const afterRecs = recordStoreToJson(getValueRecords(afterDoc));
  const allSets = new Set([
    ...Object.keys(beforeRecs),
    ...Object.keys(afterRecs),
  ]);
  const out: Record<string, Record<string, string | null>> = {};

  for (const setName of allSets) {
    if (
      setName === V4_RECORD_META_SET ||
      setName === V4_REGISTER_SET ||
      mutableSets.has(setName)
    ) {
      continue;
    }
    const bSet = beforeRecs[setName] ?? {};
    const aSet = afterRecs[setName] ?? {};
    const keys = new Set([...Object.keys(bSet), ...Object.keys(aSet)]);
    const diff: Record<string, string | null> = {};

    for (const id of keys) {
      const bVal = bSet[id];
      const aVal = aSet[id];

      if (jsonEqual(bVal, aVal)) continue;
      diff[id] = aVal === undefined ? null : canonicalJsonString(aVal);
    }
    if (Object.keys(diff).length > 0) {
      out[setName] = diff;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

export const extractRecordOpsFromChange = (
  change: DocumentChange,
  entry: OplogEntry,
  mutableSets: ReadonlySet<string>,
  setFieldsByRecordSet: ReadonlyMap<string, readonly string[]>,
  currentDoc?: JsonEditorValue
): readonly RecordCrdtOp[] => {
  const stamp = createRecordStamp(
    entry.lamport,
    entry.id.peer,
    entry.id.counter
  );
  const steps = getV4RecordSteps(change);
  let checkedRecords = currentDoc ? getValueRecords(currentDoc) : undefined;
  // Fold consecutive same-commit steps per `(recordSet, id)` before assigning
  // the single commit stamp so same-stamp LWW/counter/set tie-breaking never
  // discards intra-commit step order. Split safe-integer-overflowing counter
  // increments into distinct `stepIndex` ops so BigInt counter sums stay exact.
  const foldedByKey = new Map<string, RecordCrdtOp[]>();

  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];

    if (
      !step ||
      step.recordSet === V4_RECORD_META_SET ||
      step.recordSet === V4_REGISTER_SET ||
      !mutableSets.has(step.recordSet)
    ) {
      continue;
    }
    const opKey = JSON.stringify([step.recordSet, step.id]);

    if (step.action === 'put') {
      if (
        checkedRecords !== undefined &&
        step.expectedWriteId !== undefined &&
        readRecordWriteId(checkedRecords, step.recordSet, step.id) !==
          step.expectedWriteId
      ) {
        continue;
      }
      const setFields = setFieldsByRecordSet.get(step.recordSet);

      foldedByKey.set(opKey, [
        {
          action: 'put',
          id: step.id,
          record: cloneJson(step.record) as Readonly<
            Record<string, EditorJsonValue>
          >,
          recordSet: step.recordSet,
          ...(setFields && setFields.length > 0 ? { setFields } : {}),
          stamp,
        },
      ]);
      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [step]);
      }
    } else if (step.action === 'patch') {
      let effectiveDelta = step.delta;

      if (checkedRecords !== undefined && step.expectedWriteIds !== undefined) {
        const targetRecord = readRecord(
          getRecordSetVersion(checkedRecords, step.recordSet),
          step.id
        );
        const { delta: filtered } = filterDeltaByExpected(
          checkedRecords,
          step.recordSet,
          step.id,
          step.delta,
          step.expectedWriteIds,
          targetRecord
        );

        if (isEmptyRecordPropDelta(filtered)) {
          continue;
        }
        effectiveDelta = filtered;
      }

      const list = foldedByKey.get(opKey);
      const firstOp = list?.[0];
      const observedSetRemovals =
        entry.observedSetRemovals?.[step.recordSet]?.[step.id];

      if (firstOp?.action === 'drop') {
        // Patch after drop in the same commit is a no-op against a dropped record.
      } else if (firstOp?.action === 'put') {
        const nextRecord = applyRecordPropDelta(firstOp.record, effectiveDelta);

        foldedByKey.set(opKey, [
          {
            ...firstOp,
            record: cloneJson(nextRecord) as Readonly<
              Record<string, EditorJsonValue>
            >,
          },
        ]);
      } else if (list && list.length > 0) {
        const nonIncDelta: V4RecordPropDelta = {
          ...(effectiveDelta.add ? { add: effectiveDelta.add } : {}),
          ...(effectiveDelta.remove ? { remove: effectiveDelta.remove } : {}),
          ...(effectiveDelta.set ? { set: effectiveDelta.set } : {}),
          ...(effectiveDelta.unset ? { unset: effectiveDelta.unset } : {}),
        };
        const nextList: Array<Extract<RecordCrdtOp, { action: 'patch' }>> = [];

        if (!isEmptyRecordPropDelta(nonIncDelta)) {
          const patchItems = list.filter(
            (item): item is Extract<RecordCrdtOp, { action: 'patch' }> =>
              item.action === 'patch'
          );

          if (patchItems.length > 0) {
            const head = patchItems[0];
            const composed = composeRecordPropDeltas(head.delta, nonIncDelta);

            if (!isEmptyRecordPropDelta(composed)) {
              nextList.push({
                ...head,
                delta: composed,
                ...(observedSetRemovals
                  ? { observedSetRemovals }
                  : head.observedSetRemovals
                    ? { observedSetRemovals: head.observedSetRemovals }
                    : {}),
                stepIndex,
              });
            }
            for (let idx = 1; idx < patchItems.length; idx += 1) {
              const tail = patchItems[idx];
              const stripped = stripOverriddenRecordPropDelta(
                tail.delta,
                nonIncDelta
              );

              if (!isEmptyRecordPropDelta(stripped)) {
                nextList.push({ ...tail, delta: stripped });
              }
            }
          } else {
            nextList.push({
              action: 'patch',
              delta: nonIncDelta,
              id: step.id,
              ...(observedSetRemovals ? { observedSetRemovals } : {}),
              recordSet: step.recordSet,
              stamp,
              stepIndex,
            });
          }
        } else {
          for (const item of list) {
            if (item.action === 'patch') nextList.push(item);
          }
        }

        if (effectiveDelta.increment) {
          const standaloneInc: Record<string, number> = {};

          for (const [key, amount] of Object.entries(
            effectiveDelta.increment
          )) {
            if (amount === 0) continue;

            const primary = nextList[0];

            if (
              primary &&
              (Object.hasOwn(primary.delta.set ?? {}, key) ||
                primary.delta.unset?.includes(key) ||
                Object.hasOwn(primary.delta.add ?? {}, key))
            ) {
              const composed = composeRecordPropDeltas(primary.delta, {
                increment: { [key]: amount },
              });

              if (isEmptyRecordPropDelta(composed)) {
                nextList.shift();
              } else {
                nextList[0] = { ...primary, delta: composed };
              }
              continue;
            }

            if (primary && Object.hasOwn(primary.delta.remove ?? {}, key)) {
              const nextRemove = { ...primary.delta.remove };

              delete nextRemove[key];
              const { remove: _oldRemove, ...restDelta } = primary.delta;
              const cleanedDelta: V4RecordPropDelta = {
                ...restDelta,
                ...(Object.keys(nextRemove).length > 0
                  ? { remove: nextRemove }
                  : {}),
              };

              if (isEmptyRecordPropDelta(cleanedDelta)) {
                nextList.shift();
              } else {
                nextList[0] = { ...primary, delta: cleanedDelta };
              }
            }

            // Never fold a standalone counter increment into an earlier pure
            // increment op: distinct `stepIndex` slots preserve both net-zero
            // absent-field materialization (`+1` then `-1` -> `0`) and exact
            // BigInt summation across `MAX_SAFE_INTEGER` boundaries.
            standaloneInc[key] = amount;
          }

          if (Object.keys(standaloneInc).length > 0) {
            nextList.push({
              action: 'patch',
              delta: { increment: standaloneInc },
              id: step.id,
              recordSet: step.recordSet,
              stamp,
              stepIndex,
            });
          }
        }

        if (nextList.length === 0) {
          foldedByKey.delete(opKey);
        } else {
          foldedByKey.set(opKey, nextList);
        }
      } else {
        foldedByKey.set(opKey, [
          {
            action: 'patch',
            delta: effectiveDelta,
            id: step.id,
            ...(observedSetRemovals ? { observedSetRemovals } : {}),
            recordSet: step.recordSet,
            stamp,
            stepIndex,
          },
        ]);
      }

      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [
          { ...step, delta: effectiveDelta },
        ]);
      }
    } else if (step.action === 'drop') {
      if (
        checkedRecords !== undefined &&
        step.expectedWriteId !== undefined &&
        readRecordWriteId(checkedRecords, step.recordSet, step.id) !==
          step.expectedWriteId
      ) {
        continue;
      }
      foldedByKey.set(opKey, [
        {
          action: 'drop',
          id: step.id,
          recordSet: step.recordSet,
          stamp,
        },
      ]);
      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [step]);
      }
    }
  }

  const ops: RecordCrdtOp[] = [];

  for (const list of foldedByKey.values()) {
    let slotIdx = 0;

    for (const op of list) {
      if (op.action === 'patch') {
        ops.push({ ...op, stepIndex: slotIdx });
        slotIdx += 1;
      } else {
        ops.push(op);
      }
    }
  }

  return ops;
};

export const seedRecordCrdtFromDocument = (
  doc: EditorDocumentValue,
  mutableSets: ReadonlySet<string>,
  setFieldsByRecordSet: ReadonlyMap<string, readonly string[]>
): RecordCrdtState => {
  let state = createRecordCrdtState();
  const baseStamp = createRecordStamp(0, '0-base', 0);
  const rawRecords = (doc as JsonEditorValue).records;

  if (!rawRecords) return state;

  for (const [recordSet, entries] of Object.entries(rawRecords)) {
    if (!mutableSets.has(recordSet) || !isRecord(entries)) continue;
    const setFields = setFieldsByRecordSet.get(recordSet);

    for (const [id, rec] of Object.entries(entries)) {
      if (!isRecord(rec)) continue;
      state = applyRecordCrdtOp(state, {
        action: 'put',
        id,
        record: cloneJson(rec) as Readonly<Record<string, EditorJsonValue>>,
        recordSet,
        ...(setFields && setFields.length > 0 ? { setFields } : {}),
        stamp: baseStamp,
      });
    }
  }

  return state;
};

export const applyMaterializedRecords = (
  doc: JsonEditorValue,
  crdtState: RecordCrdtState,
  mutableSets: ReadonlySet<string>
): JsonEditorValue => {
  if (mutableSets.size === 0) return doc;

  const materialized = materializeRecordCrdtState(crdtState);
  const existingJson = recordStoreToJson(getValueRecords(doc));
  const nextRecords: Record<string, Record<string, unknown>> = {};

  for (const [setName, entries] of Object.entries(existingJson)) {
    if (!mutableSets.has(setName)) {
      nextRecords[setName] = cloneJson(entries);
    }
  }

  for (const [setName, entries] of Object.entries(materialized)) {
    if (Object.keys(entries).length > 0) {
      nextRecords[setName] = cloneJson(entries);
    }
  }

  const nextStore = recordStoreFromJson(nextRecords);
  const { records: _prevRecords, ...rest } = doc;

  return showValueRecords({ ...rest }, nextStore);
};

export const applyChangeWithDeterministicSalvage = (
  change: DocumentChange,
  doc: JsonEditorValue
): Readonly<{ applied: DocumentChange; document: JsonEditorValue }> => {
  try {
    return { applied: change, document: change.apply(doc) };
  } catch {
    const steps = getV4Steps(change);

    if (!steps || steps.length === 0) {
      return { applied: DocumentChange.empty, document: doc };
    }

    const authoritative = hasAuthoritativeV4Source(change);
    let cur = doc;
    const keptSteps = [];

    for (const step of steps) {
      const single = createV4DocumentChange([step], { authoritative });

      try {
        cur = single.apply(cur);
        keptSteps.push(step);
      } catch {
        // When an insert_node targets a root index shifted down because an earlier
        // masked/deleted sibling is absent, clamp to the root's current end deterministically.
        if (
          step.op === 'insert_node' &&
          'root' in step.to &&
          typeof step.to.index === 'number'
        ) {
          const rootChildren =
            step.to.root === 'main'
              ? cur.children
              : cur.roots && Object.hasOwn(cur.roots, step.to.root)
                ? cur.roots[step.to.root]
                : undefined;

          if (
            Array.isArray(rootChildren) &&
            step.to.index > rootChildren.length
          ) {
            const clampedStep: V4Step = {
              ...step,
              to: { index: rootChildren.length, root: step.to.root },
            };

            try {
              cur = createV4DocumentChange([clampedStep], {
                authoritative,
              }).apply(cur);
              keptSteps.push(clampedStep);
              continue;
            } catch {
              // Fall through to skip deterministically.
            }
          }
        }
        // Step targets a node deleted by an earlier canonical entry; skip deterministically.
      }
    }

    return {
      applied:
        keptSteps.length > 0
          ? createV4DocumentChange(keptSteps, { authoritative })
          : DocumentChange.empty,
      document: cur,
    };
  }
};

export const remintCollidingIdsForEntry = (
  change: DocumentChange,
  currentDoc: JsonEditorValue,
  entryIdKey: string
): Readonly<{ change: DocumentChange; idMap: ReadonlyMap<string, string> }> => {
  const steps = getV4Steps(change);

  if (!steps || steps.length === 0) {
    return { change, idMap: new Map() };
  }

  const occupied = collectAllValueElementIds(currentDoc);
  let seq = 0;
  const reminted = remintIntroducedV4Steps(steps, occupied, () => {
    seq += 1;

    return `lo.${entryIdKey}.${seq.toString(36)}`;
  });

  if (reminted.idMap.size === 0) {
    return { change, idMap: reminted.idMap };
  }

  return {
    change: buildV4Change(
      reminted.steps,
      change.toJSON().records,
      hasAuthoritativeV4Source(change)
    ),
    idMap: reminted.idMap,
  };
};

/**
 * Verifies whether a decoded payload from a revoked/downgraded writer satisfies
 * a signed `revokedCutoff` version vector. Rejects snapshots and checks both
 * `entries` and `pending` arrays so post-cutoff ops cannot be smuggled.
 */
export const isPayloadAllowedByRevokedCutoff = (
  payload: OplogWirePayload,
  revokedCutoff: VersionVector
): boolean => {
  if (payload.mode === 'snapshot' || payload.mode === 'shallow-snapshot') {
    return false;
  }

  for (const entry of payload.entries) {
    if (
      !isWithinRevokedCutoff(revokedCutoff, entry.id.peer, entry.id.counter)
    ) {
      return false;
    }
  }
  for (const entry of payload.pending ?? []) {
    if (
      !isWithinRevokedCutoff(revokedCutoff, entry.id.peer, entry.id.counter)
    ) {
      return false;
    }
  }

  return true;
};

export const isEncryptedEnvelopeShape = (
  raw: unknown
): raw is EncryptedEnvelope =>
  isRecord(raw) &&
  (raw.version === 1 ||
    (raw.version === 2 &&
      isValidDekId(raw.dekId) &&
      isValidRetentionBucket(raw.retentionBucket))) &&
  typeof raw.algorithm === 'string' &&
  raw.algorithm.length > 0 &&
  typeof raw.ciphertext === 'string' &&
  typeof raw.docId === 'string' &&
  isValidKeyEpochId(raw.epochId) &&
  typeof raw.iv === 'string' &&
  (raw.kind === 'inc' || raw.kind === 'snap' || raw.kind === 'shallow') &&
  typeof raw.salt === 'string' &&
  typeof raw.sig === 'string' &&
  typeof raw.spaceId === 'string' &&
  typeof raw.writerDeviceId === 'string';
