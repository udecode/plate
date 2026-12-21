import { getOwn } from './clone';
import { isObj, isString } from './plugin-utils';
import type { SchemaIdentity } from './schema';
import { isPlainRecord } from './step-validate';
import type { DocumentValue } from './types';

export function persistedFieldKey(field: {
  readonly key?: string;
  readonly persist?: unknown;
  readonly collab?: string;
}) {
  return isString(field.key) &&
    (field.persist !== undefined || field.collab === 'shared')
    ? field.key
    : undefined;
}

export function readPersistedStateField<T>(
  doc: Pick<DocumentValue, 'meta' | 'records'>,
  key: string,
  field: {
    readonly initial: () => T;
    readonly persist?: { readonly decode?: (raw: unknown) => T };
  },
  source: 'read' | 'transaction'
): T {
  const decode = (stored: unknown, versioned: boolean) => {
    let raw = stored;
    if (isObj(raw) && 'value' in raw && (!versioned || !Array.isArray(raw))) {
      const size = Object.keys(raw).length;
      if (size === 1 || (versioned && size === 2 && 'version' in raw)) {
        raw = raw.value;
      }
    }
    return typeof field.persist?.decode === 'function'
      ? field.persist.decode(raw)
      : (raw as T);
  };
  const { records } = doc;
  if (isObj(records)) {
    for (const name of ['shared-state', 'v4.registers']) {
      const entries = getOwn(records, name);
      if (!isObj(entries)) continue;
      const entry = getOwn(entries, key);
      if (isObj(entry) && 'value' in entry) {
        // Transactions keep versioned register payloads intact for the field decoder.
        return decode(entry.value, source === 'read');
      }
    }
  }
  const { meta } = doc;
  return isObj(meta) && Object.hasOwn(meta, key)
    ? decode(meta[key], true)
    : field.initial();
}

const isWriteId = (id: unknown) => isString(id) && id.trim().length > 0;

export function validateSharedStateRecords(records: unknown): void {
  if (records === undefined) return;
  if (!isPlainRecord(records)) throw new Error('Invalid document records.');
  for (const name of ['shared-state', 'record-meta']) {
    if (!Object.hasOwn(records, name)) continue;
    const entries = records[name];
    if (!isPlainRecord(entries)) {
      throw new Error(`Invalid records["${name}"] map.`);
    }
    for (const [key, entry] of Object.entries(entries)) {
      if (!isPlainRecord(entry)) {
        throw new Error(`Invalid records["${name}"]["${key}"] entry.`);
      }
      if (name === 'shared-state') {
        if (
          'encoded' in entry ||
          !Object.hasOwn(entry, 'value') ||
          ('writeId' in entry && !isWriteId(entry.writeId))
        ) {
          throw new Error(
            `Malformed register in records["shared-state"]["${key}"]: expected value and valid writeId.`
          );
        }
      } else if (
        !isWriteId(entry.baseWriteId) ||
        ('fields' in entry &&
          (!isPlainRecord(entry.fields) ||
            !Object.values(entry.fields).every(isWriteId)))
      ) {
        throw new Error(
          `Malformed write metadata in records["record-meta"]["${key}"].`
        );
      }
    }
  }
}

export function isStoredSchemaIdentity(
  value: unknown
): value is SchemaIdentity {
  if (
    !isPlainRecord(value) ||
    !isString(value.fingerprint) ||
    !value.fingerprint
  ) {
    return false;
  }
  if (value.kind === 'derived' || value.kind === 'anonymous') return true;
  return (
    value.kind === 'named' &&
    isString(value.id) &&
    value.id.length > 0 &&
    typeof value.version === 'number' &&
    Number.isSafeInteger(value.version) &&
    value.version >= 1
  );
}

export function assertEnvelopeSchema(
  input: unknown,
  target: SchemaIdentity
): void {
  if (!isPlainRecord(input) || !('document' in input) || !('schema' in input)) {
    return;
  }
  const { schema } = input;
  if (
    isStoredSchemaIdentity(schema) &&
    (schema.kind === 'named'
      ? target.kind === 'named' &&
        schema.id === target.id &&
        schema.version === target.version
      : target.kind !== 'named' && schema.fingerprint === target.fingerprint)
  ) {
    return;
  }
  throw new Error(
    'Schema mismatch: persisted document does not match current schema.'
  );
}
