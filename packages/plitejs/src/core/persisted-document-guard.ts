import type {
  EditorDocumentValue,
  PersistedDocument,
} from '../interfaces/editor';
import type {
  DerivedEditorSchemaIdentity,
  EditorSchemaIdentity,
  NamedEditorSchemaIdentity,
} from '../interfaces/schema';
import { SelectionApi } from '../interfaces/selection';
import { isDocumentRootKey, MAIN_ROOT_KEY } from '../internal/root-location';
import {
  getEditorJsonArrayItems,
  getEditorJsonRecordEntries,
  isBuiltRecordsJson,
} from './json-record-inspect';

/** A record reader's refusal; `json` marks an object that is not plain JSON. */
export type EditorRecordIssue =
  | Readonly<{ kind: 'json' | 'record' }>
  | Readonly<{ kind: 'field' | 'missing'; field: string }>;

/** The top-level fields one input kind admits. */
export type EditorRecordFields = Readonly<
  Record<string, 'optional' | 'required'>
>;

export type EditorRecordOf<TFields extends EditorRecordFields> = Readonly<
  {
    [K in keyof TFields as TFields[K] extends 'required' ? K : never]: unknown;
  } & {
    [K in keyof TFields as TFields[K] extends 'required' ? never : K]?: unknown;
  }
>;

export type SchemaIdentityIssue =
  | EditorRecordIssue
  | Readonly<{ kind: 'identity' }>;

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
} satisfies Record<keyof EditorDocumentValue, 'optional' | 'required'>);

const PERSISTED_DOCUMENT_FIELDS = Object.freeze({
  document: 'required',
  schema: 'required',
  selection: 'optional',
} satisfies Record<keyof PersistedDocument, 'optional' | 'required'>);

const DERIVED_SCHEMA_IDENTITY_FIELDS = Object.freeze({
  fingerprint: 'required',
  kind: 'required',
} satisfies Record<keyof DerivedEditorSchemaIdentity, 'required'>);

const NAMED_SCHEMA_IDENTITY_FIELDS = Object.freeze({
  fingerprint: 'required',
  id: 'required',
  kind: 'required',
  version: 'required',
} satisfies Record<keyof NamedEditorSchemaIdentity, 'required'>);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Read a plain JSON record's own fields, refusing a field outside `fields`.
 * A field holding `undefined` carries no data and counts as absent, and only
 * then is the result a fresh plain object.
 *
 * @internal
 */
export const readPlainDocumentRecord = <
  const TFields extends EditorRecordFields,
>(
  value: unknown,
  fields: TFields,
  reject: (issue: EditorRecordIssue) => never
): EditorRecordOf<TFields> => {
  const entries = getEditorJsonRecordEntries(value);

  if (!entries) return reject({ kind: isRecord(value) ? 'json' : 'record' });

  const defined = entries.filter(([, item]) => item !== undefined);

  for (const [field] of defined) {
    if (!Object.hasOwn(fields, field)) reject({ kind: 'field', field });
  }
  for (const [field, need] of Object.entries(fields)) {
    if (need === 'required' && !defined.some(([key]) => key === field)) {
      reject({ kind: 'missing', field });
    }
  }

  return (
    defined.length === entries.length ? value : Object.fromEntries(defined)
  ) as EditorRecordOf<TFields>;
};

// Reads the descriptor so no getter runs here; an accessor, such as a lazy
// root's children, counts as present, and the record reader judges it later.
const holds = (value: Record<string, unknown>, field: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, field);

  return (
    descriptor !== undefined &&
    (descriptor.get !== undefined || descriptor.value !== undefined)
  );
};

/**
 * A persisted envelope holds both `document` and `schema` without top-level
 * `children`, treating fields holding `undefined` as absent.
 */
export const isEnvelopeInput = (
  value: unknown
): value is Readonly<Record<string, unknown>> &
  Readonly<{ document: unknown; schema: unknown }> =>
  isRecord(value) &&
  holds(value, 'document') &&
  holds(value, 'schema') &&
  !holds(value, 'children');

const isFilledString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/**
 * A schema starts at version 1. An envelope's identity is a migration source,
 * which may name version 0, before the first schema.
 */
export const readSchemaIdentity = (
  value: unknown,
  reject: (issue: SchemaIdentityIssue) => never,
  lineage: 'schema' | 'source'
): EditorSchemaIdentity => {
  const { kind } = readPlainDocumentRecord(
    value,
    { ...NAMED_SCHEMA_IDENTITY_FIELDS, id: 'optional', version: 'optional' },
    reject
  );

  if (kind === 'derived') {
    const { fingerprint } = readPlainDocumentRecord(
      value,
      DERIVED_SCHEMA_IDENTITY_FIELDS,
      reject
    );

    if (!isFilledString(fingerprint)) reject({ kind: 'identity' });

    return Object.freeze({ fingerprint, kind });
  }
  if (kind !== 'named') return reject({ kind: 'identity' });

  const { fingerprint, id, version } = readPlainDocumentRecord(
    value,
    NAMED_SCHEMA_IDENTITY_FIELDS,
    reject
  );

  if (
    !isFilledString(fingerprint) ||
    !isFilledString(id) ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < (lineage === 'schema' ? 1 : 0)
  ) {
    reject({ kind: 'identity' });
  }

  return Object.freeze({ fingerprint, id, kind, version });
};

const isPlainDocumentNodeArray = (value: unknown): boolean => {
  const items = getEditorJsonArrayItems(value);

  if (!items) return false;

  for (const item of items) {
    if (getEditorJsonRecordEntries(item) === null) return false;
  }

  return true;
};

const isValidDocumentRecordsContainer = (value: unknown): boolean => {
  if (isBuiltRecordsJson(value)) return true;

  const sets = getEditorJsonRecordEntries(value);

  if (!sets) return false;

  for (const [, setMap] of sets) {
    const entries = getEditorJsonRecordEntries(setMap);

    if (!entries) return false;
    for (const [, record] of entries) {
      if (getEditorJsonRecordEntries(record) === null) return false;
    }
  }

  return true;
};

/**
 * Validates that a value is a plain `EditorDocumentValue` container object
 * (exact top-level fields, dense plain-object node arrays, plain `meta` without
 * `__proto__`, valid root keys, and plain 2-level `records` maps) without
 * invoking unregistered getters or recursively validating descendant trees.
 *
 * @internal
 */
export const isValidDocumentValueContainers = (value: unknown): boolean => {
  const entries = getEditorJsonRecordEntries(value);

  if (!entries) return false;

  let hasChildren = false;

  for (const [field, item] of entries) {
    if (item === undefined) continue;
    if (!Object.hasOwn(EDITOR_DOCUMENT_FIELDS, field)) return false;

    switch (field) {
      case 'children': {
        if (!isPlainDocumentNodeArray(item)) return false;
        hasChildren = true;
        break;
      }
      case 'meta': {
        const metaEntries = getEditorJsonRecordEntries(item);

        if (!metaEntries || Object.hasOwn(item as object, '__proto__')) {
          return false;
        }
        break;
      }
      case 'roots': {
        const rootEntries = getEditorJsonRecordEntries(item);

        if (!rootEntries) return false;
        for (const [root, nodes] of rootEntries) {
          if (
            root === MAIN_ROOT_KEY ||
            !isDocumentRootKey(root) ||
            !isPlainDocumentNodeArray(nodes)
          ) {
            return false;
          }
        }
        break;
      }
      case 'records': {
        if (!isValidDocumentRecordsContainer(item)) return false;
        break;
      }
    }
  }

  return hasChildren;
};

const refuseEnvelopeIdentity = (): never => {
  throw new TypeError('Not a persisted schema identity.');
};

const isPlainSelectionTree = (
  value: unknown,
  seen: Set<object>,
  allowUndefined: boolean
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (value === undefined) return allowUndefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) && !Object.is(value, -0);
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = getEditorJsonArrayItems(value);

      if (!items) return false;

      for (const item of items) {
        if (!isPlainSelectionTree(item, seen, false)) return false;
      }

      return true;
    }

    const entries = getEditorJsonRecordEntries(value);

    if (!entries) return false;

    for (const [field, item] of entries) {
      if (item === undefined) {
        if (!allowUndefined) return false;
        continue;
      }
      if (
        !isPlainSelectionTree(item, seen, allowUndefined && field !== 'marks')
      ) {
        return false;
      }
    }

    return true;
  } finally {
    seen.delete(value);
  }
};

const isValidPersistedSelectionValue = (value: unknown): boolean =>
  value === null ||
  value === 'start' ||
  value === 'end' ||
  (isPlainSelectionTree(value, new Set<object>(), true) &&
    SelectionApi.isSelection(value));

/**
 * Checks whether `value` matches the canonical `PersistedDocument` envelope
 * shape (`{ document, schema, selection? }`), validating its schema identity,
 * selection, and document container layout (top-level nodes and record entries)
 * without invoking unregistered getters or recursively validating descendant
 * trees or application schema rules. Pass the envelope to `createEditor` or
 * `migrateDocument` for full schema validation.
 */
export const isPersistedDocument = (
  value: unknown
): value is PersistedDocument => {
  if (!isEnvelopeInput(value)) return false;

  const entries = getEditorJsonRecordEntries(value);

  if (!entries) return false;

  let documentValue: unknown;
  let hasDocument = false;
  let hasSchema = false;
  let schemaValue: unknown;
  let selectionValue: unknown;

  for (const [field, item] of entries) {
    if (item === undefined) continue;
    if (!Object.hasOwn(PERSISTED_DOCUMENT_FIELDS, field)) return false;

    if (field === 'document') {
      documentValue = item;
      hasDocument = true;
    } else if (field === 'schema') {
      schemaValue = item;
      hasSchema = true;
    } else if (field === 'selection') {
      selectionValue = item;
    }
  }

  if (!hasDocument || !hasSchema) return false;

  try {
    readSchemaIdentity(schemaValue, refuseEnvelopeIdentity, 'source');
  } catch {
    return false;
  }

  if (
    selectionValue !== undefined &&
    !isValidPersistedSelectionValue(selectionValue)
  ) {
    return false;
  }

  return isValidDocumentValueContainers(documentValue);
};
