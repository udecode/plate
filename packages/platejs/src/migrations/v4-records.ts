import { cloneValue, type DocumentValue, type Step } from '../core';
import {
  applyPropDelta,
  assertNonEmptyId,
  assertSafeKey,
  isPlainObject,
  type V4RecordPropDelta,
  type V4Step,
} from './v4-types';

export const RECORD_META_SET = 'record-meta';
export const SHARED_STATE_SET = 'shared-state';

type PatchRecordStep = Extract<V4Step, { op: 'patch_record' }>;

interface StoredMetaEntry {
  readonly baseWriteId: string;
  readonly fields?: Record<string, string>;
}

function canonicalRecordJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalRecordJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${canonicalRecordJson(v)}`);
  }
  return `{${parts.join(',')}}`;
}

function recordMetaKey(recordSet: string, id: string): string {
  return JSON.stringify([recordSet, id]);
}

function recordSetMemberKey(field: string, item: unknown): string {
  return `${field}\u0001${canonicalRecordJson(item)}`;
}

function recordCounterWriteKey(field: string, writeId: string): string {
  return `${field}\u0002${writeId}`;
}

function computeRecordWriteIdFromMeta(
  meta: StoredMetaEntry | null
): string | null {
  if (!meta) return null;
  if (!meta.fields || Object.keys(meta.fields).length === 0) {
    return meta.baseWriteId;
  }
  return `${meta.baseWriteId}\u0000${canonicalRecordJson(meta.fields)}`;
}

function readRecordMetaEntry(
  doc: DocumentValue,
  recordSet: string,
  id: string
): StoredMetaEntry | null {
  const col =
    doc.records && Object.hasOwn(doc.records, RECORD_META_SET)
      ? doc.records[RECORD_META_SET]
      : undefined;
  if (!col) return null;
  const key = recordMetaKey(recordSet, id);
  if (!Object.hasOwn(col, key)) return null;
  const raw = col[key];
  if (!isPlainObject(raw) || typeof raw.baseWriteId !== 'string') return null;
  const fields = isPlainObject(raw.fields)
    ? cloneValue(raw.fields as Record<string, string>)
    : undefined;
  return {
    baseWriteId: raw.baseWriteId,
    ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
  };
}

function readRecordWriteId(
  doc: DocumentValue,
  recordSet: string,
  id: string
): string | null {
  if (recordSet === SHARED_STATE_SET) {
    const col =
      doc.records && Object.hasOwn(doc.records, SHARED_STATE_SET)
        ? doc.records[SHARED_STATE_SET]
        : undefined;
    if (!col || !Object.hasOwn(col, id)) return null;
    const raw = col[id];
    return isPlainObject(raw) && typeof raw.writeId === 'string'
      ? raw.writeId
      : null;
  }
  return computeRecordWriteIdFromMeta(readRecordMetaEntry(doc, recordSet, id));
}

function readFieldBaseWriteId(
  meta: StoredMetaEntry | null,
  field: string
): string | null {
  if (!meta) return null;
  return meta.fields && Object.hasOwn(meta.fields, field)
    ? (meta.fields[field] ?? meta.baseWriteId)
    : meta.baseWriteId;
}

function readFieldWriteId(
  meta: StoredMetaEntry | null,
  field: string
): string | null {
  if (!meta) return null;
  const baseOrField = readFieldBaseWriteId(meta, field);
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
}

function readSetMemberWriteId(
  meta: StoredMetaEntry | null,
  field: string,
  item: unknown
): string | null {
  if (!meta) return null;
  const memberKey = recordSetMemberKey(field, item);
  if (meta.fields && Object.hasOwn(meta.fields, memberKey)) {
    return meta.fields[memberKey] ?? meta.baseWriteId;
  }
  if (meta.fields && Object.hasOwn(meta.fields, field)) {
    return meta.fields[field] ?? meta.baseWriteId;
  }
  return meta.baseWriteId;
}

function clearFieldMemberWriteIds(
  fields: Record<string, string>,
  key: string
): void {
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
}

function filterDeltaByExpectedWriteIds(
  delta: V4RecordPropDelta,
  expected: Readonly<Record<string, string | null>> | undefined,
  meta: StoredMetaEntry | null,
  targetRecord: Readonly<Record<string, unknown>>
): V4RecordPropDelta {
  if (!expected) return delta;
  const fieldAllowed = (k: string): boolean => {
    if (!Object.hasOwn(expected, k) || expected[k] === undefined) return true;
    return readFieldWriteId(meta, k) === expected[k];
  };
  const counterBaseAllowed = (k: string): boolean => {
    if (!Object.hasOwn(expected, k) || expected[k] === undefined) return true;
    return readFieldBaseWriteId(meta, k) === expected[k];
  };
  const out: {
    add?: Record<string, readonly unknown[]>;
    increment?: Record<string, number>;
    remove?: Record<string, readonly unknown[]>;
    set?: Record<string, unknown>;
    unset?: string[];
  } = {};
  if (delta.set) {
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(delta.set)) {
      if (fieldAllowed(k)) kept[k] = v;
    }
    if (Object.keys(kept).length > 0) out.set = kept;
  }
  if (delta.unset) {
    const kept = delta.unset.filter(fieldAllowed);
    if (kept.length > 0) out.unset = kept;
  }
  if (delta.add) {
    const kept: Record<string, readonly unknown[]> = {};
    for (const [k, values] of Object.entries(delta.add)) {
      const targetVal = targetRecord[k];
      if (
        !fieldAllowed(k) ||
        (targetVal !== undefined && !Array.isArray(targetVal))
      ) {
        continue;
      }
      const items: unknown[] = [];
      for (const item of values) {
        const mk = recordSetMemberKey(k, item);
        if (
          Object.hasOwn(expected, mk) &&
          expected[mk] !== undefined &&
          readSetMemberWriteId(meta, k, item) !== expected[mk]
        ) {
          continue;
        }
        items.push(item);
      }
      if (items.length > 0 || values.length === 0) kept[k] = items;
    }
    if (Object.keys(kept).length > 0) out.add = kept;
  }
  if (delta.remove) {
    const kept: Record<string, readonly unknown[]> = {};
    for (const [k, values] of Object.entries(delta.remove)) {
      const targetVal = targetRecord[k];
      if (
        !fieldAllowed(k) ||
        (targetVal !== undefined && !Array.isArray(targetVal))
      ) {
        continue;
      }
      const items: unknown[] = [];
      for (const item of values) {
        const mk = recordSetMemberKey(k, item);
        if (
          Object.hasOwn(expected, mk) &&
          expected[mk] !== undefined &&
          readSetMemberWriteId(meta, k, item) !== expected[mk]
        ) {
          continue;
        }
        items.push(item);
      }
      if (items.length > 0) kept[k] = items;
    }
    if (Object.keys(kept).length > 0) out.remove = kept;
  }
  if (delta.increment) {
    const kept: Record<string, number> = {};
    for (const [k, v] of Object.entries(delta.increment)) {
      if (counterBaseAllowed(k)) kept[k] = v;
    }
    if (Object.keys(kept).length > 0) out.increment = kept;
  }
  return out;
}

function isEmptyDelta(delta: V4RecordPropDelta): boolean {
  return (
    (!delta.set || Object.keys(delta.set).length === 0) &&
    (!delta.unset || delta.unset.length === 0) &&
    (!delta.add || Object.keys(delta.add).length === 0) &&
    (!delta.remove || Object.keys(delta.remove).length === 0) &&
    (!delta.increment || Object.keys(delta.increment).length === 0)
  );
}

/** Lowers a v4 `patch_record` step (with CAS writeId tracking and reserved-set guards) to vNext Steps. */
export function lowerPatchRecordStep(
  doc: DocumentValue,
  step: PatchRecordStep
): Step[] {
  const recordSet = assertSafeKey(step.recordSet, 'recordSet');
  if (recordSet === RECORD_META_SET || recordSet.startsWith('authored-')) {
    throw new Error(
      `Invalid v4 patch_record: recordSet "${recordSet}" is reserved`
    );
  }
  const id = assertSafeKey(assertNonEmptyId(step.id, 'record id'), 'record id');
  const writeId = assertNonEmptyId(step.writeId, 'writeId');
  if (writeId.includes('\u0000')) {
    throw new Error(
      'Invalid v4 patch_record: writeId cannot contain NUL characters'
    );
  }

  const existingCol =
    doc.records && Object.hasOwn(doc.records, recordSet)
      ? doc.records[recordSet]
      : undefined;
  const hasExisting = Boolean(existingCol && Object.hasOwn(existingCol, id));
  const prevVal = hasExisting ? existingCol?.[id] : undefined;

  const currentWriteId = readRecordWriteId(doc, recordSet, id);
  const metaKey = recordMetaKey(recordSet, id);
  const prevMeta =
    doc.records &&
    Object.hasOwn(doc.records, RECORD_META_SET) &&
    Object.hasOwn(doc.records[RECORD_META_SET], metaKey)
      ? doc.records[RECORD_META_SET][metaKey]
      : undefined;

  if (step.action === 'put') {
    if (!isPlainObject(step.record)) {
      throw new Error('Invalid v4 patch_record put: record must be an object');
    }
    const recordKeys = Object.keys(step.record);
    for (const k of recordKeys) assertSafeKey(k, 'record field key');
    if (
      recordSet === SHARED_STATE_SET &&
      (recordKeys.length !== 1 ||
        recordKeys[0] !== 'value' ||
        step.record.value === undefined)
    ) {
      throw new Error(
        'Invalid v4 patch_record put on shared-state: record must contain only { value }'
      );
    }
    if (step.fieldWriteIds !== undefined) {
      if (!isPlainObject(step.fieldWriteIds)) {
        throw new Error(
          'Invalid v4 patch_record put: fieldWriteIds must be an object'
        );
      }
      for (const [k, v] of Object.entries(step.fieldWriteIds)) {
        assertSafeKey(k, 'fieldWriteIds key');
        const fw = assertNonEmptyId(v, `fieldWriteIds.${k}`);
        if (fw.includes('\u0000')) {
          throw new Error(
            `Invalid v4 patch_record put: fieldWriteIds.${k} cannot contain NUL characters`
          );
        }
      }
    }
    if (
      step.expectedWriteId !== undefined &&
      currentWriteId !== step.expectedWriteId
    ) {
      return [];
    }
    if (recordSet === SHARED_STATE_SET) {
      return [
        {
          collection: SHARED_STATE_SET,
          id,
          kind: 'recordOp',
          next: { value: cloneValue(step.record.value), writeId },
          prev: cloneValue(prevVal),
        },
      ];
    }
    const nextMeta: StoredMetaEntry =
      step.fieldWriteIds && Object.keys(step.fieldWriteIds).length > 0
        ? {
            baseWriteId: writeId,
            fields: cloneValue({ ...step.fieldWriteIds }),
          }
        : { baseWriteId: writeId };
    return [
      {
        collection: recordSet,
        id,
        kind: 'recordOp',
        next: cloneValue(step.record),
        prev: cloneValue(prevVal),
      },
      {
        collection: RECORD_META_SET,
        id: metaKey,
        kind: 'recordOp',
        next: nextMeta,
        prev: cloneValue(prevMeta),
      },
    ];
  }

  if (step.action === 'patch') {
    if (recordSet === SHARED_STATE_SET) {
      throw new Error(
        'Invalid v4 patch_record: shared-state does not allow action "patch"; use "put" or "drop"'
      );
    }
    if (!isPlainObject(step.delta)) {
      throw new Error('Invalid v4 patch_record patch: delta must be an object');
    }
    if (step.delta.unset !== undefined && !Array.isArray(step.delta.unset)) {
      throw new Error('Invalid v4 patch_record delta: unset must be an array');
    }
    if (step.delta.increment !== undefined) {
      if (!isPlainObject(step.delta.increment)) {
        throw new Error(
          'Invalid v4 patch_record delta: increment must be an object'
        );
      }
      for (const [k, v] of Object.entries(step.delta.increment)) {
        assertSafeKey(k, 'patch_record.delta.increment key');
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v === 0) {
          throw new Error(
            `Invalid v4 patch_record delta increment.${k}: expected non-zero safe integer`
          );
        }
      }
    }
    // `add` and `remove` may target the same key; `set`/`unset`/`increment` are mutually exclusive.
    const exclusiveKeys = new Set<string>();
    const registerExclusive = (k: string) => {
      if (exclusiveKeys.has(k)) {
        throw new Error(
          `Invalid v4 patch_record delta: key "${k}" appears in multiple clauses`
        );
      }
      exclusiveKeys.add(k);
    };
    for (const k of Object.keys(step.delta.set ?? {})) registerExclusive(k);
    for (const k of step.delta.unset ?? []) registerExclusive(k);
    for (const k of Object.keys(step.delta.increment ?? {})) {
      registerExclusive(k);
    }
    for (const k of Object.keys(step.delta.add ?? {})) {
      if (exclusiveKeys.has(k)) {
        throw new Error(
          `Invalid v4 patch_record delta: key "${k}" appears in multiple clauses`
        );
      }
    }
    for (const k of Object.keys(step.delta.remove ?? {})) {
      if (exclusiveKeys.has(k)) {
        throw new Error(
          `Invalid v4 patch_record delta: key "${k}" appears in multiple clauses`
        );
      }
    }

    if (!hasExisting || !isPlainObject(prevVal)) return [];
    const curMeta = readRecordMetaEntry(doc, recordSet, id);
    const effectiveDelta = filterDeltaByExpectedWriteIds(
      step.delta,
      step.expectedWriteIds,
      curMeta,
      prevVal
    );
    if (isEmptyDelta(effectiveDelta)) return [];
    const nextRec = applyPropDelta(prevVal, effectiveDelta, {
      allowReservedNodeKeys: true,
      keepEmptySet: true,
    });
    const nextFields: Record<string, string> = { ...curMeta?.fields };
    for (const k of Object.keys(effectiveDelta.set ?? {})) {
      clearFieldMemberWriteIds(nextFields, k);
      nextFields[k] = writeId;
    }
    for (const k of effectiveDelta.unset ?? []) {
      clearFieldMemberWriteIds(nextFields, k);
      nextFields[k] = writeId;
    }
    for (const [k, values] of Object.entries(effectiveDelta.add ?? {})) {
      for (const item of values) {
        nextFields[recordSetMemberKey(k, item)] = writeId;
      }
    }
    for (const [k, values] of Object.entries(effectiveDelta.remove ?? {})) {
      for (const item of values) {
        nextFields[recordSetMemberKey(k, item)] = writeId;
      }
    }
    for (const k of Object.keys(effectiveDelta.increment ?? {})) {
      nextFields[recordCounterWriteKey(k, writeId)] = writeId;
    }
    const nextMeta: StoredMetaEntry = {
      baseWriteId: curMeta?.baseWriteId ?? 'init',
      fields: nextFields,
    };
    return [
      {
        collection: recordSet,
        id,
        kind: 'recordOp',
        next: nextRec,
        prev: cloneValue(prevVal),
      },
      {
        collection: RECORD_META_SET,
        id: metaKey,
        kind: 'recordOp',
        next: nextMeta,
        prev: cloneValue(prevMeta),
      },
    ];
  }

  if (step.action === 'drop') {
    if (
      step.expectedWriteId !== undefined &&
      currentWriteId !== step.expectedWriteId
    ) {
      return [];
    }
    if (!hasExisting) return [];
    const stepsOut: Step[] = [
      {
        collection: recordSet,
        id,
        kind: 'recordOp',
        next: undefined,
        prev: cloneValue(prevVal),
      },
    ];
    if (recordSet !== SHARED_STATE_SET && prevMeta !== undefined) {
      stepsOut.push({
        collection: RECORD_META_SET,
        id: metaKey,
        kind: 'recordOp',
        next: undefined,
        prev: cloneValue(prevMeta),
      });
    }
    return stepsOut;
  }

  throw new Error(
    `Unsupported v4 patch_record action "${String((step as { action?: unknown }).action)}"`
  );
}
