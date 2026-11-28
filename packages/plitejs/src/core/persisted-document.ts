import type {
  EditorDocumentValue,
  EditorStateField,
} from '../interfaces/editor';
import { getValueRecords, showValueRecords } from './record-store';
import { resolveStateFieldInitial } from './state-fields';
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
    if (!field.persist) {
      throw new Error(
        `State field "${key}" cannot load persisted metadata without persistence.`
      );
    }
    decoded[key] = snapshotValue(key, field.deserialize(input));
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

  for (const field of fields) {
    if (!field.persist || Object.hasOwn(decoded, field.key)) continue;
    const initial = resolveStateFieldInitial(field);

    if (initial !== undefined) decoded[field.key] = initial;
  }

  if (document.meta === undefined && Object.keys(decoded).length === 0) {
    return document;
  }

  const meta = Object.fromEntries(
    Object.entries(decoded).map(([key, input]) => {
      const field = installed.get(key);

      return [
        key,
        snapshotEditorJsonValue(
          field ? field.serialize(input) : input,
          `Encoded field ${key}`
        ),
      ];
    })
  );
  const metaKeys = Object.keys(meta);

  if (
    document.meta !== undefined &&
    metaKeys.length > 0 &&
    areEditorJsonValuesEqual(document.meta, meta)
  ) {
    return document;
  }

  const { meta: _meta, records: _records, ...content } = document;

  return snapshotEditorJsonValue(
    showValueRecords(
      metaKeys.length ? { ...content, meta } : { ...content },
      getValueRecords(document)
    ),
    'Completed persisted document'
  );
};
