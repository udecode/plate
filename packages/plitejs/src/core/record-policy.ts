import {
  type DocumentChange,
  getV4RegisterSteps,
} from './change/document-change';
import { V4_REGISTER_SET } from './change/v4/types';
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
  id: string;
  op: 'drop' | 'put';
  set: string;
  source: 'record' | 'register';
}>;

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
  if (authoredSets.has(write.set)) return false;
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
  if (write.source === 'register' && write.set !== V4_REGISTER_SET) {
    return false;
  }

  const spec = schema.recordSets.get(write.set);

  if (spec?.suggestWritable !== true) return false;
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

const AUTHORED_INTERNAL_RECORD_SETS: ReadonlySet<string> = new Set([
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
  const registerSteps = getV4RegisterSteps(change);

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
    if (AUTHORED_INTERNAL_RECORD_SETS.has(set)) continue;
    for (const [id, json] of entries) {
      const write: ExternalRecordPolicyWrite = {
        after: json,
        before: getRecordText(beforeStore, set, id) ?? null,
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
    const write: ExternalRecordPolicyWrite = {
      after: step.after,
      before: getRecordText(beforeStore, step.set, step.id) ?? null,
      id: step.id,
      op: step.after === null ? 'drop' : 'put',
      set: step.set,
      source: 'register',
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
        'set_register',
        `A propose-only view cannot write register "${step.id}" in "${step.set}".`
      );
    }
  }
};
