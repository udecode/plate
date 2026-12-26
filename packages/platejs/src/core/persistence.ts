import { getOwn } from './clone';
import { failErr, isFunction, isObj, isString } from './plugin-utils';
import type { SchemaIdentity } from './schema';
import { isPlainRecord } from './step-validate';
import type { DocumentValue } from './types';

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
    readonly persist?: { readonly decode?: (raw: unknown) => T };
  },
  source: 'read' | 'transaction'
): T {
  const dec = (raw: unknown, ver: boolean) => {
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
    for (const nm of ['shared-state', 'v4.registers']) {
      const e = getOwn(getOwn(records, nm), key);
      if (isObj(e) && 'value' in e) return dec(e.value, source === 'read');
    }
  }
  return isObj(meta) && Object.hasOwn(meta, key)
    ? dec(meta[key], true)
    : field.initial();
}

const isWid = (id: unknown) => isString(id) && id.trim().length > 0;

export function validateSharedStateRecords(records: unknown): void {
  if (records === undefined) return;
  if (!isPlainRecord(records)) failErr('Invalid document records.');
  for (const nm of ['shared-state', 'record-meta']) {
    if (!Object.hasOwn(records, nm)) continue;
    const es = records[nm];
    if (!isPlainRecord(es)) failErr(`Invalid records["${nm}"] map.`);
    for (const [k, e] of Object.entries(es)) {
      if (
        !isPlainRecord(e) ||
        (nm === 'shared-state'
          ? 'encoded' in e ||
            !Object.hasOwn(e, 'value') ||
            ('writeId' in e && !isWid(e.writeId))
          : !isWid(e.baseWriteId) ||
            ('fields' in e &&
              (!isPlainRecord(e.fields) ||
                !Object.values(e.fields).every(isWid))))
      ) {
        failErr(`Malformed records["${nm}"]["${k}"].`);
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

export function normalizeInitialRecords(
  doc: DocumentValue,
  exact: ReadonlySet<string>,
  prefixes: readonly string[],
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const { records } = doc;
  const ks = isObj(records) ? Object.keys(records) : [];
  const bad =
    ks.length && (unknownRecords || exact.size > 2 || prefixes.length)
      ? ks.filter(
          (n) => !exact.has(n) && !prefixes.some((p) => n.startsWith(p))
        )
      : [];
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
  const { schema: s } = input;
  if (
    !isStoredSchemaIdentity(s) ||
    (s.kind === 'named'
      ? target.kind !== 'named' ||
        s.id !== target.id ||
        s.version !== target.version
      : target.kind === 'named' || s.fingerprint !== target.fingerprint)
  ) {
    failErr(
      'Schema mismatch: persisted document does not match current schema.'
    );
  }
}
