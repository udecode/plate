import type {
  EditorDocumentValue,
  EditorStateField,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { isRecord } from './change/json';
import { applyV4RegisterSteps } from './change/v4/apply';
import { V4_REGISTER_SET } from './change/v4/types';
import { stateFieldValuesEqual } from './owner-store';
import {
  canonicalRecordJson,
  getRecordIds,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordStore,
  showValueRecords,
} from './record-store';
import { resolveStateFieldInitial } from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import {
  areEditorJsonValuesEqual,
  isEditorJsonValue,
  snapshotEditorJsonValue,
} from './value-codec';

export type SharedStateRegisterEntry = Readonly<{
  encoded: string;
  value: EditorJsonValue;
  writeId: string;
}>;

/** Parse and validate one `records['shared-state']` register entry. @internal */
export const parseSharedStateRegisterEntry = (
  entry: unknown,
  key: string
): SharedStateRegisterEntry => {
  if (!isRecord(entry)) {
    throw new Error(
      `Invalid shared-state register "${key}": expected an object with "encoded" and "writeId".`
    );
  }

  const keys = Object.keys(entry);

  if (
    keys.length !== 2 ||
    !Object.hasOwn(entry, 'encoded') ||
    !Object.hasOwn(entry, 'writeId')
  ) {
    throw new Error(
      `Invalid shared-state register "${key}": expected exact keys "encoded" and "writeId".`
    );
  }
  if (typeof entry.encoded !== 'string') {
    throw new Error(
      `Invalid shared-state register "${key}": "encoded" must be a JSON string.`
    );
  }
  if (typeof entry.writeId !== 'string' || entry.writeId.length === 0) {
    throw new Error(
      `Invalid shared-state register "${key}": "writeId" must be a non-empty string.`
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(entry.encoded);
  } catch {
    throw new Error(
      `Invalid shared-state register "${key}": "encoded" is not valid JSON.`
    );
  }
  if (!isEditorJsonValue(parsed)) {
    throw new Error(
      `Invalid shared-state register "${key}": "encoded" must parse to a JSON value.`
    );
  }

  return {
    encoded: entry.encoded,
    value: parsed as EditorJsonValue,
    writeId: entry.writeId,
  };
};

/** Fail closed if any entry in `records['shared-state']` is malformed. @internal */
export const assertSharedStateRecordSet = (
  records: RecordStore,
  onError?: (message: string) => never
): void => {
  const version = getRecordSetVersion(records, V4_REGISTER_SET);

  if (version === null) return;

  for (const key of getRecordIds(records, V4_REGISTER_SET)) {
    const entry = readRecord(version, key);

    try {
      parseSharedStateRegisterEntry(entry, key);
    } catch (error) {
      if (onError) {
        onError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    }
  }
};

/** Lift one non-default legacy shared `meta` value into `records['shared-state']`. @internal */
export const liftLegacySharedMetaRecord = <TValue>(
  records: RecordStore,
  field: EditorStateField<TValue>,
  legacyValue: TValue
): RecordStore => {
  if (legacyValue === undefined) return records;
  const initial = resolveStateFieldInitial(field) as TValue;

  if (stateFieldValuesEqual(field, legacyValue, initial)) return records;
  const runtime = getStateFieldRuntime(field);

  return applyV4RegisterSteps(records, [
    {
      after: canonicalRecordJson(
        runtime.serialize(legacyValue as Exclude<TValue, undefined>)
      ),
      id: field.key,
      op: 'set_register',
      set: V4_REGISTER_SET,
      writeId: `init:${field.key}`,
    },
  ]);
};

/** Decode persisted metadata entries against known field identities. @internal */
export const decodeMetaEntries = (
  meta: Readonly<Record<string, unknown>> | undefined,
  fields: ReadonlyMap<string, EditorStateField<any>>,
  snapshotValue: (key: string, value: unknown) => unknown
): Record<string, unknown> => {
  if (meta && Object.hasOwn(meta, '__proto__')) {
    throw new Error(
      'Editor document metadata cannot hold the key "__proto__".'
    );
  }

  const decoded: Record<string, unknown> = {};

  for (const [key, input] of Object.entries(meta ?? {})) {
    const field = fields.get(key);

    if (!field) {
      decoded[key] = snapshotValue(key, input);
      continue;
    }
    const runtime = getStateFieldRuntime(field);

    if (!runtime.persist) {
      throw new Error(
        `State field "${key}" cannot load persisted metadata without persistence.`
      );
    }
    decoded[key] = snapshotValue(key, runtime.deserialize(input));
  }

  return decoded;
};

/** Decode, complete and eagerly encode all installed persistent fields. @internal */
export const completePersistedDocumentFields = (
  document: EditorDocumentValue,
  fields: ReadonlyArray<EditorStateField<any>>
): EditorDocumentValue => {
  const installed = new Map<string, EditorStateField<any>>();

  for (const field of fields) {
    const known = installed.get(field.key);
    if (known && known !== field) {
      throw new Error(
        `State field "${field.key}" conflicts with another descriptor identity.`
      );
    }
    installed.set(field.key, field);
  }

  const decoded = decodeMetaEntries(document.meta, installed, (key, value) =>
    installed.has(key)
      ? value
      : snapshotEditorJsonValue(value, `Unknown field ${key}`)
  );

  let records = getValueRecords(document);

  assertSharedStateRecordSet(records);

  const initialRecords = records;

  for (const field of fields) {
    const runtime = getStateFieldRuntime(field);

    if (runtime.collab === 'shared') {
      const hasLegacyMeta = Object.hasOwn(decoded, field.key);
      const legacyValue = hasLegacyMeta ? decoded[field.key] : undefined;

      if (hasLegacyMeta) delete decoded[field.key];

      const existingEntry = readRecord(
        getRecordSetVersion(records, V4_REGISTER_SET),
        field.key
      );

      if (existingEntry !== undefined) {
        const parsed = parseSharedStateRegisterEntry(existingEntry, field.key);
        const currentValue = runtime.deserialize(parsed.value);

        if (currentValue === undefined) {
          records = applyV4RegisterSteps(records, [
            {
              after: null,
              id: field.key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: parsed.writeId,
            },
          ]);
          continue;
        }

        const reencoded = canonicalRecordJson(runtime.serialize(currentValue));

        if (reencoded !== parsed.encoded) {
          records = applyV4RegisterSteps(records, [
            {
              after: reencoded,
              id: field.key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: parsed.writeId,
            },
          ]);
        }
        continue;
      }

      if (hasLegacyMeta) {
        records = liftLegacySharedMetaRecord(records, field, legacyValue);
      }
      continue;
    }

    if (Object.hasOwn(decoded, field.key) && decoded[field.key] === undefined) {
      delete decoded[field.key];
    }
    if (!runtime.persist || Object.hasOwn(decoded, field.key)) continue;
    const initial = resolveStateFieldInitial(field);

    if (initial !== undefined) decoded[field.key] = initial;
  }

  const recordsChanged = records !== initialRecords;

  if (
    !recordsChanged &&
    document.meta === undefined &&
    Object.keys(decoded).length === 0
  ) {
    return document;
  }

  const meta = Object.fromEntries(
    Object.entries(decoded).flatMap(([key, input]) => {
      const field = installed.get(key);

      if (field && input === undefined) return [];

      return [
        [
          key,
          snapshotEditorJsonValue(
            field ? getStateFieldRuntime(field).serialize(input) : input,
            `Encoded field ${key}`
          ),
        ],
      ];
    })
  );
  const metaKeys = Object.keys(meta);

  if (
    !recordsChanged &&
    ((document.meta === undefined && metaKeys.length === 0) ||
      (document.meta !== undefined &&
        metaKeys.length > 0 &&
        areEditorJsonValuesEqual(document.meta, meta)))
  ) {
    return document;
  }

  const { meta: _meta, records: _records, ...content } = document;

  return snapshotEditorJsonValue(
    showValueRecords(
      metaKeys.length ? { ...content, meta } : { ...content },
      records
    ),
    'Completed persisted document'
  );
};
