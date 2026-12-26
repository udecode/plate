import { getOwn } from './clone';
import { failErr, isFunction, isObj, isString } from './plugin-utils';
import type { SchemaIdentity } from './schema';
import { isPlainRecord } from './step-validate';
import type { DocumentValue } from './types';

export const persistedFieldKey = (field: {
  readonly collab?: string;
  readonly initial?: () => unknown;
  readonly key?: string;
  readonly persist?: unknown;
}) =>
  isString(field.key) &&
  (field.persist !== undefined || field.collab === 'shared')
    ? field.key
    : undefined;

export function readPersistedStateField<T>(
  doc: Pick<DocumentValue, 'meta' | 'records'>,
  key: string,
  field: {
    readonly initial: () => T;
    readonly persist?: { readonly decode?: (raw: unknown) => T };
  },
  source: 'read' | 'transaction'
): T {
  const decode = (raw: unknown, ver: boolean) => {
    let val = raw;
    if (isObj(val) && 'value' in val && (!ver || !Array.isArray(val))) {
      const n = Object.keys(val).length;
      if (n === 1 || (ver && n === 2 && 'version' in val)) val = val.value;
    }
    return isFunction(field.persist?.decode)
      ? field.persist.decode(val)
      : (val as T);
  };
  const { meta, records } = doc;
  if (isObj(records)) {
    for (const name of ['shared-state', 'v4.registers']) {
      const entry = getOwn(getOwn(records, name), key);
      if (isObj(entry) && 'value' in entry) {
        return decode(entry.value, source === 'read');
      }
    }
  }
  return isObj(meta) && Object.hasOwn(meta, key)
    ? decode(meta[key], true)
    : field.initial();
}

const isWriteId = (id: unknown) => isString(id) && id.trim().length > 0;

export function validateSharedStateRecords(records: unknown): void {
  if (records === undefined) return;
  if (!isPlainRecord(records)) failErr('Invalid document records.');
  for (const name of ['shared-state', 'record-meta']) {
    if (!Object.hasOwn(records, name)) continue;
    const entries = records[name];
    if (!isPlainRecord(entries)) failErr(`Invalid records["${name}"] map.`);
    for (const [key, entry] of Object.entries(entries)) {
      if (
        !isPlainRecord(entry) ||
        (name === 'shared-state'
          ? 'encoded' in entry ||
            !Object.hasOwn(entry, 'value') ||
            ('writeId' in entry && !isWriteId(entry.writeId))
          : !isWriteId(entry.baseWriteId) ||
            ('fields' in entry &&
              (!isPlainRecord(entry.fields) ||
                !Object.values(entry.fields).every(isWriteId))))
      ) {
        failErr(`Malformed records["${name}"]["${key}"].`);
      }
    }
  }
}

export const isStoredSchemaIdentity = (v: unknown): v is SchemaIdentity =>
  isPlainRecord(v) &&
  isString(v.fingerprint) &&
  Boolean(v.fingerprint) &&
  (v.kind === 'derived' ||
    v.kind === 'anonymous' ||
    (v.kind === 'named' &&
      isString(v.id) &&
      Boolean(v.id) &&
      Number.isSafeInteger(v.version) &&
      (v.version as number) >= 1));

export const DEFAULT_RECORD_SETS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(['record-meta', 'shared-state']);

export function normalizeInitialRecords(
  doc: DocumentValue,
  exact: ReadonlySet<string>,
  prefixes: readonly string[],
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const { records } = doc;
  const ks = isObj(records) ? Object.keys(records) : [];
  if (!ks.length || (!unknownRecords && exact.size <= 2 && !prefixes.length)) {
    return doc;
  }
  const bad = ks.filter(
    (n) => !exact.has(n) && !prefixes.some((p) => n.startsWith(p))
  );
  if (!bad.length) return doc;
  if (unknownRecords !== 'omit') {
    failErr(`Undeclared record set "${bad[0]}" in editor schema.`);
  }
  if (bad.length === ks.length) {
    const { records: _d, ...rest } = doc;
    return rest;
  }
  const kept = { ...records };
  for (const n of bad) delete kept[n];
  return { ...doc, records: kept };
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
  failErr('Schema mismatch: persisted document does not match current schema.');
}
