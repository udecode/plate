import { cloneValue, getOwn } from './clone';
import { failErr, isFunction, isObj, isString } from './plugin-utils';
import type { SchemaIdentity } from './schema';
import { isPlainRecord } from './step-validate';
import type { DocumentValue } from './types';

export const IGNORED_HISTORY_STEPS =
  /*#__PURE__*/
  new WeakSet<object>();

export const persistedFieldKey = (f: {
  readonly collab?: string;
  readonly initial?: () => unknown;
  readonly key?: string;
  readonly persist?: unknown;
}) =>
  isString(f.key) && (f.persist !== undefined || f.collab === 'shared')
    ? f.key
    : undefined;

export function readPersistedStateField<T>(
  doc: Pick<DocumentValue, 'meta' | 'records'>,
  key: string,
  field: {
    readonly initial: () => T;
    readonly persist?: {
      readonly decode?: (raw: unknown) => T;
      readonly version?: number;
    };
  }
): T {
  const ver = field.persist?.version;
  const decode = (raw: unknown, shared: boolean): T => {
    let val = raw;
    if (isObj(val) && !Array.isArray(val) && 'value' in val) {
      const n = Object.keys(val).length;
      if (!shared && n === 1) val = val.value;
      else if (n === 2 && 'version' in val && (!shared || ver !== undefined)) {
        if (ver !== undefined && val.version !== ver) {
          failErr(
            `State field "${key}" persisted version ${String(val.version)} does not match expected version ${ver}.`
          );
        }
        val = val.value;
      }
    }
    const dec = isFunction(field.persist?.decode)
      ? field.persist.decode(val)
      : (val as T);
    return dec === undefined ? field.initial() : cloneValue(dec);
  };
  if (isObj(doc.records)) {
    for (const name of ['shared-state', 'v4.registers']) {
      const entry = getOwn(getOwn(doc.records, name), key);
      if (isObj(entry) && 'value' in entry) return decode(entry.value, true);
    }
  }
  return isObj(doc.meta) && Object.hasOwn(doc.meta, key)
    ? decode(doc.meta[key], false)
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
      const ok =
        isPlainRecord(entry) &&
        (name === 'shared-state'
          ? !('encoded' in entry) &&
            Object.hasOwn(entry, 'value') &&
            (!('writeId' in entry) || isWriteId(entry.writeId))
          : isWriteId(entry.baseWriteId) &&
            (!('fields' in entry) ||
              (isPlainRecord(entry.fields) &&
                Object.values(entry.fields).every(isWriteId))));
      if (!ok) failErr(`Malformed records["${name}"]["${key}"].`);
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
  const s = input.schema;
  const ok =
    isStoredSchemaIdentity(s) &&
    (s.kind === 'named'
      ? target.kind === 'named' &&
        s.id === target.id &&
        s.version === target.version
      : target.kind !== 'named' && s.fingerprint === target.fingerprint);
  if (!ok) {
    failErr(
      'Schema mismatch: persisted document does not match current schema.'
    );
  }
}
