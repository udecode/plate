import type {
  EditorDocumentValue,
  EditorStateField,
} from '../interfaces/editor';
import { isRecord } from './change/json';
import { applyV4RegisterSteps } from './change/v4/apply';
import { V4_REGISTER_SET } from './change/v4/types';
import {
  canonicalRecordJson,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  showValueRecords,
} from './record-store';
import { resolveStateFieldInitial } from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import {
  areEditorJsonValuesEqual,
  snapshotEditorJsonValue,
} from './value-codec';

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

const isDefaultSharedFieldValue = <TValue>(
  field: EditorStateField<TValue>,
  value: TValue
): boolean => {
  const initial = resolveStateFieldInitial(field);

  if (value === undefined && initial === undefined) return true;
  if (value === undefined || initial === undefined) return false;
  const runtime = getStateFieldRuntime(field);

  return areEditorJsonValuesEqual(
    runtime.serialize(value as Exclude<TValue, undefined>),
    runtime.serialize(initial as Exclude<TValue, undefined>)
  );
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
      const hasRegister =
        isRecord(existingEntry) &&
        typeof existingEntry.encoded === 'string' &&
        typeof existingEntry.writeId === 'string';

      if (hasRegister) {
        const currentValue = runtime.deserialize(
          JSON.parse(existingEntry.encoded as string)
        );

        if (currentValue === undefined) {
          records = applyV4RegisterSteps(records, [
            {
              after: null,
              id: field.key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: existingEntry.writeId as string,
            },
          ]);
          continue;
        }

        const reencoded = canonicalRecordJson(runtime.serialize(currentValue));

        if (reencoded !== existingEntry.encoded) {
          records = applyV4RegisterSteps(records, [
            {
              after: reencoded,
              id: field.key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: existingEntry.writeId as string,
            },
          ]);
        }
        continue;
      }

      if (
        hasLegacyMeta &&
        legacyValue !== undefined &&
        !isDefaultSharedFieldValue(field, legacyValue)
      ) {
        records = applyV4RegisterSteps(records, [
          {
            after: canonicalRecordJson(runtime.serialize(legacyValue)),
            id: field.key,
            op: 'set_register',
            set: V4_REGISTER_SET,
            writeId: `init:${field.key}`,
          },
        ]);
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
