import {
  MAIN_ROOT_KEY,
  isTextSelection as plateIsTextSelection,
  type Descendant,
  type DocumentValue,
  type EditorJsonValue,
  type Point,
  type Range,
  type SchemaIdentity,
  type Selection,
  type TextSelection,
} from '../core';
import { toWellFormed } from '../core/clone';
import { validateSharedStateRecords } from '../core/persistence';
import { fnv1a64Hex } from '../core/schema-targets';
import {
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
} from '../core/step-validate';

export { isPlainRecord };

export type Value = readonly Descendant[];
type TextSelectionWithMarks = TextSelection &
  Readonly<{
    affinity?: 'backward' | 'forward';
    marks?: Readonly<Record<string, unknown>>;
  }>;
export type MigrationSelection =
  | Exclude<Selection, TextSelection>
  | TextSelectionWithMarks;
export type MigrationStepSelection =
  | MigrationSelection
  | null
  | 'end'
  | 'start';
export type PersistedDocument = Readonly<{
  document: DocumentValue;
  schema: SchemaIdentity;
  selection?: Selection | null;
}>;
type EditorDocumentShapeIssue =
  | Readonly<{ field: string; kind: 'field' }>
  | Readonly<{ kind: 'children' | 'meta' | 'record' | 'records' | 'roots' }>
  | Readonly<{ key: string; kind: 'meta-key' | 'root-key' }>;
export type EditorRecordIssue =
  | Readonly<{ field: string; kind: 'field' | 'missing' }>
  | Readonly<{ kind: 'json' | 'record' }>;

export const isTextSelection = (
  value: unknown
): value is TextSelectionWithMarks => plateIsTextSelection(value);
export const toTextSelection = (range: Range): Selection =>
  ({ ...range, kind: 'text' }) as unknown as Selection;

const DOC_FIELDS = Object.freeze({
  children: true,
  meta: true,
  records: true,
  roots: true,
});
const ENVELOPE_FIELDS = Object.freeze({
  document: 'required',
  schema: 'required',
  selection: 'optional',
} as const);
const SHAPE_MSG = {
  children: 'Document field "children" must be an array.',
  meta: 'Document field "meta" must be an object.',
  record: 'Document must be a plain object.',
  records: 'Document field "records" must be an object.',
  roots: 'Document field "roots" must be an object.',
} as const;

export const getEditorDocumentShapeIssueMessage = (
  issue: EditorDocumentShapeIssue
): string =>
  issue.kind === 'meta-key'
    ? `Document metadata cannot hold the key "${issue.key}".`
    : issue.kind === 'root-key'
      ? `Invalid document root key ${issue.key}.`
      : issue.kind === 'field'
        ? `document field "${issue.field}" is not supported.`
        : (SHAPE_MSG[issue.kind] ?? 'Invalid document.');

export const fnv1a64 = (input: string): bigint =>
  BigInt(`0x${fnv1a64Hex(input)}`);
export const fingerprintEditorDocumentValue = (doc: DocumentValue): string =>
  `doc:${fnv1a64Hex(JSON.stringify(doc))}`;

/**
 * Snapshot untrusted input into a frozen JSON-compatible clone.
 * U+FFFD replaces lone surrogates, and `onMalformed` hears where the first is.
 */
export const snapshotEditorJsonValue = <T = unknown>(
  value: T,
  label: string,
  onMalformed?: (path: string, label: string) => void
): T => {
  const at: Array<number | string> = [];
  let isMalformed = false;
  const bad = (): never => {
    throw new Error(`${label} must contain JSON-compatible data.`);
  };
  const readText = (given: string): string => {
    const text = toWellFormed(given);
    if (text !== given && !isMalformed) {
      isMalformed = true;
      onMalformed?.(
        at.reduce<string>(
          (p, k) =>
            typeof k === 'number' ? `${p}[${k}]` : `${p}.${toWellFormed(k)}`,
          '$'
        ),
        label
      );
    }
    return text;
  };
  const visit = (cur: unknown): unknown => {
    if (cur === null || typeof cur === 'boolean') return cur;
    if (typeof cur === 'string') return readText(cur);
    if (typeof cur === 'number') return Number.isFinite(cur) ? cur : bad();
    if (Array.isArray(cur)) {
      const out = new Array<unknown>(cur.length);
      for (let i = 0; i < cur.length; i++) {
        const desc = Object.hasOwn(cur, i)
          ? Object.getOwnPropertyDescriptor(cur, i)
          : undefined;
        if (!desc || !Object.hasOwn(desc, 'value')) bad();
        at.push(i);
        out[i] = visit(desc?.value);
        at.pop();
      }
      return Object.freeze(out);
    }
    if (!isPlainRecord(cur)) bad();
    const rec = cur as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec)) {
      const desc = Object.getOwnPropertyDescriptor(rec, k);
      if (!desc) return bad();
      let val: unknown;
      if (Object.hasOwn(desc, 'value')) {
        val = desc.value;
      } else {
        const getter: unknown = Reflect.get(desc, 'get');
        if (
          k === 'children' &&
          typeof getter === 'function' &&
          desc.set === undefined &&
          String(getter).includes('chunkedToArray(mainChunks)')
        ) {
          val = Reflect.apply(getter, rec, []);
        } else bad();
      }
      if (val === undefined) bad();
      at.push(k);
      Object.defineProperty(out, readText(k), {
        configurable: true,
        enumerable: true,
        value: visit(val),
        writable: true,
      });
      at.pop();
    }
    return Object.freeze(out);
  };
  return visit(value) as T;
};

export const deriveDocumentValue = (
  doc: DocumentValue,
  patch: Partial<DocumentValue>
): DocumentValue => ({
  ...doc,
  ...patch,
});

export const rootChildrenOf = (
  doc: DocumentValue,
  root: string
): Value | undefined =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : undefined;

export const readNamedRootChildren = (
  roots: DocumentValue['roots'],
  root: string
): Value | undefined =>
  roots && Object.hasOwn(roots, root) ? roots[root] : undefined;

export const readDocumentRecord = <
  TFields extends Readonly<Record<string, 'optional' | 'required'>>,
>(
  value: unknown,
  fields: TFields,
  reject: (issue: EditorRecordIssue) => never
): Record<string, unknown> => {
  if (!isPlainRecord(value)) reject({ kind: 'record' });
  for (const k of Object.keys(value)) {
    if (!Object.hasOwn(fields, k)) reject({ field: k, kind: 'field' });
  }
  for (const [k, req] of Object.entries(fields)) {
    if (req === 'required' && !Object.hasOwn(value, k)) {
      reject({ field: k, kind: 'missing' });
    }
  }
  return value;
};

const assertContainers = (
  doc: Record<string, unknown>,
  reject: (issue: EditorDocumentShapeIssue) => never
): void => {
  if (!Array.isArray(doc.children)) reject({ kind: 'children' });
  if (Object.hasOwn(doc, 'meta') && !isPlainRecord(doc.meta)) {
    reject({ kind: 'meta' });
  }
  if (Object.hasOwn(doc, 'roots')) {
    if (!isPlainRecord(doc.roots)) reject({ kind: 'roots' });
    for (const rc of Object.values(doc.roots)) {
      if (!Array.isArray(rc)) reject({ kind: 'roots' });
    }
  }
  if (Object.hasOwn(doc, 'records') && !isPlainRecord(doc.records)) {
    reject({ kind: 'records' });
  }
  validateSharedStateRecords(doc.records);
};

export const readStoredEditorDocument = (
  value: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never
): DocumentValue => {
  if (!isPlainRecord(value)) reject({ kind: 'record' });
  for (const k of Object.keys(value)) {
    if (!Object.hasOwn(DOC_FIELDS, k)) reject({ field: k, kind: 'field' });
  }
  assertContainers(value, reject);
  return value as unknown as DocumentValue;
};

export const isEnvelopeInput = (value: unknown): boolean =>
  isPlainRecord(value) &&
  Object.hasOwn(value, 'document') &&
  Object.hasOwn(value, 'schema') &&
  !Object.hasOwn(value, 'children');

export const readPersistedEnvelope = (
  value: unknown
): Readonly<{
  document: unknown;
  schema: SchemaIdentity;
  selection?: unknown;
}> => {
  const env = readDocumentRecord(value, ENVELOPE_FIELDS, (issue) => {
    if (issue.kind === 'field') {
      throw new Error(
        `Persisted document envelope field "${issue.field}" is not supported.`
      );
    }
    if (issue.kind === 'missing') {
      throw new Error(
        issue.field === 'document'
          ? 'Persisted document must be an object.'
          : 'Persisted document schema must be an object.'
      );
    }
    throw new Error('Persisted document envelope must be an object.');
  });
  if (!isPlainRecord(env.document)) {
    throw new Error('Persisted document must be an object.');
  }
  const rawSchema = env.schema;
  if (!isPlainRecord(rawSchema)) {
    throw new Error('Persisted document schema must be an object.');
  }

  let schema: SchemaIdentity;
  if (
    rawSchema.kind === 'named' ||
    (rawSchema.kind === undefined && typeof rawSchema.id === 'string')
  ) {
    if (
      typeof rawSchema.id !== 'string' ||
      !rawSchema.id.trim().length ||
      typeof rawSchema.version !== 'number' ||
      !Number.isSafeInteger(rawSchema.version) ||
      rawSchema.version < 0
    ) {
      throw new Error('Persisted document schema is invalid.');
    }
    schema = {
      fingerprint:
        typeof rawSchema.fingerprint === 'string' ? rawSchema.fingerprint : '',
      id: rawSchema.id,
      kind: 'named',
      version: rawSchema.version,
    };
  } else {
    schema = {
      ...(typeof rawSchema.fingerprint === 'string'
        ? { fingerprint: rawSchema.fingerprint }
        : {}),
      ...(typeof rawSchema.id === 'string' ? { id: rawSchema.id } : {}),
      kind: rawSchema.kind === 'derived' ? 'derived' : 'anonymous',
      ...(typeof rawSchema.version === 'number'
        ? { version: rawSchema.version }
        : {}),
    };
  }
  return {
    document: env.document,
    schema,
    ...(Object.hasOwn(env, 'selection') ? { selection: env.selection } : {}),
  };
};

export const rejectDocument =
  (label: string) =>
  (issue: EditorDocumentShapeIssue): never => {
    throw new Error(`${label}: ${getEditorDocumentShapeIssueMessage(issue)}`);
  };

export const splitHistoricalDocument = (value: unknown, label: string) => {
  if (!isPlainRecord(value)) return rejectDocument(label)({ kind: 'record' });
  const entries = Object.entries(value);
  const document = Object.fromEntries(
    entries.filter(([f]) => Object.hasOwn(DOC_FIELDS, f))
  );
  const legacy = Object.fromEntries(
    entries.filter(([f]) => !Object.hasOwn(DOC_FIELDS, f))
  );
  assertContainers(document, rejectDocument(label));
  return {
    document: Object.freeze(document) as unknown as DocumentValue,
    legacy: Object.freeze(legacy) as Readonly<Record<string, EditorJsonValue>>,
  };
};

export const readEnvelopeSource = (
  identity: SchemaIdentity,
  migrationId: string,
  current: SchemaIdentity
): number => {
  if (identity.kind !== 'named' || identity.id !== migrationId) {
    throw new Error('Persisted document schema has the wrong named lineage.');
  }
  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }
  if (identity.version > current.version) {
    throw new Error(
      `Document schema version ${identity.version} is newer than current version ${current.version}.`
    );
  }
  return identity.version;
};

const readPoint = (
  value: unknown,
  mode: 'saved' | Readonly<{ view: string | undefined }>
): Point | null => {
  if (!isPlainRecord(value)) return null;
  const { offset, path, root } = value;
  if (!isNonNegativeSafeInt(offset) || !Array.isArray(path) || !path.length) {
    return null;
  }
  const copied: number[] = [];
  for (let i = 0; i < path.length; i++) {
    if (!Object.hasOwn(path, i) || !isNonNegativeSafeInt(path[i])) return null;
    copied.push(path[i]);
  }
  if (root !== undefined) {
    if (typeof root !== 'string' || !root.length) return null;
    if (root === MAIN_ROOT_KEY) {
      return mode === 'saved' ? { offset, path: copied } : null;
    }
    return isSafeNonEmptyKey(root) ? { offset, path: copied, root } : null;
  }
  return mode !== 'saved' && mode.view !== undefined
    ? { offset, path: copied, root: mode.view }
    : { offset, path: copied };
};

/** Validates and normalizes a document range for `'saved'` storage or a command `{ view }`. */
export const readDocumentRange = (
  value: unknown,
  mode: 'saved' | Readonly<{ view: string | undefined }>
): Range | null => {
  if (!isPlainRecord(value)) return null;
  const anchor = readPoint(value.anchor, mode);
  const focus = readPoint(value.focus, mode);
  return anchor &&
    focus &&
    (anchor.root ?? undefined) === (focus.root ?? undefined)
    ? { anchor, focus }
    : null;
};
