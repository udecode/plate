import type {
  ContentSlice as ContentSliceValue,
  Descendant,
} from '../interfaces';
import type { AnyEditor } from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import type {
  ConvertValueSpec,
  DefaultFieldBackwardMode,
  DefaultFieldSpec,
  RenameElementSpec,
  RenameFieldSpec,
  RenameRecordSetSpec,
  ResolvedSchemaVersion,
  SchemaDefaultFieldTarget,
  SchemaFieldTarget,
  SchemaLens,
  SchemaLensEdge,
  SchemaLensErrorCode,
  SchemaLensGraph,
  SchemaVersionInput,
  TranslateDocumentChangeWithSchemaLensOptions,
  WrapNodeSpec,
} from '../interfaces/schema-lens';
import {
  createV4DocumentChange,
  DocumentChange,
  getV4Steps,
} from './change/document-change';
import { cloneJson, isRecord, jsonEqual, type JsonRecord } from './change/json';
import { hasRootNames, visitRootNames } from './change/lazy-root';
import {
  isElementNode,
  type JsonElementNode,
  type JsonNode,
  type JsonTextNode,
  type JsonEditorValue,
} from './change/tokens';
import { isEmptyRecordPropDelta } from './change/v4/record-delta';
import {
  computeRecordWriteIdFromMeta,
  parseRecordMetaKey,
  parseRecordSetMemberKey,
  parseRecordWriteIdToMeta,
  recordMetaKey,
  recordSetMemberKey,
} from './change/v4/record-steps';
import {
  isEmptyPropDelta,
  isInternalRecordSet,
  isSafeV4Key,
  V4_RECORD_META_SET,
  type V4Place,
  type V4PropDelta,
  type V4RecordPropDelta,
  type V4RecordStep,
  type V4Step,
} from './change/v4/types';
import { isStructurallyImmutable } from './clone';
import { ContentSlice } from './content-slice';
import {
  type ORSetEntry,
  type ORSetState,
  maxRecordStamp,
  mergeORSet,
} from './crdt-aggregates';
import { createDetachedEditorSchema } from './editor-schema';
import { getCompiledEditorSchema } from './plugin-registry';
import {
  compareRecordStamp,
  type RecordCrdtEntry,
  type RecordCrdtFieldCell,
  type RecordCrdtState,
  type RecordStamp,
} from './record-crdt';
import {
  canonicalRecordJson,
  getValueRecords,
  recordStoreToJson,
  type RecordOpsJson,
} from './record-store';
import { computeEditorWireSchemaFingerprint } from './schema-wire-fingerprint';

/** Error thrown when a schema lens or graph specification, lookup, or translation fails closed. */
export class SchemaLensError extends Error {
  readonly code: SchemaLensErrorCode;

  constructor(code: SchemaLensErrorCode, message: string) {
    super(message);
    this.name = 'SchemaLensError';
    this.code = code;
  }
}

/** Dedicated internal prefix for wrapper element IDs synthesized by `wrapNode`. */
const SCHEMA_LENS_WRAPPER_PREFIX = 'slw_';

/** Returns `true` if `id` is a synthetic wrapper element ID produced by `wrapNode`. */
export const isSchemaLensWrapperId = (id: string): boolean =>
  id.startsWith(SCHEMA_LENS_WRAPPER_PREFIX);

/** Deterministically derives an injective wrapper element ID from `(wrapper, innerId)`. */
export const deriveSchemaLensWrapperId = (
  wrapper: string,
  innerId: string
): string =>
  `${SCHEMA_LENS_WRAPPER_PREFIX}${wrapper.length}_${wrapper}_${innerId}`;

const RESERVED_ELEMENT_KEYS = new Set(['children', 'id', 'text', 'type']);
const RESERVED_MARK_KEYS = new Set(['children', 'id', 'text', 'type']);

type NormalizedFieldTarget =
  | Readonly<{ elements: ReadonlySet<string> | '*'; kind: 'element' }>
  | Readonly<{ kind: 'mark' }>
  | Readonly<{ kind: 'record'; recordSet: string }>;

type NormalizedDefaultTarget =
  | Readonly<{ elements: ReadonlySet<string> | '*'; kind: 'element' }>
  | Readonly<{ kind: 'record'; recordSet: string }>;

type InternalSchemaLensStage =
  | Readonly<{ from: string; kind: 'rename-element'; to: string }>
  | Readonly<{ from: string; kind: 'rename-record-set'; to: string }>
  | Readonly<{
      from: string;
      kind: 'rename-field';
      target: NormalizedFieldTarget;
      to: string;
    }>
  | Readonly<{
      backward: DefaultFieldBackwardMode;
      direction: 'backward' | 'forward';
      field: string;
      kind: 'default-field';
      target: NormalizedDefaultTarget;
      value: EditorJsonValue;
    }>
  | Readonly<{
      direction: 'unwrap' | 'wrap';
      element: string;
      kind: 'wrap-node';
      wrapper: string;
      wrapperProps: Readonly<Record<string, EditorJsonValue>>;
    }>
  | Readonly<{
      backward: (value: EditorJsonValue) => EditorJsonValue;
      field: string;
      forward: (value: EditorJsonValue) => EditorJsonValue;
      kind: 'convert-value';
      set: boolean;
      target: NormalizedFieldTarget;
    }>;

type InternalSchemaLens = Readonly<{
  name: string | undefined;
  stages: readonly InternalSchemaLensStage[];
}>;

export type InternalCompiledSchemaValidator = Readonly<{
  validateDocument: (doc: JsonEditorValue) => boolean;
}>;

type InternalSchemaVersionRecord = Readonly<{
  createEditor?: () => AnyEditor;
  id: string;
  identity: EditorSchemaIdentity | null;
  schema: string;
  validator: InternalCompiledSchemaValidator | null;
}>;

const AMBIGUOUS_VERSION = Symbol('ambiguous-schema-version');

type InternalSchemaLensGraph = Readonly<{
  adjacency: ReadonlyMap<
    string,
    ReadonlyArray<Readonly<{ lens: SchemaLens; to: string }>>
  >;
  byId: ReadonlyMap<string, InternalSchemaVersionRecord>;
  byIdentityFingerprint: ReadonlyMap<string, string | typeof AMBIGUOUS_VERSION>;
  byNamedVersion: ReadonlyMap<string, string | typeof AMBIGUOUS_VERSION>;
  bySchema: ReadonlyMap<string, string>;
  forwardAdjacency: ReadonlyMap<string, readonly string[]>;
  orderedVersions: readonly ResolvedSchemaVersion[];
}>;

const SCHEMA_LENS_INTERNALS = new WeakMap<SchemaLens, InternalSchemaLens>();
const SCHEMA_LENS_GRAPH_INTERNALS = new WeakMap<
  SchemaLensGraph,
  InternalSchemaLensGraph
>();

const assertClosedKeys = (
  value: object,
  allowed: ReadonlySet<string>,
  label: string
) => {
  for (
    let current: object | null = value;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (current !== value && Object.hasOwn(Object.prototype, key)) continue;
      if (!allowed.has(key)) {
        throw new SchemaLensError(
          'invalid-lens',
          `Unknown ${label} option "${key}".`
        );
      }
    }
  }
};

const assertJsonValue = (
  value: unknown,
  label: string,
  code: SchemaLensErrorCode = 'invalid-lens'
): EditorJsonValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new SchemaLensError(
        code,
        `${label} must be finite JSON (received ${String(value)}).`
      );
    }

    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertJsonValue(value[i], `${label}[${i}]`, code);
    }

    return value as EditorJsonValue;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (!isSafeV4Key(k)) {
        throw new SchemaLensError(
          code,
          `${label} contains unsafe key "${String(k)}".`
        );
      }
      assertJsonValue(v, `${label}.${k}`, code);
    }

    return value as EditorJsonValue;
  }

  throw new SchemaLensError(
    code,
    `${label} must be a valid JSON value (received ${typeof value}).`
  );
};

const assertNonEmptyTypeName = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0 || !isSafeV4Key(value)) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} must be a non-empty safe identifier.`
    );
  }

  return value;
};

const assertRecordSetName = (value: unknown, label: string): string => {
  const name = assertNonEmptyTypeName(value, label);

  if (isInternalRecordSet(name) || name.startsWith('authored-')) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} "${name}" is a reserved internal record set.`
    );
  }

  return name;
};

const assertFieldKey = (
  value: unknown,
  targetKind: 'element' | 'mark' | 'record',
  label: string
): string => {
  const key = assertNonEmptyTypeName(value, label);

  if (targetKind === 'element' && RESERVED_ELEMENT_KEYS.has(key)) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} "${key}" is a reserved element key.`
    );
  }
  if (targetKind === 'mark' && RESERVED_MARK_KEYS.has(key)) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} "${key}" is a reserved text mark key.`
    );
  }

  return key;
};

const normalizeElementSelector = (
  element: unknown,
  label: string
): ReadonlySet<string> | '*' => {
  if (element === '*') return '*';
  if (typeof element === 'string') {
    return new Set([assertNonEmptyTypeName(element, `${label}.element`)]);
  }
  if (Array.isArray(element) && element.length > 0) {
    const out = new Set<string>();

    for (const item of element) {
      if (item === '*') {
        throw new SchemaLensError(
          'invalid-target',
          `${label}.element array cannot contain "*"; pass element: "*" directly.`
        );
      }
      out.add(assertNonEmptyTypeName(item, `${label}.element[]`));
    }

    return out;
  }

  throw new SchemaLensError(
    'invalid-target',
    `${label}.element must be "*", a non-empty string, or a non-empty string array.`
  );
};

const normalizeFieldTarget = (
  spec: SchemaFieldTarget,
  label: string
): NormalizedFieldTarget => {
  const hasElement = spec.element !== undefined;
  const hasMark = spec.mark !== undefined;
  const hasRecordSet = spec.recordSet !== undefined;
  const count = Number(hasElement) + Number(hasMark) + Number(hasRecordSet);

  if (count !== 1) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} must specify exactly one of "element", "mark: true", or "recordSet".`
    );
  }
  if (hasElement) {
    return {
      elements: normalizeElementSelector(spec.element, label),
      kind: 'element',
    };
  }
  if (hasMark) {
    if (!spec.mark) {
      throw new SchemaLensError(
        'invalid-target',
        `${label}.mark must be true.`
      );
    }

    return { kind: 'mark' };
  }

  return {
    kind: 'record',
    recordSet: assertRecordSetName(spec.recordSet, `${label}.recordSet`),
  };
};

const normalizeDefaultTarget = (
  spec: SchemaDefaultFieldTarget,
  label: string
): NormalizedDefaultTarget => {
  const hasElement = spec.element !== undefined;
  const hasRecordSet = spec.recordSet !== undefined;

  if (Number(hasElement) + Number(hasRecordSet) !== 1) {
    throw new SchemaLensError(
      'invalid-target',
      `${label} must specify exactly one of "element" or "recordSet".`
    );
  }
  if (hasElement) {
    return {
      elements: normalizeElementSelector(spec.element, label),
      kind: 'element',
    };
  }

  return {
    kind: 'record',
    recordSet: assertRecordSetName(spec.recordSet, `${label}.recordSet`),
  };
};

const elementMatches = (
  selector: ReadonlySet<string> | '*',
  type: unknown
): boolean => {
  if (typeof type !== 'string') return false;

  return selector === '*' || selector.has(type);
};

const makeSchemaLensHandle = (
  stages: readonly InternalSchemaLensStage[],
  name?: string
): SchemaLens => {
  const handle: SchemaLens = Object.freeze({
    ...(name === undefined ? {} : { name }),
    '~schemaLens.handle': true,
  });

  SCHEMA_LENS_INTERNALS.set(
    handle,
    Object.freeze({ name, stages: Object.freeze([...stages]) })
  );

  return handle;
};

const unwrapSchemaLens = (
  lens: unknown,
  label = 'lens'
): InternalSchemaLens => {
  if (typeof lens !== 'object' || lens === null) {
    throw new SchemaLensError(
      'invalid-lens',
      `Expected a SchemaLens for ${label}.`
    );
  }
  const internal = SCHEMA_LENS_INTERNALS.get(lens as SchemaLens);

  if (!internal) {
    throw new SchemaLensError(
      'invalid-lens',
      `Expected a SchemaLens created by schema-lens combinators for ${label}.`
    );
  }

  return internal;
};

/** Returns `true` if `value` is a `SchemaLens` created by schema-lens combinators. */
export const isSchemaLens = (value: unknown): value is SchemaLens =>
  typeof value === 'object' &&
  value !== null &&
  SCHEMA_LENS_INTERNALS.has(value as SchemaLens);

/** Returns `true` if `value` is a `SchemaLensGraph` created by `defineSchemaLensGraph`. */
export const isSchemaLensGraph = (value: unknown): value is SchemaLensGraph =>
  typeof value === 'object' &&
  value !== null &&
  SCHEMA_LENS_GRAPH_INTERNALS.has(value as SchemaLensGraph);

const RENAME_FIELD_KEYS = new Set([
  'element',
  'from',
  'mark',
  'recordSet',
  'to',
]);
const DEFAULT_FIELD_KEYS = new Set([
  'backward',
  'element',
  'field',
  'recordSet',
  'value',
]);
const WRAP_NODE_KEYS = new Set(['element', 'wrapper', 'wrapperProps']);
const CONVERT_VALUE_KEYS = new Set([
  'backward',
  'element',
  'field',
  'forward',
  'mark',
  'recordSet',
  'set',
]);
const RENAME_PAIR_KEYS = new Set(['from', 'to']);

/** Reversible combinator renaming an element property, text mark, or `#1` record field. */
export const renameField = (spec: RenameFieldSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'renameField expects a specification object.'
    );
  }
  assertClosedKeys(spec, RENAME_FIELD_KEYS, 'renameField');
  const target = normalizeFieldTarget(spec, 'renameField');
  const from = assertFieldKey(spec.from, target.kind, 'renameField.from');
  const to = assertFieldKey(spec.to, target.kind, 'renameField.to');

  if (from === to) {
    throw new SchemaLensError(
      'invalid-target',
      `renameField "from" and "to" must differ ("${from}").`
    );
  }

  return makeSchemaLensHandle([
    Object.freeze({ from, kind: 'rename-field', target, to }),
  ]);
};

/** Reversible combinator introducing a default value for an element property or `#1` record field. */
export const defaultField = (spec: DefaultFieldSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'defaultField expects a specification object.'
    );
  }
  assertClosedKeys(spec, DEFAULT_FIELD_KEYS, 'defaultField');
  const target = normalizeDefaultTarget(spec, 'defaultField');
  const field = assertFieldKey(spec.field, target.kind, 'defaultField.field');
  const value = cloneJson(assertJsonValue(spec.value, 'defaultField.value'));
  const backward: DefaultFieldBackwardMode = spec.backward ?? 'strip';

  if (
    backward !== 'strip' &&
    backward !== 'elide-default' &&
    backward !== 'preserve'
  ) {
    throw new SchemaLensError(
      'invalid-lens',
      `Invalid defaultField.backward "${String(backward)}".`
    );
  }

  return makeSchemaLensHandle([
    Object.freeze({
      backward,
      direction: 'forward',
      field,
      kind: 'default-field',
      target,
      value,
    }),
  ]);
};

/** Reversible combinator wrapping elements of type `element` inside a container `wrapper`. */
export const wrapNode = (spec: WrapNodeSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'wrapNode expects a specification object.'
    );
  }
  assertClosedKeys(spec, WRAP_NODE_KEYS, 'wrapNode');
  const element = assertNonEmptyTypeName(spec.element, 'wrapNode.element');
  const wrapper = assertNonEmptyTypeName(spec.wrapper, 'wrapNode.wrapper');

  if (element === wrapper) {
    throw new SchemaLensError(
      'invalid-target',
      `wrapNode "element" and "wrapper" must differ ("${element}").`
    );
  }

  const wrapperProps: Record<string, EditorJsonValue> = {};

  if (spec.wrapperProps !== undefined) {
    if (!isRecord(spec.wrapperProps)) {
      throw new SchemaLensError(
        'invalid-lens',
        'wrapNode.wrapperProps must be a plain object.'
      );
    }
    for (const [k, v] of Object.entries(spec.wrapperProps)) {
      assertFieldKey(k, 'element', `wrapNode.wrapperProps.${k}`);
      wrapperProps[k] = cloneJson(
        assertJsonValue(v, `wrapNode.wrapperProps.${k}`)
      );
    }
  }

  return makeSchemaLensHandle([
    Object.freeze({
      direction: 'wrap',
      element,
      kind: 'wrap-node',
      wrapper,
      wrapperProps: Object.freeze(wrapperProps),
    }),
  ]);
};

/** Reversible combinator converting values of an element property, text mark, or `#1` record field. */
export const convertValue = (spec: ConvertValueSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'convertValue expects a specification object.'
    );
  }
  assertClosedKeys(spec, CONVERT_VALUE_KEYS, 'convertValue');
  const target = normalizeFieldTarget(spec, 'convertValue');
  const field = assertFieldKey(spec.field, target.kind, 'convertValue.field');

  if (
    typeof spec.forward !== 'function' ||
    typeof spec.backward !== 'function'
  ) {
    throw new SchemaLensError(
      'invalid-lens',
      'convertValue requires both "forward" and "backward" functions.'
    );
  }
  if (spec.set !== undefined && typeof spec.set !== 'boolean') {
    throw new SchemaLensError(
      'invalid-lens',
      'convertValue.set must be a boolean.'
    );
  }
  if (spec.set === true && target.kind !== 'record') {
    throw new SchemaLensError(
      'invalid-target',
      'convertValue.set is only supported for recordSet targets.'
    );
  }

  return makeSchemaLensHandle([
    Object.freeze({
      backward: spec.backward,
      field,
      forward: spec.forward,
      kind: 'convert-value',
      set: spec.set === true,
      target,
    }),
  ]);
};

/** Reversible combinator renaming an element `type` across all document roots. */
export const renameElement = (spec: RenameElementSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'renameElement expects a specification object.'
    );
  }
  assertClosedKeys(spec, RENAME_PAIR_KEYS, 'renameElement');
  const from = assertNonEmptyTypeName(spec.from, 'renameElement.from');
  const to = assertNonEmptyTypeName(spec.to, 'renameElement.to');

  if (from === to) {
    throw new SchemaLensError(
      'invalid-target',
      `renameElement "from" and "to" must differ ("${from}").`
    );
  }

  return makeSchemaLensHandle([
    Object.freeze({ from, kind: 'rename-element', to }),
  ]);
};

/** Reversible combinator renaming a `#1` document record set. */
export const renameRecordSet = (spec: RenameRecordSetSpec): SchemaLens => {
  if (!isRecord(spec)) {
    throw new SchemaLensError(
      'invalid-lens',
      'renameRecordSet expects a specification object.'
    );
  }
  assertClosedKeys(spec, RENAME_PAIR_KEYS, 'renameRecordSet');
  const from = assertRecordSetName(spec.from, 'renameRecordSet.from');
  const to = assertRecordSetName(spec.to, 'renameRecordSet.to');

  if (from === to) {
    throw new SchemaLensError(
      'invalid-target',
      `renameRecordSet "from" and "to" must differ ("${from}").`
    );
  }

  return makeSchemaLensHandle([
    Object.freeze({ from, kind: 'rename-record-set', to }),
  ]);
};

const IDENTITY_SCHEMA_LENS = makeSchemaLensHandle([], 'identity');

/** Composes zero or more `SchemaLens` handles left-to-right (empty returns identity). */
export const composeSchemaLenses = (
  ...lenses: readonly SchemaLens[]
): SchemaLens => {
  if (lenses.length === 0) return IDENTITY_SCHEMA_LENS;
  if (lenses.length === 1) {
    unwrapSchemaLens(lenses[0], 'lenses[0]');

    return lenses[0];
  }
  const stages: InternalSchemaLensStage[] = [];

  for (let i = 0; i < lenses.length; i += 1) {
    const internal = unwrapSchemaLens(lenses[i], `lenses[${i}]`);

    stages.push(...internal.stages);
  }

  return stages.length === 0
    ? IDENTITY_SCHEMA_LENS
    : makeSchemaLensHandle(stages);
};

const invertStage = (
  stage: InternalSchemaLensStage
): InternalSchemaLensStage => {
  switch (stage.kind) {
    case 'rename-element': {
      return Object.freeze({
        from: stage.to,
        kind: 'rename-element',
        to: stage.from,
      });
    }
    case 'rename-record-set': {
      return Object.freeze({
        from: stage.to,
        kind: 'rename-record-set',
        to: stage.from,
      });
    }
    case 'rename-field': {
      return Object.freeze({
        from: stage.to,
        kind: 'rename-field',
        target: stage.target,
        to: stage.from,
      });
    }
    case 'default-field': {
      return Object.freeze({
        ...stage,
        direction: stage.direction === 'forward' ? 'backward' : 'forward',
      });
    }
    case 'wrap-node': {
      return Object.freeze({
        ...stage,
        direction: stage.direction === 'wrap' ? 'unwrap' : 'wrap',
      });
    }
    case 'convert-value': {
      return Object.freeze({
        backward: stage.forward,
        field: stage.field,
        forward: stage.backward,
        kind: 'convert-value',
        set: stage.set,
        target: stage.target,
      });
    }
    default: {
      throw new SchemaLensError(
        'invalid-lens',
        'Unsupported schema lens stage.'
      );
    }
  }
};

/** Returns the exact algebraic inverse of a `SchemaLens`. */
export const invertSchemaLens = (lens: SchemaLens): SchemaLens => {
  const internal = unwrapSchemaLens(lens);

  if (internal.stages.length === 0) return IDENTITY_SCHEMA_LENS;

  const inverted: InternalSchemaLensStage[] = [];

  for (let i = internal.stages.length - 1; i >= 0; i -= 1) {
    inverted.push(invertStage(internal.stages[i]));
  }

  return makeSchemaLensHandle(inverted);
};

// Helpers for pure value conversion, record keys, and document indexing

const runConverter = (
  fn: (value: EditorJsonValue) => EditorJsonValue,
  value: unknown,
  label: string
): EditorJsonValue => {
  let converted: unknown;

  try {
    converted = fn(cloneJson(value) as EditorJsonValue);
  } catch (error) {
    throw new SchemaLensError(
      'invalid-conversion',
      `convertValue callback failed for ${label}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return cloneJson(
    assertJsonValue(converted, `convertValue(${label})`, 'invalid-conversion')
  );
};

const translateRecordFieldMapKey = (
  key: string,
  stage: InternalSchemaLensStage,
  recordSet: string
): string | null => {
  const member = parseRecordSetMemberKey(key);
  const fieldName = member ? member.field : key;

  switch (stage.kind) {
    case 'rename-field': {
      if (
        stage.target.kind !== 'record' ||
        stage.target.recordSet !== recordSet
      ) {
        return key;
      }
      if (fieldName === stage.to) {
        throw new SchemaLensError(
          'field-collision',
          `Cannot rename record field "${stage.from}" to existing "${stage.to}" in "${recordSet}".`
        );
      }
      if (fieldName !== stage.from) return key;

      return member ? `${stage.to}\u0001${member.memberJson}` : stage.to;
    }
    case 'default-field': {
      if (
        stage.target.kind !== 'record' ||
        stage.target.recordSet !== recordSet
      ) {
        return key;
      }
      if (
        stage.direction === 'backward' &&
        stage.backward === 'strip' &&
        fieldName === stage.field
      ) {
        return null;
      }

      return key;
    }
    case 'convert-value': {
      if (
        stage.target.kind !== 'record' ||
        stage.target.recordSet !== recordSet
      ) {
        return key;
      }
      if (!member || member.field !== stage.field) return key;

      let parsedMember: unknown;

      try {
        parsedMember = JSON.parse(member.memberJson);
      } catch {
        throw new SchemaLensError(
          'invalid-conversion',
          `Invalid set member JSON in record field key "${key}".`
        );
      }
      const nextMember = runConverter(
        stage.forward,
        parsedMember,
        `${recordSet}.${stage.field}[]`
      );

      return recordSetMemberKey(stage.field, nextMember);
    }
    default: {
      return key;
    }
  }
};

const translateRecordFieldsRecord = (
  fields: Readonly<Record<string, string>> | undefined,
  stage: InternalSchemaLensStage,
  recordSet: string
): Record<string, string> | undefined => {
  if (!fields) return undefined;
  const out: Record<string, string> = {};
  let hasAny = false;

  for (const [k, v] of Object.entries(fields)) {
    const nextKey = translateRecordFieldMapKey(k, stage, recordSet);

    if (nextKey === null) continue;
    if (Object.hasOwn(out, nextKey) && out[nextKey] !== v) {
      throw new SchemaLensError(
        'field-collision',
        `Translated record field metadata key collision on "${nextKey}" in "${recordSet}".`
      );
    }
    out[nextKey] = v;
    hasAny = true;
  }

  return hasAny ? out : undefined;
};

const translateExpectedWriteIdsMap = (
  expected: Readonly<Record<string, string | null>> | undefined,
  stage: InternalSchemaLensStage,
  recordSet: string
): Record<string, string | null> | undefined => {
  if (!expected) return undefined;
  const out: Record<string, string | null> = {};
  let hasAny = false;

  for (const [k, v] of Object.entries(expected)) {
    const nextKey = translateRecordFieldMapKey(k, stage, recordSet);

    if (nextKey === null) continue;
    out[nextKey] = v;
    hasAny = true;
  }

  return hasAny ? out : undefined;
};

const translateCompositeWriteId = (
  writeId: string | null | undefined,
  stage: InternalSchemaLensStage,
  recordSet: string,
  targetMetaFields?: Readonly<Record<string, string>>
): string | null | undefined => {
  if (writeId === undefined || writeId === null) return writeId;
  const meta = parseRecordWriteIdToMeta(writeId);
  const translatedFields = translateRecordFieldsRecord(
    meta.fields,
    stage,
    recordSet
  );
  let mergedFields = translatedFields ? { ...translatedFields } : undefined;

  // When translating v1 -> v2 on defaultField(strip), preserve targetBase's v2-only
  // field writeId inside composite expectedWriteId so guarded puts/drops match live meta.
  if (
    stage.kind === 'default-field' &&
    stage.direction === 'forward' &&
    stage.backward === 'strip' &&
    stage.target.kind === 'record' &&
    stage.target.recordSet === recordSet &&
    targetMetaFields
  ) {
    for (const [k, v] of Object.entries(targetMetaFields)) {
      const member = parseRecordSetMemberKey(k);
      const fieldName = member ? member.field : k;

      if (fieldName === stage.field) {
        if (!mergedFields) mergedFields = {};
        if (!Object.hasOwn(mergedFields, k)) {
          mergedFields[k] = v;
        }
      }
    }
  }

  return (
    computeRecordWriteIdFromMeta(
      mergedFields && Object.keys(mergedFields).length > 0
        ? { baseWriteId: meta.baseWriteId, fields: mergedFields }
        : { baseWriteId: meta.baseWriteId }
    ) ?? writeId
  );
};

const getNormalizedRecords = (
  doc: JsonEditorValue
):
  | Readonly<Record<string, Readonly<Record<string, JsonRecord>>>>
  | undefined => {
  const store = getValueRecords(doc);
  const json = recordStoreToJson(store);

  return Object.keys(json).length > 0 ? json : undefined;
};

const readTargetRecordMetaFields = (
  doc: JsonEditorValue | undefined,
  recordSet: string,
  id: string
): Readonly<Record<string, string>> | undefined => {
  if (!doc) return undefined;
  const records = getNormalizedRecords(doc);
  const metaEntry =
    records?.[V4_RECORD_META_SET]?.[recordMetaKey(recordSet, id)];

  if (!isRecord(metaEntry) || !isRecord(metaEntry.fields)) return undefined;

  return metaEntry.fields as Readonly<Record<string, string>>;
};

const readTargetRecordObject = (
  doc: JsonEditorValue | undefined,
  recordSet: string,
  id: string
): JsonRecord | undefined => {
  if (!doc) return undefined;
  const records = getNormalizedRecords(doc);
  const entry = records?.[recordSet]?.[id];

  return isRecord(entry) ? entry : undefined;
};

// Single-stage Document & Node Translation

const translateObjectPropsStage = (
  obj: Readonly<JsonRecord>,
  stage: InternalSchemaLensStage,
  kind: 'element' | 'mark' | 'record',
  elementOrSetName: string | null,
  targetExisting?: Readonly<JsonRecord>
): JsonRecord => {
  const next: JsonRecord = {};

  for (const [k, v] of Object.entries(obj)) {
    next[k] = cloneJson(v);
  }

  switch (stage.kind) {
    case 'rename-field': {
      if (stage.target.kind !== kind) return next;
      if (
        kind === 'element' &&
        stage.target.kind === 'element' &&
        !elementMatches(stage.target.elements, elementOrSetName)
      ) {
        return next;
      }
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        return next;
      }
      if (Object.hasOwn(next, stage.from)) {
        if (Object.hasOwn(next, stage.to)) {
          throw new SchemaLensError(
            'field-collision',
            `Field collision renaming "${stage.from}" to existing "${stage.to}".`
          );
        }
        next[stage.to] = next[stage.from];
        delete next[stage.from];
      }

      return next;
    }

    case 'default-field': {
      if (stage.target.kind !== kind) return next;
      if (
        kind === 'element' &&
        stage.target.kind === 'element' &&
        !elementMatches(stage.target.elements, elementOrSetName)
      ) {
        return next;
      }
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        return next;
      }

      if (stage.direction === 'forward') {
        if (
          stage.backward === 'strip' &&
          targetExisting &&
          Object.hasOwn(targetExisting, stage.field)
        ) {
          next[stage.field] = cloneJson(targetExisting[stage.field]);
        } else if (!Object.hasOwn(next, stage.field)) {
          next[stage.field] = cloneJson(stage.value);
        }
      } else if (Object.hasOwn(next, stage.field)) {
        if (stage.backward === 'strip') {
          delete next[stage.field];
        } else if (
          stage.backward === 'elide-default' &&
          jsonEqual(next[stage.field], stage.value)
        ) {
          delete next[stage.field];
        }
      }

      return next;
    }

    case 'convert-value': {
      if (stage.target.kind !== kind) return next;
      if (
        kind === 'element' &&
        stage.target.kind === 'element' &&
        !elementMatches(stage.target.elements, elementOrSetName)
      ) {
        return next;
      }
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        return next;
      }
      if (Object.hasOwn(next, stage.field)) {
        const rawVal = next[stage.field];

        next[stage.field] =
          stage.set && Array.isArray(rawVal)
            ? rawVal.map((item) =>
                runConverter(
                  stage.forward,
                  item,
                  `${elementOrSetName ?? 'mark'}.${stage.field}[]`
                )
              )
            : runConverter(
                stage.forward,
                rawVal,
                `${elementOrSetName ?? 'mark'}.${stage.field}`
              );
      }

      return next;
    }

    default: {
      return next;
    }
  }
};

const collectAllIdsInNodes = (
  nodes: readonly JsonNode[],
  out: Set<string>
): void => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id === 'string') out.add(node.id);
    collectAllIdsInNodes(node.children, out);
  }
};

const collectAllDocumentIds = (doc: JsonEditorValue): Set<string> => {
  const ids = new Set<string>();

  collectAllIdsInNodes(doc.children, ids);
  if (doc.roots && hasRootNames(doc.roots)) {
    for (const root of visitRootNames(doc.roots)) {
      if (!Object.hasOwn(doc.roots, root)) continue;
      const list = doc.roots[root];

      if (Array.isArray(list)) collectAllIdsInNodes(list, ids);
    }
  }

  return ids;
};

const translateNodeOneStage = (
  node: JsonNode,
  stage: InternalSchemaLensStage,
  existingIds: Set<string>,
  synthesizedWrapperIds?: Set<string>
): JsonNode => {
  if (!isElementNode(node)) {
    const { text, ...marks } = node as JsonTextNode;
    const translatedMarks = translateObjectPropsStage(
      marks,
      stage,
      'mark',
      null
    );

    return { ...translatedMarks, text };
  }

  // Unwrap runs top-down before children so nested wrappers unwrap cleanly.
  if (
    stage.kind === 'wrap-node' &&
    stage.direction === 'unwrap' &&
    node.type === stage.wrapper
  ) {
    const matching: JsonElementNode[] = [];

    for (const child of node.children) {
      if (isElementNode(child) && child.type === stage.element) {
        matching.push(child);
      }
    }
    if (matching.length !== 1) {
      const nodeLabel = typeof node.id === 'string' ? node.id : '<no-id>';

      throw new SchemaLensError(
        'unwrap-mismatch',
        `Cannot unwrap "${stage.wrapper}" (${nodeLabel}): expected 1 "${stage.element}" child, found ${matching.length}.`
      );
    }

    return translateNodeOneStage(
      matching[0],
      stage,
      existingIds,
      synthesizedWrapperIds
    );
  }

  const translatedChildren = node.children.map((child) =>
    translateNodeOneStage(child, stage, existingIds, synthesizedWrapperIds)
  );
  const { children: _c, id, type, ...restProps } = node;
  let nextType = typeof type === 'string' ? type : '';

  if (stage.kind === 'rename-element' && nextType === stage.from) {
    nextType = stage.to;
  }

  const nextProps = translateObjectPropsStage(
    restProps,
    stage,
    'element',
    nextType
  );
  const rebuilt: JsonElementNode = {
    ...nextProps,
    children: translatedChildren,
    ...(typeof id === 'string' ? { id } : {}),
    type: nextType,
  };

  if (
    stage.kind === 'wrap-node' &&
    stage.direction === 'wrap' &&
    nextType === stage.element
  ) {
    const innerId = typeof id === 'string' ? id : '';
    const wrapperId =
      innerId.length > 0
        ? deriveSchemaLensWrapperId(stage.wrapper, innerId)
        : undefined;

    if (wrapperId !== undefined) {
      if (existingIds.has(wrapperId)) {
        throw new SchemaLensError(
          'id-collision',
          `wrapNode derived wrapper id "${wrapperId}" collides with an existing element id.`
        );
      }
      existingIds.add(wrapperId);
      synthesizedWrapperIds?.add(wrapperId);
    }

    return {
      ...cloneJson(stage.wrapperProps),
      children: [rebuilt],
      ...(wrapperId !== undefined ? { id: wrapperId } : {}),
      type: stage.wrapper,
    };
  }

  return rebuilt;
};

const translateRecordStringOneStage = (
  rawJson: string,
  recordSet: string,
  stage: InternalSchemaLensStage,
  targetExisting?: Readonly<JsonRecord>
): string => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return rawJson;
  }
  if (!isRecord(parsed)) return rawJson;

  const translated = translateObjectPropsStage(
    parsed,
    stage,
    'record',
    recordSet,
    targetExisting
  );

  return canonicalRecordJson(translated);
};

const translateRecordsMapOneStage = (
  records:
    | Readonly<Record<string, Readonly<Record<string, JsonRecord>>>>
    | undefined,
  stage: InternalSchemaLensStage
): Record<string, Record<string, JsonRecord>> | undefined => {
  if (!records) return undefined;
  const out: Record<string, Record<string, JsonRecord>> = {};

  for (const [setName, entries] of Object.entries(records)) {
    if (setName === V4_RECORD_META_SET) {
      const nextMeta: Record<string, JsonRecord> = {};

      for (const [metaKey, rawMeta] of Object.entries(entries)) {
        const parsedKey = parseRecordMetaKey(metaKey);

        if (!parsedKey) {
          nextMeta[metaKey] = cloneJson(rawMeta);
          continue;
        }
        const targetSet =
          stage.kind === 'rename-record-set' &&
          parsedKey.recordSet === stage.from
            ? stage.to
            : parsedKey.recordSet;
        const nextMetaKey = recordMetaKey(targetSet, parsedKey.id);

        let nextMetaObj: JsonRecord = cloneJson(rawMeta);

        if (isRecord(rawMeta) && typeof rawMeta.baseWriteId === 'string') {
          const nextFields = translateRecordFieldsRecord(
            isRecord(rawMeta.fields)
              ? (rawMeta.fields as Readonly<Record<string, string>>)
              : undefined,
            stage,
            parsedKey.recordSet
          );

          nextMetaObj = nextFields
            ? { baseWriteId: rawMeta.baseWriteId, fields: nextFields }
            : { baseWriteId: rawMeta.baseWriteId };
        }
        nextMeta[nextMetaKey] = nextMetaObj;
      }

      if (Object.keys(nextMeta).length > 0) {
        out[V4_RECORD_META_SET] = nextMeta;
      }
      continue;
    }

    let nextSetName = setName;

    if (stage.kind === 'rename-record-set') {
      if (setName === stage.to) {
        throw new SchemaLensError(
          'field-collision',
          `Cannot rename record set "${stage.from}" to existing "${stage.to}".`
        );
      }
      if (setName === stage.from) nextSetName = stage.to;
    }

    const nextEntries: Record<string, JsonRecord> = {};

    for (const [id, entryObj] of Object.entries(entries)) {
      nextEntries[id] = translateObjectPropsStage(
        entryObj,
        stage,
        'record',
        setName
      );
    }
    if (Object.hasOwn(out, nextSetName)) {
      throw new SchemaLensError(
        'field-collision',
        `Record set collision on "${nextSetName}".`
      );
    }
    out[nextSetName] = nextEntries;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const translateDocumentOneStage = (
  document: JsonEditorValue,
  stage: InternalSchemaLensStage
): JsonEditorValue => {
  const existingIds =
    stage.kind === 'wrap-node' && stage.direction === 'wrap'
      ? collectAllDocumentIds(document)
      : new Set<string>();

  const nextChildren = document.children.map((node) =>
    translateNodeOneStage(node, stage, existingIds)
  );
  let nextRoots: Record<string, readonly JsonNode[]> | undefined;

  if (document.roots && hasRootNames(document.roots)) {
    nextRoots = {};
    for (const root of visitRootNames(document.roots)) {
      if (!Object.hasOwn(document.roots, root)) continue;
      const list = document.roots[root];

      if (Array.isArray(list)) {
        nextRoots[root] = list.map((node) =>
          translateNodeOneStage(node, stage, existingIds)
        );
      }
    }
  }

  const nextRecords = translateRecordsMapOneStage(
    getNormalizedRecords(document),
    stage
  );

  return {
    children: nextChildren,
    ...(nextRoots ? { roots: nextRoots } : {}),
    ...(nextRecords ? { records: nextRecords } : {}),
  };
};

/** Translates a full editor document through a `SchemaLens`. */
export const translateDocumentWithSchemaLens = (
  document: JsonEditorValue,
  lens: SchemaLens
): JsonEditorValue => {
  const internal = unwrapSchemaLens(lens);

  if (internal.stages.length === 0) return cloneJson(document);
  let current = document;

  for (const stage of internal.stages) {
    current = translateDocumentOneStage(current, stage);
  }

  return current;
};

const countWrapMatchesAlongEdge = (
  nodes: readonly JsonNode[],
  openDepth: number,
  edge: 'end' | 'start',
  matchType: string
): number => {
  let matches = 0;
  let children = nodes;

  for (let level = 0; level < openDepth; level += 1) {
    const node = edge === 'start' ? children[0] : children.at(-1);

    if (!node || !isElementNode(node)) break;
    if (node.type === matchType) matches += 1;
    ({ children } = node);
  }

  return matches;
};

const maxElementDepthAlongEdge = (
  nodes: readonly JsonNode[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let children = nodes;

  while (true) {
    const node = edge === 'start' ? children[0] : children.at(-1);

    if (!node || !isElementNode(node)) break;
    depth += 1;
    ({ children } = node);
  }

  return depth;
};

/**
 * Translates an open or closed `ContentSlice` through a `SchemaLens`,
 * mapping `openStart`/`openEnd` across `wrapNode` and inverse unwrap stages
 * and preserving named roots.
 */
export const translateContentSliceWithSchemaLens = (
  slice: ContentSliceValue,
  lens: SchemaLens
): ContentSliceValue => {
  const validated = ContentSlice.fromJSON(slice);
  const internal = unwrapSchemaLens(lens);

  if (internal.stages.length === 0) return validated;

  let currentDoc: JsonEditorValue = {
    children: validated.content,
    ...(validated.roots
      ? {
          roots: validated.roots,
        }
      : {}),
  };
  let { openStart } = validated;
  let { openEnd } = validated;

  for (const stage of internal.stages) {
    if (stage.kind === 'wrap-node') {
      if (stage.direction === 'wrap') {
        openStart += countWrapMatchesAlongEdge(
          currentDoc.children,
          openStart,
          'start',
          stage.element
        );
        openEnd += countWrapMatchesAlongEdge(
          currentDoc.children,
          openEnd,
          'end',
          stage.element
        );
      } else {
        openStart = Math.max(
          0,
          openStart -
            countWrapMatchesAlongEdge(
              currentDoc.children,
              openStart,
              'start',
              stage.wrapper
            )
        );
        openEnd = Math.max(
          0,
          openEnd -
            countWrapMatchesAlongEdge(
              currentDoc.children,
              openEnd,
              'end',
              stage.wrapper
            )
        );
      }
    }

    currentDoc = translateDocumentOneStage(currentDoc, stage);
  }

  const maxStart = maxElementDepthAlongEdge(currentDoc.children, 'start');
  const maxEnd = maxElementDepthAlongEdge(currentDoc.children, 'end');

  return ContentSlice.fromJSON({
    content: currentDoc.children as unknown as readonly Descendant[],
    openEnd: Math.min(openEnd, maxEnd),
    openStart: Math.min(openStart, maxStart),
    ...(currentDoc.roots
      ? {
          roots: currentDoc.roots as unknown as Readonly<
            Record<string, readonly Descendant[]>
          >,
        }
      : {}),
  });
};

/**
 * Translates a single element subtree through a `SchemaLens` (used internally
 * for pre-boundary deleted-ID restore hash verification).
 */
export const translateElementNodeWithSchemaLens = (
  node: JsonElementNode,
  lens: SchemaLens
): JsonElementNode => {
  const internal = unwrapSchemaLens(lens);

  if (internal.stages.length === 0) return cloneJson(node);
  let current: JsonNode = node;

  for (const stage of internal.stages) {
    const existingIds = new Set<string>();

    if (stage.kind === 'wrap-node' && stage.direction === 'wrap') {
      collectAllIdsInNodes([current], existingIds);
    }
    current = translateNodeOneStage(current, stage, existingIds);
  }

  return current as JsonElementNode;
};

// `#1` RecordCrdtState Translation (for `#7` LocalOplog shallow snapshots)

const translateRecordCrdtStateOneStage = (
  state: RecordCrdtState,
  stage: InternalSchemaLensStage
): RecordCrdtState => {
  const out: Record<string, Record<string, RecordCrdtEntry>> = {};

  for (const [setName, entries] of Object.entries(state)) {
    let nextSetName = setName;

    if (stage.kind === 'rename-record-set') {
      if (setName === stage.to) {
        throw new SchemaLensError(
          'field-collision',
          `Cannot rename CRDT record set "${stage.from}" to existing "${stage.to}".`
        );
      }
      if (setName === stage.from) nextSetName = stage.to;
    }

    const nextEntries: Record<string, RecordCrdtEntry> = {};

    for (const [id, entry] of Object.entries(entries)) {
      const nextFields: Record<string, RecordCrdtFieldCell> = {};

      for (const [fieldName, cell] of Object.entries(entry.fields)) {
        let nextFieldName = fieldName;
        let nextCell = cell;

        if (
          stage.kind === 'rename-field' &&
          stage.target.kind === 'record' &&
          stage.target.recordSet === setName
        ) {
          if (fieldName === stage.to) {
            throw new SchemaLensError(
              'field-collision',
              `CRDT field collision renaming "${stage.from}" to "${stage.to}" in "${setName}".`
            );
          }
          if (fieldName === stage.from) nextFieldName = stage.to;
        } else if (
          stage.kind === 'default-field' &&
          stage.target.kind === 'record' &&
          stage.target.recordSet === setName &&
          stage.direction === 'backward' &&
          fieldName === stage.field
        ) {
          if (stage.backward === 'strip') continue;
          if (
            stage.backward === 'elide-default' &&
            cell.scalar &&
            cell.scalar.value !== undefined &&
            jsonEqual(cell.scalar.value, stage.value) &&
            !cell.set &&
            !cell.counter &&
            !cell.untaggedRemoves
          ) {
            continue;
          }
        } else if (
          stage.kind === 'convert-value' &&
          stage.target.kind === 'record' &&
          stage.target.recordSet === setName &&
          fieldName === stage.field
        ) {
          let nextScalar = cell.scalar;

          if (!stage.set && cell.scalar && cell.scalar.value !== undefined) {
            nextScalar = {
              stamp: cell.scalar.stamp,
              value: runConverter(
                stage.forward,
                cell.scalar.value,
                `${setName}.${fieldName}`
              ),
            };
          }
          let nextSet: ORSetState | undefined = cell.set;
          let nextUntaggedRemoves:
            | Readonly<Record<string, RecordStamp>>
            | undefined = cell.untaggedRemoves;

          if (stage.set && cell.set) {
            let convertedSet: ORSetState = Object.freeze({});

            for (const member of Object.values(cell.set)) {
              const convertedItem = runConverter(
                stage.forward,
                member.value,
                `${setName}.${fieldName}[]`
              );
              const memberKey = canonicalRecordJson(convertedItem);
              const singleton: ORSetState = Object.freeze({
                [memberKey]: Object.freeze({
                  adds: member.adds,
                  removed: member.removed,
                  value: convertedItem,
                } satisfies ORSetEntry),
              });

              convertedSet = mergeORSet(convertedSet, singleton);
            }
            nextSet = convertedSet;
          }
          if (stage.set && cell.untaggedRemoves) {
            const convertedRemoves: Record<string, RecordStamp> = {};

            for (const [rawKey, stamp] of Object.entries(
              cell.untaggedRemoves
            )) {
              let parsedValue: EditorJsonValue;

              try {
                parsedValue = JSON.parse(rawKey) as EditorJsonValue;
              } catch {
                continue;
              }
              const convertedItem = runConverter(
                stage.forward,
                parsedValue,
                `${setName}.${fieldName}[]`
              );
              const memberKey = canonicalRecordJson(convertedItem);

              convertedRemoves[memberKey] =
                maxRecordStamp(convertedRemoves[memberKey] ?? null, stamp) ??
                stamp;
            }
            nextUntaggedRemoves =
              Object.keys(convertedRemoves).length > 0
                ? Object.freeze(convertedRemoves)
                : undefined;
          }
          nextCell = {
            ...(cell.counter ? { counter: cell.counter } : {}),
            ...(nextScalar ? { scalar: nextScalar } : {}),
            ...(nextSet && Object.keys(nextSet).length > 0
              ? { set: nextSet }
              : {}),
            ...(cell.setResetStamp !== undefined
              ? { setResetStamp: cell.setResetStamp }
              : {}),
            ...(nextUntaggedRemoves
              ? { untaggedRemoves: nextUntaggedRemoves }
              : {}),
          };
        }

        nextFields[nextFieldName] = nextCell;
      }

      // Forward defaultField stamps a default scalar cell at entry.resetStamp ?? entry.putStamp
      // on alive records so it materializes cleanly while losing to any strictly later write.
      if (
        stage.kind === 'default-field' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet === setName &&
        stage.direction === 'forward' &&
        entry.putStamp !== null &&
        (entry.dropStamp === null ||
          compareRecordStamp(entry.putStamp, entry.dropStamp) >= 0) &&
        !Object.hasOwn(nextFields, stage.field)
      ) {
        const defaultStamp = entry.resetStamp ?? entry.putStamp;

        nextFields[stage.field] = {
          scalar: {
            stamp: defaultStamp,
            value: cloneJson(stage.value),
          },
        };
      }

      nextEntries[id] = {
        dropStamp: entry.dropStamp,
        fields: nextFields,
        putStamp: entry.putStamp,
        resetStamp: entry.resetStamp,
      };
    }

    out[nextSetName] = nextEntries;
  }

  return out;
};

/** Translates a `#1` `RecordCrdtState` snapshot through a `SchemaLens`. */
export const translateRecordCrdtStateWithSchemaLens = (
  state: RecordCrdtState,
  lens: SchemaLens
): RecordCrdtState => {
  const internal = unwrapSchemaLens(lens);

  if (internal.stages.length === 0) return state;
  let current = state;

  for (const stage of internal.stages) {
    current = translateRecordCrdtStateOneStage(current, stage);
  }

  return current;
};

// Lazy O(1) Node Index + Copy-on-Write Overlay for Delta Translation

type IndexedNode = Readonly<{
  childIds: readonly string[];
  id: string;
  parentId: string | null;
  props: Readonly<Record<string, unknown>>;
  root: string;
  type: string;
}>;

type DocumentNodeIndex = Readonly<{
  nodes: ReadonlyMap<string, IndexedNode>;
  rootChildren: ReadonlyMap<string, readonly string[]>;
}>;

const NODE_INDEX_CACHE = new WeakMap<JsonEditorValue, DocumentNodeIndex>();

const indexSubtree = (
  nodes: readonly JsonNode[],
  root: string,
  parentId: string | null,
  map: Map<string, IndexedNode>
): string[] => {
  const ids: string[] = [];

  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const id = typeof node.id === 'string' ? node.id : '';
    const type = typeof node.type === 'string' ? node.type : '';
    const childIds = indexSubtree(node.children, root, id || null, map);

    if (id.length > 0) {
      ids.push(id);
      map.set(id, { childIds, id, parentId, props: node, root, type });
    }
  }

  return ids;
};

const getDocumentNodeIndex = (doc: JsonEditorValue): DocumentNodeIndex => {
  const cached = NODE_INDEX_CACHE.get(doc);

  if (cached) return cached;
  const nodes = new Map<string, IndexedNode>();
  const rootChildren = new Map<string, readonly string[]>();

  rootChildren.set('main', indexSubtree(doc.children, 'main', null, nodes));
  if (doc.roots && hasRootNames(doc.roots)) {
    for (const root of visitRootNames(doc.roots)) {
      if (!Object.hasOwn(doc.roots, root)) continue;
      const list = doc.roots[root];

      if (Array.isArray(list)) {
        rootChildren.set(root, indexSubtree(list, root, null, nodes));
      }
    }
  }
  const index: DocumentNodeIndex = { nodes, rootChildren };

  if (isStructurallyImmutable(doc)) {
    NODE_INDEX_CACHE.set(doc, index);
  }

  return index;
};

class OverlayNodeIndex {
  readonly #base: DocumentNodeIndex;
  readonly #nodes = new Map<string, IndexedNode | null>();
  readonly #roots = new Map<string, readonly string[] | null>();

  constructor(doc: JsonEditorValue) {
    this.#base = getDocumentNodeIndex(doc);
  }

  get(id: string): IndexedNode | null {
    if (this.#nodes.has(id)) return this.#nodes.get(id) ?? null;

    return this.#base.nodes.get(id) ?? null;
  }

  has(id: string): boolean {
    return this.get(id) !== null;
  }

  rootList(root: string): readonly string[] {
    if (this.#roots.has(root)) return this.#roots.get(root) ?? [];

    return this.#base.rootChildren.get(root) ?? [];
  }

  childIndex(id: string): number {
    const info = this.get(id);

    if (!info) return -1;
    const siblings =
      info.parentId === null
        ? this.rootList(info.root)
        : (this.get(info.parentId)?.childIds ?? []);

    return siblings.indexOf(id);
  }

  insertSubtree(node: JsonElementNode, to: V4Place): void {
    let root = 'main';
    let parentId: string | null = null;
    let index = 0;

    if ('root' in to) {
      ({ index, root } = to);
    } else if ('index' in to) {
      const parent = this.get(to.id);

      root = parent?.root ?? 'main';
      parentId = to.id;
      ({ index } = to);
    } else {
      const parent = this.get(to.id);

      root = parent?.root ?? 'main';
      parentId = to.id;
      index = parent ? parent.childIds.length : 0;
    }

    const insertedId = this.#registerSubtree(node, root, parentId);

    if (insertedId) {
      this.#attachChild(root, parentId, insertedId, index);
    }
  }

  removeSubtree(id: string): void {
    const info = this.get(id);

    if (!info) return;
    this.#detachChild(info.root, info.parentId, id);
    this.#deleteRecursive(id);
  }

  moveNode(id: string, to: V4Place): void {
    const info = this.get(id);

    if (!info) return;
    this.#detachChild(info.root, info.parentId, id);
    let nextRoot = info.root;
    let nextParentId: string | null = null;
    let index = 0;

    if ('root' in to) {
      ({ index, root: nextRoot } = to);
    } else if ('index' in to) {
      const parent = this.get(to.id);

      nextRoot = parent?.root ?? info.root;
      nextParentId = to.id;
      ({ index } = to);
    } else {
      const parent = this.get(to.id);

      nextRoot = parent?.root ?? info.root;
      nextParentId = to.id;
      index = parent ? parent.childIds.length : 0;
    }
    this.#nodes.set(id, {
      ...info,
      parentId: nextParentId,
      root: nextRoot,
    });
    this.#attachChild(nextRoot, nextParentId, id, index);
  }

  applyPropsDelta(id: string, delta: V4PropDelta): void {
    const info = this.get(id);

    if (!info) return;
    const nextProps: Record<string, unknown> = { ...info.props };
    let nextType = info.type;

    if (delta.unset) {
      for (const key of delta.unset) {
        delete nextProps[key];
      }
    }
    if (delta.set) {
      for (const [key, value] of Object.entries(delta.set)) {
        nextProps[key] = value;
        if (key === 'type' && typeof value === 'string') {
          nextType = value;
        }
      }
    }
    this.#nodes.set(id, { ...info, props: nextProps, type: nextType });
  }

  splitNode(
    id: string,
    newId: string,
    extraProps?: Readonly<Record<string, unknown>>
  ): void {
    const info = this.get(id);

    if (!info) return;
    const idx = this.childIndex(id);
    const nextProps: Record<string, unknown> = { ...info.props };

    delete nextProps.children;
    delete nextProps.id;
    let nextType = info.type;

    if (extraProps) {
      for (const [key, value] of Object.entries(extraProps)) {
        nextProps[key] = value;
        if (key === 'type' && typeof value === 'string') {
          nextType = value;
        }
      }
    }
    nextProps.id = newId;
    nextProps.type = nextType;

    this.#nodes.set(newId, {
      childIds: [],
      id: newId,
      parentId: info.parentId,
      props: nextProps,
      root: info.root,
      type: nextType,
    });
    this.#attachChild(info.root, info.parentId, newId, idx >= 0 ? idx + 1 : 0);
  }

  joinNodes(source: string, target: string): void {
    const src = this.get(source);
    const tgt = this.get(target);

    if (!src || !tgt) return;
    this.#detachChild(src.root, src.parentId, source);
    const mergedChildren = [...tgt.childIds];

    for (const childId of src.childIds) {
      const child = this.get(childId);

      if (child) {
        this.#nodes.set(childId, {
          ...child,
          parentId: target,
          root: tgt.root,
        });
      }
      mergedChildren.push(childId);
    }
    this.#nodes.set(target, { ...tgt, childIds: mergedChildren });
    this.#nodes.set(source, null);
  }

  createRoot(root: string): void {
    this.#roots.set(root, []);
  }

  deleteRoot(root: string): void {
    const ids = this.rootList(root);

    for (const id of ids) this.#deleteRecursive(id);
    this.#roots.set(root, null);
  }

  #registerSubtree(
    node: JsonElementNode,
    root: string,
    parentId: string | null
  ): string | null {
    const id = typeof node.id === 'string' ? node.id : '';
    const type = typeof node.type === 'string' ? node.type : '';
    const childIds: string[] = [];

    for (const child of node.children) {
      if (!isElementNode(child)) continue;
      const cid = this.#registerSubtree(child, root, id || null);

      if (cid) childIds.push(cid);
    }
    if (id.length === 0) return null;
    this.#nodes.set(id, { childIds, id, parentId, props: node, root, type });

    return id;
  }

  #deleteRecursive(id: string): void {
    const info = this.get(id);

    if (!info) return;
    for (const cid of info.childIds) this.#deleteRecursive(cid);
    this.#nodes.set(id, null);
  }

  #attachChild(
    root: string,
    parentId: string | null,
    childId: string,
    index: number
  ): void {
    if (parentId === null) {
      const list = [...this.rootList(root)];
      const clamped = Math.max(0, Math.min(index, list.length));

      list.splice(clamped, 0, childId);
      this.#roots.set(root, list);

      return;
    }
    const parent = this.get(parentId);

    if (!parent) return;
    const list = [...parent.childIds];
    const clamped = Math.max(0, Math.min(index, list.length));

    list.splice(clamped, 0, childId);
    this.#nodes.set(parentId, { ...parent, childIds: list });
  }

  #detachChild(root: string, parentId: string | null, childId: string): void {
    if (parentId === null) {
      const list = this.rootList(root).filter((x) => x !== childId);

      this.#roots.set(root, list);

      return;
    }
    const parent = this.get(parentId);

    if (!parent) return;
    this.#nodes.set(parentId, {
      ...parent,
      childIds: parent.childIds.filter((x) => x !== childId),
    });
  }
}

const applyStepToOverlay = (index: OverlayNodeIndex, step: V4Step): void => {
  switch (step.op) {
    case 'insert_node': {
      index.insertSubtree(step.node, step.to);
      break;
    }
    case 'remove_node': {
      index.removeSubtree(step.id);
      break;
    }
    case 'move_node': {
      index.moveNode(step.id, step.to);
      break;
    }
    case 'set_props': {
      index.applyPropsDelta(step.id, step);
      break;
    }
    case 'split_node': {
      index.splitNode(step.id, step.newId, step.props);
      break;
    }
    case 'join_nodes': {
      index.joinNodes(step.source, step.target);
      break;
    }
    case 'wrap_inline': {
      index.insertSubtree(step.node, { id: step.target, offset: step.offset });
      break;
    }
    case 'unwrap_inline': {
      index.removeSubtree(step.id);
      break;
    }
    case 'create_root': {
      index.createRoot(step.root);
      break;
    }
    case 'delete_root': {
      index.deleteRoot(step.root);
      break;
    }
    default: {
      break;
    }
  }
};

// Single-stage V4 PropDelta & V4Step Translation

const translatePropDeltaOneStage = (
  delta: V4RecordPropDelta,
  stage: InternalSchemaLensStage,
  kind: 'element' | 'mark' | 'record',
  elementOrSetName: string | null
): V4RecordPropDelta => {
  const set: JsonRecord = delta.set ? cloneJson(delta.set) : {};
  let unset: string[] = delta.unset ? [...delta.unset] : [];
  const add: Record<string, unknown[]> = delta.add
    ? Object.fromEntries(
        Object.entries(delta.add).map(([k, v]) => [
          k,
          cloneJson(v) as unknown[],
        ])
      )
    : {};
  const remove: Record<string, unknown[]> = delta.remove
    ? Object.fromEntries(
        Object.entries(delta.remove).map(([k, v]) => [
          k,
          cloneJson(v) as unknown[],
        ])
      )
    : {};
  const increment: Record<string, number> = delta.increment
    ? { ...delta.increment }
    : {};

  if (
    stage.kind === 'rename-element' &&
    kind === 'element' &&
    Object.hasOwn(set, 'type') &&
    set.type === stage.from
  ) {
    set.type = stage.to;
  }

  switch (stage.kind) {
    case 'rename-field': {
      if (stage.target.kind !== kind) break;
      if (
        kind === 'element' &&
        stage.target.kind === 'element' &&
        !elementMatches(stage.target.elements, elementOrSetName)
      ) {
        break;
      }
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        break;
      }
      const { from, to } = stage;

      if (Object.hasOwn(set, from)) {
        if (Object.hasOwn(set, to)) {
          throw new SchemaLensError(
            'field-collision',
            `Prop delta collision renaming "${from}" to "${to}".`
          );
        }
        set[to] = set[from];
        delete set[from];
      }
      if (unset.includes(from)) {
        if (unset.includes(to)) {
          throw new SchemaLensError(
            'field-collision',
            `Unset collision renaming "${from}" to "${to}".`
          );
        }
        unset = unset.map((k) => (k === from ? to : k));
      }
      if (Object.hasOwn(add, from)) {
        if (Object.hasOwn(add, to)) {
          throw new SchemaLensError(
            'field-collision',
            `Set-add collision renaming "${from}" to "${to}".`
          );
        }
        add[to] = add[from];
        delete add[from];
      }
      if (Object.hasOwn(remove, from)) {
        if (Object.hasOwn(remove, to)) {
          throw new SchemaLensError(
            'field-collision',
            `Set-remove collision renaming "${from}" to "${to}".`
          );
        }
        remove[to] = remove[from];
        delete remove[from];
      }
      if (Object.hasOwn(increment, from)) {
        if (Object.hasOwn(increment, to)) {
          throw new SchemaLensError(
            'field-collision',
            `Counter-increment collision renaming "${from}" to "${to}".`
          );
        }
        increment[to] = increment[from];
        delete increment[from];
      }
      break;
    }

    case 'default-field': {
      if (stage.target.kind !== kind) break;
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        break;
      }
      const matches =
        kind === 'record' ||
        (stage.target.kind === 'element' &&
          elementMatches(stage.target.elements, elementOrSetName));

      if (stage.direction === 'forward') {
        if (matches && unset.includes(stage.field)) {
          unset = unset.filter((k) => k !== stage.field);
          if (stage.backward !== 'strip') {
            set[stage.field] = cloneJson(stage.value);
          }
        }
      } else if (matches) {
        if (stage.backward === 'strip') {
          delete set[stage.field];
          unset = unset.filter((k) => k !== stage.field);
          delete add[stage.field];
          delete remove[stage.field];
          delete increment[stage.field];
        } else if (
          stage.backward === 'elide-default' &&
          Object.hasOwn(set, stage.field) &&
          jsonEqual(set[stage.field], stage.value)
        ) {
          delete set[stage.field];
          if (!unset.includes(stage.field)) unset.push(stage.field);
        }
      }
      break;
    }

    case 'convert-value': {
      if (stage.target.kind !== kind) break;
      if (
        kind === 'element' &&
        stage.target.kind === 'element' &&
        !elementMatches(stage.target.elements, elementOrSetName)
      ) {
        break;
      }
      if (
        kind === 'record' &&
        stage.target.kind === 'record' &&
        stage.target.recordSet !== elementOrSetName
      ) {
        break;
      }
      const { field } = stage;

      if (Object.hasOwn(set, field)) {
        const rawVal = set[field];

        set[field] =
          stage.set && Array.isArray(rawVal)
            ? rawVal.map((item) =>
                runConverter(
                  stage.forward,
                  item,
                  `${elementOrSetName ?? 'mark'}.${field}[]`
                )
              )
            : runConverter(
                stage.forward,
                rawVal,
                `${elementOrSetName ?? 'mark'}.${field}`
              );
      }
      if (stage.set && Object.hasOwn(add, field)) {
        add[field] = add[field].map((item) =>
          runConverter(
            stage.forward,
            item,
            `${elementOrSetName ?? 'mark'}.${field}[]`
          )
        );
      }
      if (stage.set && Object.hasOwn(remove, field)) {
        remove[field] = remove[field].map((item) =>
          runConverter(
            stage.forward,
            item,
            `${elementOrSetName ?? 'mark'}.${field}[]`
          )
        );
      }
      break;
    }

    default: {
      break;
    }
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(increment).length > 0 ? { increment } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};

const isDescendantOfHiddenWrapperSibling = (
  index: OverlayNodeIndex,
  id: string,
  stage: Extract<InternalSchemaLensStage, { kind: 'wrap-node' }>
): boolean => {
  let cursor = index.get(id);

  while (cursor) {
    if (cursor.parentId !== null) {
      const parent = index.get(cursor.parentId);

      if (parent && parent.type === stage.wrapper) {
        return cursor.type !== stage.element;
      }
    }
    cursor = cursor.parentId ? index.get(cursor.parentId) : null;
  }

  return false;
};

const findWrappedChildIds = (
  index: OverlayNodeIndex,
  wrapperId: string,
  elementType: string
): readonly string[] => {
  const wrapperInfo = index.get(wrapperId);

  if (!wrapperInfo) return [];
  const matching: string[] = [];

  for (const cid of wrapperInfo.childIds) {
    const child = index.get(cid);

    if (child && child.type === elementType) matching.push(cid);
  }

  return matching;
};

const findUniqueWrappedChildId = (
  index: OverlayNodeIndex,
  wrapperId: string,
  elementType: string
): string => {
  const matching = findWrappedChildIds(index, wrapperId, elementType);

  if (matching.length !== 1) {
    throw new SchemaLensError(
      'unwrap-mismatch',
      `Expected 1 "${elementType}" child inside wrapper "${wrapperId}", found ${matching.length}.`
    );
  }

  return matching[0];
};

const placeForNodeAfter = (
  index: OverlayNodeIndex,
  nodeId: string
): V4Place => {
  const info = index.get(nodeId);

  if (!info) {
    throw new SchemaLensError(
      'invalid-target',
      `Missing node "${nodeId}" when computing placement.`
    );
  }
  const siblingIdx = index.childIndex(nodeId);

  if (info.parentId === null) {
    return { index: siblingIdx + 1, root: info.root };
  }

  return { id: info.parentId, index: siblingIdx + 1 };
};

const placeForWrapperInTarget = (
  srcIndex: OverlayNodeIndex,
  tgtIndex: OverlayNodeIndex,
  wrapperId: string,
  stage: Extract<InternalSchemaLensStage, { kind: 'wrap-node' }>,
  excludeId?: string,
  destIndex?: number
): Readonly<{
  destParentId: string | null;
  destRoot: string;
  desiredIndex: number;
  place: V4Place;
}> | null => {
  const destWrapper = srcIndex.get(wrapperId);

  if (!destWrapper || destWrapper.type !== stage.wrapper) return null;
  const destParentId = destWrapper.parentId;
  const destRoot = destWrapper.root;
  const destSiblings =
    destParentId === null
      ? srcIndex.rootList(destRoot)
      : (srcIndex.get(destParentId)?.childIds ?? []);
  const wrapperIdx = destSiblings.indexOf(wrapperId);
  const tgtParentSiblings =
    destParentId === null
      ? tgtIndex.rootList(destRoot)
      : (tgtIndex.get(destParentId)?.childIds ?? []);

  let anchorId: string | null = null;
  const existingInDest = findWrappedChildIds(
    srcIndex,
    wrapperId,
    stage.element
  ).filter((cid) => cid !== excludeId);

  if (
    existingInDest.length > 0 &&
    destIndex !== undefined &&
    destIndex > srcIndex.childIndex(existingInDest[0])
  ) {
    anchorId = existingInDest.at(-1) ?? null;
  } else {
    for (let s = wrapperIdx - 1; s >= 0; s -= 1) {
      const sibId = destSiblings[s];
      const sib = srcIndex.get(sibId);

      if (!sib) continue;
      if (sib.type === stage.wrapper) {
        const inner = findWrappedChildIds(
          srcIndex,
          sibId,
          stage.element
        ).filter((cid) => cid !== excludeId);

        if (inner.length > 0) {
          anchorId = inner.at(-1) ?? null;
          break;
        }
      } else if (sibId !== excludeId && tgtIndex.has(sibId)) {
        anchorId = sibId;
        break;
      }
    }
  }

  const withoutExcluded =
    excludeId !== undefined
      ? tgtParentSiblings.filter((cid) => cid !== excludeId)
      : tgtParentSiblings;
  const desiredIndex =
    anchorId !== null ? withoutExcluded.indexOf(anchorId) + 1 : 0;
  const place: V4Place =
    destParentId === null
      ? { index: desiredIndex, root: destRoot }
      : { id: destParentId, index: desiredIndex };

  return { desiredIndex, destParentId, destRoot, place };
};

const hasOwnElementProp = (
  props: Readonly<Record<string, unknown>> | undefined,
  key: string
): boolean =>
  props !== undefined &&
  !RESERVED_ELEMENT_KEYS.has(key) &&
  Object.hasOwn(props, key);

const buildSelectorCrossingDelta = (
  stage: InternalSchemaLensStage,
  beforeType: string | null,
  afterType: string | null,
  beforeSrcProps: Readonly<Record<string, unknown>> | undefined,
  deltaSet: Readonly<Record<string, unknown>> | undefined,
  deltaUnset: readonly string[] | undefined
): V4PropDelta => {
  if (beforeType === afterType) return {};
  const set: JsonRecord = {};
  const unset: string[] = [];
  const explicitlySet = (k: string) =>
    deltaSet !== undefined && Object.hasOwn(deltaSet, k);
  const explicitlyUnset = (k: string) =>
    deltaUnset !== undefined && deltaUnset.includes(k);

  if (stage.kind === 'rename-field' && stage.target.kind === 'element') {
    const beforeMatched = elementMatches(stage.target.elements, beforeType);
    const afterMatched = elementMatches(stage.target.elements, afterType);

    if (!beforeMatched && afterMatched) {
      const hasPreFrom =
        beforeSrcProps !== undefined &&
        hasOwnElementProp(beforeSrcProps, stage.from);
      const carriesFrom =
        explicitlySet(stage.from) ||
        (hasPreFrom && !explicitlyUnset(stage.from));

      if (
        carriesFrom &&
        beforeSrcProps !== undefined &&
        hasOwnElementProp(beforeSrcProps, stage.to) &&
        !explicitlyUnset(stage.to)
      ) {
        throw new SchemaLensError(
          'field-collision',
          `Cannot rename field "${stage.from}" to existing "${stage.to}" on type transition.`
        );
      }
      if (hasPreFrom && beforeSrcProps !== undefined) {
        if (!explicitlySet(stage.from) && !explicitlyUnset(stage.from)) {
          set[stage.to] = cloneJson(beforeSrcProps[stage.from]);
        }
        unset.push(stage.from);
      }
    } else if (
      beforeMatched &&
      !afterMatched &&
      beforeSrcProps !== undefined &&
      hasOwnElementProp(beforeSrcProps, stage.from)
    ) {
      if (!explicitlySet(stage.from) && !explicitlyUnset(stage.from)) {
        set[stage.from] = cloneJson(beforeSrcProps[stage.from]);
      }
      if (!explicitlySet(stage.to)) {
        unset.push(stage.to);
      }
    }
  } else if (
    stage.kind === 'convert-value' &&
    stage.target.kind === 'element'
  ) {
    const beforeMatched = elementMatches(stage.target.elements, beforeType);
    const afterMatched = elementMatches(stage.target.elements, afterType);

    if (
      beforeMatched !== afterMatched &&
      beforeSrcProps !== undefined &&
      hasOwnElementProp(beforeSrcProps, stage.field) &&
      !explicitlySet(stage.field) &&
      !explicitlyUnset(stage.field)
    ) {
      const rawVal = beforeSrcProps[stage.field];

      set[stage.field] = afterMatched
        ? runConverter(
            stage.forward,
            rawVal,
            `${String(afterType)}.${stage.field}`
          )
        : cloneJson(rawVal);
    }
  } else if (
    stage.kind === 'default-field' &&
    stage.target.kind === 'element'
  ) {
    const beforeMatched = elementMatches(stage.target.elements, beforeType);
    const afterMatched = elementMatches(stage.target.elements, afterType);

    if (stage.direction === 'forward') {
      if (
        !beforeMatched &&
        afterMatched &&
        !hasOwnElementProp(beforeSrcProps, stage.field) &&
        !explicitlySet(stage.field)
      ) {
        set[stage.field] = cloneJson(stage.value);
      } else if (
        beforeMatched &&
        !afterMatched &&
        !hasOwnElementProp(beforeSrcProps, stage.field) &&
        !explicitlySet(stage.field)
      ) {
        unset.push(stage.field);
      }
    } else if (!beforeMatched && afterMatched) {
      const effectiveVal =
        deltaSet !== undefined && Object.hasOwn(deltaSet, stage.field)
          ? deltaSet[stage.field]
          : beforeSrcProps !== undefined &&
              hasOwnElementProp(beforeSrcProps, stage.field)
            ? beforeSrcProps[stage.field]
            : undefined;

      if (
        effectiveVal !== undefined &&
        !explicitlyUnset(stage.field) &&
        (stage.backward === 'strip' ||
          (stage.backward === 'elide-default' &&
            jsonEqual(effectiveVal, stage.value)))
      ) {
        unset.push(stage.field);
      }
    } else if (
      beforeMatched &&
      !afterMatched &&
      beforeSrcProps !== undefined &&
      hasOwnElementProp(beforeSrcProps, stage.field) &&
      !explicitlySet(stage.field) &&
      !explicitlyUnset(stage.field)
    ) {
      const val = beforeSrcProps[stage.field];

      if (
        stage.backward === 'strip' ||
        (stage.backward === 'elide-default' && jsonEqual(val, stage.value))
      ) {
        set[stage.field] = cloneJson(val);
      }
    }
  }

  return {
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};

const mergePropDeltas = <TDelta extends V4RecordPropDelta>(
  base: TDelta,
  extra: V4PropDelta
): TDelta => {
  if (isEmptyPropDelta(extra)) return base;
  const set: JsonRecord = { ...base.set, ...extra.set };
  const unset = [...(base.unset ?? [])];

  if (extra.unset) {
    for (const k of extra.unset) {
      delete set[k];
      if (!unset.includes(k)) unset.push(k);
    }
  }
  if (extra.set) {
    for (const k of Object.keys(extra.set)) {
      const idx = unset.indexOf(k);

      if (idx !== -1) unset.splice(idx, 1);
    }
  }

  return {
    ...(base.add && Object.keys(base.add).length > 0 ? { add: base.add } : {}),
    ...(base.increment && Object.keys(base.increment).length > 0
      ? { increment: base.increment }
      : {}),
    ...(base.remove && Object.keys(base.remove).length > 0
      ? { remove: base.remove }
      : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  } as TDelta;
};

const translateStepOneStage = (
  step: V4Step,
  stage: InternalSchemaLensStage,
  srcIndex: OverlayNodeIndex,
  tgtIndex: OverlayNodeIndex,
  targetBaseDoc: JsonEditorValue | undefined,
  synthesizedWrapperIds: Set<string>,
  pendingEmptyWrappers: Set<string>
): readonly V4Step[] => {
  switch (step.op) {
    case 'insert_text': {
      if (
        stage.kind === 'wrap-node' &&
        stage.direction === 'unwrap' &&
        isDescendantOfHiddenWrapperSibling(srcIndex, step.target, stage)
      ) {
        return [];
      }
      if (!step.marks) return [step];
      const nextMarks = translateObjectPropsStage(
        step.marks,
        stage,
        'mark',
        null
      );

      return [
        {
          ...step,
          ...(Object.keys(nextMarks).length > 0 ? { marks: nextMarks } : {}),
        },
      ];
    }

    case 'delete_text': {
      if (
        stage.kind === 'wrap-node' &&
        stage.direction === 'unwrap' &&
        isDescendantOfHiddenWrapperSibling(srcIndex, step.target, stage)
      ) {
        return [];
      }

      return [step];
    }

    case 'format_text': {
      if (
        stage.kind === 'wrap-node' &&
        stage.direction === 'unwrap' &&
        isDescendantOfHiddenWrapperSibling(srcIndex, step.target, stage)
      ) {
        return [];
      }
      const nextDelta = translatePropDeltaOneStage(step, stage, 'mark', null);

      if (isEmptyRecordPropDelta(nextDelta)) return [];

      return [
        {
          ...nextDelta,
          length: step.length,
          offset: step.offset,
          op: 'format_text',
          target: step.target,
        },
      ];
    }

    case 'insert_node': {
      let targetPlace = step.to;

      if (stage.kind === 'wrap-node' && stage.direction === 'unwrap') {
        if ('id' in step.to) {
          const dest = srcIndex.get(step.to.id);

          if (
            dest &&
            (dest.type === stage.wrapper ||
              isDescendantOfHiddenWrapperSibling(srcIndex, step.to.id, stage))
          ) {
            // Inserting a non-element sibling (e.g. figcaption) inside a wrapper is invisible in v1.
            if (
              dest.type === stage.wrapper &&
              step.node.type !== stage.element
            ) {
              return [];
            }
            if (
              isDescendantOfHiddenWrapperSibling(srcIndex, step.to.id, stage)
            ) {
              return [];
            }
            if (
              dest.type === stage.wrapper &&
              step.node.type === stage.element
            ) {
              pendingEmptyWrappers.add(step.to.id);
              const mapped = placeForWrapperInTarget(
                srcIndex,
                tgtIndex,
                step.to.id,
                stage,
                undefined,
                'index' in step.to ? step.to.index : undefined
              );

              if (mapped) {
                targetPlace = mapped.place;
              }
            }
          }
        }

        // An empty wrapper shell inserted before a subsequent move_node (e.g. split_node of a wrapped block)
        // is deferred and verified at the end of the stage.
        if (step.node.type === stage.wrapper) {
          const matchingChildren = step.node.children.filter(
            (child) => isElementNode(child) && child.type === stage.element
          );

          if (matchingChildren.length === 0) {
            if (typeof step.node.id === 'string' && step.node.id.length > 0) {
              pendingEmptyWrappers.add(step.node.id);
            }

            return [];
          }
        }
      }

      const existingIds = new Set<string>();

      if (stage.kind === 'wrap-node' && stage.direction === 'wrap') {
        // Check against live target overlay IDs via collision guard inside helper.
        const checkWrapIds = (n: JsonNode): void => {
          if (!isElementNode(n)) return;
          if (n.type === stage.element && typeof n.id === 'string') {
            const wId = deriveSchemaLensWrapperId(stage.wrapper, n.id);

            if (tgtIndex.has(wId)) {
              throw new SchemaLensError(
                'id-collision',
                `wrapNode derived wrapper id "${wId}" collides with an existing element id.`
              );
            }
          }
          for (const c of n.children) checkWrapIds(c);
        };

        checkWrapIds(step.node);
      }

      const nextNode = translateNodeOneStage(
        step.node,
        stage,
        existingIds,
        synthesizedWrapperIds
      ) as JsonElementNode;

      return [{ node: nextNode, op: 'insert_node', to: targetPlace }];
    }

    case 'remove_node': {
      if (stage.kind === 'wrap-node') {
        const srcInfo = srcIndex.get(step.id);

        if (stage.direction === 'wrap') {
          if (srcInfo && srcInfo.type === stage.element) {
            const tgtInfo = tgtIndex.get(step.id);
            const wrapperId =
              tgtInfo?.parentId &&
              tgtIndex.get(tgtInfo.parentId)?.type === stage.wrapper
                ? tgtInfo.parentId
                : deriveSchemaLensWrapperId(stage.wrapper, step.id);

            return [{ id: wrapperId, op: 'remove_node' }];
          }
        } else {
          if (srcInfo && srcInfo.type === stage.wrapper) {
            const matching = findWrappedChildIds(
              srcIndex,
              step.id,
              stage.element
            );

            if (matching.length === 0) {
              pendingEmptyWrappers.delete(step.id);

              return [];
            }
            if (matching.length !== 1) {
              throw new SchemaLensError(
                'unwrap-mismatch',
                `Expected 1 "${stage.element}" child inside wrapper "${step.id}", found ${matching.length}.`
              );
            }

            return [{ id: matching[0], op: 'remove_node' }];
          }
          if (isDescendantOfHiddenWrapperSibling(srcIndex, step.id, stage)) {
            return [];
          }
          if (
            srcInfo?.parentId &&
            srcIndex.get(srcInfo.parentId)?.type === stage.wrapper
          ) {
            pendingEmptyWrappers.add(srcInfo.parentId);
          }
        }
      }

      return [step];
    }

    case 'move_node': {
      if (stage.kind === 'wrap-node') {
        const srcInfo = srcIndex.get(step.id);

        if (stage.direction === 'wrap') {
          if (srcInfo && srcInfo.type === stage.element) {
            const tgtInfo = tgtIndex.get(step.id);
            const wrapperId =
              tgtInfo?.parentId &&
              tgtIndex.get(tgtInfo.parentId)?.type === stage.wrapper
                ? tgtInfo.parentId
                : deriveSchemaLensWrapperId(stage.wrapper, step.id);

            return [{ id: wrapperId, op: 'move_node', to: step.to }];
          }
        } else {
          if (srcInfo && srcInfo.type === stage.wrapper) {
            const matching = findWrappedChildIds(
              srcIndex,
              step.id,
              stage.element
            );

            if (matching.length === 0) return [];
            if (matching.length !== 1) {
              throw new SchemaLensError(
                'unwrap-mismatch',
                `Expected 1 "${stage.element}" child inside wrapper "${step.id}", found ${matching.length}.`
              );
            }

            return [{ id: matching[0], op: 'move_node', to: step.to }];
          }
          if (
            srcInfo?.parentId &&
            srcIndex.get(srcInfo.parentId)?.type === stage.wrapper
          ) {
            pendingEmptyWrappers.add(srcInfo.parentId);
          }
          if ('id' in step.to) {
            const destWrapper = srcIndex.get(step.to.id);

            if (destWrapper && destWrapper.type === stage.wrapper) {
              pendingEmptyWrappers.add(step.to.id);
              if (!srcInfo || srcInfo.type !== stage.element) {
                return [];
              }
              const mapped = placeForWrapperInTarget(
                srcIndex,
                tgtIndex,
                step.to.id,
                stage,
                step.id,
                'index' in step.to ? step.to.index : undefined
              );

              if (!mapped) return [];
              const curTgtInfo = tgtIndex.get(step.id);
              const curTgtIdx = tgtIndex.childIndex(step.id);

              if (
                curTgtInfo &&
                curTgtInfo.root === mapped.destRoot &&
                curTgtInfo.parentId === mapped.destParentId &&
                curTgtIdx === mapped.desiredIndex
              ) {
                return [];
              }

              return [{ id: step.id, op: 'move_node', to: mapped.place }];
            }
          }
          if (isDescendantOfHiddenWrapperSibling(srcIndex, step.id, stage)) {
            return [];
          }
          if (
            srcInfo?.parentId &&
            srcIndex.get(srcInfo.parentId)?.type === stage.wrapper
          ) {
            pendingEmptyWrappers.add(srcInfo.parentId);
          }
        }
      }

      return [step];
    }

    case 'set_props': {
      const srcInfo = srcIndex.get(step.id);
      const beforeType = srcInfo?.type ?? null;
      const rawNextType =
        step.set && typeof step.set.type === 'string'
          ? step.set.type
          : beforeType;

      if (stage.kind === 'wrap-node') {
        if (stage.direction === 'wrap') {
          const wasWrapped = beforeType === stage.element;
          const willBeWrapped = rawNextType === stage.element;

          if (wasWrapped !== willBeWrapped) {
            throw new SchemaLensError(
              'invalid-target',
              `Cannot change element "${step.id}" type across wrapNode boundary ("${String(beforeType)}" -> "${String(rawNextType)}") via set_props.`
            );
          }

          return [step];
        }
        if (
          beforeType === stage.wrapper ||
          isDescendantOfHiddenWrapperSibling(srcIndex, step.id, stage)
        ) {
          return [];
        }

        return [step];
      }

      let effectiveType = rawNextType;

      if (stage.kind === 'rename-element' && effectiveType === stage.from) {
        effectiveType = stage.to;
      }

      const baseDelta = translatePropDeltaOneStage(
        step,
        stage,
        'element',
        effectiveType
      );
      const crossingDelta = buildSelectorCrossingDelta(
        stage,
        beforeType,
        rawNextType,
        srcInfo?.props,
        step.set,
        step.unset
      );
      const nextDelta = mergePropDeltas(baseDelta, crossingDelta);

      if (isEmptyRecordPropDelta(nextDelta)) return [];

      return [{ ...nextDelta, id: step.id, op: 'set_props' }];
    }

    case 'split_node': {
      const srcInfo = srcIndex.get(step.id);
      const beforeType = srcInfo?.type ?? null;
      const nextRightType =
        step.props && typeof step.props.type === 'string'
          ? step.props.type
          : beforeType;

      if (stage.kind === 'wrap-node') {
        if (stage.direction === 'unwrap') {
          if (
            beforeType === stage.wrapper ||
            isDescendantOfHiddenWrapperSibling(srcIndex, step.id, stage)
          ) {
            return [];
          }

          return [step];
        }

        // Wrapping a split of a wrapped element or splitting a non-wrapped element into a wrapped type.
        if (beforeType === stage.element) {
          const tgtInfo = tgtIndex.get(step.id);
          const parentWrapperId =
            tgtInfo?.parentId &&
            tgtIndex.get(tgtInfo.parentId)?.type === stage.wrapper
              ? tgtInfo.parentId
              : null;

          if (!parentWrapperId) return [step];
          const afterWrapper = placeForNodeAfter(tgtIndex, parentWrapperId);

          if (nextRightType === stage.element) {
            const newWrapperId = deriveSchemaLensWrapperId(
              stage.wrapper,
              step.newId
            );

            if (tgtIndex.has(newWrapperId)) {
              throw new SchemaLensError(
                'id-collision',
                `wrapNode split wrapper id "${newWrapperId}" collides with an existing element id.`
              );
            }
            synthesizedWrapperIds.add(newWrapperId);

            return [
              step,
              {
                node: {
                  ...cloneJson(stage.wrapperProps),
                  children: [],
                  id: newWrapperId,
                  type: stage.wrapper,
                },
                op: 'insert_node',
                to: afterWrapper,
              },
              {
                id: step.newId,
                op: 'move_node',
                to: { id: newWrapperId, index: 0 },
              },
            ];
          }

          // Split into a non-wrapped sibling type: move the new sibling right after the wrapper.
          return [
            step,
            {
              id: step.newId,
              op: 'move_node',
              to: afterWrapper,
            },
          ];
        }

        if (nextRightType === stage.element) {
          const newWrapperId = deriveSchemaLensWrapperId(
            stage.wrapper,
            step.newId
          );

          if (tgtIndex.has(newWrapperId)) {
            throw new SchemaLensError(
              'id-collision',
              `wrapNode split wrapper id "${newWrapperId}" collides with an existing element id.`
            );
          }
          synthesizedWrapperIds.add(newWrapperId);
          const afterOriginal = placeForNodeAfter(tgtIndex, step.id);

          return [
            step,
            {
              node: {
                ...cloneJson(stage.wrapperProps),
                children: [],
                id: newWrapperId,
                type: stage.wrapper,
              },
              op: 'insert_node',
              to: afterOriginal,
            },
            {
              id: step.newId,
              op: 'move_node',
              to: { id: newWrapperId, index: 0 },
            },
          ];
        }

        return [step];
      }

      let nextProps = step.props ? cloneJson(step.props) : undefined;
      let effectiveRightType = nextRightType;

      if (stage.kind === 'rename-element') {
        if (nextProps && nextProps.type === stage.from) {
          nextProps.type = stage.to;
        }
        if (effectiveRightType === stage.from) {
          effectiveRightType = stage.to;
        }
      }

      let translatedSplitUnset: readonly string[] = [];

      if (nextProps) {
        const { type: propType, ...restProps } = nextProps;
        // Translate only explicitly provided sparse props without injecting defaultField
        // over inherited targetBase values when the type did not enter the selector.
        const translatedDelta = translatePropDeltaOneStage(
          { set: restProps },
          stage,
          'element',
          effectiveRightType
        );

        translatedSplitUnset = translatedDelta.unset ?? [];
        nextProps = {
          ...translatedDelta.set,
          ...(propType !== undefined ? { type: propType } : {}),
        };
      }

      const crossingDelta = buildSelectorCrossingDelta(
        stage,
        beforeType,
        nextRightType,
        srcInfo?.props,
        step.props,
        undefined
      );

      if (crossingDelta.set) {
        nextProps = { ...nextProps, ...crossingDelta.set };
      }

      const splitUnset = [
        ...new Set([...translatedSplitUnset, ...(crossingDelta.unset ?? [])]),
      ];

      const splitOut: V4Step[] = [
        {
          at: step.at,
          id: step.id,
          newId: step.newId,
          op: 'split_node',
          ...(nextProps && Object.keys(nextProps).length > 0
            ? { props: nextProps }
            : {}),
        },
      ];

      if (splitUnset.length > 0) {
        splitOut.push({
          id: step.newId,
          op: 'set_props',
          unset: splitUnset,
        });
      }

      return splitOut;
    }

    case 'join_nodes': {
      if (stage.kind === 'wrap-node') {
        if (stage.direction === 'unwrap') {
          const srcInfo = srcIndex.get(step.source);

          if (
            srcInfo?.type === stage.wrapper ||
            isDescendantOfHiddenWrapperSibling(srcIndex, step.source, stage)
          ) {
            return [];
          }

          return [step];
        }

        const tgtTarget = tgtIndex.get(step.target);
        const tgtSource = tgtIndex.get(step.source);
        const targetWrapper =
          tgtTarget?.parentId &&
          tgtIndex.get(tgtTarget.parentId)?.type === stage.wrapper
            ? tgtTarget.parentId
            : null;
        const sourceWrapper =
          tgtSource?.parentId &&
          tgtIndex.get(tgtSource.parentId)?.type === stage.wrapper
            ? tgtSource.parentId
            : null;

        if (targetWrapper !== sourceWrapper) {
          const steps: V4Step[] = [];

          if (targetWrapper !== null) {
            const targetIdx = tgtIndex.childIndex(step.target);

            steps.push({
              id: step.source,
              op: 'move_node',
              to: { id: targetWrapper, index: targetIdx + 1 },
            });
          } else {
            const afterTarget = placeForNodeAfter(tgtIndex, step.target);

            steps.push({
              id: step.source,
              op: 'move_node',
              to: afterTarget,
            });
          }
          steps.push(step);
          if (sourceWrapper !== null) {
            const remainingElements = findWrappedChildIds(
              tgtIndex,
              sourceWrapper,
              stage.element
            ).filter((cid) => cid !== step.source);

            if (remainingElements.length === 0) {
              const wrapperInfo = tgtIndex.get(sourceWrapper);

              if (targetWrapper !== null && wrapperInfo) {
                let appendIndex =
                  tgtIndex.get(targetWrapper)?.childIds.length ?? 0;

                for (const siblingId of wrapperInfo.childIds) {
                  if (siblingId === step.source) continue;
                  steps.push({
                    id: siblingId,
                    op: 'move_node',
                    to: { id: targetWrapper, index: appendIndex },
                  });
                  appendIndex += 1;
                }
              }
              steps.push({ id: sourceWrapper, op: 'remove_node' });
            }
          }

          return steps;
        }
      }

      return [step];
    }

    case 'wrap_inline': {
      if (stage.kind === 'wrap-node') {
        if (stage.direction === 'wrap' && step.node.type === stage.element) {
          throw new SchemaLensError(
            'invalid-target',
            `wrapNode cannot wrap inline element "${stage.element}".`
          );
        }
        if (
          stage.direction === 'unwrap' &&
          isDescendantOfHiddenWrapperSibling(srcIndex, step.target, stage)
        ) {
          return [];
        }

        return [step];
      }
      const nextNode = translateNodeOneStage(
        step.node,
        stage,
        new Set<string>()
      ) as JsonElementNode;

      return [
        {
          length: step.length,
          node: nextNode,
          offset: step.offset,
          op: 'wrap_inline',
          target: step.target,
        },
      ];
    }

    case 'unwrap_inline': {
      if (stage.kind === 'wrap-node') {
        if (
          stage.direction === 'wrap' &&
          srcIndex.get(step.id)?.type === stage.element
        ) {
          throw new SchemaLensError(
            'invalid-target',
            `wrapNode cannot unwrap inline element "${stage.element}".`
          );
        }
        if (
          stage.direction === 'unwrap' &&
          isDescendantOfHiddenWrapperSibling(srcIndex, step.parent, stage)
        ) {
          return [];
        }
      }

      return [step];
    }

    case 'create_root':
    case 'delete_root': {
      return [step];
    }

    case 'patch_record': {
      return translateRecordStepOneStage(step, stage, targetBaseDoc);
    }

    default: {
      return [step];
    }
  }
};

const translateRecordStepOneStage = (
  step: V4RecordStep,
  stage: InternalSchemaLensStage,
  targetBaseDoc: JsonEditorValue | undefined
): readonly V4Step[] => {
  let nextRecordSet = step.recordSet;

  if (stage.kind === 'rename-record-set') {
    if (step.recordSet === stage.to) {
      throw new SchemaLensError(
        'field-collision',
        `Cannot rename record set "${stage.from}" to existing "${stage.to}".`
      );
    }
    if (step.recordSet === stage.from) nextRecordSet = stage.to;
  }

  const targetMetaFields = readTargetRecordMetaFields(
    targetBaseDoc,
    nextRecordSet,
    step.id
  );
  const targetExisting = readTargetRecordObject(
    targetBaseDoc,
    nextRecordSet,
    step.id
  );

  if (step.action === 'put') {
    const nextRecord = translateObjectPropsStage(
      step.record,
      stage,
      'record',
      step.recordSet,
      targetExisting
    );
    let nextFieldWriteIds = translateRecordFieldsRecord(
      step.fieldWriteIds,
      stage,
      step.recordSet
    );

    // If defaultField(strip) forward preserved a target-only field from targetBase,
    // also preserve its existing fieldWriteId so concurrent field OCC remains accurate.
    if (
      stage.kind === 'default-field' &&
      stage.direction === 'forward' &&
      stage.backward === 'strip' &&
      stage.target.kind === 'record' &&
      stage.target.recordSet === step.recordSet &&
      nextFieldWriteIds &&
      targetMetaFields
    ) {
      const merged = { ...nextFieldWriteIds };

      for (const [k, v] of Object.entries(targetMetaFields)) {
        const member = parseRecordSetMemberKey(k);
        const fName = member ? member.field : k;

        if (fName === stage.field && !Object.hasOwn(merged, k)) {
          merged[k] = v;
        }
      }
      nextFieldWriteIds = merged;
    }

    const nextExpectedWriteId = translateCompositeWriteId(
      step.expectedWriteId,
      stage,
      step.recordSet,
      targetMetaFields
    );

    return [
      {
        action: 'put',
        ...(nextExpectedWriteId !== undefined
          ? { expectedWriteId: nextExpectedWriteId }
          : {}),
        ...(nextFieldWriteIds ? { fieldWriteIds: nextFieldWriteIds } : {}),
        id: step.id,
        op: 'patch_record',
        record: nextRecord,
        recordSet: nextRecordSet,
        writeId: step.writeId,
      },
    ];
  }

  if (step.action === 'patch') {
    const nextDelta = translatePropDeltaOneStage(
      step.delta,
      stage,
      'record',
      step.recordSet
    );

    if (isEmptyRecordPropDelta(nextDelta)) return [];

    const nextExpectedWriteIds = translateExpectedWriteIdsMap(
      step.expectedWriteIds,
      stage,
      step.recordSet
    );

    return [
      {
        action: 'patch',
        delta: nextDelta,
        ...(nextExpectedWriteIds
          ? { expectedWriteIds: nextExpectedWriteIds }
          : {}),
        id: step.id,
        op: 'patch_record',
        recordSet: nextRecordSet,
        writeId: step.writeId,
      },
    ];
  }

  // action === 'drop'
  const nextExpectedWriteId = translateCompositeWriteId(
    step.expectedWriteId,
    stage,
    step.recordSet,
    targetMetaFields
  );

  return [
    {
      action: 'drop',
      ...(nextExpectedWriteId !== undefined
        ? { expectedWriteId: nextExpectedWriteId }
        : {}),
      id: step.id,
      op: 'patch_record',
      recordSet: nextRecordSet,
      writeId: step.writeId,
    },
  ];
};

const translateLegacyRecordOpsOneStage = (
  records: RecordOpsJson | undefined,
  stage: InternalSchemaLensStage,
  targetBaseDoc: JsonEditorValue | undefined
): RecordOpsJson | undefined => {
  if (!records) return undefined;
  const out: Record<string, Record<string, string | null>> = {};

  for (const [setName, entries] of Object.entries(records)) {
    if (setName === V4_RECORD_META_SET) {
      const nextMeta: Record<string, string | null> = {};

      for (const [metaKey, rawMeta] of Object.entries(entries)) {
        const parsedKey = parseRecordMetaKey(metaKey);

        if (!parsedKey) {
          nextMeta[metaKey] = rawMeta;
          continue;
        }
        const targetSet =
          stage.kind === 'rename-record-set' &&
          parsedKey.recordSet === stage.from
            ? stage.to
            : parsedKey.recordSet;
        const nextMetaKey = recordMetaKey(targetSet, parsedKey.id);

        if (rawMeta === null) {
          nextMeta[nextMetaKey] = null;
          continue;
        }
        let nextRaw = rawMeta;

        try {
          const parsedMeta: unknown = JSON.parse(rawMeta);

          if (
            isRecord(parsedMeta) &&
            typeof parsedMeta.baseWriteId === 'string'
          ) {
            const nextFields = translateRecordFieldsRecord(
              isRecord(parsedMeta.fields)
                ? (parsedMeta.fields as Readonly<Record<string, string>>)
                : undefined,
              stage,
              parsedKey.recordSet
            );

            nextRaw = canonicalRecordJson(
              nextFields
                ? { baseWriteId: parsedMeta.baseWriteId, fields: nextFields }
                : { baseWriteId: parsedMeta.baseWriteId }
            );
          }
        } catch {
          // Keep opaque metadata intact.
        }
        nextMeta[nextMetaKey] = nextRaw;
      }

      if (Object.keys(nextMeta).length > 0) {
        out[V4_RECORD_META_SET] = nextMeta;
      }
      continue;
    }

    let nextSetName = setName;

    if (stage.kind === 'rename-record-set') {
      if (setName === stage.to) {
        throw new SchemaLensError(
          'field-collision',
          `Cannot rename record set "${stage.from}" to existing "${stage.to}".`
        );
      }
      if (setName === stage.from) nextSetName = stage.to;
    }

    const nextEntries: Record<string, string | null> = {};

    for (const [id, raw] of Object.entries(entries)) {
      if (raw === null) {
        nextEntries[id] = null;
      } else {
        const targetExisting = readTargetRecordObject(
          targetBaseDoc,
          nextSetName,
          id
        );

        nextEntries[id] = translateRecordStringOneStage(
          raw,
          setName,
          stage,
          targetExisting
        );
      }
    }
    if (Object.hasOwn(out, nextSetName)) {
      throw new SchemaLensError(
        'field-collision',
        `Legacy record ops collision on "${nextSetName}".`
      );
    }
    out[nextSetName] = nextEntries;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

/** Detailed internal result exposing wrapper IDs synthesized by `wrapNode` for `checkV4Admission`. */
export type TranslatedSchemaLensChange = Readonly<{
  change: DocumentChange;
  synthesizedWrapperIds: ReadonlySet<string>;
}>;

/**
 * Translates a V4 `DocumentChange` through a `SchemaLens`, also returning any
 * synthetic `wrapNode` wrapper IDs introduced so `SyncServer` can authorize
 * them in `checkV4Admission`.
 */
export const translateDocumentChangeWithSchemaLensDetailed = (
  options: TranslateDocumentChangeWithSchemaLensOptions
): TranslatedSchemaLensChange => {
  const internal = unwrapSchemaLens(options.lens);
  const { stages } = internal;
  const synthesizedWrapperIds = new Set<string>();

  if (options.change.empty || stages.length === 0) {
    return { change: options.change, synthesizedWrapperIds };
  }

  const initialSteps = getV4Steps(options.change) ?? [];
  const initialRecords = options.change.toJSON().records;

  // Build per-stage intermediate base snapshots only when needed.
  // For a single stage (common case), zero full-document translation occurs!
  const stageCount = stages.length;
  const srcBases = new Array<JsonEditorValue>(stageCount);
  const tgtBases = new Array<JsonEditorValue | undefined>(stageCount);

  srcBases[0] = options.base;
  if (stageCount > 1) {
    for (let i = 1; i < stageCount; i += 1) {
      srcBases[i] = translateDocumentOneStage(srcBases[i - 1], stages[i - 1]);
    }
  }

  if (options.targetBase !== undefined) {
    tgtBases[stageCount - 1] = options.targetBase;
    for (let i = stageCount - 2; i >= 0; i -= 1) {
      const nextBase = tgtBases[i + 1];

      if (nextBase) {
        tgtBases[i] = translateDocumentOneStage(
          nextBase,
          invertStage(stages[i + 1])
        );
      }
    }
  } else {
    // When targetBase is omitted, lazily translate only for stages that inspect targetBase
    // (wrapNode wrap or defaultField).
    for (let i = 0; i < stageCount; i += 1) {
      const st = stages[i];

      if (
        st.kind === 'wrap-node' ||
        (st.kind === 'default-field' && st.direction === 'forward')
      ) {
        tgtBases[i] = translateDocumentOneStage(srcBases[i], st);
      }
    }
  }

  let currentSteps: readonly V4Step[] = initialSteps;
  let currentRecords: RecordOpsJson | undefined = initialRecords;

  for (let i = 0; i < stageCount; i += 1) {
    const stage = stages[i];
    const srcIndex = new OverlayNodeIndex(srcBases[i]);
    const tgtDoc = tgtBases[i];
    const tgtIndex = tgtDoc ? new OverlayNodeIndex(tgtDoc) : srcIndex;
    const nextSteps: V4Step[] = [];
    const pendingEmptyWrappers = new Set<string>();

    for (const step of currentSteps) {
      const emitted = translateStepOneStage(
        step,
        stage,
        srcIndex,
        tgtIndex,
        tgtDoc,
        synthesizedWrapperIds,
        pendingEmptyWrappers
      );

      applyStepToOverlay(srcIndex, step);
      if (tgtDoc) {
        for (const outStep of emitted) applyStepToOverlay(tgtIndex, outStep);
      }
      nextSteps.push(...emitted);
    }

    if (
      stage.kind === 'wrap-node' &&
      stage.direction === 'unwrap' &&
      pendingEmptyWrappers.size > 0
    ) {
      for (const wrapperId of pendingEmptyWrappers) {
        if (srcIndex.has(wrapperId)) {
          findUniqueWrappedChildId(srcIndex, wrapperId, stage.element);
        }
      }
    }

    currentSteps = nextSteps;
    currentRecords = translateLegacyRecordOpsOneStage(
      currentRecords,
      stage,
      tgtDoc
    );
  }

  if (
    currentSteps.length === 0 &&
    (!currentRecords || Object.keys(currentRecords).length === 0)
  ) {
    return { change: DocumentChange.empty, synthesizedWrapperIds };
  }

  if (currentRecords && Object.keys(currentRecords).length > 0) {
    return {
      change: DocumentChange.fromJSON({
        records: currentRecords,
        ...(currentSteps.length > 0 ? { steps: currentSteps } : {}),
        version: 4,
      }),
      synthesizedWrapperIds,
    };
  }

  return {
    change: createV4DocumentChange(currentSteps),
    synthesizedWrapperIds,
  };
};

/** Translates a V4 `DocumentChange` and `#1` record deltas through a `SchemaLens`. */
export const translateDocumentChangeWithSchemaLens = (
  options: TranslateDocumentChangeWithSchemaLensOptions
): DocumentChange =>
  translateDocumentChangeWithSchemaLensDetailed(options).change;

// Cycle-Free Immutable SchemaLensGraph

const GRAPH_OPTIONS_KEYS = new Set(['edges', 'versions']);
const VERSION_INPUT_KEYS = new Set([
  'createEditor',
  'id',
  'identity',
  'schema',
]);
const EDGE_KEYS = new Set(['from', 'lens', 'to']);

const namedIdentityKey = (id: string, version: number): string =>
  `${id}\u0000${version}`;

const buildCompiledValidator = (
  createEditor: () => AnyEditor
): Readonly<{
  identity: EditorSchemaIdentity;
  schema: string;
  validator: InternalCompiledSchemaValidator;
}> => {
  const probe = createEditor();

  try {
    const identity = probe.read.schema.identity();
    const schema = computeEditorWireSchemaFingerprint(probe);
    const compiled = getCompiledEditorSchema(probe);
    const detachedSchema = createDetachedEditorSchema(compiled);
    const validateDetachedDocument = (doc: unknown): void => {
      const api: { assertDocument(value: unknown): void } = detachedSchema;

      api.assertDocument(doc);
    };
    const validator: InternalCompiledSchemaValidator = {
      validateDocument: (doc) => {
        try {
          validateDetachedDocument(doc);

          return true;
        } catch {
          return false;
        }
      },
    };

    return { identity, schema, validator };
  } finally {
    probe.destroy();
  }
};

/**
 * Defines an immutable, cycle-free graph of schema versions and reversible
 * `SchemaLens` edges. Rejects cycles, duplicate versions/fingerprints, and
 * ambiguous paths eagerly at definition time.
 */
export const defineSchemaLensGraph = (
  options: Readonly<{
    edges: readonly SchemaLensEdge[];
    versions: readonly SchemaVersionInput[];
  }>
): SchemaLensGraph => {
  if (!isRecord(options)) {
    throw new SchemaLensError(
      'invalid-lens',
      'defineSchemaLensGraph expects an options object.'
    );
  }
  assertClosedKeys(options, GRAPH_OPTIONS_KEYS, 'defineSchemaLensGraph');
  if (!Array.isArray(options.versions) || options.versions.length === 0) {
    throw new SchemaLensError(
      'missing-version',
      'defineSchemaLensGraph requires at least one version.'
    );
  }
  if (!Array.isArray(options.edges)) {
    throw new SchemaLensError(
      'invalid-lens',
      'defineSchemaLensGraph requires an edges array.'
    );
  }

  const byId = new Map<string, InternalSchemaVersionRecord>();
  const bySchema = new Map<string, string>();
  const byIdentityFingerprint = new Map<
    string,
    string | typeof AMBIGUOUS_VERSION
  >();
  const byNamedVersion = new Map<string, string | typeof AMBIGUOUS_VERSION>();
  const orderedVersions: ResolvedSchemaVersion[] = [];

  for (let i = 0; i < options.versions.length; i += 1) {
    const raw = options.versions[i];

    if (!isRecord(raw)) {
      throw new SchemaLensError(
        'invalid-lens',
        `versions[${i}] must be an object.`
      );
    }
    assertClosedKeys(raw, VERSION_INPUT_KEYS, `versions[${i}]`);
    const id = assertNonEmptyTypeName(raw.id, `versions[${i}].id`);

    if (byId.has(id)) {
      throw new SchemaLensError(
        'duplicate-version',
        `Duplicate schema version id "${id}".`
      );
    }

    const hasCreateEditor = raw.createEditor !== undefined;
    const hasSchema = raw.schema !== undefined;

    if (hasCreateEditor && hasSchema) {
      throw new SchemaLensError(
        'invalid-lens',
        `versions[${i}] ("${id}") cannot specify both "createEditor" and "schema".`
      );
    }
    if (!hasCreateEditor && !hasSchema) {
      throw new SchemaLensError(
        'invalid-lens',
        `versions[${i}] ("${id}") must specify either "createEditor" or wire "schema".`
      );
    }
    if (hasCreateEditor && raw.identity !== undefined) {
      throw new SchemaLensError(
        'invalid-lens',
        `versions[${i}] ("${id}") derives "identity" from "createEditor"; omit "identity".`
      );
    }

    let schema: string;
    let identity: EditorSchemaIdentity | null = null;
    let validator: InternalCompiledSchemaValidator | null = null;
    let createEditorFn: (() => AnyEditor) | undefined;

    if (hasCreateEditor) {
      if (typeof raw.createEditor !== 'function') {
        throw new SchemaLensError(
          'invalid-lens',
          `versions[${i}].createEditor must be a function.`
        );
      }
      createEditorFn = raw.createEditor as () => AnyEditor;
      const derived = buildCompiledValidator(createEditorFn);

      ({ identity, schema, validator } = derived);
    } else {
      if (typeof raw.schema !== 'string' || raw.schema.length === 0) {
        throw new SchemaLensError(
          'invalid-lens',
          `versions[${i}].schema must be a non-empty wire fingerprint string.`
        );
      }
      ({ schema } = raw);
      if (raw.identity !== undefined) {
        identity = raw.identity as EditorSchemaIdentity;
      }
    }

    if (bySchema.has(schema)) {
      throw new SchemaLensError(
        'duplicate-version',
        `Duplicate wire schema fingerprint "${schema}" registered on "${id}" and "${bySchema.get(schema)}".`
      );
    }
    bySchema.set(schema, id);

    if (identity) {
      const prevFp = byIdentityFingerprint.get(identity.fingerprint);

      byIdentityFingerprint.set(
        identity.fingerprint,
        prevFp === undefined ? id : AMBIGUOUS_VERSION
      );
      if (identity.kind === 'named') {
        const nk = namedIdentityKey(identity.id, identity.version);
        const prevNamed = byNamedVersion.get(nk);

        byNamedVersion.set(
          nk,
          prevNamed === undefined ? id : AMBIGUOUS_VERSION
        );
      }
    }

    const record: InternalSchemaVersionRecord = Object.freeze({
      ...(createEditorFn ? { createEditor: createEditorFn } : {}),
      id,
      identity,
      schema,
      validator,
    });

    byId.set(id, record);
    orderedVersions.push(Object.freeze({ id, identity, schema }));
  }

  const adjacency = new Map<
    string,
    Array<Readonly<{ lens: SchemaLens; to: string }>>
  >();
  const forwardAdjacency = new Map<string, string[]>();

  for (const id of byId.keys()) {
    adjacency.set(id, []);
    forwardAdjacency.set(id, []);
  }

  // Union-Find detects cycles / diamonds eagerly at definition time so every
  // connected pair has a unique path with zero runtime ambiguity.
  const parent = new Map<string, string>();
  const findRoot = (x: string): string => {
    let cur = x;

    while (true) {
      const nextParent = parent.get(cur);

      if (nextParent === undefined || nextParent === cur) break;
      cur = nextParent;
    }
    let walker = x;

    while (true) {
      const next = parent.get(walker);

      if (next === undefined || next === cur) break;
      parent.set(walker, cur);
      walker = next;
    }

    return cur;
  };

  for (const id of byId.keys()) parent.set(id, id);

  for (let i = 0; i < options.edges.length; i += 1) {
    const edge = options.edges[i];

    if (!isRecord(edge)) {
      throw new SchemaLensError(
        'invalid-lens',
        `edges[${i}] must be an object.`
      );
    }
    assertClosedKeys(edge, EDGE_KEYS, `edges[${i}]`);
    const from = assertNonEmptyTypeName(edge.from, `edges[${i}].from`);
    const to = assertNonEmptyTypeName(edge.to, `edges[${i}].to`);

    if (!byId.has(from)) {
      throw new SchemaLensError(
        'missing-version',
        `edges[${i}].from references unknown version "${from}".`
      );
    }
    if (!byId.has(to)) {
      throw new SchemaLensError(
        'missing-version',
        `edges[${i}].to references unknown version "${to}".`
      );
    }
    if (from === to) {
      throw new SchemaLensError(
        'ambiguous-path',
        `edges[${i}] cannot connect version "${from}" to itself.`
      );
    }
    unwrapSchemaLens(edge.lens, `edges[${i}].lens`);
    const edgeLens = edge.lens as SchemaLens;

    const rootFrom = findRoot(from);
    const rootTo = findRoot(to);

    if (rootFrom === rootTo) {
      throw new SchemaLensError(
        'ambiguous-path',
        `Edge "${from}" -> "${to}" creates a cycle or competing path in SchemaLensGraph.`
      );
    }
    parent.set(rootFrom, rootTo);
    adjacency.get(from)?.push(Object.freeze({ lens: edgeLens, to }));
    adjacency
      .get(to)
      ?.push(Object.freeze({ lens: invertSchemaLens(edgeLens), to: from }));
    forwardAdjacency.get(from)?.push(to);
  }

  const frozenAdj = new Map<
    string,
    ReadonlyArray<Readonly<{ lens: SchemaLens; to: string }>>
  >();
  const frozenForwardAdj = new Map<string, readonly string[]>();

  for (const [k, list] of adjacency) frozenAdj.set(k, Object.freeze(list));
  for (const [k, list] of forwardAdjacency) {
    frozenForwardAdj.set(k, Object.freeze(list));
  }

  const internal: InternalSchemaLensGraph = Object.freeze({
    adjacency: frozenAdj,
    byId,
    byIdentityFingerprint,
    byNamedVersion,
    bySchema,
    forwardAdjacency: frozenForwardAdj,
    orderedVersions: Object.freeze(orderedVersions),
  });

  const lookupId = (ref: string | EditorSchemaIdentity): string | null => {
    if (typeof ref === 'string') {
      if (byId.has(ref)) return ref;
      const fromSchema = bySchema.get(ref);

      if (fromSchema !== undefined) return fromSchema;
      const fromFp = byIdentityFingerprint.get(ref);

      if (fromFp === AMBIGUOUS_VERSION) {
        throw new SchemaLensError(
          'ambiguous-version',
          `Schema identity fingerprint "${ref}" matches multiple registered versions.`
        );
      }

      return fromFp ?? null;
    }

    if (!isRecord(ref) || typeof ref.fingerprint !== 'string') return null;
    if (ref.kind === 'named') {
      const fromNamed = byNamedVersion.get(
        namedIdentityKey(ref.id, ref.version)
      );

      if (fromNamed === AMBIGUOUS_VERSION) {
        throw new SchemaLensError(
          'ambiguous-version',
          `Named schema identity "${ref.id}@${ref.version}" matches multiple registered versions.`
        );
      }
      if (fromNamed !== undefined) return fromNamed;
    }

    const fromFp = byIdentityFingerprint.get(ref.fingerprint);

    if (fromFp === AMBIGUOUS_VERSION) {
      throw new SchemaLensError(
        'ambiguous-version',
        `Schema identity fingerprint "${ref.fingerprint}" matches multiple registered versions (use wire schema fingerprint or version id).`
      );
    }

    return fromFp ?? null;
  };

  const pathCache = new Map<string, SchemaLens | null>();

  const resolve = (
    from: string | EditorSchemaIdentity,
    to: string | EditorSchemaIdentity
  ): SchemaLens | null => {
    const fromId = lookupId(from);
    const toId = lookupId(to);

    if (fromId === null || toId === null) return null;
    if (fromId === toId) return IDENTITY_SCHEMA_LENS;

    const cacheKey = `${fromId}\u0000${toId}`;

    if (pathCache.has(cacheKey)) return pathCache.get(cacheKey) ?? null;

    // Tree BFS: guaranteed unique simple path because cycles were rejected at definition time.
    const queue: string[] = [fromId];
    const prev = new Map<
      string,
      Readonly<{ lens: SchemaLens; parent: string }>
    >();
    const visited = new Set<string>([fromId]);

    while (queue.length > 0) {
      const current = queue.shift();

      if (current === undefined) break;
      if (current === toId) break;
      for (const edge of frozenAdj.get(current) ?? []) {
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        prev.set(edge.to, { lens: edge.lens, parent: current });
        queue.push(edge.to);
      }
    }

    if (!visited.has(toId)) {
      pathCache.set(cacheKey, null);

      return null;
    }

    const chain: SchemaLens[] = [];
    let cursor = toId;

    while (cursor !== fromId) {
      const step = prev.get(cursor);

      if (!step) break;
      chain.push(step.lens);
      cursor = step.parent;
    }
    chain.reverse();
    const composed = composeSchemaLenses(...chain);

    pathCache.set(cacheKey, composed);

    return composed;
  };

  const version = (
    ref: string | EditorSchemaIdentity
  ): ResolvedSchemaVersion | null => {
    const id = lookupId(ref);

    if (id === null) return null;
    const rec = byId.get(id);

    if (!rec) return null;

    return Object.freeze({
      id: rec.id,
      identity: rec.identity,
      schema: rec.schema,
    });
  };

  const graph: SchemaLensGraph = Object.freeze({
    has: (ref) => lookupId(ref) !== null,
    resolve,
    version,
    versions: () => internal.orderedVersions,
    '~schemaLensGraph.handle': true,
  });

  SCHEMA_LENS_GRAPH_INTERNALS.set(graph, internal);

  return graph;
};

/**
 * Internal helper used by `SyncServer` and `LocalOplog` to validate documents
 * against a registered peer schema version (when registered via `createEditor`).
 */
export const getSchemaLensGraphValidator = (
  graph: SchemaLensGraph,
  ref: string | EditorSchemaIdentity
): InternalCompiledSchemaValidator | null => {
  const internal = SCHEMA_LENS_GRAPH_INTERNALS.get(graph);

  if (!internal) return null;
  const resolved = graph.version(ref);

  if (!resolved) return null;

  return internal.byId.get(resolved.id)?.validator ?? null;
};

/**
 * Returns true iff `graph` has a strictly forward directed path from `from` to
 * `to` along declared `{ from, to }` edges, preventing rolling-deploy older
 * servers from downgrading a room in storage back to an older schema.
 */
export const isForwardSchemaTransition = (
  graph: SchemaLensGraph,
  from: string | EditorSchemaIdentity,
  to: string | EditorSchemaIdentity
): boolean => {
  const internal = SCHEMA_LENS_GRAPH_INTERNALS.get(graph);

  if (!internal) return false;
  const fromVer = graph.version(from);
  const toVer = graph.version(to);

  if (!fromVer || !toVer) return false;
  if (fromVer.id === toVer.id) return false;

  const queue: string[] = [fromVer.id];
  const visited = new Set<string>([fromVer.id]);

  while (queue.length > 0) {
    const current = queue.shift();

    if (current === undefined) break;
    for (const next of internal.forwardAdjacency.get(current) ?? []) {
      if (next === toVer.id) return true;
      if (visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }

  return false;
};
