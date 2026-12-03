import {
  type DocumentChange,
  getV4RecordSteps,
} from './change/document-change';
import { isRecord, jsonEqual } from './change/json';
import { touchedDeltaKeys } from './change/v4/record-steps';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { isRecordFieldSuggestWritable } from './record-schema';
import {
  getRecordText,
  getRecordSetVersion,
  readRecord,
  recordOpsBetween,
  recordSetIds,
  type RecordStore,
} from './record-store';
import type {
  CompiledEditorSchema,
  CompiledSchemaRecordSet,
} from './schema-compiler/types';
import { refuseWritePolicy } from './view-presentation';

export type ExternalRecordPolicyWrite = Readonly<{
  after: string | null;
  before: string | null;
  changedFields?: readonly string[];
  id: string;
  op: 'drop' | 'put';
  set: string;
  source: 'record' | 'register';
}>;

const parseJsonObject = (
  raw: string | null
): Readonly<Record<string, unknown>> | null => {
  if (raw === null) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  return isRecord(parsed) ? parsed : null;
};

export const diffRecordJsonFieldKeys = (
  beforeRaw: string | null,
  afterRaw: string | null
): readonly string[] => {
  const beforeObj = parseJsonObject(beforeRaw);
  const afterObj = parseJsonObject(afterRaw);

  if (!beforeObj && !afterObj) return [];
  if (!beforeObj) return afterObj ? Object.keys(afterObj).sort() : [];
  if (!afterObj) return Object.keys(beforeObj).sort();

  const changed: string[] = [];
  const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);

  for (const key of keys) {
    const hadBefore = Object.hasOwn(beforeObj, key);
    const hasAfter = Object.hasOwn(afterObj, key);

    if (
      hadBefore !== hasAfter ||
      (hadBefore && !jsonEqual(beforeObj[key], afterObj[key]))
    ) {
      changed.push(key);
    }
  }

  return changed.sort();
};

export const readRecordOwner = (
  raw: string | null,
  field: string
): string | null => {
  if (raw === null) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  if (!Object.hasOwn(parsed, field)) return null;

  const owner = (parsed as Record<string, unknown>)[field];

  return typeof owner === 'string' && owner.length > 0 ? owner : null;
};

export const collectNamedIdsInStore = (
  spec: CompiledSchemaRecordSet,
  afterStore: RecordStore
): ReadonlySet<string> | null => {
  const { namedBy } = spec;

  if (!namedBy) return new Set();

  const namingSet = getRecordSetVersion(afterStore, namedBy.set);

  if (!namingSet) return new Set();

  const named = new Set<string>();

  for (const namingId of recordSetIds(namingSet)) {
    const record = readRecord(namingSet, namingId);

    if (!record) return null;

    let listed: unknown;

    try {
      listed = namedBy.names(record);
    } catch {
      listed = null;
    }
    if (!Array.isArray(listed)) return null;
    for (const id of listed) {
      if (typeof id === 'string') named.add(id);
    }
  }

  return named;
};

export const isEditExternalRecordWriteAllowed = (
  write: ExternalRecordPolicyWrite,
  authoredSets: ReadonlySet<string>
): boolean => {
  if (authoredSets.has(write.set) || write.set === V4_RECORD_META_SET) {
    return false;
  }
  if (write.source === 'register' && write.set !== V4_REGISTER_SET) {
    return false;
  }

  return true;
};

export const isSuggestExternalRecordWriteAllowed = (
  write: ExternalRecordPolicyWrite,
  actor: string,
  schema: CompiledEditorSchema,
  namedIdsInAfter: (set: string) => ReadonlySet<string> | null
): boolean => {
  if (write.set === V4_RECORD_META_SET) return false;
  if (write.source === 'register' && write.set !== V4_REGISTER_SET) {
    return false;
  }

  const spec = schema.recordSets.get(write.set);

  if (!spec || spec.scope === 'session' || spec.suggestWritable !== true) {
    return false;
  }
  if (
    write.source === 'register' &&
    (spec.ownerField !== undefined || spec.namedBy !== undefined)
  ) {
    return false;
  }
  if (spec.ownerField !== undefined) {
    if (write.op === 'drop') {
      if (readRecordOwner(write.before, spec.ownerField) !== actor) {
        return false;
      }
    } else {
      if (readRecordOwner(write.after, spec.ownerField) !== actor) {
        return false;
      }
      if (
        write.before !== null &&
        readRecordOwner(write.before, spec.ownerField) !== actor
      ) {
        return false;
      }
    }
  }

  const effectiveFields =
    write.changedFields ?? diffRecordJsonFieldKeys(write.before, write.after);

  for (const fieldKey of effectiveFields) {
    if (fieldKey === spec.ownerField) {
      // Initial creation (before === null) may set ownerField to actor (checked above);
      // drop by owner (after === null) removes the whole record (checked above);
      // changing or unsetting ownerField on an existing record is forbidden.
      if (write.before !== null && write.after !== null) return false;
      continue;
    }
    if (!isRecordFieldSuggestWritable(spec, fieldKey)) {
      return false;
    }
  }

  if (spec.namedBy !== undefined) {
    const keep = spec.namedBy.keep?.(write.id) === true;

    if (write.op === 'put') {
      if (write.before !== null && write.before !== write.after) {
        return false;
      }
      if (!keep) {
        const named = namedIdsInAfter(write.set);

        if (named === null || !named.has(write.id)) return false;
      }
    } else {
      if (keep) return false;

      const named = namedIdsInAfter(write.set);

      if (named === null || named.has(write.id)) return false;
    }
  }

  return true;
};

export const AUTHORED_INTERNAL_RECORD_SETS: ReadonlySet<string> = new Set([
  'authored-contexts',
  'authored-events',
  'authored-landed',
  'authored-meta',
  'authored-reserves',
  'authored-verdicts',
]);

export const assertProposeOnlyRecordChanges = (
  change: DocumentChange,
  beforeStore: RecordStore,
  afterStore: RecordStore,
  actor: string,
  schema: CompiledEditorSchema | undefined
): void => {
  const records = recordOpsBetween(beforeStore, afterStore);
  const registerSteps = getV4RecordSteps(change);

  if (records.size === 0 && registerSteps.length === 0) return;
  if (!schema) {
    refuseWritePolicy('records');
    return;
  }

  const namedIdsBySet = new Map<string, ReadonlySet<string> | null>();
  const namedIdsInAfter = (set: string): ReadonlySet<string> | null => {
    const spec = schema.recordSets.get(set);

    if (!spec?.namedBy) return new Set();
    if (!namedIdsBySet.has(set)) {
      namedIdsBySet.set(set, collectNamedIdsInStore(spec, afterStore));
    }

    return namedIdsBySet.get(set) ?? null;
  };

  for (const [set, entries] of records) {
    if (AUTHORED_INTERNAL_RECORD_SETS.has(set) || set === V4_RECORD_META_SET) {
      continue;
    }
    for (const [id, json] of entries) {
      const beforeRaw = getRecordText(beforeStore, set, id) ?? null;
      const write: ExternalRecordPolicyWrite = {
        after: json,
        before: beforeRaw,
        changedFields: diffRecordJsonFieldKeys(beforeRaw, json),
        id,
        op: json === null ? 'drop' : 'put',
        set,
        source: 'record',
      };

      if (
        !isSuggestExternalRecordWriteAllowed(
          write,
          actor,
          schema,
          namedIdsInAfter
        )
      ) {
        refuseWritePolicy(
          json === null ? 'records.drop' : 'records.put',
          `A propose-only view cannot ${json === null ? 'drop' : 'write'} record "${id}" in "${set}".`
        );
      }
    }
  }

  for (const step of registerSteps) {
    const beforeRaw =
      getRecordText(beforeStore, step.recordSet, step.id) ?? null;
    const afterRaw = getRecordText(afterStore, step.recordSet, step.id) ?? null;
    const isSharedRegister = step.recordSet === V4_REGISTER_SET;
    const changedFields =
      step.action === 'patch'
        ? [...touchedDeltaKeys(step.delta)].sort()
        : diffRecordJsonFieldKeys(beforeRaw, afterRaw);
    const write: ExternalRecordPolicyWrite = {
      after: afterRaw,
      before: beforeRaw,
      changedFields,
      id: step.id,
      op: step.action === 'drop' ? 'drop' : 'put',
      set: step.recordSet,
      source: isSharedRegister ? 'register' : 'record',
    };

    if (
      !isSuggestExternalRecordWriteAllowed(
        write,
        actor,
        schema,
        namedIdsInAfter
      )
    ) {
      refuseWritePolicy(
        'patch_record',
        `A propose-only view cannot write record "${step.id}" in "${step.recordSet}".`
      );
    }
  }
};
