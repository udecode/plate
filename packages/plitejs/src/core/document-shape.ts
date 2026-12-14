import type {
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorSchemaDocumentValue,
  PersistedDocument,
  SnapshotInput,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type {
  DerivedEditorSchemaIdentity,
  EditorSchemaIdentity,
  NamedEditorSchemaIdentity,
} from '../interfaces/schema';
import { SelectionApi } from '../interfaces/selection';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isDocumentRootKey } from './change/document-change';
import {
  freezeOwnedJsonValue,
  isOwnedJsonValue,
  isStructurallyImmutable,
  ownJsonValue,
} from './clone';
import { isBuiltRecordsJson, preserveValueRecords } from './record-store';
import {
  getEditorJsonArrayItems,
  getEditorJsonRecordEntries,
  isEditorJsonValue,
  isUniqueOwnedList,
  snapshotEditorJsonValue,
} from './value-codec';

/** A record reader's refusal; `json` marks an object that is not plain JSON. */
export type EditorRecordIssue =
  | Readonly<{ kind: 'json' | 'record' }>
  | Readonly<{ kind: 'field' | 'missing'; field: string }>;

export type EditorDocumentShapeIssue =
  | EditorRecordIssue
  | Readonly<{
      kind:
        | 'children'
        | 'meta'
        | 'meta-key'
        | 'primary-root'
        | 'records'
        | 'roots';
    }>
  | Readonly<{ kind: 'root' | 'root-key'; root: string }>;

type EditorDocumentShape = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** The top-level fields one input kind admits. */
type EditorRecordFields = Readonly<Record<string, 'optional' | 'required'>>;

type EditorRecordOf<TFields extends EditorRecordFields> = Readonly<
  {
    [K in keyof TFields as TFields[K] extends 'required' ? K : never]: unknown;
  } & {
    [K in keyof TFields as TFields[K] extends 'required' ? never : K]?: unknown;
  }
>;

type SchemaIdentityIssue = EditorRecordIssue | Readonly<{ kind: 'identity' }>;

type PersistedEnvelopeRecord = Readonly<{
  document: unknown;
  schema: EditorSchemaIdentity;
  selection?: unknown;
}>;

type DirectSnapshotInput = Exclude<SnapshotInput, PersistedDocument>;

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
} satisfies Record<keyof EditorDocumentValue, 'optional' | 'required'>);

export const EDITOR_SNAPSHOT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
  selection: 'optional',
} satisfies Record<keyof DirectSnapshotInput, 'optional' | 'required'>);

/** A root-bound view replaces one root; metadata loads through the editor. */
export const EDITOR_ROOT_SNAPSHOT_FIELDS = Object.freeze({
  children: 'required',
  selection: 'optional',
} satisfies Partial<
  Record<keyof DirectSnapshotInput, 'optional' | 'required'>
>);

export const EDITOR_STRUCTURE_FIELDS = Object.freeze({
  children: 'required',
  roots: 'optional',
} satisfies Record<keyof EditorSchemaDocumentValue, 'optional' | 'required'>);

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

export const getEditorDocumentShapeIssueMessage = (
  issue: EditorDocumentShapeIssue
): string => {
  switch (issue.kind) {
    case 'record':
    case 'children':
    case 'missing': {
      return 'Editor document value must be an object with a children array.';
    }
    case 'json': {
      return 'Editor document value must encode to JSON-compatible data.';
    }
    case 'field': {
      return `Editor document field "${issue.field}" is not supported. Store application data in meta.`;
    }
    case 'meta': {
      return 'Editor document metadata must be an object.';
    }
    case 'meta-key': {
      return 'Editor document metadata cannot hold the key "__proto__".';
    }
    case 'records': {
      return 'Editor document records must map each record set to an object of record objects.';
    }
    case 'roots': {
      return 'Editor document roots must be an object.';
    }
    case 'primary-root': {
      return 'Editor document roots cannot redefine the primary root; use children.';
    }
    case 'root': {
      return `Editor document root "${issue.root}" must be an array.`;
    }
    case 'root-key': {
      return `Invalid document root key ${issue.root}.`;
    }
  }

  throw new Error('Unknown editor document shape issue.');
};

const getEditorRecordIssueMessage = (
  label: string,
  issue: EditorRecordIssue
): string => {
  switch (issue.kind) {
    case 'field': {
      return `${label} field "${issue.field}" is not supported.`;
    }
    case 'missing': {
      return `${label} field "${issue.field}" is required.`;
    }
    case 'json':
    case 'record': {
      return `${label} must be a plain data object.`;
    }
  }

  throw new Error('Unknown editor record issue.');
};

export const rejectEditorRecord =
  (label: string) =>
  (issue: EditorRecordIssue): never => {
    throw new TypeError(getEditorRecordIssueMessage(label, issue));
  };

/**
 * Read a plain JSON record's own fields, refusing a field outside `fields`.
 * A field holding `undefined` carries no data and counts as absent, and only
 * then is the result a copy.
 */
export const readDocumentRecord = <const TFields extends EditorRecordFields>(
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
    defined.length === entries.length
      ? value
      : preserveValueRecords(value, Object.fromEntries(defined))
  ) as EditorRecordOf<TFields>;
};

const childNodesOf = (node: Descendant): readonly Descendant[] | null =>
  node !== null &&
  typeof node === 'object' &&
  'children' in node &&
  Array.isArray(node.children)
    ? (node.children as readonly Descendant[])
    : null;

/**
 * Whether every node object across `children` and named `roots` appears at
 * most once.
 */
export const placesEachDocumentNodeOnce = (
  children: readonly Descendant[],
  named?: Readonly<Record<string, readonly Descendant[]>>
): boolean => {
  const placed = new Set<object>();
  const places = (nodes: readonly Descendant[]): boolean =>
    nodes.every((node) => {
      if (node === null || typeof node !== 'object') return true;
      if (placed.has(node)) return false;
      placed.add(node);

      const nested = childNodesOf(node);

      return nested === null || places(nested);
    });

  return places(children) && Object.values(named ?? {}).every(places);
};

// A node's key belongs to its object, and an owned value comes in by
// reference, so one node object can stand at two places in a document. Each
// place after the first gets a detached owned copy of its own.
export const deduplicateDocumentNodes = (
  children: Descendant[],
  named: Record<string, Descendant[]> = {},
  label = 'Editor document'
): Readonly<{
  children: Descendant[];
  roots: Record<string, Descendant[]>;
}> => {
  if (Object.keys(named).length === 0 && isUniqueOwnedList(children)) {
    return {
      children,
      roots: Object.freeze({ [MAIN_ROOT_KEY]: children }),
    };
  }
  const placed = new Set<Descendant>();
  const place = (node: Descendant): Descendant => {
    if (placed.has(node)) {
      return snapshotEditorJsonValue(node, label, { detach: true });
    }
    placed.add(node);

    const nested = childNodesOf(node);

    if (nested === null) return node;

    const nodes = placeList(nested as Descendant[]);

    return nodes === nested
      ? node
      : freezeOwnedJsonValue({ ...node, children: nodes });
  };
  const placeList = (nodes: Descendant[]) => {
    let copied: Descendant[] | undefined;
    let index = 0;

    for (const item of nodes) {
      const node = place(item);

      if (copied) copied.push(node);
      else if (node !== item) copied = [...nodes.slice(0, index), node];
      index += 1;
    }

    return copied ? freezeOwnedJsonValue(copied) : nodes;
  };
  const main = placeList(children);

  return {
    children: main,
    roots: Object.freeze({
      [MAIN_ROOT_KEY]: main,
      ...Object.fromEntries(
        Object.entries(named).map(([key, nodes]) => [key, placeList(nodes)])
      ),
    }),
  };
};

/**
 * Snapshot a document value into owned frozen JSON while validating `records`
 * and preserving any attached `VALUE_RECORDS` store and visibility.
 */
export const ownEditorDocument = <V extends Value = Value>(
  raw: EditorDocumentValue,
  label = 'Editor schema document'
): EditorDocumentValue<V> => {
  if (raw.records === undefined && isOwnedJsonValue(raw)) {
    return raw as unknown as EditorDocumentValue<V>;
  }

  const { records, roots, ...value } = raw;
  const named = Object.entries(roots ?? {});
  const owned = snapshotEditorJsonValue(
    {
      ...value,
      children: isOwnedJsonValue(value.children)
        ? value.children
        : [...value.children],
      ...(named.length > 0
        ? {
            roots: Object.fromEntries(
              named.map(([root, children]) => [
                root,
                isOwnedJsonValue(children) ? children : [...children],
              ])
            ),
          }
        : {}),
    },
    label
  );

  if (records !== undefined) {
    snapshotEditorJsonValue(records, label);
  }

  return preserveValueRecords(raw, owned) as unknown as EditorDocumentValue<V>;
};

const STABLE_ADOPTED_COPIES = new WeakMap<object, object>();

const unchangedStableCopy = (
  value: object,
  members: ReadonlyArray<readonly [PropertyKey, unknown]>
) => {
  const previous = STABLE_ADOPTED_COPIES.get(value);

  return previous &&
    Object.keys(previous).length === members.length &&
    members.every(
      ([key, item]) =>
        Object.hasOwn(previous, key) && Reflect.get(previous, key) === item
    )
    ? previous
    : undefined;
};

/**
 * Adopt an admitted document record into owned, structurally immutable JSON,
 * reusing structurally immutable inputs and stable frozen copies for unchanged
 * caller objects while preserving attached `VALUE_RECORDS`.
 */
export const adoptDocumentJson = <T extends object>(
  record: T,
  rejectJson: () => never
): T => {
  const seen = new WeakSet<object>();
  const adopt = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') {
      return isEditorJsonValue(value) ? value : rejectJson();
    }
    if (isOwnedJsonValue(value)) return value;
    if (seen.has(value)) rejectJson();
    seen.add(value);

    try {
      const entries: ReadonlyArray<readonly [PropertyKey, unknown]> =
        (Array.isArray(value)
          ? getEditorJsonArrayItems(value)?.map(
              (item, index) => [index, item] as const
            )
          : getEditorJsonRecordEntries(value)) ?? rejectJson();
      const adopted = entries.map(([key, item]) => [key, adopt(item)] as const);

      if (
        isStructurallyImmutable(value) &&
        adopted.every(([, item], index) => item === entries[index][1])
      ) {
        ownJsonValue(value);

        return value;
      }

      const previous = unchangedStableCopy(value, adopted);

      if (previous) return previous;

      const copy = freezeOwnedJsonValue(
        Array.isArray(value)
          ? adopted.map(([, item]) => item)
          : Object.fromEntries(adopted)
      );

      STABLE_ADOPTED_COPIES.set(value, copy);

      return copy;
    } finally {
      seen.delete(value);
    }
  };

  return preserveValueRecords(record, adopt(record) as T);
};

export function assertEditorDocumentContainers(
  input: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never
): asserts input is EditorDocumentShape {
  if (!isRecord(input)) reject({ kind: 'record' });
  if (!Object.hasOwn(input, 'children') || !Array.isArray(input.children)) {
    reject({ kind: 'children' });
  }
  if (input.meta !== undefined && !isRecord(input.meta)) {
    reject({ kind: 'meta' });
  }
  if (
    input.records !== undefined &&
    !isBuiltRecordsJson(input.records) &&
    (!isRecord(input.records) || !Object.values(input.records).every(isRecord))
  ) {
    reject({ kind: 'records' });
  }
  if (input.roots === undefined) return;
  if (!isRecord(input.roots)) reject({ kind: 'roots' });
  if (Object.hasOwn(input.roots, 'main')) reject({ kind: 'primary-root' });

  for (const [root, children] of Object.entries(input.roots)) {
    if (!Array.isArray(children)) reject({ kind: 'root', root });
  }
}

/**
 * Read a stored document's top-level fields and containers, keeping a `meta`
 * key named `__proto__` and a root named after an `Object.prototype` member so
 * a migration step can still drop or rename them. `assertJson` runs on the
 * record before its containers, so a JSON error is reported first.
 */
const readStoredEditorDocument = (
  input: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never,
  assertJson?: (record: Readonly<Record<string, unknown>>) => void
): EditorDocumentValue => {
  const record = readDocumentRecord(input, EDITOR_DOCUMENT_FIELDS, reject);

  assertJson?.(record);
  assertEditorDocumentContainers(record, reject);

  return record as EditorDocumentValue;
};

/**
 * Read a document an editor loads: a stored document whose `meta` has no
 * `__proto__` key, because meta writes assign by key, and an assigned
 * `__proto__` key sets the meta object's prototype or vanishes. No root name is
 * empty, `prototype` or an `Object.prototype` member either.
 */
export const readEditorDocument = (
  input: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never,
  assertJson?: (record: Readonly<Record<string, unknown>>) => void
): EditorDocumentValue => {
  const document = readStoredEditorDocument(input, reject, assertJson);

  if (document.meta && Object.hasOwn(document.meta, '__proto__')) {
    reject({ kind: 'meta-key' });
  }
  for (const root of Object.keys(document.roots ?? {})) {
    if (!isDocumentRootKey(root)) reject({ kind: 'root-key', root });
  }

  return document;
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
  const { kind } = readDocumentRecord(
    value,
    { ...NAMED_SCHEMA_IDENTITY_FIELDS, id: 'optional', version: 'optional' },
    reject
  );

  if (kind === 'derived') {
    const { fingerprint } = readDocumentRecord(
      value,
      DERIVED_SCHEMA_IDENTITY_FIELDS,
      reject
    );

    if (!isFilledString(fingerprint)) reject({ kind: 'identity' });

    return Object.freeze({ fingerprint, kind });
  }
  if (kind !== 'named') return reject({ kind: 'identity' });

  const { fingerprint, id, version } = readDocumentRecord(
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

const rejectPersistedSchema = (issue: SchemaIdentityIssue): never => {
  if (issue.kind === 'identity') {
    throw new TypeError('Persisted document schema is not a schema identity.');
  }

  return rejectEditorRecord('Persisted document schema')(issue);
};

/** Read a persisted envelope and its schema identity; the document stays raw. */
export const readPersistedEnvelope = (
  input: unknown
): PersistedEnvelopeRecord => {
  const envelope = readDocumentRecord(
    input,
    PERSISTED_DOCUMENT_FIELDS,
    rejectEditorRecord('Persisted document envelope')
  );

  return {
    ...envelope,
    schema: readSchemaIdentity(
      envelope.schema,
      rejectPersistedSchema,
      'source'
    ),
  };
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
