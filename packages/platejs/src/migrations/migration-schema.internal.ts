import {
  compilePlugins,
  compileSchema,
  computeSchemaFingerprint,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isSafeObjectKey,
  MAIN_ROOT_KEY,
  type Path,
  type Plugin,
  type Point,
  type Range,
  sameValue,
  type SchemaIdentity,
  type Selection,
  type TextNode,
  type TextSelection,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  isTextSelection as plateIsTextSelection,
  nodeAt,
  nodeText,
  pathEquals,
  pointEquals,
  rangeIsBackward,
  schemaFacet,
  selectionRoot,
} from '../core';
import { validateSharedStateRecords } from '../core/persistence';
import {
  BUILTIN_PLUGIN,
  EMPTY_COMPILED_PLUGINS,
  PLUGIN_NODE,
} from '../core/plugin-core';
import {
  fnv1a64Hex,
  TARGET_LOWER_SYMBOL,
  targetResolvers,
} from '../core/schema-targets';
import {
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
} from '../core/step-validate';
import { collectSchemaContributions } from '../core/validate';
import {
  BUILTIN_PLUGIN_METADATA,
  type BuiltInElementSpec,
  type BuiltInPropertySpec,
} from './migration-builtins.internal';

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

export type EditorDocumentShapeIssue =
  | Readonly<{ field: string; kind: 'field' }>
  | Readonly<{ kind: 'children' | 'meta' | 'record' | 'records' | 'roots' }>
  | Readonly<{ key: string; kind: 'meta-key' | 'root-key' }>;

export type EditorRecordIssue =
  | Readonly<{ field: string; kind: 'field' | 'missing' }>
  | Readonly<{ kind: 'json' | 'record' }>;

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: true,
  meta: true,
  records: true,
  roots: true,
});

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
 */
export const snapshotEditorJsonValue = <T = unknown>(
  value: T,
  label: string
): T => {
  const visit = (current: unknown): unknown => {
    if (
      current === null ||
      typeof current === 'boolean' ||
      typeof current === 'string'
    ) {
      return current;
    }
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
        out[i] = visit(desc.value);
      }

      return Object.freeze(out);
    }
    if (!isPlainRecord(current)) {
      throw new Error(`${label} must contain JSON-compatible data.`);
    }

    const out: Record<string, unknown> = {};
    const keys = Object.keys(current);

    for (const key of keys) {
      const desc = Object.getOwnPropertyDescriptor(current, key);

      if (!desc) {
        throw new Error(`${label} must contain JSON-compatible data.`);
      }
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
      Object.defineProperty(out, key, {
        configurable: true,
        enumerable: true,
        value: visit(propVal),
        writable: true,
      });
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

export const readDocumentRootChildren = (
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

export const assertEditorDocumentContainers = (
  document: Record<string, unknown>,
  reject: (issue: EditorDocumentShapeIssue) => never
): void => {
  if (!Array.isArray(document.children)) reject({ kind: 'children' });
  if (Object.hasOwn(document, 'meta') && !isPlainRecord(document.meta)) {
    reject({ kind: 'meta' });
  }
  if (Object.hasOwn(document, 'roots') && !isPlainRecord(document.roots)) {
    reject({ kind: 'roots' });
  }
  if (Object.hasOwn(document, 'roots') && isPlainRecord(document.roots)) {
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

export const isEnvelopeInput = (value: unknown): boolean => {
  if (!isPlainRecord(value)) return false;

  return (
    Object.hasOwn(value, 'document') &&
    Object.hasOwn(value, 'schema') &&
    !Object.hasOwn(value, 'children')
  );
};

export const readPersistedEnvelope = (
  value: unknown
): Readonly<{
  document: unknown;
  schema: SchemaIdentity;
  selection?: unknown;
}> => {
  if (!isPlainRecord(value)) {
    throw new Error('Persisted document envelope must be an object.');
  }
  for (const key of Object.keys(value)) {
    if (key !== 'document' && key !== 'schema' && key !== 'selection') {
      throw new Error(
        `Persisted document envelope field "${key}" is not supported.`
      );
    }
  }
  if (!Object.hasOwn(value, 'document') || !isPlainRecord(value.document)) {
    throw new Error('Persisted document must be an object.');
  }
  const rawSchema = value.schema;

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
    document: value.document,
    schema: identity,
    ...(Object.hasOwn(value, 'selection')
      ? { selection: value.selection }
      : {}),
  };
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

type MigrationPropertyQuery = Readonly<{
  ancestors?: readonly string[];
  key: string;
  placement: 'element' | 'text';
  root?: string | null;
  type?: string;
}>;

type CompiledMigrationPropertyValue = Readonly<{
  default?: unknown;
  generate?: () => unknown;
  generated?: boolean;
  kind: string;
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly unknown[];
}>;

export type CompiledMigrationProperty = Readonly<{
  id: string;
  key: string | Readonly<{ kind: 'prefix'; prefix: string }>;
  owner: string;
  placement: 'element' | 'text';
  role?: 'content' | 'metadata';
  target: unknown;
  unique?: boolean;
  value: CompiledMigrationPropertyValue;
}>;

type CompiledMigrationContent = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  default: Readonly<{ type: string }> | 'text' | null;
  max: number | null;
  min: number;
}>;

type CompiledMigrationElement = Readonly<{
  behavior: Readonly<{
    contentMarks?: false;
    inline: boolean;
    object: boolean;
    void: boolean;
    voidKind: 'block' | 'inline' | null;
  }>;
  content: CompiledMigrationContent;
  contentRoots: Readonly<
    Record<
      string,
      Readonly<{
        content: CompiledMigrationContent;
        ownership: string;
      }>
    >
  >;
  groups: ReadonlySet<string>;
  type: string;
}>;

export type CompiledModelBinding = Readonly<{
  elementType?: string;
  family: string;
  name: string;
  propertyIds: readonly string[];
  propertyKey?: string;
}>;

type CompiledRecordSetSpec = Readonly<{
  namedBy?: Readonly<{
    names: (record: Record<string, unknown>) => readonly string[];
    set: string;
  }>;
}>;

export interface MigrationSchemaConfig {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'named';
  readonly overrides?: readonly unknown[];
  readonly properties?: Readonly<Record<string, unknown>> | readonly unknown[];
  readonly root?: unknown;
  readonly unknown?: 'preserve' | 'reject';
  readonly version?: number;
}

export interface CompiledMigrationSchema {
  readonly assertDocument: (doc: DocumentValue) => DocumentValue;
  readonly element: (type: string) => CompiledMigrationElement | undefined;
  readonly fitDocument: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => DocumentValue;
  readonly fitDocumentAndMapPositions: (
    doc: DocumentValue,
    options: Readonly<{
      elementIds?: 'fill' | 'mint';
      ranges?: readonly Range[];
      report?: boolean;
      selection?: Readonly<{ root: string; selection: NonNullable<Selection> }>;
    }>
  ) => Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs?: ReadonlyArray<{ code: string; impact: string }>;
    selection?: NonNullable<Selection>;
  }>;
  readonly fitDocumentWithReport: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{
    document: DocumentValue;
    repairs: ReadonlyArray<{ code: string; impact: string }>;
  }>;
  readonly getVocabulary: () => Readonly<{ elements: readonly string[] }>;
  readonly hasAuthored: boolean;
  readonly identity: () => SchemaIdentity;
  readonly isInline: (typeOrNode: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (element: ElementNode) => boolean;
  readonly isVoid: (typeOrNode: ElementNode | string) => boolean;
  readonly landTextPropertiesAt: (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ) => Readonly<Record<string, unknown>>;
  readonly modelBindings: readonly CompiledModelBinding[];
  readonly property: {
    (query: MigrationPropertyQuery): CompiledMigrationProperty | null;
    (name: string): boolean;
  };
  readonly textPropertyLookup: Readonly<{
    exact: ReadonlyMap<string, readonly CompiledMigrationProperty[]>;
    prefixes: ReadonlyArray<
      Readonly<{ prefix: string; propertyIds: readonly string[] }>
    >;
  }>;
  readonly unknownPolicy: 'preserve' | 'reject';
  readonly verifyCompatiblePersistedLoad: <T>(
    sourceSchema: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: ReadonlyArray<{ code: string; impact: string }>;
      result: T;
    }>
  ) => T;
}

const defaultTextContent = (
  allowsUnknownElements: boolean
): CompiledMigrationContent => ({
  allowedElementTypes: [],
  allowsText: true,
  allowsUnknownElements,
  default: 'text',
  max: null,
  min: 1,
});

const parsePropertyKeySpec = (
  rawKey: unknown,
  fallback: string
): string | Readonly<{ kind: 'prefix'; prefix: string }> =>
  typeof rawKey === 'string'
    ? rawKey
    : isPlainRecord(rawKey) && typeof rawKey.prefix === 'string'
      ? { kind: 'prefix', prefix: rawKey.prefix }
      : fallback;

type PluginDefLike = Readonly<{
  readonly [BUILTIN_PLUGIN]?: boolean;
  readonly [PLUGIN_NODE]?: unknown;
  readonly key?: string;
  readonly spec?: Readonly<{
    readonly build?: (ctx: {
      readonly options: Record<string, unknown>;
    }) => readonly unknown[];
    readonly key?: string;
    readonly options?: Record<string, unknown>;
  }>;
}>;

interface MigrationPluginEntry {
  readonly hasExplicitSchema: boolean;
  readonly isBuiltIn: boolean;
  readonly key: string;
  readonly nodeType?: string;
  readonly options: Record<string, unknown>;
  readonly rawSchemas: readonly unknown[];
}

const getPluginRefKey = (ref: unknown): string | undefined => {
  if (typeof ref === 'string') return ref || undefined;
  if (!ref || typeof ref !== 'object') return undefined;
  const rec = ref as Record<PropertyKey, unknown>;
  if (rec[PLUGIN_NODE] === 'configured') {
    const def = rec.definition as PluginDefLike | undefined;
    return typeof def?.key === 'string' && def.key ? def.key : undefined;
  }
  if (typeof rec.key === 'string' && rec.key) return rec.key;
  if (rec.base && typeof rec.base === 'object') {
    return getPluginRefKey(rec.base);
  }
  return undefined;
};

const collectSchemaFacetItems = (
  node: unknown,
  rawSchemas: unknown[],
  onNodeType: (type: string) => void
): void => {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectSchemaFacetItems(child, rawSchemas, onNodeType);
    }
    return;
  }
  if (!node || typeof node !== 'object') return;
  const n = node as Record<PropertyKey, unknown>;
  if (n[PLUGIN_NODE] === 'definition' || n[PLUGIN_NODE] === 'configured') {
    return;
  }
  if (n[PLUGIN_NODE] !== 'facet' || n.facet !== schemaFacet) return;
  const val = n.value as Record<string, unknown> | undefined;
  if (val?.kind === 'raw' && val.schema !== undefined) {
    rawSchemas.push(val.schema);
  } else if (val?.kind === 'node' && val.node && typeof val.node === 'object') {
    const nodeObj = val.node as Record<string, unknown>;
    if (typeof nodeObj.type === 'string' && nodeObj.type.length > 0) {
      onNodeType(nodeObj.type);
    }
    rawSchemas.push({ element: nodeObj });
  } else if (val?.kind === 'mark' && typeof val.key === 'string') {
    const m =
      val.schema && typeof val.schema === 'object'
        ? (val.schema as Record<string, unknown>)
        : {};
    rawSchemas.push({
      mark: {
        key: val.key,
        property:
          m.property && typeof m.property === 'object'
            ? m.property
            : m.kind
              ? m
              : { kind: 'boolean' },
        ...(m.role !== undefined ? { role: m.role } : {}),
        ...(m.target !== undefined ? { target: m.target } : {}),
      },
    });
  } else if (val?.kind === 'property' && typeof val.key === 'string') {
    rawSchemas.push({
      properties: {
        [val.key]: {
          ...(val.property && typeof val.property === 'object'
            ? (val.property as Record<string, unknown>)
            : {}),
          key: val.key,
          placement: val.placement ?? 'element',
        },
      },
    });
  } else if (val?.kind === 'recordSet' && Array.isArray(val.names)) {
    const records: Record<string, Record<string, never>> = {};
    for (const name of val.names) {
      if (typeof name === 'string' && name) records[name] = {};
    }
    if (Object.keys(records).length > 0) rawSchemas.push({ records });
  }
};

const resolvePluginTypeName = (item: unknown): string | undefined => {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return undefined;
  const rec = item as Record<PropertyKey, unknown>;
  const configured = rec[PLUGIN_NODE] === 'configured';
  const def = (
    configured
      ? rec.definition
      : rec.base && typeof rec.base === 'object'
        ? rec.base
        : rec
  ) as PluginDefLike | undefined;
  const key = getPluginRefKey(item);
  const configuredOpts =
    configured && isPlainRecord(rec.options) ? rec.options : undefined;
  const optType =
    typeof configuredOpts?.type === 'string' && configuredOpts.type.length > 0
      ? configuredOpts.type
      : typeof def?.spec?.options?.type === 'string' &&
          def.spec.options.type.length > 0
        ? def.spec.options.type
        : undefined;
  if (optType) return optType;
  if (key && Object.hasOwn(BUILTIN_PLUGIN_METADATA, key)) {
    return BUILTIN_PLUGIN_METADATA[key].element?.type ?? key;
  }
  if (typeof def?.spec?.build === 'function') {
    const rawSchemas: unknown[] = [];
    let nodeType: string | undefined;
    collectSchemaFacetItems(
      def.spec.build({
        options: { ...def.spec.options, ...configuredOpts },
      }),
      rawSchemas,
      (t) => {
        if (!nodeType) nodeType = t;
      }
    );
    for (const rawSchema of rawSchemas) {
      const rawEl =
        isPlainRecord(rawSchema) && isPlainRecord(rawSchema.element)
          ? rawSchema.element
          : null;
      if (typeof rawEl?.type === 'string' && rawEl.type.length > 0) {
        return rawEl.type;
      }
    }
    if (nodeType) return nodeType;
  }
  return key;
};

const parsePropertyDescriptor = (
  raw: unknown
): CompiledMigrationPropertyValue => {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'json' };
  }
  const rec = raw as Record<string, unknown>;
  const opts =
    rec.opts && typeof rec.opts === 'object'
      ? (rec.opts as Record<string, unknown>)
      : undefined;
  const validate =
    typeof rec.opts === 'function'
      ? (rec.opts as (v: unknown) => boolean)
      : typeof opts?.validate === 'function'
        ? (opts.validate as (v: unknown) => boolean)
        : typeof rec.validate === 'function'
          ? (rec.validate as (v: unknown) => boolean)
          : undefined;
  const generate =
    typeof opts?.generate === 'function'
      ? (opts.generate as () => unknown)
      : typeof rec.generate === 'function'
        ? (rec.generate as () => unknown)
        : undefined;

  return {
    ...(Object.hasOwn(rec, 'default')
      ? { default: rec.default }
      : opts && Object.hasOwn(opts, 'default')
        ? { default: opts.default }
        : {}),
    ...(generate ? { generate, generated: true } : {}),
    ...(rec.generated === true ? { generated: true } : {}),
    kind: typeof rec.kind === 'string' ? rec.kind : 'json',
    omitDefault: Boolean(rec.omitDefault ?? opts?.omitDefault),
    required: Boolean(rec.required ?? opts?.required),
    ...(validate ? { validate } : {}),
    ...(Array.isArray(rec.values) ? { values: rec.values } : {}),
  };
};

const parseContentSpec = (
  raw: unknown,
  allBlockTypes: readonly string[]
): CompiledMigrationContent => {
  if (!raw || typeof raw !== 'object') {
    return defaultTextContent(true);
  }
  const spec = raw as Record<string, unknown>;
  const allowed =
    spec.allowed && typeof spec.allowed === 'object'
      ? (spec.allowed as Record<string, unknown>)
      : spec;

  let allowsText = false;
  let allowsUnknownElements = false;
  const allowedTypes = new Set<string>();

  const collect = (rule: unknown) => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Record<string, unknown>;

    switch (r.kind) {
      case 'text': {
        allowsText = true;
        break;
      }
      case 'type': {
        if (typeof r.type === 'string') allowedTypes.add(r.type);
        break;
      }
      case 'types':
      case 'elements': {
        const list = Array.isArray(r.types)
          ? r.types
          : Array.isArray(r.elements)
            ? r.elements
            : [];

        for (const t of list) {
          if (typeof t === 'string') allowedTypes.add(t);
        }
        break;
      }
      case 'openBlocks': {
        allowsUnknownElements = true;
        for (const t of allBlockTypes) allowedTypes.add(t);
        break;
      }
      case 'group': {
        if (r.open === true) allowsUnknownElements = true;
        if (r.group === 'block') {
          for (const t of allBlockTypes) allowedTypes.add(t);
        }
        break;
      }
      case 'any':
      case 'or': {
        if (Array.isArray(r.rules)) r.rules.forEach(collect);
        if (Array.isArray(r.targets)) r.targets.forEach(collect);
        break;
      }
      case 'all': {
        if (Array.isArray(r.rules)) r.rules.forEach(collect);
        break;
      }
      default: {
        break;
      }
    }
  };

  collect(allowed);

  let defaultVal: Readonly<{ type: string }> | 'text' | null = null;

  if (spec.default === 'text') {
    defaultVal = 'text';
  } else if (typeof spec.default === 'string') {
    defaultVal = { type: spec.default };
  } else if (spec.default && typeof spec.default === 'object') {
    const resolved = resolvePluginTypeName(spec.default);

    if (resolved) defaultVal = { type: resolved };
  } else if (allowsText) {
    defaultVal = 'text';
  } else if (allowedTypes.size > 0) {
    defaultVal = { type: [...allowedTypes][0] };
  }

  return {
    allowedElementTypes: [...allowedTypes],
    allowsText,
    allowsUnknownElements,
    default: defaultVal,
    max: typeof spec.max === 'number' ? spec.max : null,
    min: typeof spec.min === 'number' ? spec.min : 0,
  };
};

const evaluateSchemaTarget = (
  targetSpec: unknown,
  type: string | undefined,
  groups: ReadonlySet<string>,
  ancestors: readonly string[],
  root: string | null,
  elementsMap: ReadonlyMap<string, CompiledMigrationElement>
): boolean => {
  if (!targetSpec || typeof targetSpec !== 'object') return true;
  const rec = targetSpec as Record<string, unknown>;

  switch (rec.kind) {
    case 'all':
    case 'anyElement': {
      return true;
    }
    case 'type': {
      return type !== undefined && rec.type === type;
    }
    case 'types':
    case 'elements': {
      return (
        type !== undefined &&
        Array.isArray(rec.types) &&
        rec.types.includes(type)
      );
    }
    case 'group': {
      return typeof rec.group === 'string' && groups.has(rec.group);
    }
    case 'root': {
      const targetRoot =
        typeof rec.root === 'string' ? rec.root : MAIN_ROOT_KEY;
      const effectiveRoot = root ?? MAIN_ROOT_KEY;

      return effectiveRoot === targetRoot;
    }
    case 'parent': {
      const parentType = ancestors[0];

      if (!parentType) return false;
      const parentEl = elementsMap.get(parentType);

      return evaluateSchemaTarget(
        rec.target ?? rec.inner,
        parentType,
        parentEl?.groups ?? new Set(['element']),
        ancestors.slice(1),
        root,
        elementsMap
      );
    }
    case 'not': {
      return !evaluateSchemaTarget(
        rec.target ?? rec.inner,
        type,
        groups,
        ancestors,
        root,
        elementsMap
      );
    }
    case 'and': {
      const list = Array.isArray(rec.targets) ? rec.targets : [];

      return list.every((child) =>
        evaluateSchemaTarget(child, type, groups, ancestors, root, elementsMap)
      );
    }
    case 'or': {
      const list = Array.isArray(rec.targets) ? rec.targets : [];

      return list.some((child) =>
        evaluateSchemaTarget(child, type, groups, ancestors, root, elementsMap)
      );
    }
    default: {
      return true;
    }
  }
};

const VALUE_KIND_CHECKERS: Readonly<
  Record<string, (value: unknown, values?: readonly unknown[]) => boolean>
> = {
  array: (value) => Array.isArray(value),
  boolean: (value) => typeof value === 'boolean',
  counter: (value) => typeof value === 'number' && Number.isFinite(value),
  enum: (value, values) =>
    Array.isArray(values) ? values.includes(value) : true,
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  object: (value) => isPlainRecord(value),
  set: (value) => Array.isArray(value),
  string: (value) => typeof value === 'string',
};

const validatePropertyValueStrict = (
  prop: CompiledMigrationProperty,
  value: unknown,
  keyLabel: string,
  nodeKind: 'element' | 'text'
): void => {
  const { kind, validate, values } = prop.value;
  const check = VALUE_KIND_CHECKERS[kind];

  if (check && !check(value, values)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" must be ${kind}.`
    );
  }
  if (validate && !validate(value)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" fails custom property validation.`
    );
  }
};

const isValueValidForProperty = (
  prop: CompiledMigrationProperty,
  value: unknown
): boolean => {
  try {
    const keyLabel =
      typeof prop.key === 'string' ? prop.key : `${prop.key.prefix}*`;

    validatePropertyValueStrict(prop, value, keyLabel, prop.placement);

    return true;
  } catch {
    return false;
  }
};

const normalizePluginTargetOption = (
  targetPlugins: unknown
): readonly string[] | undefined => {
  if (!Array.isArray(targetPlugins)) return undefined;
  const types: string[] = [];

  for (const item of targetPlugins) {
    const t = resolvePluginTypeName(item);

    if (t) types.push(t);
  }

  return types;
};

export const compileMigrationSchema = (
  plugins: readonly unknown[] | undefined,
  schemaConfig?: MigrationSchemaConfig
): CompiledMigrationSchema => {
  const unknownPolicy: 'preserve' | 'reject' =
    schemaConfig?.unknown === 'reject' ? 'reject' : 'preserve';
  const elements = new Map<string, CompiledMigrationElement>();
  const elementProperties: CompiledMigrationProperty[] = [];
  const textProperties: CompiledMigrationProperty[] = [];
  const recordSets = new Map<string, CompiledRecordSetSpec>();
  const modelBindings: CompiledModelBinding[] = [];
  const bindingByFamily = new Map<string, CompiledModelBinding>();
  let propCounter = 0;

  const nextPropId = (owner: string, key: string, placement: string) => {
    propCounter += 1;

    return `${owner}:${placement}:${key}:${propCounter}`;
  };

  const compiledPlugins =
    plugins && plugins.length > 0
      ? compilePlugins(plugins as readonly Plugin[])
      : EMPTY_COMPILED_PLUGINS;
  const hasAuthored = compiledPlugins.pluginKeys.has('authored');

  const flattened: MigrationPluginEntry[] = [];
  for (const key of compiledPlugins.pluginOrder) {
    const def = compiledPlugins.pluginDefs?.get(key) as
      | PluginDefLike
      | undefined;
    const options: Record<string, unknown> = {
      ...compiledPlugins.pluginOptions.get(key),
    };
    const rawSchemas: unknown[] = [];
    let nodeType =
      typeof options.type === 'string' && options.type.length > 0
        ? options.type
        : undefined;
    if (typeof def?.spec?.build === 'function') {
      collectSchemaFacetItems(def.spec.build({ options }), rawSchemas, (t) => {
        if (!nodeType) nodeType = t;
      });
    }
    flattened.push({
      hasExplicitSchema: rawSchemas.length > 0,
      isBuiltIn: Boolean(def && BUILTIN_PLUGIN in def),
      key,
      nodeType,
      options,
      rawSchemas,
    });
  }

  if (plugins && plugins.length > 0) {
    const bareSchemas: unknown[] = [];
    let bareNodeType: string | undefined;
    collectSchemaFacetItems(plugins, bareSchemas, (t) => {
      if (!bareNodeType) bareNodeType = t;
    });
    if (bareSchemas.length > 0) {
      flattened.push({
        hasExplicitSchema: true,
        isBuiltIn: false,
        key: '',
        nodeType: bareNodeType,
        options: {},
        rawSchemas: bareSchemas,
      });
    }
  }

  // Ensure paragraph is always registered as the baseline block element (like Plate core).
  const hasExplicitParagraph = flattened.some((e) => e.key === 'paragraph');

  if (!hasExplicitParagraph) {
    const paraEl = BUILTIN_PLUGIN_METADATA.paragraph.element;

    if (!paraEl) {
      throw new Error(
        'Built-in paragraph metadata is missing an element spec.'
      );
    }

    elements.set(paraEl.type, {
      behavior: {
        inline: false,
        object: false,
        void: false,
        voidKind: null,
      },
      content: defaultTextContent(false),
      contentRoots: {},
      groups: new Set(['block', 'element']),
      type: paraEl.type,
    });
    const binding: CompiledModelBinding = {
      elementType: 'paragraph',
      family: 'paragraph',
      name: 'paragraph',
      propertyIds: [],
    };

    bindingByFamily.set('paragraph', binding);
  }

  // Parse schema.override(Plugin, { element: { type } }) entries
  const elementTypeOverrideByKey = new Map<string, string>();

  if (Array.isArray(schemaConfig?.overrides)) {
    for (const rawOverride of schemaConfig.overrides) {
      if (!isPlainRecord(rawOverride) || rawOverride.kind !== 'override') {
        continue;
      }
      const args = Array.isArray(rawOverride.args) ? rawOverride.args : [];
      const targetKey = getPluginRefKey(args[0]);
      const patch = isPlainRecord(args[1]) ? args[1] : null;
      const elPatch =
        patch && isPlainRecord(patch.element) ? patch.element : null;

      if (
        targetKey &&
        elPatch &&
        typeof elPatch.type === 'string' &&
        elPatch.type.length > 0
      ) {
        elementTypeOverrideByKey.set(targetKey, elPatch.type);
      }
    }
  }

  const isBuiltInPluginEntry = (entry: MigrationPluginEntry): boolean =>
    Object.hasOwn(BUILTIN_PLUGIN_METADATA, entry.key) &&
    (entry.isBuiltIn || !entry.hasExplicitSchema);

  // First pass: register built-in auto-dependencies (e.g. table -> tableRow, tableCell)
  const presentKeys = new Set(flattened.map((e) => e.key));
  const extraBuiltIns: string[] = [];

  for (const entry of flattened) {
    if (isBuiltInPluginEntry(entry)) {
      const meta = BUILTIN_PLUGIN_METADATA[entry.key];

      for (const depKey of meta.autoDependencies ?? []) {
        if (!presentKeys.has(depKey)) {
          presentKeys.add(depKey);
          extraBuiltIns.push(depKey);
        }
      }
    }
  }

  const addCompiledProperty = (prop: CompiledMigrationProperty) => {
    if (prop.placement === 'element') elementProperties.push(prop);
    else textProperties.push(prop);
  };

  const registerBuiltInPropertyList = (
    owner: string,
    propSpecs: readonly BuiltInPropertySpec[],
    resolveTarget: (propSpec: BuiltInPropertySpec) => unknown
  ): readonly string[] =>
    propSpecs.map((propSpec) => {
      const id = nextPropId(
        owner,
        typeof propSpec.key === 'string' ? propSpec.key : propSpec.key.prefix,
        propSpec.placement
      );

      addCompiledProperty({
        id,
        key: propSpec.key,
        owner,
        placement: propSpec.placement,
        ...(propSpec.role ? { role: propSpec.role } : {}),
        target: resolveTarget(propSpec),
        ...(propSpec.unique ? { unique: true } : {}),
        value: {
          ...(propSpec.default !== undefined
            ? { default: propSpec.default }
            : {}),
          kind: propSpec.kind,
          omitDefault: propSpec.omitDefault,
          required: propSpec.required,
          ...(propSpec.validate ? { validate: propSpec.validate } : {}),
          ...(propSpec.values ? { values: propSpec.values } : {}),
        },
      });

      return id;
    });

  const registerBuiltInElement = (
    spec: BuiltInElementSpec,
    overrideType?: string
  ): readonly string[] => {
    const type = overrideType ?? spec.type;
    const contentRoots: Record<
      string,
      Readonly<{ content: CompiledMigrationContent; ownership: string }>
    > = {};

    if (spec.contentRoots) {
      for (const [slot, cr] of Object.entries(spec.contentRoots)) {
        contentRoots[slot] = {
          content: {
            allowedElementTypes: cr.allowedElementTypes,
            allowsText: cr.allowsText,
            allowsUnknownElements: cr.allowsUnknownElements,
            default: cr.allowsText
              ? 'text'
              : cr.allowedElementTypes[0]
                ? { type: cr.allowedElementTypes[0] }
                : null,
            max: null,
            min: 0,
          },
          ownership: cr.ownership,
        };
      }
    }

    elements.set(type, {
      behavior: {
        ...(spec.contentMarks === false ? { contentMarks: false } : {}),
        inline: spec.inline === true,
        object: spec.object === true,
        void: spec.void === true,
        voidKind: spec.voidKind ?? null,
      },
      content: spec.content
        ? {
            allowedElementTypes: spec.content.allowedElementTypes,
            allowsText: spec.content.allowsText,
            allowsUnknownElements: spec.content.allowsUnknownElements,
            default: spec.content.default ?? null,
            max: spec.content.max ?? null,
            min: spec.content.min ?? 0,
          }
        : defaultTextContent(false),
      contentRoots,
      groups: new Set(spec.groups ?? ['element']),
      type,
    });

    return registerBuiltInPropertyList(type, spec.properties ?? [], () => ({
      kind: 'type',
      type,
    }));
  };

  const registerBuiltInProperties = (
    family: string,
    propSpecs: readonly BuiltInPropertySpec[],
    targetPluginsOption: readonly string[] | undefined
  ): readonly string[] =>
    registerBuiltInPropertyList(family, propSpecs, (propSpec) => {
      if (propSpec.placement !== 'element') return null;
      if (targetPluginsOption) {
        return { kind: 'types', types: targetPluginsOption };
      }
      if (propSpec.targetTypes === 'all-blocks') {
        return { group: 'block', kind: 'group' };
      }
      if (propSpec.targetTypes === 'all-elements') return { kind: 'all' };

      return Array.isArray(propSpec.targetTypes)
        ? { kind: 'types', types: propSpec.targetTypes }
        : null;
    });

  for (const depKey of extraBuiltIns) {
    const meta = BUILTIN_PLUGIN_METADATA[depKey];

    if (!meta) continue;
    const ids = meta.element ? [...registerBuiltInElement(meta.element)] : [];

    if (meta.properties) {
      ids.push(
        ...registerBuiltInProperties(meta.family, meta.properties, undefined)
      );
    }
    bindingByFamily.set(meta.family, {
      ...(meta.element ? { elementType: meta.element.type } : {}),
      family: meta.family,
      name: depKey,
      propertyIds: ids,
      ...(meta.propertyKey ? { propertyKey: meta.propertyKey } : {}),
    });
  }

  // Register built-in plugins first so block list is populated.
  for (const entry of flattened) {
    if (isBuiltInPluginEntry(entry)) {
      const meta = BUILTIN_PLUGIN_METADATA[entry.key];
      const overrideType =
        elementTypeOverrideByKey.get(entry.key) ??
        entry.nodeType ??
        meta.element?.type;
      const targetTypes = normalizePluginTargetOption(
        entry.options.targetPlugins
      );
      const ids: string[] = [];

      if (meta.element) {
        ids.push(...registerBuiltInElement(meta.element, overrideType));
      }
      if (meta.properties) {
        ids.push(
          ...registerBuiltInProperties(
            meta.family,
            meta.properties,
            targetTypes
          )
        );
      }
      bindingByFamily.set(meta.family, {
        ...(meta.element ? { elementType: overrideType } : {}),
        family: meta.family,
        name: entry.key,
        propertyIds: ids,
        ...(meta.propertyKey ? { propertyKey: meta.propertyKey } : {}),
      });
    }
  }

  const entryByKey = new Map(flattened.map((e) => [e.key, e] as const));

  const resolveLowerTargetType = (ref: unknown): string | undefined => {
    const key = getPluginRefKey(ref);
    if (key) {
      return (
        elementTypeOverrideByKey.get(key) ??
        entryByKey.get(key)?.nodeType ??
        BUILTIN_PLUGIN_METADATA[key]?.element?.type ??
        resolvePluginTypeName(ref) ??
        key
      );
    }
    return resolvePluginTypeName(ref);
  };

  const lowerTargetSpec = (targetSpec: unknown): unknown => {
    if (!targetSpec || typeof targetSpec !== 'object') return targetSpec;
    const raw = targetSpec as Record<PropertyKey, unknown>;
    const lowerFn = targetResolvers.get(targetSpec) ?? raw[TARGET_LOWER_SYMBOL];
    if (typeof lowerFn === 'function') {
      return (
        lowerFn as (resolve: (s: unknown) => string | undefined) => object
      )(resolveLowerTargetType);
    }
    if (!isPlainRecord(targetSpec)) return targetSpec;
    const rec = targetSpec;
    if (rec.kind === 'parent' || rec.kind === 'not') {
      const inner = rec.target ?? rec.inner;
      return {
        ...rec,
        ...(rec.target !== undefined ? { target: lowerTargetSpec(inner) } : {}),
        ...(rec.inner !== undefined ? { inner: lowerTargetSpec(inner) } : {}),
      };
    }
    if (
      (rec.kind === 'and' || rec.kind === 'or') &&
      Array.isArray(rec.targets)
    ) {
      return {
        ...rec,
        targets: rec.targets.map(lowerTargetSpec),
      };
    }
    return targetSpec;
  };

  const registerDeclaredProperties = (
    entries: ReadonlyArray<readonly [string, unknown]>,
    owner: string,
    reservedErrorOwner: string,
    collectIds?: string[]
  ) => {
    for (const [propName, rawProp] of entries) {
      if (!isPlainRecord(rawProp)) continue;
      const placement = rawProp.placement === 'text' ? 'text' : 'element';
      const keySpec = parsePropertyKeySpec(rawProp.key, propName);

      if (placement === 'element' && keySpec === 'id') {
        throw new Error(
          `${reservedErrorOwner} cannot declare reserved key "id" as an element property.`
        );
      }
      const id = nextPropId(
        owner,
        typeof keySpec === 'string' ? keySpec : keySpec.prefix,
        placement
      );

      collectIds?.push(id);
      addCompiledProperty({
        id,
        key: keySpec,
        owner,
        placement,
        ...(rawProp.role === 'metadata' || rawProp.role === 'content'
          ? { role: rawProp.role }
          : {}),
        target: lowerTargetSpec(rawProp.target ?? null),
        ...(rawProp.unique === true ? { unique: true } : {}),
        value: parsePropertyDescriptor(rawProp.value ?? rawProp),
      });
    }
  };

  // Helper context for custom plugin `schema: ({ name, plugins, targetElementTypes }) => ...`
  const makeSchemaContext = (entry: MigrationPluginEntry) => {
    const resolveType = (ref: unknown): string | undefined => {
      const k = getPluginRefKey(ref);
      if (!k) return undefined;
      return (
        elementTypeOverrideByKey.get(k) ??
        entryByKey.get(k)?.nodeType ??
        BUILTIN_PLUGIN_METADATA[k]?.element?.type ??
        k
      );
    };
    return {
      name: entry.key,
      options: entry.options,
      plugins: {
        blockContent: (opts?: Readonly<Record<string, unknown>>) => ({
          ...opts,
          allowed: { kind: 'openBlocks' },
        }),
        elementType: resolveType,
        has: (ref: unknown) => {
          const k = getPluginRefKey(ref);
          return k ? entryByKey.has(k) : false;
        },
        options: (ref: unknown) => {
          const k = getPluginRefKey(ref);
          return k ? entryByKey.get(k)?.options : undefined;
        },
        targetType: resolveType,
        type: resolveType,
        types: (...refs: readonly unknown[]) =>
          refs.map(resolveType).filter((t): t is string => Boolean(t)),
      },
      targetElementTypes:
        normalizePluginTargetOption(entry.options.targetPlugins) ?? [],
    };
  };

  const allBlockTypes = [...elements.values()]
    .filter((el) => !el.behavior.inline)
    .map((el) => el.type);

  // Process custom plugins with explicit `spec.schema` / `build()` schema facets (or custom `spec.node`)
  for (const entry of flattened) {
    if (isBuiltInPluginEntry(entry)) {
      continue;
    }

    const ids: string[] = [];
    let elType: string | undefined;
    let registeredAnyElement = false;
    const schemaCtx = entry.rawSchemas.some((s) => typeof s === 'function')
      ? makeSchemaContext(entry)
      : undefined;

    for (const rawSchemaItem of entry.rawSchemas) {
      const rawSchema =
        typeof rawSchemaItem === 'function'
          ? (rawSchemaItem as (ctx: unknown) => unknown)(schemaCtx)
          : rawSchemaItem;
      const schemaObj = isPlainRecord(rawSchema) ? rawSchema : null;
      if (!schemaObj) continue;

      let itemElType: string | undefined;
      if (isPlainRecord(schemaObj.element)) {
        const el = schemaObj.element;
        const rawElType =
          typeof el.type === 'string' && el.type.length > 0
            ? el.type
            : undefined;
        itemElType =
          (rawElType === undefined || rawElType === entry.nodeType
            ? elementTypeOverrideByKey.get(entry.key)
            : undefined) ??
          rawElType ??
          entry.nodeType ??
          entry.key;
        if (!elType) elType = itemElType;
        registeredAnyElement = true;

        const voidKind: 'block' | 'inline' | null =
          el.void === 'inline'
            ? 'inline'
            : el.void === 'block'
              ? 'block'
              : el.void === true
                ? el.inline === true
                  ? 'inline'
                  : 'block'
                : null;
        const isInlineEl = el.inline === true || voidKind === 'inline';
        const isVoidEl = voidKind !== null;
        const groups = new Set<string>(['element']);

        if (isInlineEl) groups.add('inline');
        else groups.add('block');
        if (typeof el.group === 'string') {
          for (const g of el.group.split(/\s+/)) {
            if (g) groups.add(g);
          }
        }
        if (Array.isArray(el.groups)) {
          for (const g of el.groups) {
            if (typeof g === 'string') groups.add(g);
          }
        }

        const contentRoots: Record<
          string,
          Readonly<{ content: CompiledMigrationContent; ownership: string }>
        > = {};

        if (isPlainRecord(el.contentRoots)) {
          for (const [slot, cr] of Object.entries(el.contentRoots)) {
            if (!isPlainRecord(cr)) continue;
            contentRoots[slot] = {
              content: parseContentSpec(cr.content, allBlockTypes),
              ownership:
                typeof cr.ownership === 'string' ? cr.ownership : 'exclusive',
            };
          }
        }

        const contentSpec = el.content
          ? parseContentSpec(el.content, allBlockTypes)
          : defaultTextContent(!isVoidEl);

        elements.set(itemElType, {
          behavior: {
            ...(el.contentMarks === false ? { contentMarks: false } : {}),
            inline: isInlineEl,
            object: el.object === true,
            void: isVoidEl,
            voidKind,
          },
          content: contentSpec,
          contentRoots,
          groups,
          type: itemElType,
        });

        if (isPlainRecord(el.properties)) {
          registerDeclaredProperties(
            Object.entries(el.properties).map(([propKey, propDesc]) => [
              propKey,
              {
                key: propKey,
                placement: 'element',
                target: { kind: 'type', type: itemElType },
                value: propDesc,
              },
            ]),
            entry.key,
            `Plugin "${entry.key}"`,
            ids
          );
        }
      }

      // Top-level schema.contentRoots array
      if (Array.isArray(schemaObj.contentRoots)) {
        for (const cr of schemaObj.contentRoots) {
          if (!isPlainRecord(cr)) continue;
          const slot = typeof cr.slot === 'string' ? cr.slot : entry.key;
          const targetType =
            isPlainRecord(cr.target) && typeof cr.target.type === 'string'
              ? cr.target.type
              : (itemElType ?? elType);
          const el = targetType ? elements.get(targetType) : undefined;

          if (el && targetType) {
            elements.set(targetType, {
              ...el,
              contentRoots: {
                ...el.contentRoots,
                [slot]: {
                  content: parseContentSpec(cr.content, allBlockTypes),
                  ownership:
                    typeof cr.ownership === 'string'
                      ? cr.ownership
                      : 'exclusive',
                },
              },
            });
          }
        }
      }

      // schema.mark (supports both direct property descriptor and { key?, property, role?, target? } wrapper)
      if (schemaObj.mark !== undefined) {
        const rawMark = schemaObj.mark;
        const isWrapper =
          isPlainRecord(rawMark) && Object.hasOwn(rawMark, 'property');
        const markKey = parsePropertyKeySpec(
          isWrapper ? rawMark.key : undefined,
          entry.key
        );
        const markRole =
          isWrapper &&
          (rawMark.role === 'metadata' || rawMark.role === 'content')
            ? rawMark.role
            : undefined;
        const markTarget = isWrapper
          ? lowerTargetSpec(rawMark.target ?? null)
          : null;
        const id = nextPropId(
          entry.key,
          typeof markKey === 'string' ? markKey : markKey.prefix,
          'text'
        );

        ids.push(id);
        textProperties.push({
          id,
          key: markKey,
          owner: entry.key,
          placement: 'text',
          ...(markRole ? { role: markRole } : {}),
          target: markTarget,
          value: parsePropertyDescriptor(
            isWrapper ? rawMark.property : rawMark
          ),
        });
      }

      // schema.properties
      if (isPlainRecord(schemaObj.properties)) {
        registerDeclaredProperties(
          Object.entries(schemaObj.properties),
          entry.key,
          `Plugin "${entry.key}"`,
          ids
        );
      }

      // schema.records
      if (isPlainRecord(schemaObj.records)) {
        for (const [setName, rawSet] of Object.entries(schemaObj.records)) {
          if (!isPlainRecord(rawSet)) {
            recordSets.set(setName, {});
            continue;
          }
          const namedBy =
            isPlainRecord(rawSet.namedBy) &&
            typeof rawSet.namedBy.set === 'string' &&
            typeof rawSet.namedBy.names === 'function'
              ? {
                  names: rawSet.namedBy.names as (
                    record: Record<string, unknown>
                  ) => readonly string[],
                  set: rawSet.namedBy.set,
                }
              : undefined;

          recordSets.set(setName, { ...(namedBy ? { namedBy } : {}) });
        }
      }
    }

    if (!registeredAnyElement && entry.nodeType) {
      elType = entry.nodeType;
      elements.set(elType, {
        behavior: {
          inline: false,
          object: false,
          void: false,
          voidKind: null,
        },
        content: defaultTextContent(true),
        contentRoots: {},
        groups: new Set(['block', 'element']),
        type: elType,
      });
    }

    // Custom plugin overrides built-in family binding if it reused the same name!
    if (entry.hasExplicitSchema && bindingByFamily.has(entry.key)) {
      // Remove any built-in binding under the same family when replaced by custom plugin
      bindingByFamily.delete(entry.key);
    }
    if (entry.key) {
      modelBindings.push({
        ...(elType ? { elementType: elType } : {}),
        family: `custom:${entry.key}`,
        name: entry.key,
        propertyIds: ids,
      });
    }
  }

  for (const b of bindingByFamily.values()) {
    modelBindings.push(b);
  }

  // Also process schemaConfig.properties (application-level properties)
  if (schemaConfig?.properties) {
    const entries = Array.isArray(schemaConfig.properties)
      ? schemaConfig.properties.map((v, i) => [String(i), v] as const)
      : Object.entries(schemaConfig.properties);

    registerDeclaredProperties(entries, 'schema', 'Application schema');
  }

  // Build text property lookup tables
  const exactTextMap = new Map<string, CompiledMigrationProperty[]>();
  const prefixTextList: Array<{ prefix: string; propertyIds: string[] }> = [];

  for (const prop of textProperties) {
    if (typeof prop.key === 'string') {
      const list = exactTextMap.get(prop.key) ?? [];

      list.push(prop);
      exactTextMap.set(prop.key, list);
    } else {
      const { prefix } = prop.key;
      const existing = prefixTextList.find((entry) => entry.prefix === prefix);

      if (existing) existing.propertyIds.push(prop.id);
      else {
        prefixTextList.push({
          prefix,
          propertyIds: [prop.id],
        });
      }
    }
  }

  const textPropertyLookup = {
    exact: exactTextMap,
    prefixes: prefixTextList,
  };

  // Compute schema identity matching createEditor fingerprint
  const elementTypeList = [...elements.keys()];
  let computedFingerprint = schemaConfig?.fingerprint;

  if (!computedFingerprint) {
    const identityConfig = schemaConfig
      ? {
          ...(schemaConfig.fingerprint !== undefined
            ? { fingerprint: schemaConfig.fingerprint }
            : {}),
          ...(schemaConfig.id !== undefined ? { id: schemaConfig.id } : {}),
          ...(schemaConfig.root !== undefined
            ? { root: schemaConfig.root }
            : {}),
          ...(schemaConfig.unknown !== undefined
            ? { unknown: schemaConfig.unknown }
            : {}),
          ...(schemaConfig.version !== undefined
            ? { version: schemaConfig.version }
            : {}),
        }
      : undefined;

    if (plugins && plugins.length > 0) {
      try {
        const collected = collectSchemaContributions(
          compiledPlugins.getFacet(schemaFacet),
          identityConfig,
          compiledPlugins.pluginKeys,
          compiledPlugins.pluginOptions
        );
        const compiledSchema = compileSchema(
          collected.defs,
          collected.schemaConfig,
          collected.aliases
        );

        computedFingerprint = compiledSchema.identity().fingerprint;
      } catch {
        // fall back below
      }
    }
    computedFingerprint ??= computeSchemaFingerprint(
      elementTypeList,
      identityConfig
    );
  }

  const schemaIdentity: SchemaIdentity =
    schemaConfig?.id && typeof schemaConfig.version === 'number'
      ? Object.freeze({
          fingerprint: computedFingerprint,
          id: schemaConfig.id,
          kind: 'named' as const,
          version: schemaConfig.version,
        })
      : Object.freeze({
          fingerprint: computedFingerprint,
          kind: 'derived' as const,
        });

  const isInline = (typeOrNode: ElementNode | string): boolean => {
    const t = typeof typeOrNode === 'string' ? typeOrNode : typeOrNode.type;

    return elements.get(t)?.behavior.inline === true;
  };

  const isVoid = (typeOrNode: ElementNode | string): boolean => {
    const t = typeof typeOrNode === 'string' ? typeOrNode : typeOrNode.type;

    return elements.get(t)?.behavior.void === true;
  };

  const isOpaqueUnknownElement = (element: ElementNode): boolean =>
    !elements.has(element.type);

  const matchPropertyKey = (
    propKey: CompiledMigrationProperty['key'],
    key: string
  ): boolean =>
    typeof propKey === 'string'
      ? propKey === key
      : key.startsWith(propKey.prefix);

  const queryProperty = (
    query: MigrationPropertyQuery
  ): CompiledMigrationProperty | null => {
    const list =
      query.placement === 'text' ? textProperties : elementProperties;
    const el = query.type ? elements.get(query.type) : undefined;
    const groups = el?.groups ?? new Set(['element']);
    const ancestors = query.ancestors ?? [];
    const root = query.root ?? null;

    // For text properties inside a contentMarks: false parent (like codeBlock),
    // only metadata-role marks (e.g. authored) or explicitly targeted properties are allowed.
    const parentForbidsContentMarks =
      query.placement === 'text' && el?.behavior.contentMarks === false;

    for (let i = list.length - 1; i >= 0; i -= 1) {
      const prop = list[i];

      if (!matchPropertyKey(prop.key, query.key)) continue;
      if (
        parentForbidsContentMarks &&
        prop.role !== 'metadata' &&
        prop.target === null
      ) {
        continue;
      }
      if (
        evaluateSchemaTarget(
          prop.target,
          query.type,
          groups,
          ancestors,
          root,
          elements
        )
      ) {
        return prop;
      }
    }

    return null;
  };

  function propertyFn(
    query: MigrationPropertyQuery
  ): CompiledMigrationProperty | null;
  function propertyFn(name: string): boolean;
  function propertyFn(
    queryOrName: MigrationPropertyQuery | string
  ): CompiledMigrationProperty | null | boolean {
    if (typeof queryOrName === 'string') {
      return (
        isSafeObjectKey(queryOrName) &&
        queryOrName !== 'children' &&
        queryOrName !== 'text'
      );
    }

    return queryProperty(queryOrName);
  }

  // Collect all declared named root slots from elements
  const collectAllowedNamedRoots = (doc: DocumentValue): Set<string> => {
    const allowed = new Set<string>();
    const visit = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        const elDef = elements.get(node.type);
        const { childRoots } = node as Record<string, unknown>;

        if (elDef && isPlainRecord(childRoots)) {
          for (const [slot, rootKey] of Object.entries(childRoots)) {
            if (
              typeof rootKey === 'string' &&
              Object.hasOwn(elDef.contentRoots, slot)
            ) {
              allowed.add(rootKey);
            }
          }
        }
        visit(node.children);
      }
    };

    visit(doc.children);
    for (const rootChildren of Object.values(doc.roots ?? {})) {
      visit(rootChildren);
    }

    return allowed;
  };

  const assertDocument = (doc: DocumentValue): DocumentValue => {
    if (
      doc.meta &&
      isPlainRecord(doc.meta) &&
      Object.hasOwn(doc.meta, '__proto__')
    ) {
      throw new Error('Document metadata cannot hold the key "__proto__".');
    }
    if (doc.roots && isPlainRecord(doc.roots)) {
      const allowedRoots =
        unknownPolicy === 'reject' ? collectAllowedNamedRoots(doc) : null;

      for (const rootKey of Object.keys(doc.roots)) {
        if (rootKey.length === 0 || !isSafeObjectKey(rootKey)) {
          throw new Error(`Invalid document root key ${rootKey}.`);
        }
        if (allowedRoots && !allowedRoots.has(rootKey)) {
          throw new Error(`Undeclared editor root "${rootKey}".`);
        }
      }
    }

    const uniqueValues = new Map<string, Set<unknown>>();

    const validateNodes = (
      nodes: readonly Descendant[],
      ancestors: readonly string[],
      root: string | null
    ) => {
      const parentType = ancestors[0];

      for (const node of nodes) {
        if (isTextNode(node)) {
          for (const [k, v] of Object.entries(node)) {
            if (k === 'text') continue;
            const prop = queryProperty({
              ancestors: ancestors.slice(1),
              key: k,
              placement: 'text',
              root,
              type: parentType,
            });

            if (prop) {
              validatePropertyValueStrict(prop, v, k, 'text');
            } else if (unknownPolicy === 'reject') {
              throw new Error(
                `Unknown text property "${k}" in closed editor schema.`
              );
            }
          }
          continue;
        }
        if (!isElementNode(node)) {
          throw new Error('Invalid document node.');
        }

        const elDef = elements.get(node.type);

        if (!elDef && unknownPolicy === 'reject') {
          throw new Error(`Unknown element type "${node.type}".`);
        }

        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' || k === 'children' || k === 'id') continue;
          if (
            k === 'childRoots' &&
            elDef &&
            Object.keys(elDef.contentRoots).length > 0
          ) {
            continue;
          }
          const prop = queryProperty({
            ancestors,
            key: k,
            placement: 'element',
            root,
            type: node.type,
          });

          if (prop) {
            validatePropertyValueStrict(prop, v, k, 'element');
            if (prop.unique) {
              let seen = uniqueValues.get(prop.id);

              if (!seen) {
                seen = new Set();
                uniqueValues.set(prop.id, seen);
              }
              if (seen.has(v)) {
                throw new Error(
                  `Duplicate unique element property "${k}" value "${String(v)}".`
                );
              }
              seen.add(v);
            }
          } else if (unknownPolicy === 'reject') {
            throw new Error(
              `Unknown element property "${k}" on "${node.type}".`
            );
          }
        }

        // Check required element properties
        if (elDef) {
          for (const prop of elementProperties) {
            if (!prop.value.required || typeof prop.key !== 'string') continue;
            if (
              !evaluateSchemaTarget(
                prop.target,
                node.type,
                elDef.groups,
                ancestors,
                root,
                elements
              )
            ) {
              continue;
            }
            if (!Object.hasOwn(node, prop.key)) {
              throw new Error(
                `Missing required element property "${prop.key}" on "${node.type}".`
              );
            }
          }
        }

        validateNodes(node.children, [node.type, ...ancestors], root);
      }
    };

    validateNodes(doc.children, [], null);
    if (doc.roots) {
      for (const [rootKey, rootChildren] of Object.entries(doc.roots)) {
        validateNodes(rootChildren, [], rootKey);
      }
    }

    return doc;
  };

  // Fit document: normalize structure (wrap bare root texts, wrap orphan tableCell/tableRow/column,
  // merge adjacent equal-mark text leaves, pad empty blocks/root, mint permanent IDs) while mapping
  // selections and ranges accurately!
  const fitDocumentInternal = (
    doc: DocumentValue,
    options: Readonly<{
      elementIds?: 'fill' | 'mint';
      ranges?: readonly Range[];
      selection?: Readonly<{ root: string; selection: NonNullable<Selection> }>;
    }> = {}
  ): Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs: ReadonlyArray<{ code: string; impact: string }>;
    selection?: NonNullable<Selection>;
  }> => {
    const elementIds = options.elementIds ?? 'fill';
    const repairs: Array<{ code: string; impact: string }> = [];
    const defaultBlockType: string =
      schemaConfig?.root &&
      isPlainRecord(schemaConfig.root) &&
      Array.isArray(schemaConfig.root.types) &&
      typeof schemaConfig.root.types[0] === 'string'
        ? schemaConfig.root.types[0]
        : 'paragraph';
    const rootMin =
      schemaConfig?.root &&
      isPlainRecord(schemaConfig.root) &&
      typeof schemaConfig.root.min === 'number' &&
      schemaConfig.root.min > 0
        ? schemaConfig.root.min
        : 1;

    // Collect existing permanent element IDs so minted IDs never collide
    const existingIds = new Set<string>();
    const collectIds = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        if (typeof node.id === 'string' && node.id.length > 0) {
          existingIds.add(node.id);
        }
        collectIds(node.children);
      }
    };

    collectIds(doc.children);
    for (const rootChildren of Object.values(doc.roots ?? {})) {
      collectIds(rootChildren);
    }

    const mintPrefix = fnv1a64(
      `${schemaIdentity.id ?? 'doc'}:${schemaIdentity.version ?? 1}:${doc.children.length}`
    )
      .toString(36)
      .padStart(8, '0');
    let mintSeq = 0;

    const allocateElementId = (): string => {
      let candidate = `${mintPrefix}.${mintSeq}`;

      while (existingIds.has(candidate)) {
        mintSeq += 1;
        candidate = `${mintPrefix}.${mintSeq}`;
      }
      existingIds.add(candidate);
      mintSeq += 1;

      return candidate;
    };

    // Track leaf path + offset shifts per root during fitting!
    type LeafMapEntry = Readonly<{ offsetDelta: number; path: Path }>;
    const leafMap = new Map<string, LeafMapEntry>();
    const elemMap = new Map<string, Path>();
    const pk = (root: string, path: readonly number[]) =>
      `${root}:${path.join('.')}`;

    const equalTextMarks = (a: TextNode, b: TextNode): boolean => {
      const aKeys = Object.keys(a).filter(
        (k) => k !== 'text' && a[k] !== undefined
      );
      const bKeys = Object.keys(b).filter(
        (k) => k !== 'text' && b[k] !== undefined
      );

      if (aKeys.length !== bKeys.length) return false;

      return aKeys.every((k) => sameValue(a[k], b[k]));
    };

    const normalizeInlineItems = (
      items: ReadonlyArray<Readonly<{ fromPath: Path; node: Descendant }>>,
      toParent: Path,
      root: string,
      ancestors: readonly string[],
      recordRepairs: boolean
    ): Descendant[] => {
      if (items.length === 0) return [{ text: '' }];

      const out: Descendant[] = [];
      let mergedAny = false;
      let paddedAny = false;

      for (const { fromPath, node } of items) {
        const prev = out.at(-1);

        if (isTextNode(node)) {
          if (prev && isTextNode(prev) && equalTextMarks(prev, node)) {
            const offsetDelta = prev.text.length;

            out[out.length - 1] = {
              ...prev,
              text: prev.text + node.text,
            };
            leafMap.set(pk(root, fromPath), {
              offsetDelta,
              path: [...toParent, out.length - 1],
            });
            mergedAny = true;
            continue;
          }

          const toPath = [...toParent, out.length];

          if (!pathEquals(fromPath, toPath)) {
            leafMap.set(pk(root, fromPath), { offsetDelta: 0, path: toPath });
          }
          out.push(node);
          continue;
        }

        if (!prev || !isTextNode(prev)) {
          out.push({ text: '' });
          paddedAny = true;
        }
        const toPath = [...toParent, out.length];

        out.push(fitElement(node, fromPath, toPath, root, ancestors));
      }

      const lastOut = out.at(-1);

      if (lastOut !== undefined && !isTextNode(lastOut)) {
        out.push({ text: '' });
        paddedAny = true;
      }

      if (recordRepairs) {
        if (mergedAny) {
          repairs.push({ code: 'merge-text', impact: 'lossless' });
        }
        if (paddedAny) {
          repairs.push({ code: 'pad-inline', impact: 'lossless' });
        }
      }

      return out;
    };

    const normalizeInlineChildren = (
      children: readonly Descendant[],
      fromParent: Path,
      toParent: Path,
      root: string,
      ancestors: readonly string[]
    ): Descendant[] =>
      normalizeInlineItems(
        children.map((node, i) => ({ fromPath: [...fromParent, i], node })),
        toParent,
        root,
        ancestors,
        true
      );

    const ensureElementId = (el: ElementNode): ElementNode => {
      if (elementIds !== 'mint') return el;
      const rawId = (el as Record<string, unknown>).id;

      if (
        typeof rawId === 'string' &&
        rawId.length > 0 &&
        !/^fill\.\d+$/.test(rawId)
      ) {
        return el;
      }

      return { ...el, id: allocateElementId() };
    };

    const fitElement = (
      element: ElementNode,
      fromPath: Path,
      toPath: Path,
      root: string,
      ancestors: readonly string[]
    ): ElementNode => {
      const elDef = elements.get(element.type);
      const childAncestors = [element.type, ...ancestors];

      // Determine whether this element holds inline/text children or block children
      const hasOnlyInlineOrText = element.children.every(
        (child) =>
          isTextNode(child) || (isElementNode(child) && isInline(child))
      );
      const expectsBlocks =
        elDef !== undefined &&
        !elDef.behavior.void &&
        !elDef.behavior.inline &&
        !elDef.content.allowsText;

      let nextChildren: Descendant[];

      if (expectsBlocks) {
        // Wrap bare text/inline children into default child block (e.g. tableCell -> paragraph)
        const defaultChildType =
          elDef.content.default && typeof elDef.content.default === 'object'
            ? elDef.content.default.type
            : defaultBlockType;

        nextChildren = fitBlockList(
          element.children,
          fromPath,
          toPath,
          root,
          childAncestors,
          defaultChildType,
          elDef.content.min
        );
      } else if (
        elDef?.content.allowsText ||
        hasOnlyInlineOrText ||
        element.children.length === 0
      ) {
        nextChildren = normalizeInlineChildren(
          element.children,
          fromPath,
          toPath,
          root,
          childAncestors
        );
      } else {
        nextChildren = fitBlockList(
          element.children,
          fromPath,
          toPath,
          root,
          childAncestors,
          defaultBlockType,
          0
        );
      }

      // Apply element property defaults (when default is defined and not omitDefault)
      let withProps: ElementNode =
        nextChildren === element.children
          ? element
          : { ...element, children: nextChildren };

      if (elDef) {
        let patched: Record<string, unknown> | null = null;

        for (const prop of elementProperties) {
          if (
            typeof prop.key !== 'string' ||
            prop.value.omitDefault === true ||
            !Object.hasOwn(prop.value, 'default') ||
            prop.value.default === undefined
          ) {
            continue;
          }
          if (Object.hasOwn(withProps, prop.key)) continue;
          if (
            !evaluateSchemaTarget(
              prop.target,
              withProps.type,
              elDef.groups,
              ancestors,
              root === MAIN_ROOT_KEY ? null : root,
              elements
            )
          ) {
            continue;
          }
          patched ??= { ...withProps };
          patched[prop.key] = prop.value.default;
        }
        if (patched) withProps = patched as ElementNode;
      }

      const withId = ensureElementId(withProps);

      if (!pathEquals(fromPath, toPath)) {
        elemMap.set(pk(root, fromPath), toPath);
      }

      return withId;
    };

    const fitBlockList = (
      nodes: readonly Descendant[],
      fromParent: Path,
      toParent: Path,
      root: string,
      ancestors: readonly string[],
      wrapType: string,
      minBlocks: number
    ): Descendant[] => {
      const out: Descendant[] = [];
      let pendingInline: Array<
        Readonly<{ fromIndex: number; node: Descendant }>
      > = [];

      const flushInline = () => {
        if (pendingInline.length === 0) return;
        const blockPath = [...toParent, out.length];
        const mergedChildren = normalizeInlineItems(
          pendingInline.map(({ fromIndex, node }) => ({
            fromPath: [...fromParent, fromIndex],
            node,
          })),
          blockPath,
          root,
          [wrapType, ...ancestors],
          false
        );

        repairs.push({ code: 'wrap-inline', impact: 'lossless' });
        out.push(
          ensureElementId({
            children: mergedChildren,
            type: wrapType,
          })
        );
        pendingInline = [];
      };

      const tableType = elements.has('table') ? 'table' : undefined;
      const tableRowType = elements.has('tableRow') ? 'tableRow' : undefined;
      const tableCellType = elements.has('tableCell') ? 'tableCell' : undefined;

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];

        if (isTextNode(node) || (isElementNode(node) && isInline(node))) {
          pendingInline.push({ fromIndex: i, node });
          continue;
        }
        flushInline();

        const fromPath = [...fromParent, i];
        const toIndex = out.length;
        const toPath = [...toParent, toIndex];

        // Wrap bare top-level tableCell -> tableRow -> table, or tableRow -> table
        if (
          ancestors.length === 0 &&
          tableType &&
          tableRowType &&
          tableCellType &&
          node.type === tableCellType
        ) {
          const cellPath = [...toPath, 0, 0];
          const fittedCell = fitElement(node, fromPath, cellPath, root, [
            tableRowType,
            tableType,
          ]);
          const row = ensureElementId({
            children: [fittedCell],
            type: tableRowType,
          });
          const table = ensureElementId({
            children: [row],
            type: tableType,
          });

          repairs.push({ code: 'wrap-table-cell', impact: 'lossless' });
          out.push(table);
          continue;
        }
        if (
          ancestors.length === 0 &&
          tableType &&
          tableRowType &&
          node.type === tableRowType
        ) {
          const rowPath = [...toPath, 0];
          const fittedRow = fitElement(node, fromPath, rowPath, root, [
            tableType,
          ]);
          const table = ensureElementId({
            children: [fittedRow],
            type: tableType,
          });

          repairs.push({ code: 'wrap-table-row', impact: 'lossless' });
          out.push(table);
          continue;
        }

        out.push(fitElement(node, fromPath, toPath, root, ancestors));
      }
      flushInline();

      while (out.length < minBlocks) {
        out.push(
          ensureElementId({
            children: [{ text: '' }],
            type: wrapType,
          })
        );
      }

      return out;
    };

    const nextChildren = fitBlockList(
      doc.children,
      [],
      [],
      MAIN_ROOT_KEY,
      [],
      defaultBlockType,
      rootMin
    );
    let nextRoots: Record<string, Value> | undefined;

    if (doc.roots) {
      nextRoots = {};
      for (const [rootKey, rootChildren] of Object.entries(doc.roots)) {
        nextRoots[rootKey] = fitBlockList(
          rootChildren,
          [],
          [],
          rootKey,
          [],
          defaultBlockType,
          0
        );
      }
    }

    // Check record set namedBy pruning
    let nextRecords = doc.records;

    if (doc.records) {
      let pruned = false;
      const filteredRecords: Record<
        string,
        Record<string, Readonly<Record<string, unknown>>>
      > = {};

      for (const [setName, setEntries] of Object.entries(doc.records)) {
        const spec = recordSets.get(setName);

        if (spec?.namedBy) {
          const ownerSet = doc.records[spec.namedBy.set];
          const keptNames = new Set<string>();

          if (ownerSet) {
            for (const ownerRec of Object.values(ownerSet)) {
              for (const n of spec.namedBy.names(ownerRec)) {
                keptNames.add(n);
              }
            }
          }
          const keptEntries: Record<
            string,
            Readonly<Record<string, unknown>>
          > = {};

          for (const [recId, recVal] of Object.entries(setEntries)) {
            if (keptNames.has(recId)) {
              Object.defineProperty(keptEntries, recId, {
                configurable: true,
                enumerable: true,
                value: recVal,
                writable: true,
              });
            } else {
              pruned = true;
            }
          }
          filteredRecords[setName] = keptEntries;
        } else {
          filteredRecords[setName] = setEntries;
        }
      }
      if (pruned) {
        repairs.push({ code: 'prune-records', impact: 'lossy' });
        nextRecords = filteredRecords;
      }
    }

    const fittedDoc: DocumentValue = {
      children: nextChildren,
      ...(doc.meta !== undefined ? { meta: doc.meta } : {}),
      ...(nextRecords !== undefined ? { records: nextRecords } : {}),
      ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
    };

    assertDocument(fittedDoc);

    const mapFittedPoint = (point: Point): Point => {
      const root = point.root ?? MAIN_ROOT_KEY;
      const hit = leafMap.get(pk(root, point.path));

      if (hit) {
        return {
          ...(point.root !== undefined ? { root: point.root } : {}),
          offset: point.offset + hit.offsetDelta,
          path: [...hit.path],
        };
      }

      return point;
    };

    const mappedRanges: Array<Range | null> = (options.ranges ?? []).map(
      (range) => ({
        anchor: mapFittedPoint(range.anchor),
        focus: mapFittedPoint(range.focus),
      })
    );

    let mappedSelection: NonNullable<Selection> | undefined;

    if (options.selection) {
      const sel = options.selection.selection;

      if (isRange(sel)) {
        mappedSelection = {
          ...sel,
          anchor: mapFittedPoint(sel.anchor),
          focus: mapFittedPoint(sel.focus),
        };
      } else if (isNodeSelection(sel)) {
        const root = selectionRoot(sel) ?? MAIN_ROOT_KEY;
        const mapNodePath = (p: Path) => elemMap.get(pk(root, p)) ?? p;

        mappedSelection = {
          ...sel,
          ...(sel.anchorPath !== undefined
            ? { anchorPath: mapNodePath(sel.anchorPath) }
            : {}),
          ...(sel.focusPath !== undefined
            ? { focusPath: mapNodePath(sel.focusPath) }
            : {}),
          paths: sel.paths.map(mapNodePath),
        };
      } else {
        mappedSelection = sel;
      }
    }

    return {
      document: fittedDoc,
      ranges: mappedRanges,
      repairs,
      ...(mappedSelection !== undefined ? { selection: mappedSelection } : {}),
    };
  };

  const landTextPropertiesAt = (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ): Readonly<Record<string, unknown>> => {
    const rootChildren = readDocumentRootChildren(at.value, at.root) ?? [];
    const [parentType, ...restAncestors] = collectAncestorTypes(
      rootChildren,
      at.path
    );
    const out: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(marks)) {
      const prop = queryProperty({
        ancestors: restAncestors,
        key: k,
        placement: 'text',
        root: at.root === MAIN_ROOT_KEY ? null : at.root,
        type: parentType,
      });

      if (!prop) {
        // If the mark is declared globally in the schema but disallowed at this target
        // (e.g. inside a codeBlock with contentMarks: false), drop it on landing.
        // Undeclared marks are preserved so downstream migration steps can rename them;
        // final completion enforces closed-schema rejection via assertDetachedSelectionSupported.
        const declaredAnywhere = textProperties.some((candidate) =>
          matchPropertyKey(candidate.key, k)
        );

        if (!declaredAnywhere) {
          out[k] = v;
        }
        continue;
      }
      if (isValueValidForProperty(prop, v)) {
        out[k] = v;
      }
    }

    return Object.freeze(out);
  };

  const verifyCompatiblePersistedLoad = <T>(
    _sourceSchema: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: ReadonlyArray<{ code: string; impact: string }>;
      result: T;
    }>
  ): T => {
    try {
      const out = run();

      if (out.repairs?.some((r) => r.impact === 'lossy')) {
        throw new Error(
          'Persisted document does not match current schema (lossy repair required).'
        );
      }
      assertDocument(out.completed);

      return out.result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);

      if (msg.includes('does not match current schema')) throw error;
      throw new Error(
        `Persisted document does not match current schema: ${msg}`,
        { cause: error }
      );
    }
  };

  return {
    assertDocument,
    element: (type) => elements.get(type),
    fitDocument: (doc, opts) => fitDocumentInternal(doc, opts).document,
    fitDocumentAndMapPositions: (doc, opts) => fitDocumentInternal(doc, opts),
    fitDocumentWithReport: (doc, opts) => {
      const res = fitDocumentInternal(doc, opts);

      return { document: res.document, repairs: res.repairs };
    },
    getVocabulary: () => ({ elements: elementTypeList }),
    hasAuthored,
    identity: () => schemaIdentity,
    isInline,
    isOpaqueUnknownElement,
    isVoid,
    landTextPropertiesAt,
    modelBindings,
    property: propertyFn,
    textPropertyLookup,
    unknownPolicy,
    verifyCompatiblePersistedLoad,
  };
};

const collectAncestorTypes = (
  rootChildren: readonly Descendant[],
  path: Path
): readonly string[] => {
  const ancestors: string[] = [];
  let cur: readonly Descendant[] = rootChildren;

  for (let i = 0; i < path.length - 1; i += 1) {
    const node = cur[path[i]];

    if (!isElementNode(node)) break;
    ancestors.unshift(node.type);
    cur = node.children;
  }

  return ancestors;
};

export const assertDetachedSelectionSupported = (
  schema: CompiledMigrationSchema,
  selection: Selection | null,
  document: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY
): void => {
  if (!selection) return;
  const root = selectionRoot(selection) ?? defaultRoot;
  const children = readDocumentRootChildren(document, root);

  if (!children) {
    throw new Error(`Selection references missing root "${root}".`);
  }
  if (isRange(selection)) {
    for (const point of [selection.anchor, selection.focus]) {
      const node = nodeAt({ children, type: '' }, point.path);

      if (!node || !isTextNode(node)) {
        throw new Error(
          `Selection point [${point.path.join(',')}] does not target a text node.`
        );
      }
      if (
        !Number.isInteger(point.offset) ||
        point.offset < 0 ||
        point.offset > node.text.length
      ) {
        throw new Error(
          `Selection offset ${point.offset} is out of bounds for text length ${node.text.length}.`
        );
      }
    }
    const textSel = isTextSelection(selection) ? selection : null;

    if (textSel && textSel.marks !== undefined) {
      const [parentType, ...restAncestors] = collectAncestorTypes(
        children,
        textSel.focus.path
      );

      for (const [k, v] of Object.entries(textSel.marks)) {
        const prop = schema.property({
          ancestors: restAncestors,
          key: k,
          placement: 'text',
          root: root === MAIN_ROOT_KEY ? null : root,
          type: parentType,
        });

        if (prop) {
          validatePropertyValueStrict(prop, v, k, 'text');
        } else if (schema.unknownPolicy === 'reject') {
          throw new Error(
            `Unknown text property "${k}" in closed editor schema.`
          );
        }
      }
    }
  } else if (isNodeSelection(selection)) {
    for (const path of selection.paths) {
      const node = nodeAt({ children, type: '' }, path);

      if (!node || !isElementNode(node)) {
        throw new Error(
          `Node selection path [${path.join(',')}] does not target an element.`
        );
      }
    }
  }
};

export interface StructuralDocumentChange {
  readonly empty: boolean;
}

export const computeDocumentChange = (
  before: DocumentValue,
  after: DocumentValue
): StructuralDocumentChange => ({
  empty: sameValue(
    {
      children: before.children,
      ...(before.roots && Object.keys(before.roots).length > 0
        ? { roots: before.roots }
        : {}),
    },
    {
      children: after.children,
      ...(after.roots && Object.keys(after.roots).length > 0
        ? { roots: after.roots }
        : {}),
    }
  ),
});

interface TextRunEntry {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly text: string;
}

const collectTextRuns = (
  schema: CompiledMigrationSchema,
  nodes: readonly Descendant[],
  parentPath: Path = [],
  out: TextRunEntry[] = [],
  cursor = { pos: 0 }
): TextRunEntry[] => {
  let sawBlock = false;

  nodes.forEach((node, idx) => {
    const path = [...parentPath, idx];

    if (isTextNode(node)) {
      const start = cursor.pos;

      cursor.pos += node.text.length;
      out.push({ end: cursor.pos, path, start, text: node.text });
    } else if (isElementNode(node)) {
      if (!schema.isInline(node)) {
        if (sawBlock) cursor.pos += 1;
        sawBlock = true;
      }
      collectTextRuns(schema, node.children, path, out, cursor);
    }
  });

  return out;
};

const runsToStreamText = (runs: readonly TextRunEntry[]): string => {
  let text = '';

  for (const run of runs) {
    if (run.start > text.length) {
      text += '\n'.repeat(run.start - text.length);
    }
    text += run.text;
  }

  return text;
};

/**
 * Maps a detached text/node selection from `before` to `after` across structural
 * top-level insertions/deletions/replacements and text edits.
 */
export const mapDetachedSelectionThroughChange = (
  schema: CompiledMigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY,
  options?: Readonly<{
    association?: 'backward' | 'inward';
    preferPositionMapping?: boolean;
  }>
): Selection | null => {
  if (change.empty) return selection;
  const root = selectionRoot(selection) ?? defaultRoot;
  const beforeChildren = readDocumentRootChildren(before, root) ?? [];
  const afterChildren = readDocumentRootChildren(after, root) ?? [];

  // Build top-level block index correspondence using common prefix & suffix matching
  const bLen = beforeChildren.length;
  const aLen = afterChildren.length;
  let prefix = 0;

  while (
    prefix < bLen &&
    prefix < aLen &&
    sameValue(beforeChildren[prefix], afterChildren[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;

  while (
    suffix < bLen - prefix &&
    suffix < aLen - prefix &&
    sameValue(
      beforeChildren[bLen - 1 - suffix],
      afterChildren[aLen - 1 - suffix]
    )
  ) {
    suffix += 1;
  }

  const mapTopBlockIndex = (oldIdx: number): number | null => {
    if (oldIdx < prefix) return oldIdx;
    if (oldIdx >= bLen - suffix) return oldIdx + (aLen - bLen);
    // Try matching by identical element id or text in the middle window
    const oldNode = beforeChildren[oldIdx];
    const oldId =
      isElementNode(oldNode) && typeof oldNode.id === 'string'
        ? oldNode.id
        : undefined;

    if (oldId) {
      for (let j = prefix; j < aLen - suffix; j += 1) {
        const cand = afterChildren[j];

        if (isElementNode(cand) && cand.id === oldId) return j;
      }
    }
    const oldText = nodeText(oldNode);
    const matches: number[] = [];

    for (let j = prefix; j < aLen - suffix; j += 1) {
      if (nodeText(afterChildren[j]) === oldText) matches.push(j);
    }
    if (matches.length === 1) return matches[0];

    return oldIdx < aLen ? oldIdx : aLen > 0 ? aLen - 1 : null;
  };

  if (isRange(selection)) {
    const association = options?.association ?? 'backward';
    const isCollapsed = pointEquals(selection.anchor, selection.focus);
    const backward = !isCollapsed && rangeIsBackward(selection);
    const mapPoint = (
      pt: Point,
      role: 'end' | 'point' | 'start'
    ): Point | null => {
      if (pt.path.length === 0) return null;
      const newTop = mapTopBlockIndex(pt.path[0]);

      if (newTop === null) return null;
      const oldBlock = beforeChildren[pt.path[0]];
      const newBlock = afterChildren[newTop];
      const candidatePath = [newTop, ...pt.path.slice(1)];

      if (oldBlock && newBlock && sameValue(oldBlock, newBlock)) {
        const directNode = nodeAt(
          { children: afterChildren, type: '' },
          candidatePath
        );

        if (directNode && isTextNode(directNode)) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.min(pt.offset, directNode.text.length),
            path: candidatePath,
          };
        }
      }

      if (!oldBlock || !newBlock) return null;
      const oldRuns = isElementNode(oldBlock)
        ? collectTextRuns(schema, oldBlock.children, [pt.path[0]])
        : [
            {
              end: oldBlock.text.length,
              path: [pt.path[0]],
              start: 0,
              text: oldBlock.text,
            },
          ];
      const oldRun = oldRuns.find((r) => pathEquals(r.path, pt.path));
      const newRuns = isElementNode(newBlock)
        ? collectTextRuns(schema, newBlock.children, [newTop])
        : [
            {
              end: newBlock.text.length,
              path: [newTop],
              start: 0,
              text: newBlock.text,
            },
          ];

      if (newRuns.length === 0) return null;

      if (!oldRun) {
        const directNode = nodeAt(
          { children: afterChildren, type: '' },
          candidatePath
        );

        if (directNode && isTextNode(directNode)) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.min(pt.offset, directNode.text.length),
            path: candidatePath,
          };
        }
      }

      const oldText = runsToStreamText(oldRuns);
      const newText = runsToStreamText(newRuns);
      const rawOffset = oldRun ? oldRun.start + pt.offset : pt.offset;
      let targetOffset = rawOffset;

      if (oldText !== newText) {
        let commonPrefix = 0;
        const maxPrefix = Math.min(oldText.length, newText.length);

        while (
          commonPrefix < maxPrefix &&
          oldText.charCodeAt(commonPrefix) === newText.charCodeAt(commonPrefix)
        ) {
          commonPrefix += 1;
        }
        let commonSuffix = 0;
        const maxSuffix = Math.min(
          oldText.length - commonPrefix,
          newText.length - commonPrefix
        );

        while (
          commonSuffix < maxSuffix &&
          oldText.charCodeAt(oldText.length - 1 - commonSuffix) ===
            newText.charCodeAt(newText.length - 1 - commonSuffix)
        ) {
          commonSuffix += 1;
        }

        const oldSuffixStart = oldText.length - commonSuffix;
        const newSuffixStart = newText.length - commonSuffix;

        if (rawOffset <= commonPrefix) {
          targetOffset = rawOffset;
        } else if (rawOffset >= oldSuffixStart) {
          targetOffset = newSuffixStart + (rawOffset - oldSuffixStart);
        } else {
          targetOffset =
            role === 'start' && association === 'inward'
              ? commonPrefix
              : Math.min(rawOffset, newSuffixStart);
        }
      }

      const preferNextRun =
        role === 'start' ||
        (role === 'point' &&
          association === 'inward' &&
          oldRun !== undefined &&
          pt.offset === 0 &&
          oldRun.text.length > 0);

      for (const run of newRuns) {
        if (preferNextRun ? targetOffset < run.end : targetOffset <= run.end) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.max(0, targetOffset - run.start),
            path: run.path,
          };
        }
      }
      const last = newRuns.at(-1);

      if (!last) return null;

      return {
        ...(pt.root !== undefined ? { root: pt.root } : {}),
        offset: last.text.length,
        path: last.path,
      };
    };

    const anchorRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'end'
        : 'start';
    const focusRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'start'
        : 'end';
    const anchor = mapPoint(selection.anchor, anchorRole);
    const focus = mapPoint(selection.focus, focusRole);

    if (!anchor || !focus) return null;
    if (
      pointEquals(anchor, selection.anchor) &&
      pointEquals(focus, selection.focus)
    ) {
      return selection;
    }

    return { ...selection, anchor, focus };
  }

  if (isNodeSelection(selection)) {
    const mappedPaths = selection.paths
      .map((p) => {
        if (p.length === 0) return null;
        const nextTop = mapTopBlockIndex(p[0]);

        return nextTop === null ? null : [nextTop, ...p.slice(1)];
      })
      .filter((p): p is number[] => p !== null);

    if (mappedPaths.length === 0) return null;

    const includeEndpoints =
      selection.anchorPath !== undefined || selection.focusPath !== undefined;

    return {
      ...selection,
      ...(includeEndpoints
        ? {
            anchorPath: mappedPaths[0],
            focusPath: mappedPaths.at(-1) ?? mappedPaths[0],
          }
        : {}),
      paths: mappedPaths,
    };
  }

  return selection;
};
