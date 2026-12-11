import {
  applyRecordOps,
  canonicalRecordJson,
  getRecordIds,
  getRecordSetVersion,
  readRecord,
  recordDrop,
  type RecordStore,
} from '../../record-store';
import { cloneJson, isRecord, jsonEqual, type JsonRecord } from '../json';
import {
  applyRecordPropDelta,
  composeRecordPropDeltas,
  isEmptyRecordPropDelta,
  stripOverriddenRecordPropDelta,
  touchedRecordDeltaKeys,
} from './record-delta';
import {
  assertV4Step,
  isSafeV4Key,
  subtractV4SetValues,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4RecordPropDelta,
  type V4RecordStep,
  type V4Step,
} from './types';

export type StoredRecordMeta = Readonly<{
  baseWriteId: string;
  fields?: Readonly<Record<string, string>>;
}>;

export const recordMetaKey = (recordSet: string, id: string): string =>
  JSON.stringify([recordSet, id]);

export const parseRecordMetaKey = (
  key: string
): Readonly<{ id: string; recordSet: string }> | null => {
  if (!key.startsWith('[')) return null;

  try {
    const parsed: unknown = JSON.parse(key);

    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      parsed[0].length > 0 &&
      typeof parsed[1] === 'string' &&
      parsed[1].length > 0
    ) {
      return { id: parsed[1], recordSet: parsed[0] };
    }
  } catch {
    return null;
  }

  return null;
};

export const readRecordMeta = (
  records: RecordStore,
  recordSet: string,
  id: string
): StoredRecordMeta | null => {
  if (recordSet === V4_REGISTER_SET) {
    const entry = readRecord(getRecordSetVersion(records, V4_REGISTER_SET), id);

    if (isRecord(entry) && typeof entry.writeId === 'string') {
      return { baseWriteId: entry.writeId };
    }

    return null;
  }

  const entry = readRecord(
    getRecordSetVersion(records, V4_RECORD_META_SET),
    recordMetaKey(recordSet, id)
  );

  if (!isRecord(entry) || typeof entry.baseWriteId !== 'string') return null;

  const fields = isRecord(entry.fields)
    ? (entry.fields as Readonly<Record<string, string>>)
    : undefined;

  return fields && Object.keys(fields).length > 0
    ? { baseWriteId: entry.baseWriteId, fields }
    : { baseWriteId: entry.baseWriteId };
};

const recordSetMemberKey = (field: string, item: unknown): string =>
  `${field}\u0001${canonicalRecordJson(item)}`;

const recordCounterWriteKey = (field: string, writeId: string): string =>
  `${field}\u0002${writeId}`;

export const parseRecordSetMemberKey = (
  key: string
): Readonly<{ field: string; memberJson: string }> | null => {
  const sep = key.indexOf('\u0001');

  if (sep <= 0 || sep === key.length - 1) return null;

  return { field: key.slice(0, sep), memberJson: key.slice(sep + 1) };
};

export const computeRecordWriteIdFromMeta = (
  meta: StoredRecordMeta | null
): string | null => {
  if (!meta) return null;
  if (!meta.fields || Object.keys(meta.fields).length === 0) {
    return meta.baseWriteId;
  }

  return `${meta.baseWriteId}\u0000${canonicalRecordJson(meta.fields)}`;
};

export const parseRecordWriteIdToMeta = (writeId: string): StoredRecordMeta => {
  const sep = writeId.indexOf('\u0000');

  if (sep === -1) return { baseWriteId: writeId };

  const baseWriteId = writeId.slice(0, sep);
  const rawFields = writeId.slice(sep + 1);

  try {
    const parsed: unknown = JSON.parse(rawFields);

    if (isRecord(parsed)) {
      const fields: Record<string, string> = {};

      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.length > 0) fields[k] = v;
      }

      return Object.keys(fields).length > 0
        ? { baseWriteId, fields }
        : { baseWriteId };
    }
  } catch {
    // Opaque writeId without JSON fields map.
  }

  return { baseWriteId: writeId };
};

export const readRecordWriteId = (
  records: RecordStore,
  recordSet: string,
  id: string
): string | null =>
  computeRecordWriteIdFromMeta(readRecordMeta(records, recordSet, id));

export const readRecordFieldBaseWriteId = (
  records: RecordStore,
  recordSet: string,
  id: string,
  field: string
): string | null => {
  const meta = readRecordMeta(records, recordSet, id);

  if (!meta) return null;

  return meta.fields && Object.hasOwn(meta.fields, field)
    ? (meta.fields[field] ?? meta.baseWriteId)
    : meta.baseWriteId;
};

export const readRecordFieldWriteId = (
  records: RecordStore,
  recordSet: string,
  id: string,
  field: string
): string | null => {
  const meta = readRecordMeta(records, recordSet, id);

  if (!meta) return null;

  const baseOrField =
    meta.fields && Object.hasOwn(meta.fields, field)
      ? (meta.fields[field] ?? meta.baseWriteId)
      : meta.baseWriteId;

  if (!meta.fields) return baseOrField;

  const setPrefix = `${field}\u0001`;
  const counterPrefix = `${field}\u0002`;
  const subEntries: Record<string, string> = {};
  let hasSubs = false;

  for (const [k, v] of Object.entries(meta.fields)) {
    if (k.startsWith(setPrefix) || k.startsWith(counterPrefix)) {
      subEntries[k] = v;
      hasSubs = true;
    }
  }

  return hasSubs
    ? `${baseOrField}\u0000${canonicalRecordJson(subEntries)}`
    : baseOrField;
};

const readRecordSetMemberWriteId = (
  records: RecordStore,
  recordSet: string,
  id: string,
  field: string,
  item: unknown
): string | null => {
  const meta = readRecordMeta(records, recordSet, id);

  if (!meta) return null;

  const memberKey = recordSetMemberKey(field, item);

  if (meta.fields && Object.hasOwn(meta.fields, memberKey)) {
    return meta.fields[memberKey] ?? meta.baseWriteId;
  }
  if (meta.fields && Object.hasOwn(meta.fields, field)) {
    return meta.fields[field] ?? meta.baseWriteId;
  }

  return meta.baseWriteId;
};

export const readRecordExpectedKeyWriteId = (
  records: RecordStore,
  recordSet: string,
  id: string,
  expectedKey: string
): string | null => {
  const parsedMember = parseRecordSetMemberKey(expectedKey);

  if (parsedMember) {
    const meta = readRecordMeta(records, recordSet, id);

    if (!meta) return null;
    if (meta.fields && Object.hasOwn(meta.fields, expectedKey)) {
      return meta.fields[expectedKey] ?? meta.baseWriteId;
    }
    if (meta.fields && Object.hasOwn(meta.fields, parsedMember.field)) {
      return meta.fields[parsedMember.field] ?? meta.baseWriteId;
    }

    return meta.baseWriteId;
  }

  return readRecordFieldWriteId(records, recordSet, id, expectedKey);
};

/** Fail closed if any entry in `records['record-meta']` is malformed. */
export const assertRecordMetaSet = (
  records: RecordStore,
  onError?: (message: string) => never
): void => {
  const version = getRecordSetVersion(records, V4_RECORD_META_SET);

  if (version === null) return;

  const fail = (message: string): never => {
    if (onError) onError(message);
    throw new Error(message);
  };

  for (const key of getRecordIds(records, V4_RECORD_META_SET)) {
    const parsedKey = parseRecordMetaKey(key);

    if (!parsedKey) {
      fail(`Invalid record-meta key "${key}".`);
    }

    const entry = readRecord(version, key);

    if (!entry || !isRecord(entry)) {
      fail(`Invalid record-meta entry "${key}": expected object.`);
      continue;
    }
    for (const prop of Object.keys(entry)) {
      if (prop !== 'baseWriteId' && prop !== 'fields') {
        fail(`Invalid record-meta entry "${key}": unexpected key "${prop}".`);
      }
    }
    if (
      typeof entry.baseWriteId !== 'string' ||
      entry.baseWriteId.length === 0 ||
      entry.baseWriteId.includes('\u0000')
    ) {
      fail(`Invalid record-meta entry "${key}": invalid baseWriteId.`);
    }
    const entryFields = entry.fields;

    if (entryFields !== undefined) {
      if (!isRecord(entryFields)) {
        fail(`Invalid record-meta entry "${key}": fields must be an object.`);
      } else {
        for (const [fieldKey, value] of Object.entries(entryFields)) {
          if (
            !isSafeV4Key(fieldKey) ||
            typeof value !== 'string' ||
            value.length === 0 ||
            value.includes('\u0000')
          ) {
            fail(
              `Invalid record-meta entry "${key}": invalid field writeId for "${fieldKey}".`
            );
          }
        }
      }
    }
  }
};

const keepsRecordSetInProjection = (
  set: string,
  declaredRecordSets: ReadonlyMap<string, unknown> | undefined
) =>
  set === V4_REGISTER_SET ||
  set === V4_RECORD_META_SET ||
  set.startsWith('authored-') ||
  declaredRecordSets?.has(set) === true;

/**
 * Project `records` down to declared, internal (`shared-state`, `record-meta`),
 * and fail-closed `authored-*` record sets, validating `record-meta` first and
 * pruning any `record-meta` entries whose owning record set is omitted.
 */
export const omitUndeclaredRecordSets = (
  records: RecordStore,
  declaredRecordSets: ReadonlyMap<string, unknown> | undefined
): RecordStore => {
  assertRecordMetaSet(records);

  const setNames = Object.keys(records);

  if (setNames.length === 0) return records;

  const ops = new Map<string, Map<string, string | null>>();

  for (const set of setNames) {
    if (keepsRecordSetInProjection(set, declaredRecordSets)) continue;

    const drops = new Map<string, string | null>();

    for (const id of getRecordIds(records, set)) {
      drops.set(id, null);
    }
    if (drops.size > 0) ops.set(set, drops);
  }

  const metaVersion = getRecordSetVersion(records, V4_RECORD_META_SET);

  if (metaVersion !== null) {
    const metaDrops = new Map<string, string | null>();

    for (const key of getRecordIds(records, V4_RECORD_META_SET)) {
      const parsed = parseRecordMetaKey(key);

      if (
        parsed &&
        !keepsRecordSetInProjection(parsed.recordSet, declaredRecordSets)
      ) {
        metaDrops.set(key, null);
      }
    }
    if (metaDrops.size > 0) ops.set(V4_RECORD_META_SET, metaDrops);
  }

  return ops.size === 0 ? records : applyRecordOps(records, ops);
};

const writeRawRecord = (
  records: RecordStore,
  set: string,
  id: string,
  value: Readonly<Record<string, unknown>>
): RecordStore =>
  applyRecordOps(
    records,
    new Map([[set, new Map([[id, canonicalRecordJson(value)]])]])
  );

const writeRecordMeta = (
  records: RecordStore,
  recordSet: string,
  id: string,
  meta: StoredRecordMeta | null
): RecordStore => {
  const key = recordMetaKey(recordSet, id);

  if (meta === null) {
    return applyRecordOps(records, recordDrop(V4_RECORD_META_SET, key));
  }

  const payload =
    meta.fields && Object.keys(meta.fields).length > 0
      ? { baseWriteId: meta.baseWriteId, fields: meta.fields }
      : { baseWriteId: meta.baseWriteId };

  return writeRawRecord(records, V4_RECORD_META_SET, key, payload);
};

export const touchedDeltaKeys = (
  delta: V4RecordPropDelta
): ReadonlySet<string> => touchedRecordDeltaKeys(delta);

export const filterDeltaByExpected = (
  records: RecordStore,
  recordSet: string,
  id: string,
  delta: V4RecordPropDelta,
  expectedIds: Readonly<Record<string, string | null>> | undefined,
  targetRecord?: Readonly<JsonRecord>
): Readonly<{ delta: V4RecordPropDelta; dropped: boolean }> => {
  const set: JsonRecord = {};
  const unset: string[] = [];
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const increment: Record<string, number> = {};
  let dropped = false;

  const fieldAllowed = (key: string): boolean => {
    if (!expectedIds || !Object.hasOwn(expectedIds, key)) return true;

    return (
      readRecordFieldWriteId(records, recordSet, id, key) === expectedIds[key]
    );
  };

  const counterBaseAllowed = (key: string): boolean => {
    if (!expectedIds || !Object.hasOwn(expectedIds, key)) return true;

    return (
      readRecordFieldBaseWriteId(records, recordSet, id, key) ===
      expectedIds[key]
    );
  };

  if (delta.set) {
    for (const [key, value] of Object.entries(delta.set)) {
      if (fieldAllowed(key)) set[key] = cloneJson(value);
      else dropped = true;
    }
  }
  if (delta.unset) {
    for (const key of delta.unset) {
      if (fieldAllowed(key)) unset.push(key);
      else dropped = true;
    }
  }
  if (delta.increment) {
    for (const [key, amount] of Object.entries(delta.increment)) {
      if (amount === 0) continue;
      if (counterBaseAllowed(key)) increment[key] = amount;
      else dropped = true;
    }
  }
  if (delta.add) {
    for (const [key, values] of Object.entries(delta.add)) {
      const targetVal = targetRecord?.[key];

      if (
        !fieldAllowed(key) ||
        (targetVal !== undefined && !Array.isArray(targetVal))
      ) {
        dropped = true;
        continue;
      }

      const kept: unknown[] = [];

      for (const item of values) {
        const mk = recordSetMemberKey(key, item);

        if (
          expectedIds &&
          Object.hasOwn(expectedIds, mk) &&
          readRecordSetMemberWriteId(records, recordSet, id, key, item) !==
            expectedIds[mk]
        ) {
          dropped = true;
          continue;
        }
        kept.push(cloneJson(item));
      }

      if (kept.length > 0 || values.length === 0) add[key] = kept;
    }
  }
  if (delta.remove) {
    for (const [key, values] of Object.entries(delta.remove)) {
      const targetVal = targetRecord?.[key];

      if (
        !fieldAllowed(key) ||
        (targetVal !== undefined && !Array.isArray(targetVal))
      ) {
        dropped = true;
        continue;
      }

      const kept: unknown[] = [];

      for (const item of values) {
        const mk = recordSetMemberKey(key, item);

        if (
          expectedIds &&
          Object.hasOwn(expectedIds, mk) &&
          readRecordSetMemberWriteId(records, recordSet, id, key, item) !==
            expectedIds[mk]
        ) {
          dropped = true;
          continue;
        }
        kept.push(cloneJson(item));
      }

      if (kept.length > 0) remove[key] = kept;
    }
  }

  return {
    delta: {
      ...(Object.keys(add).length > 0 ? { add } : {}),
      ...(Object.keys(increment).length > 0 ? { increment } : {}),
      ...(Object.keys(remove).length > 0 ? { remove } : {}),
      ...(Object.keys(set).length > 0 ? { set } : {}),
      ...(unset.length > 0 ? { unset: unset.sort() } : {}),
    },
    dropped,
  };
};

const clearFieldMemberWriteIds = (
  fields: Record<string, string>,
  key: string
) => {
  const setPrefix = `${key}\u0001`;
  const counterPrefix = `${key}\u0002`;

  for (const existingKey of Object.keys(fields)) {
    if (
      existingKey.startsWith(setPrefix) ||
      existingKey.startsWith(counterPrefix)
    ) {
      delete fields[existingKey];
    }
  }
};

export const applyV4RecordStep = (
  records: RecordStore,
  step: V4RecordStep
): RecordStore => {
  if (step.recordSet === V4_REGISTER_SET) {
    const currentWriteId = readRecordWriteId(records, V4_REGISTER_SET, step.id);

    if (step.action === 'drop') {
      if (
        step.expectedWriteId !== undefined &&
        currentWriteId !== step.expectedWriteId
      ) {
        return records;
      }

      return applyRecordOps(records, recordDrop(V4_REGISTER_SET, step.id));
    }

    if (step.action === 'put') {
      if (
        step.expectedWriteId !== undefined &&
        currentWriteId !== step.expectedWriteId
      ) {
        return records;
      }

      return writeRawRecord(records, V4_REGISTER_SET, step.id, {
        value: cloneJson(step.record.value),
        writeId: step.writeId,
      });
    }

    // patch on shared-state: guard on `value` field if present
    const expected = step.expectedWriteIds?.value;

    if (expected !== undefined && currentWriteId !== expected) {
      return records;
    }
    if (step.delta.unset?.includes('value')) {
      return applyRecordOps(records, recordDrop(V4_REGISTER_SET, step.id));
    }
    if (step.delta.set && Object.hasOwn(step.delta.set, 'value')) {
      return writeRawRecord(records, V4_REGISTER_SET, step.id, {
        value: cloneJson(step.delta.set.value),
        writeId: step.writeId,
      });
    }

    return records;
  }

  // Mutable user record set
  if (step.action === 'drop') {
    const currentWriteId = readRecordWriteId(records, step.recordSet, step.id);

    if (
      step.expectedWriteId !== undefined &&
      currentWriteId !== step.expectedWriteId
    ) {
      return records;
    }

    const withoutRecord = applyRecordOps(
      records,
      recordDrop(step.recordSet, step.id)
    );

    return writeRecordMeta(withoutRecord, step.recordSet, step.id, null);
  }

  if (step.action === 'put') {
    const currentWriteId = readRecordWriteId(records, step.recordSet, step.id);

    if (
      step.expectedWriteId !== undefined &&
      currentWriteId !== step.expectedWriteId
    ) {
      return records;
    }

    const withRecord = writeRawRecord(
      records,
      step.recordSet,
      step.id,
      step.record
    );
    const meta: StoredRecordMeta =
      step.fieldWriteIds && Object.keys(step.fieldWriteIds).length > 0
        ? {
            baseWriteId: step.writeId,
            fields: { ...step.fieldWriteIds },
          }
        : { baseWriteId: step.writeId };

    return writeRecordMeta(withRecord, step.recordSet, step.id, meta);
  }

  // action === 'patch'
  const currentRecord = readRecord(
    getRecordSetVersion(records, step.recordSet),
    step.id
  );

  // Remote patch on an absent record is a safe no-op (drop wins over concurrent patch).
  if (!currentRecord) return records;

  const currentMeta = readRecordMeta(records, step.recordSet, step.id);
  const { delta: effectiveDelta } = filterDeltaByExpected(
    records,
    step.recordSet,
    step.id,
    step.delta,
    step.expectedWriteIds,
    currentRecord
  );

  if (isEmptyRecordPropDelta(effectiveDelta)) return records;

  const nextRecord = applyRecordPropDelta(currentRecord, effectiveDelta);
  const nextFields: Record<string, string> = {
    ...currentMeta?.fields,
  };

  for (const key of Object.keys(effectiveDelta.set ?? {})) {
    clearFieldMemberWriteIds(nextFields, key);
    nextFields[key] = step.writeId;
  }
  for (const key of effectiveDelta.unset ?? []) {
    clearFieldMemberWriteIds(nextFields, key);
    nextFields[key] = step.writeId;
  }
  for (const key of Object.keys(effectiveDelta.increment ?? {})) {
    nextFields[recordCounterWriteKey(key, step.writeId)] = step.writeId;
  }
  for (const [key, values] of Object.entries(effectiveDelta.add ?? {})) {
    for (const item of values) {
      nextFields[recordSetMemberKey(key, item)] = step.writeId;
    }
  }
  for (const [key, values] of Object.entries(effectiveDelta.remove ?? {})) {
    for (const item of values) {
      nextFields[recordSetMemberKey(key, item)] = step.writeId;
    }
  }

  const nextMeta: StoredRecordMeta = {
    baseWriteId: currentMeta?.baseWriteId ?? 'init',
    fields: nextFields,
  };

  const withRecord = writeRawRecord(
    records,
    step.recordSet,
    step.id,
    nextRecord
  );

  return writeRecordMeta(withRecord, step.recordSet, step.id, nextMeta);
};

export const applyV4RecordSteps = (
  records: RecordStore,
  steps: readonly V4Step[]
): RecordStore => {
  let next = records;

  for (const step of steps) {
    if (step.op !== 'patch_record') continue;
    assertV4Step(step);
    next = applyV4RecordStep(next, step);
  }

  return next;
};

const sanitizeRecordWriteId = (raw: string): string =>
  raw.includes('\u0000') ? raw.replaceAll('\u0000', ':') : raw;

const fallbackInverseWriteId = (
  afterWriteId: string | null,
  beforeWriteId: string | null,
  stepWriteId: string
): string => {
  const base = sanitizeRecordWriteId(`${afterWriteId ?? stepWriteId}:inv`);

  if (base !== afterWriteId && base !== beforeWriteId) return base;

  return `${base}:1`;
};

const diffRecordsToPropDelta = (
  before: Readonly<JsonRecord>,
  after: Readonly<JsonRecord>,
  setKeys: ReadonlySet<string>,
  pureIncrementNets: ReadonlyMap<string, number>
): V4RecordPropDelta => {
  const set: JsonRecord = {};
  const unset: string[] = [];
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const increment: Record<string, number> = {};

  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const key of [...keys].sort()) {
    const hadBefore = Object.hasOwn(before, key);
    const hasAfter = Object.hasOwn(after, key);

    if (hadBefore && hasAfter && jsonEqual(before[key], after[key])) continue;

    const netInc = pureIncrementNets.get(key);

    if (
      netInc !== undefined &&
      netInc !== 0 &&
      hadBefore &&
      typeof before[key] === 'number' &&
      Number.isSafeInteger(before[key]) &&
      hasAfter &&
      typeof after[key] === 'number' &&
      Number.isSafeInteger(after[key]) &&
      after[key] - before[key] === netInc
    ) {
      increment[key] = -netInc;
      continue;
    }

    if (
      setKeys.has(key) &&
      hadBefore &&
      Array.isArray(before[key]) &&
      (!hasAfter || Array.isArray(after[key]))
    ) {
      const beforeArr = before[key] as readonly unknown[];
      const afterArr = hasAfter ? (after[key] as readonly unknown[]) : [];
      const added = subtractV4SetValues(beforeArr, afterArr);
      const removed = subtractV4SetValues(afterArr, beforeArr);

      if (added.length > 0) add[key] = added;
      if (removed.length > 0) remove[key] = removed;
      continue;
    }

    if (hadBefore) {
      set[key] = cloneJson(before[key]);
    } else {
      unset.push(key);
    }
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(increment).length > 0 ? { increment } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};

export const invertV4RecordSteps = (
  beforeRecords: RecordStore,
  recordSteps: readonly V4RecordStep[],
  mintWriteId?: () => string
): readonly V4RecordStep[] => {
  if (recordSteps.length === 0) return [];

  if (recordSteps.length === 1 && recordSteps[0]) {
    const only = recordSteps[0];

    if (
      only.recordSet !== V4_REGISTER_SET &&
      (only.action === 'put' || only.action === 'drop') &&
      only.expectedWriteId === undefined
    ) {
      const beforeRecord = readRecord(
        getRecordSetVersion(beforeRecords, only.recordSet),
        only.id
      );

      if (only.action === 'drop') {
        if (!beforeRecord) return [];

        return [
          {
            action: 'put',
            expectedWriteId: null,
            id: only.id,
            op: 'patch_record',
            record: cloneJson(beforeRecord),
            recordSet: only.recordSet,
            writeId: mintWriteId ? mintWriteId() : `inv:${only.writeId}`,
          },
        ];
      }

      const expectedAfterPut = computeRecordWriteIdFromMeta({
        baseWriteId: only.writeId,
        ...(only.fieldWriteIds && Object.keys(only.fieldWriteIds).length > 0
          ? { fields: only.fieldWriteIds }
          : {}),
      });

      if (!beforeRecord) {
        return [
          {
            action: 'drop',
            expectedWriteId: expectedAfterPut,
            id: only.id,
            op: 'patch_record',
            recordSet: only.recordSet,
            writeId: mintWriteId ? mintWriteId() : `inv:${only.writeId}`,
          },
        ];
      }

      return [
        {
          action: 'put',
          expectedWriteId: expectedAfterPut,
          id: only.id,
          op: 'patch_record',
          record: cloneJson(beforeRecord),
          recordSet: only.recordSet,
          writeId: mintWriteId ? mintWriteId() : `inv:${only.writeId}`,
        },
      ];
    }
  }

  const afterRecords = applyV4RecordSteps(beforeRecords, recordSteps);
  const touched = new Map<
    string,
    {
      incBlocked: Set<string>;
      incNets: Map<string, number>;
      lastStep: V4RecordStep;
      setKeys: Set<string>;
    }
  >();

  for (const step of recordSteps) {
    const key = recordMetaKey(step.recordSet, step.id);
    let entry = touched.get(key);

    if (!entry) {
      entry = {
        incBlocked: new Set(),
        incNets: new Map(),
        lastStep: step,
        setKeys: new Set(),
      };
      touched.set(key, entry);
    }
    entry.lastStep = step;
    if (step.action === 'patch') {
      for (const k of Object.keys(step.delta.add ?? {})) {
        entry.setKeys.add(k);
        entry.incBlocked.add(k);
      }
      for (const k of Object.keys(step.delta.remove ?? {})) {
        entry.setKeys.add(k);
        entry.incBlocked.add(k);
      }
      for (const k of Object.keys(step.delta.set ?? {})) {
        entry.incBlocked.add(k);
      }
      for (const k of step.delta.unset ?? []) {
        entry.incBlocked.add(k);
      }
      for (const [k, amt] of Object.entries(step.delta.increment ?? {})) {
        if (!entry.incBlocked.has(k)) {
          entry.incNets.set(k, (entry.incNets.get(k) ?? 0) + amt);
        }
      }
    } else {
      entry.incNets.clear();
    }
  }

  const result: V4RecordStep[] = [];

  for (const { incBlocked, incNets, lastStep, setKeys } of touched.values()) {
    const pureIncNets = new Map<string, number>();

    for (const [k, net] of incNets) {
      if (!incBlocked.has(k) && net !== 0) pureIncNets.set(k, net);
    }
    const { id, recordSet } = lastStep;
    const beforeRecord = readRecord(
      getRecordSetVersion(beforeRecords, recordSet),
      id
    );
    const afterRecord = readRecord(
      getRecordSetVersion(afterRecords, recordSet),
      id
    );
    const beforeWriteId = readRecordWriteId(beforeRecords, recordSet, id);
    const afterWriteId = readRecordWriteId(afterRecords, recordSet, id);

    if (
      jsonEqual(beforeRecord, afterRecord) &&
      beforeWriteId === afterWriteId
    ) {
      continue;
    }

    const writeId = mintWriteId
      ? mintWriteId()
      : fallbackInverseWriteId(afterWriteId, beforeWriteId, lastStep.writeId);

    if (recordSet === V4_REGISTER_SET) {
      if (beforeRecord === undefined) {
        result.push({
          action: 'drop',
          expectedWriteId: afterWriteId,
          id,
          op: 'patch_record',
          recordSet,
          writeId,
        });
      } else {
        result.push({
          action: 'put',
          expectedWriteId: afterWriteId,
          id,
          op: 'patch_record',
          record: { value: cloneJson(beforeRecord.value) },
          recordSet,
          writeId,
        });
      }
      continue;
    }

    if (beforeRecord === undefined) {
      result.push({
        action: 'drop',
        expectedWriteId: afterWriteId,
        id,
        op: 'patch_record',
        recordSet,
        writeId,
      });
      continue;
    }

    if (afterRecord === undefined) {
      result.push({
        action: 'put',
        expectedWriteId: null,
        id,
        op: 'patch_record',
        record: cloneJson(beforeRecord),
        recordSet,
        writeId,
      });
      continue;
    }

    const delta = diffRecordsToPropDelta(
      beforeRecord,
      afterRecord,
      setKeys,
      pureIncNets
    );

    if (isEmptyRecordPropDelta(delta)) continue;

    const expectedWriteIds: Record<string, string | null> = {};

    for (const key of Object.keys(delta.set ?? {})) {
      expectedWriteIds[key] = readRecordFieldWriteId(
        afterRecords,
        recordSet,
        id,
        key
      );
    }
    for (const key of delta.unset ?? []) {
      expectedWriteIds[key] = readRecordFieldWriteId(
        afterRecords,
        recordSet,
        id,
        key
      );
    }
    for (const key of Object.keys(delta.increment ?? {})) {
      expectedWriteIds[key] = readRecordFieldBaseWriteId(
        afterRecords,
        recordSet,
        id,
        key
      );
    }
    for (const [key, items] of Object.entries(delta.add ?? {})) {
      for (const item of items) {
        expectedWriteIds[recordSetMemberKey(key, item)] =
          readRecordSetMemberWriteId(afterRecords, recordSet, id, key, item);
      }
    }
    for (const [key, items] of Object.entries(delta.remove ?? {})) {
      for (const item of items) {
        expectedWriteIds[recordSetMemberKey(key, item)] =
          readRecordSetMemberWriteId(afterRecords, recordSet, id, key, item);
      }
    }

    result.push({
      action: 'patch',
      delta,
      ...(Object.keys(expectedWriteIds).length > 0 ? { expectedWriteIds } : {}),
      id,
      op: 'patch_record',
      recordSet,
      writeId,
    });
  }

  return result;
};

/** Compose two sequential `V4RecordPropDelta` objects (`first` followed by `second`). */
const composePropDeltas = (
  first: V4RecordPropDelta,
  second: V4RecordPropDelta
): V4RecordPropDelta => composeRecordPropDeltas(first, second);

/**
 * Collapse consecutive `patch_record` steps in merged history batches while
 * preserving per-field deltas and first `expectedWriteId` / `expectedWriteIds`.
 */
export const collapseHistoryRecordSteps = (
  steps: readonly V4Step[]
): readonly V4Step[] => {
  const collapsed: V4Step[] = [];
  const lastIndexByKey = new Map<string, number>();

  for (const step of steps) {
    if (step.op !== 'patch_record') {
      collapsed.push(step);
      continue;
    }

    const key = recordMetaKey(step.recordSet, step.id);
    const prevIndex = lastIndexByKey.get(key);

    if (prevIndex === undefined) {
      lastIndexByKey.set(key, collapsed.length);
      collapsed.push(step);
      continue;
    }

    const prev = collapsed[prevIndex] as V4RecordStep;

    if (prev.action === 'patch' && step.action === 'patch') {
      const mergedDelta = composePropDeltas(prev.delta, step.delta);
      const mergedExpected: Record<string, string | null> = {};
      const mergedScalarKeys = new Set<string>([
        ...Object.keys(mergedDelta.set ?? {}),
        ...(mergedDelta.unset ?? []),
      ]);

      if (step.expectedWriteIds) {
        for (const [fieldKey, val] of Object.entries(step.expectedWriteIds)) {
          if (
            prev.expectedWriteIds &&
            Object.hasOwn(prev.expectedWriteIds, fieldKey)
          ) {
            mergedExpected[fieldKey] = prev.expectedWriteIds[fieldKey] ?? null;
          } else if (val !== prev.writeId) {
            if (
              typeof val === 'string' &&
              !parseRecordSetMemberKey(fieldKey) &&
              mergedScalarKeys.has(fieldKey) &&
              prev.expectedWriteIds
            ) {
              const prefix = `${fieldKey}\u0001`;
              const parsed = parseRecordWriteIdToMeta(val);
              const memberFields: Record<string, string> = { ...parsed.fields };
              let overlaid = false;

              for (const [pk, pv] of Object.entries(prev.expectedWriteIds)) {
                if (
                  pk.startsWith(prefix) &&
                  typeof pv === 'string' &&
                  pv.length > 0
                ) {
                  memberFields[pk] = pv;
                  overlaid = true;
                }
              }

              mergedExpected[fieldKey] = overlaid
                ? `${parsed.baseWriteId}\u0000${canonicalRecordJson(memberFields)}`
                : val;
            } else {
              mergedExpected[fieldKey] = val;
            }
          }
        }
      }
      if (prev.expectedWriteIds) {
        for (const [fieldKey, val] of Object.entries(prev.expectedWriteIds)) {
          const parsedMember = parseRecordSetMemberKey(fieldKey);

          if (parsedMember && mergedScalarKeys.has(parsedMember.field)) {
            continue;
          }
          if (!Object.hasOwn(mergedExpected, fieldKey)) {
            mergedExpected[fieldKey] = val;
          }
        }
      }

      collapsed[prevIndex] = {
        action: 'patch',
        delta: mergedDelta,
        ...(Object.keys(mergedExpected).length > 0
          ? { expectedWriteIds: mergedExpected }
          : {}),
        id: step.id,
        op: 'patch_record',
        recordSet: step.recordSet,
        writeId: step.writeId,
      };
      continue;
    }

    if (prev.action === 'put' && step.action === 'patch') {
      const nextRecord = applyRecordPropDelta(prev.record, step.delta);

      collapsed[prevIndex] = {
        action: 'put',
        ...(prev.expectedWriteId !== undefined
          ? { expectedWriteId: prev.expectedWriteId }
          : {}),
        id: step.id,
        op: 'patch_record',
        record: nextRecord,
        recordSet: step.recordSet,
        writeId: step.writeId,
      };
      continue;
    }

    if (
      prev.action === 'patch' &&
      (step.action === 'drop' || step.action === 'put')
    ) {
      let mergedExpectedWriteId: string | null | undefined =
        step.expectedWriteId;

      if (
        typeof step.expectedWriteId === 'string' &&
        prev.expectedWriteIds &&
        Object.keys(prev.expectedWriteIds).length > 0
      ) {
        const parsed = parseRecordWriteIdToMeta(step.expectedWriteId);
        const fields: Record<string, string> = { ...parsed.fields };

        for (const [fieldKey, val] of Object.entries(prev.expectedWriteIds)) {
          if (typeof val === 'string' && val.length > 0) {
            if (!parseRecordSetMemberKey(fieldKey)) {
              clearFieldMemberWriteIds(fields, fieldKey);
            }
            fields[fieldKey] = val;
          }
        }
        mergedExpectedWriteId = computeRecordWriteIdFromMeta({
          baseWriteId: parsed.baseWriteId,
          fields,
        });
      }

      collapsed[prevIndex] =
        step.action === 'drop'
          ? {
              action: 'drop',
              ...(mergedExpectedWriteId !== undefined
                ? { expectedWriteId: mergedExpectedWriteId }
                : {}),
              id: step.id,
              op: 'patch_record',
              recordSet: step.recordSet,
              writeId: step.writeId,
            }
          : {
              action: 'put',
              ...(mergedExpectedWriteId !== undefined
                ? { expectedWriteId: mergedExpectedWriteId }
                : {}),
              id: step.id,
              op: 'patch_record',
              record: step.record,
              recordSet: step.recordSet,
              writeId: step.writeId,
            };
      continue;
    }

    if (
      (prev.action === 'put' || prev.action === 'drop') &&
      (step.action === 'put' || step.action === 'drop')
    ) {
      collapsed[prevIndex] =
        step.action === 'drop'
          ? {
              action: 'drop',
              ...(prev.expectedWriteId !== undefined
                ? { expectedWriteId: prev.expectedWriteId }
                : {}),
              id: step.id,
              op: 'patch_record',
              recordSet: step.recordSet,
              writeId: step.writeId,
            }
          : {
              action: 'put',
              ...(prev.expectedWriteId !== undefined
                ? { expectedWriteId: prev.expectedWriteId }
                : {}),
              id: step.id,
              op: 'patch_record',
              record: step.record,
              recordSet: step.recordSet,
              writeId: step.writeId,
            };
      continue;
    }

    lastIndexByKey.set(key, collapsed.length);
    collapsed.push(step);
  }

  return collapsed;
};

const stripRecordStepExpected = (step: V4RecordStep): V4RecordStep => {
  if (step.action === 'drop') {
    return {
      action: 'drop',
      id: step.id,
      op: 'patch_record',
      recordSet: step.recordSet,
      writeId: step.writeId,
    };
  }
  if (step.action === 'put') {
    return {
      action: 'put',
      ...(step.fieldWriteIds ? { fieldWriteIds: step.fieldWriteIds } : {}),
      id: step.id,
      op: 'patch_record',
      record: step.record,
      recordSet: step.recordSet,
      writeId: step.writeId,
    };
  }

  return {
    action: 'patch',
    delta: step.delta,
    id: step.id,
    op: 'patch_record',
    recordSet: step.recordSet,
    writeId: step.writeId,
  };
};

const filterExpectedWriteIdsForDelta = (
  expectedIds: Readonly<Record<string, string | null>> | undefined,
  delta: V4RecordPropDelta
): Record<string, string | null> | undefined => {
  if (!expectedIds) return undefined;

  const filteredExpected: Record<string, string | null> = {};

  for (const key of touchedDeltaKeys(delta)) {
    if (Object.hasOwn(expectedIds, key)) {
      filteredExpected[key] = expectedIds[key] ?? null;
    }
  }
  for (const [key, values] of Object.entries(delta.add ?? {})) {
    for (const item of values) {
      const mk = recordSetMemberKey(key, item);

      if (Object.hasOwn(expectedIds, mk)) {
        filteredExpected[mk] = expectedIds[mk] ?? null;
      }
    }
  }
  for (const [key, values] of Object.entries(delta.remove ?? {})) {
    for (const item of values) {
      const mk = recordSetMemberKey(key, item);

      if (Object.hasOwn(expectedIds, mk)) {
        filteredExpected[mk] = expectedIds[mk] ?? null;
      }
    }
  }

  return Object.keys(filteredExpected).length > 0
    ? filteredExpected
    : undefined;
};

const filterActiveRecordStep = (
  records: RecordStore,
  step: V4RecordStep
): V4RecordStep | null => {
  if (step.action === 'drop' || step.action === 'put') {
    if (step.expectedWriteId === undefined) return step;
    const current = readRecordWriteId(records, step.recordSet, step.id);

    return current === step.expectedWriteId ? step : null;
  }

  const currentRecord = readRecord(
    getRecordSetVersion(records, step.recordSet),
    step.id
  );

  if (!currentRecord && step.recordSet !== V4_REGISTER_SET) return null;

  const expectedIds = step.expectedWriteIds;
  const { delta: filteredDelta, dropped } = filterDeltaByExpected(
    records,
    step.recordSet,
    step.id,
    step.delta,
    expectedIds,
    currentRecord
  );

  if (isEmptyRecordPropDelta(filteredDelta)) return null;
  if (!expectedIds && !dropped) return step;

  const filteredExpected = filterExpectedWriteIdsForDelta(
    expectedIds,
    filteredDelta
  );

  return {
    action: 'patch',
    delta: filteredDelta,
    ...(filteredExpected ? { expectedWriteIds: filteredExpected } : {}),
    id: step.id,
    op: 'patch_record',
    recordSet: step.recordSet,
    writeId: step.writeId,
  };
};

const restoreStepFromState = (
  records: RecordStore,
  recordSet: string,
  id: string,
  fallbackWriteId: string
): V4RecordStep => {
  const record = readRecord(getRecordSetVersion(records, recordSet), id);
  const meta = readRecordMeta(records, recordSet, id);

  if (!record) {
    return {
      action: 'drop',
      id,
      op: 'patch_record',
      recordSet,
      writeId: fallbackWriteId,
    };
  }

  return {
    action: 'put',
    ...(meta?.fields && Object.keys(meta.fields).length > 0
      ? { fieldWriteIds: meta.fields }
      : {}),
    id,
    op: 'patch_record',
    record: cloneJson(record),
    recordSet,
    writeId: meta?.baseWriteId ?? fallbackWriteId,
  };
};

/**
 * Exact TP1 pairwise transform for two concurrent `patch_record` steps on the
 * same `(recordSet, id)`. Room-order LWW (`b` wins) except CAS-guarded undo
 * steps whose expected writeId was superseded by `a`, and `drop` wins over
 * concurrent `patch` so partial records never resurrect without required fields.
 */
export const transformV4RecordStepPair = (
  records: RecordStore,
  a: V4RecordStep,
  b: V4RecordStep
): Readonly<{
  aPrime: readonly V4RecordStep[];
  bOutcome: 'applied' | 'satisfied';
  bPrime: readonly V4RecordStep[];
  ok: true;
}> => {
  if (a.recordSet !== b.recordSet || a.id !== b.id) {
    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  const activeA = filterActiveRecordStep(records, a);
  const activeB = filterActiveRecordStep(records, b);

  if (!activeA && !activeB) {
    return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
  }
  if (!activeA && activeB) {
    return { aPrime: [], bOutcome: 'applied', bPrime: [activeB], ok: true };
  }
  if (!activeB || !activeA) {
    return {
      aPrime: activeA ? [activeA] : [],
      bOutcome: 'satisfied',
      bPrime: [],
      ok: true,
    };
  }

  const afterA = applyV4RecordStep(records, activeA);
  const afterAWriteId = readRecordWriteId(afterA, a.recordSet, a.id);

  // 1. Both drop -> identical empty state
  if (activeA.action === 'drop' && activeB.action === 'drop') {
    return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
  }

  // 2. drop vs patch -> drop always wins (schema-safe: prevents partial resurrection)
  if (activeA.action === 'drop' && activeB.action === 'patch') {
    return {
      aPrime: [stripRecordStepExpected(activeA)],
      bOutcome: 'satisfied',
      bPrime: [],
      ok: true,
    };
  }

  // 3. patch vs drop
  if (activeA.action === 'patch' && activeB.action === 'drop') {
    if (
      activeB.expectedWriteId !== undefined &&
      afterAWriteId !== activeB.expectedWriteId
    ) {
      return {
        aPrime: [
          restoreStepFromState(afterA, a.recordSet, a.id, activeA.writeId),
        ],
        bOutcome: 'satisfied',
        bPrime: [],
        ok: true,
      };
    }

    return {
      aPrime: [],
      bOutcome: 'applied',
      bPrime: [stripRecordStepExpected(activeB)],
      ok: true,
    };
  }

  // 4. Whole-record pairs: (put|drop) vs (put|drop)
  if (activeA.action !== 'patch' && activeB.action !== 'patch') {
    if (
      activeB.expectedWriteId !== undefined &&
      afterAWriteId !== activeB.expectedWriteId
    ) {
      return {
        aPrime: [stripRecordStepExpected(activeA)],
        bOutcome: 'satisfied',
        bPrime: [],
        ok: true,
      };
    }

    return {
      aPrime: [],
      bOutcome: 'applied',
      bPrime: [stripRecordStepExpected(activeB)],
      ok: true,
    };
  }

  // 5. patch vs put
  if (activeA.action === 'patch' && activeB.action === 'put') {
    if (
      activeB.expectedWriteId !== undefined &&
      afterAWriteId !== activeB.expectedWriteId
    ) {
      return {
        aPrime: [
          restoreStepFromState(afterA, a.recordSet, a.id, activeA.writeId),
        ],
        bOutcome: 'satisfied',
        bPrime: [],
        ok: true,
      };
    }

    return {
      aPrime: [],
      bOutcome: 'applied',
      bPrime: [stripRecordStepExpected(activeB)],
      ok: true,
    };
  }

  // 6. put vs patch
  if (activeA.action === 'put' && activeB.action === 'patch') {
    const afterARecord = readRecord(
      getRecordSetVersion(afterA, a.recordSet),
      a.id
    );
    const { delta: bEffectiveDelta } = filterDeltaByExpected(
      afterA,
      a.recordSet,
      a.id,
      activeB.delta,
      activeB.expectedWriteIds,
      afterARecord
    );

    const cleanA = stripRecordStepExpected(activeA);

    if (isEmptyRecordPropDelta(bEffectiveDelta)) {
      return {
        aPrime: [cleanA],
        bOutcome: 'satisfied',
        bPrime: [],
        ok: true,
      };
    }

    const remainingExpectedWriteIds = filterExpectedWriteIdsForDelta(
      activeB.expectedWriteIds,
      bEffectiveDelta
    );
    const bPatch: V4RecordStep = {
      action: 'patch',
      delta: bEffectiveDelta,
      ...(remainingExpectedWriteIds
        ? { expectedWriteIds: remainingExpectedWriteIds }
        : {}),
      id: activeB.id,
      op: 'patch_record',
      recordSet: activeB.recordSet,
      writeId: activeB.writeId,
    };

    return {
      aPrime: [cleanA, bPatch],
      bOutcome: 'applied',
      bPrime: [bPatch],
      ok: true,
    };
  }

  // 7. patch vs patch
  const patchA = activeA as Extract<V4RecordStep, { action: 'patch' }>;
  const patchB = activeB as Extract<V4RecordStep, { action: 'patch' }>;
  const afterARecord = readRecord(
    getRecordSetVersion(afterA, a.recordSet),
    a.id
  );
  const { delta: bEffectiveDelta, dropped: droppedAnyB } =
    filterDeltaByExpected(
      afterA,
      a.recordSet,
      a.id,
      patchB.delta,
      patchB.expectedWriteIds,
      afterARecord
    );

  if (isEmptyRecordPropDelta(bEffectiveDelta)) {
    return {
      aPrime: [restoreStepFromState(afterA, a.recordSet, a.id, patchA.writeId)],
      bOutcome: 'satisfied',
      bPrime: [],
      ok: true,
    };
  }

  const aKeys = touchedDeltaKeys(patchA.delta);
  const bKeys = touchedDeltaKeys(bEffectiveDelta);
  const remainingExpectedWriteIds = filterExpectedWriteIdsForDelta(
    patchB.expectedWriteIds,
    bEffectiveDelta
  );
  const bPatch: V4RecordStep = {
    action: 'patch',
    delta: bEffectiveDelta,
    ...(remainingExpectedWriteIds
      ? { expectedWriteIds: remainingExpectedWriteIds }
      : {}),
    id: patchB.id,
    op: 'patch_record',
    recordSet: patchB.recordSet,
    writeId: patchB.writeId,
  };
  let hasOverlappingNonCommutingOp = false;

  for (const key of aKeys) {
    if (!bKeys.has(key)) continue;
    const aHasSet =
      Object.hasOwn(patchA.delta.add ?? {}, key) ||
      Object.hasOwn(patchA.delta.remove ?? {}, key);
    const bHasSet =
      Object.hasOwn(bEffectiveDelta.add ?? {}, key) ||
      Object.hasOwn(bEffectiveDelta.remove ?? {}, key);
    const aHasInc = Object.hasOwn(patchA.delta.increment ?? {}, key);
    const bHasInc = Object.hasOwn(bEffectiveDelta.increment ?? {}, key);

    if (aHasSet || bHasSet) {
      hasOverlappingNonCommutingOp = true;
      break;
    }
    if ((aHasInc && !bHasInc) || (!aHasInc && bHasInc)) {
      hasOverlappingNonCommutingOp = true;
      break;
    }
  }

  if (droppedAnyB || hasOverlappingNonCommutingOp) {
    const finalState = applyV4RecordStep(afterA, bPatch);

    return {
      aPrime: [
        restoreStepFromState(finalState, a.recordSet, a.id, patchA.writeId),
      ],
      bOutcome: 'applied',
      bPrime: [bPatch],
      ok: true,
    };
  }

  const aRemainingDelta = stripOverriddenRecordPropDelta(
    patchA.delta,
    bEffectiveDelta
  );
  const aPrime: V4RecordStep[] = isEmptyRecordPropDelta(aRemainingDelta)
    ? []
    : [
        {
          action: 'patch',
          delta: aRemainingDelta,
          id: patchA.id,
          op: 'patch_record',
          recordSet: patchA.recordSet,
          writeId: patchA.writeId,
        },
      ];

  return {
    aPrime,
    bOutcome: 'applied',
    bPrime: [bPatch],
    ok: true,
  };
};
