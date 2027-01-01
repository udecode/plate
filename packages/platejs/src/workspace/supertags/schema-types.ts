import { hasControlCharacter, isPrototypeKey } from '../../internal/engine-kit';

/** Record set that holds the properties of a document. */
export const SUPERTAG_PROPS_RECORD_SET = 'supertag_props' as const;
/** Record key of the properties in `SUPERTAG_PROPS_RECORD_SET`. */
export const SUPERTAG_PROPS_RECORD_KEY = '_props' as const;
/** Record set that holds the supertags of a document. */
export const SUPERTAG_TAGS_RECORD_SET = 'supertag_tags' as const;
/** Record key of the supertags in `SUPERTAG_TAGS_RECORD_SET`. */
export const SUPERTAG_TAGS_RECORD_KEY = '_tags' as const;
/** Most nodes that a `.base` view may compile to. */
export const SUPERTAG_MAX_SHAPE_FILTER_NODES = 64 as const;

/** What the values of a field have to be. */
export type SupertagFieldType =
  | 'boolean'
  | 'date'
  | 'multi-select'
  | 'number'
  | 'relation'
  | 'select'
  | 'text'
  | 'url';

/** How far a field may travel. A child schema can raise it and never lower it. */
export type SupertagFieldSensitivity = 'internal' | 'public' | 'restricted';

/** A value that a property can hold. */
export type SupertagScalarValue =
  | boolean
  | number
  | string
  | readonly string[]
  | null;

/** One field of a supertag, as its author wrote it. */
export interface SupertagFieldDefinition {
  readonly defaultValue?: SupertagScalarValue;
  /** Set it to false to keep the field out of the generated SQL columns. */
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

/** The schema behind a `#tag`, with the schemas that it extends. */
export interface SupertagSchemaDefinition {
  readonly color?: string;
  readonly description?: string;
  readonly extends?: readonly string[];
  readonly fields: readonly SupertagFieldDefinition[];
  readonly icon?: string;
  readonly id: string;
  readonly label?: string;
  readonly locked?: boolean;
  /** Every document of this collection needs the supertag or one that extends it. */
  readonly requiredOnCollection?: string;
  readonly templateBlocks?: ReadonlyArray<Record<string, unknown>>;
}

/** All supertag schemas of a workspace. */
export interface SupertagSchemaRegistry {
  readonly schemas: Readonly<Record<string, SupertagSchemaDefinition>>;
  readonly version: number;
}

/** Why a schema is in quarantine. */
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

/** A problem in a registry, and the schema that has it. */
export interface SupertagSchemaDiagnostic {
  readonly code: SupertagSchemaDiagnosticCode;
  readonly fieldKey?: string;
  readonly message: string;
  readonly schemaId: string;
}

/** A field after inheritance. `definedOn` is the first schema that has it. */
export type ResolvedSupertagField = SupertagFieldDefinition &
  Readonly<{
    definedOn: string;
    locked: boolean;
    required: boolean;
    sensitivity: SupertagFieldSensitivity;
  }>;

/** A schema with every field that it inherits. */
export interface ResolvedSupertagSchema {
  readonly ancestors: readonly string[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly id: string;
  readonly locked: boolean;
  /** The schema and its ancestors in C3 order, the closest first. */
  readonly mro: readonly string[];
}

/** The healthy schemas of a registry, and what is wrong with the others. */
export interface SupertagSchemaResolutionResult {
  readonly cycle?: readonly string[];
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly error?: string;
  readonly ok: boolean;
  readonly quarantinedIds: readonly string[];
  readonly resolved: Readonly<Record<string, ResolvedSupertagSchema>>;
}

/** The fields that all supertags of one document give it together. */
export interface ResolvedEffectiveDocSchema {
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly locked: boolean;
  readonly lockedFields: readonly string[];
  readonly ok: boolean;
  readonly supertags: readonly string[];
}

/** Whether a key could leave the data that it names, or could not be written in a path. */
export const isForbiddenPropertyKey = (key: string): boolean =>
  typeof key !== 'string' ||
  key === '' ||
  isPrototypeKey(key) ||
  hasControlCharacter(key) ||
  /[.\s]/.test(key);

/** The one id of a supertag, without `#` and in lower case. Empty when it is no supertag. */
export const normalizeSupertagId = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const id = raw.normalize('NFC').trim().replace(/^#+/, '').toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && !isPrototypeKey(id) ? id : '';
};

/** The key of a property without spaces around it. Empty when no property can have it. */
export const normalizePropertyKey = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const key = raw.normalize('NFC').trim();
  return /^[A-Za-z_][\w-]{0,63}$/.test(key) && !isPrototypeKey(key) ? key : '';
};

/** The ids of several supertags, once each and in order. */
export const normalizeSupertagIds = (raw: Iterable<string>): string[] =>
  [...new Set(Array.from(raw, normalizeSupertagId))].filter(Boolean).sort();

export const isScalarList = (
  value: SupertagScalarValue | undefined
): value is readonly string[] => Array.isArray(value);
