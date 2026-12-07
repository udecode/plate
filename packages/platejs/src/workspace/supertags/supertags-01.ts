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

/** Constant supertag max shape filter depth used by the workspace supertags schema, migration, and query engine. */
export const SUPERTAG_MAX_SHAPE_FILTER_DEPTH = 8 as const;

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

/** Interface defining supertag document record in the workspace supertags schema, migration, and query engine. */
export interface SupertagDocumentRecord {
  readonly cloudSafePrivate?: boolean;
  readonly collection?: string;
  readonly docId: string;
  readonly locked?: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

/** Allowed supertag property source values ('frontmatter' | 'inline' | 'record') in the workspace supertags schema, migration, and query engine. */
export type SupertagPropertySource = 'frontmatter' | 'inline' | 'record';

/** Interface defining extracted supertag document state in the workspace supertags schema, migration, and query engine. */
export interface ExtractedSupertagDocumentState {
  readonly frontmatterError?: string;
  readonly hasFrontmatter: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly sources: Readonly<Record<string, SupertagPropertySource>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

/** Interface defining extract supertag document options in the workspace supertags schema, migration, and query engine. */
export interface ExtractSupertagDocumentOptions {
  readonly fallbackTitle?: string;
}

/** Interface defining supertag validation issue in the workspace supertags schema, migration, and query engine. */
export interface SupertagValidationIssue {
  readonly code:
    | 'field-type-conflict'
    | 'invalid-option'
    | 'invalid-type'
    | 'missing-required-field'
    | 'missing-required-tag'
    | 'quarantined-schema'
    | 'unknown-schema';
  readonly field?: string;
  readonly message: string;
  readonly tag?: string;
}

/** Interface defining supertag validation result in the workspace supertags schema, migration, and query engine. */
export interface SupertagValidationResult {
  readonly issues: readonly SupertagValidationIssue[];
  readonly ok: boolean;
}

/** Allowed supertag base filter op values ('contains' | 'eq' | 'exists' | 'gt' | 'gte' (9 variants)) in the workspace supertags schema, migration, and query engine. */
export type SupertagBaseFilterOp =
  | 'contains'
  | 'eq'
  | 'exists'
  | 'gt'
  | 'gte'
  | 'in'
  | 'lt'
  | 'lte'
  | 'neq';

/** Union of 3 supertag base filter clause shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagBaseFilterClause =
  | Readonly<{ field: string; op: 'exists' }>
  | Readonly<{
      field: string;
      op: 'in';
      values: readonly SupertagScalarValue[];
    }>
  | Readonly<{
      field: string;
      op: 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: SupertagScalarValue;
    }>;

/** Union of 4 supertag shape primitive shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagShapePrimitive = boolean | number | string | null;

/** Union of 6 supertag shape filter shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagShapeFilter =
  | Readonly<{ field: string; op: 'exists' }>
  | Readonly<{
      field: string;
      op: 'in';
      values: readonly SupertagShapePrimitive[];
    }>
  | Readonly<{
      field: string;
      op: 'contains';
      value: SupertagShapePrimitive;
    }>
  | Readonly<{
      field: string;
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: SupertagShapePrimitive;
    }>
  | Readonly<{ filters: readonly SupertagShapeFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: SupertagShapeFilter; op: 'not' }>;

/** Interface defining supertag generated column spec in the workspace supertags schema, migration, and query engine. */
export interface SupertagGeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs';
  readonly type: 'boolean' | 'number' | 'text';
}

/** Interface defining supertag base view spec in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewSpec {
  readonly columns: readonly string[];
  readonly filterTag?: string;
  readonly filters: readonly SupertagBaseFilterClause[];
  readonly groupBy?: string;
  readonly limit?: number;
  readonly name: string;
  readonly sort?: Readonly<{ direction: 'asc' | 'desc'; field: string }>;
  readonly viewType: 'board' | 'cards' | 'table';
}

/** Interface defining supertag base view group in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewGroup {
  readonly key: string;
  readonly rows: readonly SupertagDocumentRecord[];
}

/** Interface defining supertag base view result in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewResult {
  readonly groups: readonly SupertagBaseViewGroup[];
  readonly rows: readonly SupertagDocumentRecord[];
  readonly totalCount: number;
}

/** Interface defining supertag property patch in the workspace supertags schema, migration, and query engine. */
export interface SupertagPropertyPatch {
  readonly docId: string;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly previousValue: SupertagScalarValue;
  readonly storageTarget: 'record';
}

/** Interface defining plan supertag cell patch input in the workspace supertags schema, migration, and query engine. */
export interface PlanSupertagCellPatchInput {
  readonly allowLockedOverride?: boolean;
  readonly doc: SupertagDocumentRecord;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly registry: SupertagSchemaRegistry;
}

/** Interface defining plan supertag cell patch result in the workspace supertags schema, migration, and query engine. */
export interface PlanSupertagCellPatchResult {
  readonly errorCode?:
    | 'field-locked'
    | 'forbidden-key'
    | 'invalid-option'
    | 'invalid-type'
    | 'schema-error';
  readonly errorMessage?: string;
  readonly nextDoc?: SupertagDocumentRecord;
  readonly ok: boolean;
  readonly patch?: SupertagPropertyPatch;
}

/** Interface defining inline formula limits in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaLimits {
  readonly maxAstDepth?: number;
  readonly maxAstNodes?: number;
  readonly maxExpressionLength?: number;
  readonly maxOutputBytes?: number;
  readonly maxSteps?: number;
}

/** Union of 4 inline formula value shapes in the workspace supertags schema, migration, and query engine. */
export type InlineFormulaValue = boolean | number | string | null;

/** Allowed inline formula error code values ('cycle' | 'denied-field' | 'div-zero' | 'forbidden-ident' | 'invalid-syntax' (7 variants)) in the workspace supertags schema, migration, and query engine. */
export type InlineFormulaErrorCode =
  | 'cycle'
  | 'denied-field'
  | 'div-zero'
  | 'forbidden-ident'
  | 'invalid-syntax'
  | 'limit-exceeded'
  | 'type-error';

/** Interface defining inline formula eval result in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaEvalResult {
  readonly errorCode?: InlineFormulaErrorCode;
  readonly errorMessage?: string;
  readonly formatted: string;
  readonly ok: boolean;
  readonly stepsUsed: number;
  readonly value: InlineFormulaValue;
}

/** Interface defining inline formula context in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaContext {
  readonly currentDoc?: SupertagDocumentRecord;
  readonly docs?: readonly SupertagDocumentRecord[];
  readonly registry?: SupertagSchemaRegistry;
  readonly visited?: ReadonlySet<string>;
}

/** Union of 5 workspace button action shapes in the workspace supertags schema, migration, and query engine. */
export type WorkspaceButtonAction =
  | Readonly<{ kind: 'addSupertag'; tag: string; targetDocId?: string }>
  | Readonly<{
      kind: 'createDoc';
      properties?: Readonly<Record<string, SupertagScalarValue>>;
      supertags: readonly string[];
      title: string;
    }>
  | Readonly<{ kind: 'removeSupertag'; tag: string; targetDocId?: string }>
  | Readonly<{
      field: string;
      kind: 'setProperty';
      targetDocId?: string;
      value: SupertagScalarValue;
    }>
  | Readonly<{ field: string; kind: 'toggleProperty'; targetDocId?: string }>;

/** Interface defining workspace button definition in the workspace supertags schema, migration, and query engine. */
export interface WorkspaceButtonDefinition {
  readonly action: WorkspaceButtonAction;
  readonly disableIf?: string;
  readonly id: string;
  readonly label: string;
  readonly requireRole?: readonly string[];
}

/** Interface defining plan workspace button input in the workspace supertags schema, migration, and query engine. */
export interface PlanWorkspaceButtonInput {
  readonly actorRoles?: readonly string[];
  readonly allowLockedOverride?: boolean;
  readonly button: WorkspaceButtonDefinition;
  readonly contextDocs?: readonly SupertagDocumentRecord[];
  readonly formulaLimits?: InlineFormulaLimits;
  readonly newDocId?: string;
  readonly registry: SupertagSchemaRegistry;
  readonly sourceDoc: SupertagDocumentRecord;
  readonly targetDoc?: SupertagDocumentRecord;
}

/** Interface defining plan workspace button result in the workspace supertags schema, migration, and query engine. */
export interface PlanWorkspaceButtonResult {
  readonly createdDoc?: SupertagDocumentRecord;
  readonly errorCode?:
    | 'button-disabled'
    | 'field-locked'
    | 'forbidden-key'
    | 'invalid-action'
    | 'role-denied'
    | 'schema-locked'
    | 'target-missing'
    | 'validation-failed';
  readonly errorMessage?: string;
  readonly nextTargetDoc?: SupertagDocumentRecord;
  readonly ok: boolean;
  readonly targetDocId?: string;
}

/** Interface defining redacted supertag doc result in the workspace supertags schema, migration, and query engine. */
export interface RedactedSupertagDocResult {
  readonly doc: SupertagDocumentRecord;
  readonly redactedFields: readonly string[];
}

/** Interface defining redacted editor document result in the workspace supertags schema, migration, and query engine. */
export interface RedactedEditorDocumentResult {
  readonly document: unknown;
  readonly frontmatterError?: string;
  readonly ok: boolean;
  readonly redactedFields: readonly string[];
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

export const FORBIDDEN_FORMULA_IDENTS = new Set<string>([
  'Function',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'document',
  'eval',
  'fetch',
  'global',
  'globalThis',
  'import',
  'process',
  'prototype',
  'require',
  'self',
  'window',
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

export const VALID_GC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;

export const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export const SAFE_URL_RE = /^https?:\/\/[^\s]+$/i;

export const INLINE_PROP_LINE_RE =
  /^\s*([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*(.*)$/;

export const INLINE_BRACKET_PROP_RE =
  /\[([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*([^\]]+)\]/g;

export const INLINE_TAG_RE =
  /(?:^|[\s(])#([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?=$|[\s),.;:!?])/g;

export const SKIPPED_BLOCK_TYPES = new Set<string>([
  'actionButton',
  'action_button',
  'code_block',
  'code_line',
  'inlineFormula',
  'inline_formula',
  'records_query',
  'supertag_base',
]);

export const DEFAULT_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 16,
  maxAstNodes: 128,
  maxExpressionLength: 512,
  maxOutputBytes: 4096,
  maxSteps: 2000,
};

export const HARD_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 24,
  maxAstNodes: 256,
  maxExpressionLength: 1024,
  maxOutputBytes: 8192,
  maxSteps: 5000,
};

export const utf8ByteLength = (text: string): number => {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
};

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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

export const maxSensitivity = (
  a: SupertagFieldSensitivity,
  b: SupertagFieldSensitivity
): SupertagFieldSensitivity =>
  SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;

export const fnv1aHex8 = (input: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

export const c3Merge = (
  sequences: ReadonlyArray<readonly string[]>
): string[] | null => {
  const work = sequences.map((seq) => [...seq]).filter((seq) => seq.length > 0);
  const result: string[] = [];

  while (work.length > 0) {
    let candidate: string | null = null;
    for (const seq of work) {
      const head = seq[0];
      if (!head) continue;
      let inTail = false;
      for (const other of work) {
        for (let i = 1; i < other.length; i += 1) {
          if (other[i] === head) {
            inTail = true;
            break;
          }
        }
        if (inTail) break;
      }
      if (!inTail) {
        candidate = head;
        break;
      }
    }
    if (candidate === null) return null;
    result.push(candidate);
    for (let i = work.length - 1; i >= 0; i -= 1) {
      const seq = work[i];
      if (seq[0] === candidate) {
        seq.shift();
        if (seq.length === 0) work.splice(i, 1);
      }
    }
  }
  return result;
};
