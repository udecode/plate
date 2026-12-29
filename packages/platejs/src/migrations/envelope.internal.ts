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

export const isTextSelection = (
  value: unknown
): value is TextSelectionWithMarks => plateIsTextSelection(value);

export const toTextSelection = (range: Range): Selection =>
  ({ ...range, kind: 'text' }) as unknown as Selection;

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

const EDITOR_DOCUMENT_FIELDS = Object.freeze({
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

const STATIC_SHAPE_ISSUE_MESSAGES = {
  children: 'Document field "children" must be an array.',
  meta: 'Document field "meta" must be an object.',
  record: 'Document must be a plain object.',
  records: 'Document field "records" must be an object.',
  roots: 'Document field "roots" must be an object.',
} as const;

export const getEditorDocumentShapeIssueMessage = (
  issue: EditorDocumentShapeIssue
): string => {
  switch (issue.kind) {
    case 'meta-key': {
      return `Document metadata cannot hold the key "${issue.key}".`;
    }
    case 'root-key': {
      return `Invalid document root key ${issue.key}.`;
    }
    case 'field': {
      return `document field "${issue.field}" is not supported.`;
    }
    default: {
      return STATIC_SHAPE_ISSUE_MESSAGES[issue.kind] ?? 'Invalid document.';
    }
  }
};

export const fnv1a64 = (input: string): bigint =>
  BigInt(`0x${fnv1a64Hex(input)}`);

export const fingerprintEditorDocumentValue = (doc: DocumentValue): string =>
  `doc:${fnv1a64Hex(JSON.stringify(doc))}`;

/**
 * Snapshot untrusted input into a frozen JSON-compatible clone.
 * Rejects accessor getters (without invoking them), undefined own properties,
 * functions, symbols, and non-finite numbers while preserving own `__proto__`.
 * U+FFFD replaces lone surrogates, and `onMalformed` hears where the first is.
 */
export const snapshotEditorJsonValue = <T = unknown>(
  value: T,
  label: string,
  onMalformed?: (path: string, label: string) => void
): T => {
  const at: Array<number | string> = [];
  let isMalformed = false;
  const readText = (given: string): string => {
    const text = toWellFormed(given);

    if (text !== given && !isMalformed) {
      isMalformed = true;
      onMalformed?.(
        at.reduce<string>(
          (path, key) =>
            typeof key === 'number'
              ? `${path}[${key}]`
              : `${path}.${toWellFormed(key)}`,
          '$'
        ),
        label
      );
    }

    return text;
  };
  const visit = (current: unknown): unknown => {
    if (current === null || typeof current === 'boolean') return current;
    if (typeof current === 'string') return readText(current);
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        throw new Error(`${label} must contain JSON-compatible data.`);
      }

      return current;
    }
    if (Array.isArray(current)) {
      const out = new Array<unknown>(current.length);

      for (let i = 0; i < current.length; i += 1) {
        if (!Object.hasOwn(current, i)) {
          throw new Error(`${label} must contain JSON-compatible data.`);
        }
        const desc = Object.getOwnPropertyDescriptor(current, i);

        if (!desc || !Object.hasOwn(desc, 'value')) {
          throw new Error(`${label} must contain JSON-compatible data.`);
        }
        at.push(i);
        out[i] = visit(desc.value);
        at.pop();
      }

      return Object.freeze(out);
    }
    if (!isPlainRecord(current)) {
      throw new Error(`${label} must contain JSON-compatible data.`);
    }

    const out: Record<string, unknown> = {};

    for (const key of Object.keys(current)) {
      const desc = Object.getOwnPropertyDescriptor(current, key);

      if (!desc) throw new Error(`${label} must contain JSON-compatible data.`);

      let propVal: unknown;

      if (Object.hasOwn(desc, 'value')) {
        propVal = desc.value;
      } else {
        const getter: unknown = Reflect.get(desc, 'get');

        if (
          key === 'children' &&
          typeof getter === 'function' &&
          desc.set === undefined &&
          String(getter).includes('chunkedToArray(mainChunks)')
        ) {
          // Core createChunkedDocValue exposes children via a lazy COW getter.
          propVal = Reflect.apply(getter, current, []);
        } else {
          throw new Error(`${label} must contain JSON-compatible data.`);
        }
      }
      if (propVal === undefined) {
        throw new Error(`${label} must contain JSON-compatible data.`);
      }
      at.push(key);
      Object.defineProperty(out, readText(key), {
        configurable: true,
        enumerable: true,
        value: visit(propVal),
        writable: true,
      });
      at.pop();
    }

    return Object.freeze(out);
  };

  return visit(value) as T;
};

export const deriveDocumentValue = (
  document: DocumentValue,
  patch: Partial<DocumentValue>
): DocumentValue => ({
  ...document,
  ...patch,
});

export const rootChildrenOf = (
  document: DocumentValue,
  root: string
): Value | undefined => {
  if (root === MAIN_ROOT_KEY) return document.children;
  if (document.roots && Object.hasOwn(document.roots, root)) {
    return document.roots[root];
  }

  return undefined;
};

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

  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) reject({ field: key, kind: 'field' });
  }
  for (const [key, requirement] of Object.entries(fields)) {
    if (requirement === 'required' && !Object.hasOwn(value, key)) {
      reject({ field: key, kind: 'missing' });
    }
  }

  return value;
};

const assertEditorDocumentContainers = (
  document: Record<string, unknown>,
  reject: (issue: EditorDocumentShapeIssue) => never
): void => {
  if (!Array.isArray(document.children)) reject({ kind: 'children' });
  if (Object.hasOwn(document, 'meta') && !isPlainRecord(document.meta)) {
    reject({ kind: 'meta' });
  }
  if (Object.hasOwn(document, 'roots')) {
    if (!isPlainRecord(document.roots)) reject({ kind: 'roots' });
    for (const rootChildren of Object.values(document.roots)) {
      if (!Array.isArray(rootChildren)) reject({ kind: 'roots' });
    }
  }
  if (Object.hasOwn(document, 'records') && !isPlainRecord(document.records)) {
    reject({ kind: 'records' });
  }
  validateSharedStateRecords(document.records);
};

export const readStoredEditorDocument = (
  value: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never
): DocumentValue => {
  if (!isPlainRecord(value)) reject({ kind: 'record' });

  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(EDITOR_DOCUMENT_FIELDS, key)) {
      reject({ field: key, kind: 'field' });
    }
  }
  assertEditorDocumentContainers(value, reject);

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
  const envelope = readDocumentRecord(value, ENVELOPE_FIELDS, (issue) => {
    switch (issue.kind) {
      case 'field': {
        throw new Error(
          `Persisted document envelope field "${issue.field}" is not supported.`
        );
      }
      case 'missing': {
        throw new Error(
          issue.field === 'document'
            ? 'Persisted document must be an object.'
            : 'Persisted document schema must be an object.'
        );
      }
      default: {
        throw new Error('Persisted document envelope must be an object.');
      }
    }
  });

  if (!isPlainRecord(envelope.document)) {
    throw new Error('Persisted document must be an object.');
  }
  const rawSchema = envelope.schema;

  if (!isPlainRecord(rawSchema)) {
    throw new Error('Persisted document schema must be an object.');
  }

  let identity: SchemaIdentity;

  if (
    rawSchema.kind === 'named' ||
    (rawSchema.kind === undefined && typeof rawSchema.id === 'string')
  ) {
    if (
      typeof rawSchema.id !== 'string' ||
      rawSchema.id.trim().length === 0 ||
      typeof rawSchema.version !== 'number' ||
      !Number.isSafeInteger(rawSchema.version) ||
      rawSchema.version < 0
    ) {
      throw new Error('Persisted document schema is invalid.');
    }
    identity = {
      fingerprint:
        typeof rawSchema.fingerprint === 'string' ? rawSchema.fingerprint : '',
      id: rawSchema.id,
      kind: 'named',
      version: rawSchema.version,
    };
  } else {
    identity = {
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
    document: envelope.document,
    schema: identity,
    ...(Object.hasOwn(envelope, 'selection')
      ? { selection: envelope.selection }
      : {}),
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
    entries.filter(([field]) => Object.hasOwn(EDITOR_DOCUMENT_FIELDS, field))
  );
  const legacy = Object.fromEntries(
    entries.filter(([field]) => !Object.hasOwn(EDITOR_DOCUMENT_FIELDS, field))
  );

  assertEditorDocumentContainers(document, rejectDocument(label));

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

  if (
    !isNonNegativeSafeInt(offset) ||
    !Array.isArray(path) ||
    path.length === 0
  ) {
    return null;
  }
  const copiedPath: number[] = [];

  for (let i = 0; i < path.length; i += 1) {
    if (!Object.hasOwn(path, i) || !isNonNegativeSafeInt(path[i])) return null;
    copiedPath.push(path[i]);
  }
  if (root !== undefined) {
    if (typeof root !== 'string' || root.length === 0) return null;
    if (root === MAIN_ROOT_KEY) {
      return mode === 'saved' ? { offset, path: copiedPath } : null;
    }

    return isSafeNonEmptyKey(root) ? { offset, path: copiedPath, root } : null;
  }
  if (mode !== 'saved' && mode.view !== undefined) {
    return { offset, path: copiedPath, root: mode.view };
  }

  return { offset, path: copiedPath };
};

/**
 * Validates and normalizes a document range for `'saved'` storage or a command `{ view }`.
 */
export const readDocumentRange = (
  value: unknown,
  mode: 'saved' | Readonly<{ view: string | undefined }>
): Range | null => {
  if (!isPlainRecord(value)) return null;
  const anchor = readPoint(value.anchor, mode);
  const focus = readPoint(value.focus, mode);

  if (!anchor || !focus) return null;
  if ((anchor.root ?? undefined) !== (focus.root ?? undefined)) return null;

  return { anchor, focus };
};
