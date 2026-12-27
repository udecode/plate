/** Constant supertag props record set used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_PROPS_RECORD_SET = 'supertag_props' as const;

/** Constant supertag props record key used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_PROPS_RECORD_KEY = '_props' as const;

/** Constant supertag tags record set used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_TAGS_RECORD_SET = 'supertag_tags' as const;

/** Constant supertag tags record key used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_TAGS_RECORD_KEY = '_tags' as const;

/** Constant supertag max shape filter nodes used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_MAX_SHAPE_FILTER_NODES = 64 as const;

/** Allowed supertag field type values ('boolean' | 'date' | 'multi-select' | 'number' | 'relation' (8 variants)) in the workspace supertags schema, migration, and query engine. */
export type SupertagFieldType =
  | 'boolean'
  | 'date'
  | 'multi-select'
  | 'number'
  | 'relation'
  | 'select'
  | 'text'
  | 'url';

/** Allowed supertag field sensitivity values ('internal' | 'public' | 'restricted') in the workspace supertags schema, migration, and query engine. */
export type SupertagFieldSensitivity = 'internal' | 'public' | 'restricted';

/** Union of 5 supertag scalar value shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagScalarValue =
  | boolean
  | number
  | string
  | readonly string[]
  | null;

/** Interface defining supertag field definition in the workspace supertags schema, migration, and query engine. */
export interface SupertagFieldDefinition {
  readonly defaultValue?: SupertagScalarValue;
  readonly indexed?: boolean;
  readonly key: string;
  readonly label?: string;
  readonly locked?: boolean;
  readonly options?: readonly string[];
  readonly required?: boolean;
  readonly sensitivity?: SupertagFieldSensitivity;
  readonly targetTag?: string;
  readonly type: SupertagFieldType;
}

/** Interface defining supertag schema definition in the workspace supertags schema, migration, and query engine. */
export interface SupertagSchemaDefinition {
  readonly color?: string;
  readonly description?: string;
  readonly extends?: readonly string[];
  readonly fields: readonly SupertagFieldDefinition[];
  readonly icon?: string;
  readonly id: string;
  readonly label?: string;
  readonly locked?: boolean;
  readonly requiredOnCollection?: string;
  readonly templateBlocks?: ReadonlyArray<Record<string, unknown>>;
}

/** Interface defining supertag schema registry in the workspace supertags schema, migration, and query engine. */
export interface SupertagSchemaRegistry {
  readonly schemas: Readonly<Record<string, SupertagSchemaDefinition>>;
  readonly version: number;
}

/** Allowed supertag schema diagnostic code values ('cycle' | 'duplicate-field-key' | 'duplicate-tag-id' | 'field-type-conflict' | 'forbidden-key' (10 variants)) in the workspace supertags schema, migration, and query engine. */
export type SupertagSchemaDiagnosticCode =
  | 'cycle'
  | 'duplicate-field-key'
  | 'duplicate-tag-id'
  | 'field-type-conflict'
  | 'forbidden-key'
  | 'inconsistent-mro'
  | 'invalid-field-key'
  | 'invalid-tag-id'
  | 'missing-parent'
  | 'security-weakening';

/** Interface defining supertag schema diagnostic in the workspace supertags schema, migration, and query engine. */
export interface SupertagSchemaDiagnostic {
  readonly code: SupertagSchemaDiagnosticCode;
  readonly fieldKey?: string;
  readonly message: string;
  readonly schemaId: string;
}

/** Structured resolved supertag field contract in the workspace supertags schema, migration, and query engine. */
export type ResolvedSupertagField = SupertagFieldDefinition &
  Readonly<{
    definedOn: string;
    locked: boolean;
    required: boolean;
    sensitivity: SupertagFieldSensitivity;
  }>;

/** Interface defining resolved supertag schema in the workspace supertags schema, migration, and query engine. */
export interface ResolvedSupertagSchema {
  readonly ancestors: readonly string[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly id: string;
  readonly locked: boolean;
  readonly mro: readonly string[];
}

/** Interface defining supertag schema resolution result in the workspace supertags schema, migration, and query engine. */
export interface SupertagSchemaResolutionResult {
  readonly cycle?: readonly string[];
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly error?: string;
  readonly ok: boolean;
  readonly quarantinedIds: readonly string[];
  readonly resolved: Readonly<Record<string, ResolvedSupertagSchema>>;
}

/** Interface defining resolved effective doc schema in the workspace supertags schema, migration, and query engine. */
export interface ResolvedEffectiveDocSchema {
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly locked: boolean;
  readonly lockedFields: readonly string[];
  readonly ok: boolean;
  readonly supertags: readonly string[];
}

const FORBIDDEN_KEYS = new Set<string>([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

export const SENSITIVITY_RANK: Readonly<
  Record<SupertagFieldSensitivity, number>
> = {
  internal: 1,
  public: 0,
  restricted: 2,
};

const VALID_TAG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const VALID_FIELD_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

export const normalizeZero = (value: number): number =>
  Object.is(value, -0) ? 0 : value;

/** Evaluates is forbidden property key in the workspace supertags schema, migration, and query engine. */
export const isForbiddenPropertyKey = (key: string): boolean => {
  if (typeof key !== 'string' || key.length === 0) return true;
  if (FORBIDDEN_KEYS.has(key)) return true;
  if (key.includes('.')) return true;
  for (let idx = 0; idx < key.length; idx += 1) {
    const code = key.charCodeAt(idx);
    if (code <= 0x1f || code === 0x7f || /\s/.test(key.charAt(idx))) {
      return true;
    }
  }
  return false;
};

/** Evaluates normalize supertag id in the workspace supertags schema, migration, and query engine. */
export const normalizeSupertagId = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const nfc = raw.normalize('NFC').trim().replace(/^#+/, '').toLowerCase();
  if (!VALID_TAG_ID_RE.test(nfc) || FORBIDDEN_KEYS.has(nfc)) return '';
  return nfc;
};

/** Evaluates normalize property key in the workspace supertags schema, migration, and query engine. */
export const normalizePropertyKey = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const nfc = raw.normalize('NFC').trim();
  if (isForbiddenPropertyKey(nfc) || !VALID_FIELD_KEY_RE.test(nfc)) return '';
  return nfc;
};

export const isScalarList = (
  value: SupertagScalarValue | undefined
): value is readonly string[] => Array.isArray(value);

export const maxSensitivity = (
  a: SupertagFieldSensitivity,
  b: SupertagFieldSensitivity
): SupertagFieldSensitivity =>
  SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;
