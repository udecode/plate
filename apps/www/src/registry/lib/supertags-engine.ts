/**
 * Brand-neutral, zero-import engine for workspace #supertags with C3 MRO
 * multiple inheritance, monotonic security lattices, accepted inline + #1
 * record property extraction, .base YAML query compilation to #9 ShapeFilter
 * and GeneratedColumnSpec, bounded /= inline formulas, and declarative /button
 * workspace actions.
 *
 * Byte-identical across MIT (`@plate/supertags-engine`), Pro
 * (`@plate-pro/workspace-types`), and Business (`@plate-business/security-kernel`).
 *
 * Security boundary note: MIT client-side evaluation is advisory UI feedback;
 * authoritative admission locks, two-world field redaction, formula non-interference,
 * and WORM-audited button execution live in the Business security kernel
 * (`policy.workspaceSchemas`).
 */

export const SUPERTAG_PROPS_RECORD_SET = 'supertag_props' as const;
export const SUPERTAG_PROPS_RECORD_KEY = '_props' as const;
export const SUPERTAG_TAGS_RECORD_SET = 'supertag_tags' as const;
export const SUPERTAG_TAGS_RECORD_KEY = '_tags' as const;
export const SUPERTAG_MAX_SHAPE_FILTER_NODES = 64 as const;
export const SUPERTAG_MAX_SHAPE_FILTER_DEPTH = 8 as const;

export type SupertagFieldType =
  | 'boolean'
  | 'date'
  | 'multi-select'
  | 'number'
  | 'relation'
  | 'select'
  | 'text'
  | 'url';

export type SupertagFieldSensitivity = 'internal' | 'public' | 'restricted';

export type SupertagScalarValue =
  | boolean
  | number
  | string
  | readonly string[]
  | null;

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

export interface SupertagSchemaRegistry {
  readonly schemas: Readonly<Record<string, SupertagSchemaDefinition>>;
  readonly version: number;
}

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

export interface SupertagSchemaDiagnostic {
  readonly code: SupertagSchemaDiagnosticCode;
  readonly fieldKey?: string;
  readonly message: string;
  readonly schemaId: string;
}

export type ResolvedSupertagField = SupertagFieldDefinition &
  Readonly<{
    definedOn: string;
    locked: boolean;
    required: boolean;
    sensitivity: SupertagFieldSensitivity;
  }>;

export interface ResolvedSupertagSchema {
  readonly ancestors: readonly string[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly id: string;
  readonly locked: boolean;
  readonly mro: readonly string[];
}

export interface SupertagSchemaResolutionResult {
  readonly cycle?: readonly string[];
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly error?: string;
  readonly ok: boolean;
  readonly quarantinedIds: readonly string[];
  readonly resolved: Readonly<Record<string, ResolvedSupertagSchema>>;
}

export interface ResolvedEffectiveDocSchema {
  readonly diagnostics: readonly SupertagSchemaDiagnostic[];
  readonly fields: Readonly<Record<string, ResolvedSupertagField>>;
  readonly locked: boolean;
  readonly lockedFields: readonly string[];
  readonly ok: boolean;
  readonly supertags: readonly string[];
}

export interface SupertagDocumentRecord {
  readonly cloudSafePrivate?: boolean;
  readonly collection?: string;
  readonly docId: string;
  readonly locked?: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

export type SupertagPropertySource = 'frontmatter' | 'inline' | 'record';

export interface ExtractedSupertagDocumentState {
  readonly frontmatterError?: string;
  readonly hasFrontmatter: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly sources: Readonly<Record<string, SupertagPropertySource>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

export interface ExtractSupertagDocumentOptions {
  readonly fallbackTitle?: string;
}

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

export interface SupertagValidationResult {
  readonly issues: readonly SupertagValidationIssue[];
  readonly ok: boolean;
}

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

export type SupertagShapePrimitive = boolean | number | string | null;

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

export interface SupertagGeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs';
  readonly type: 'boolean' | 'number' | 'text';
}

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

export interface SupertagBaseViewGroup {
  readonly key: string;
  readonly rows: readonly SupertagDocumentRecord[];
}

export interface SupertagBaseViewResult {
  readonly groups: readonly SupertagBaseViewGroup[];
  readonly rows: readonly SupertagDocumentRecord[];
  readonly totalCount: number;
}

export interface SupertagPropertyPatch {
  readonly docId: string;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly previousValue: SupertagScalarValue;
  readonly storageTarget: 'record';
}

export interface PlanSupertagCellPatchInput {
  readonly allowLockedOverride?: boolean;
  readonly doc: SupertagDocumentRecord;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly registry: SupertagSchemaRegistry;
}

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

export interface InlineFormulaLimits {
  readonly maxAstDepth?: number;
  readonly maxAstNodes?: number;
  readonly maxExpressionLength?: number;
  readonly maxOutputBytes?: number;
  readonly maxSteps?: number;
}

export type InlineFormulaValue = boolean | number | string | null;

export type InlineFormulaErrorCode =
  | 'cycle'
  | 'denied-field'
  | 'div-zero'
  | 'forbidden-ident'
  | 'invalid-syntax'
  | 'limit-exceeded'
  | 'type-error';

export interface InlineFormulaEvalResult {
  readonly errorCode?: InlineFormulaErrorCode;
  readonly errorMessage?: string;
  readonly formatted: string;
  readonly ok: boolean;
  readonly stepsUsed: number;
  readonly value: InlineFormulaValue;
}

export interface InlineFormulaContext {
  readonly currentDoc?: SupertagDocumentRecord;
  readonly docs?: readonly SupertagDocumentRecord[];
  readonly registry?: SupertagSchemaRegistry;
  readonly visited?: ReadonlySet<string>;
}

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

export interface WorkspaceButtonDefinition {
  readonly action: WorkspaceButtonAction;
  readonly disableIf?: string;
  readonly id: string;
  readonly label: string;
  readonly requireRole?: readonly string[];
}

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

export interface RedactedSupertagDocResult {
  readonly doc: SupertagDocumentRecord;
  readonly redactedFields: readonly string[];
}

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

const FORBIDDEN_FORMULA_IDENTS = new Set<string>([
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

const SENSITIVITY_RANK: Readonly<Record<SupertagFieldSensitivity, number>> = {
  internal: 1,
  public: 0,
  restricted: 2,
};

const VALID_TAG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_FIELD_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const VALID_GC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SAFE_URL_RE = /^https?:\/\/[^\s]+$/i;
const INLINE_PROP_LINE_RE = /^\s*([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*(.*)$/;
const INLINE_BRACKET_PROP_RE =
  /\[([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*([^\]]+)\]/g;
const INLINE_TAG_RE =
  /(?:^|[\s(])#([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?=$|[\s),.;:!?])/g;

const SKIPPED_BLOCK_TYPES = new Set<string>([
  'actionButton',
  'action_button',
  'code_block',
  'code_line',
  'inlineFormula',
  'inline_formula',
  'records_query',
  'supertag_base',
]);

const DEFAULT_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 16,
  maxAstNodes: 128,
  maxExpressionLength: 512,
  maxOutputBytes: 4096,
  maxSteps: 2000,
};

const HARD_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 24,
  maxAstNodes: 256,
  maxExpressionLength: 1024,
  maxOutputBytes: 8192,
  maxSteps: 5000,
};

const utf8ByteLength = (text: string): number => {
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

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeZero = (value: number): number =>
  Object.is(value, -0) ? 0 : value;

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

export const normalizeSupertagId = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const nfc = raw.normalize('NFC').trim().replace(/^#+/, '').toLowerCase();
  if (!VALID_TAG_ID_RE.test(nfc) || FORBIDDEN_KEYS.has(nfc)) return '';
  return nfc;
};

export const normalizePropertyKey = (raw: string): string => {
  if (typeof raw !== 'string') return '';
  const nfc = raw.normalize('NFC').trim();
  if (isForbiddenPropertyKey(nfc) || !VALID_FIELD_KEY_RE.test(nfc)) return '';
  return nfc;
};

const maxSensitivity = (
  a: SupertagFieldSensitivity,
  b: SupertagFieldSensitivity
): SupertagFieldSensitivity =>
  SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;

const fnv1aHex8 = (input: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

const c3Merge = (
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

export const resolveSupertagRegistry = (
  registry: SupertagSchemaRegistry
): SupertagSchemaResolutionResult => {
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const quarantined = new Set<string>();
  const normalizedDefs = new Map<
    string,
    {
      readonly def: SupertagSchemaDefinition;
      readonly id: string;
      readonly parents: readonly string[];
    }
  >();

  const rawEntries = Object.entries(registry.schemas ?? {});
  for (const [entryKey, def] of rawEntries) {
    const candidateRaw = def?.id ?? entryKey;
    const id = normalizeSupertagId(candidateRaw);
    if (!id) {
      diagnostics.push({
        code: 'invalid-tag-id',
        message: `Invalid supertag id "${String(candidateRaw)}".`,
        schemaId: String(candidateRaw),
      });
      quarantined.add(String(candidateRaw));
      continue;
    }
    const normalizedEntryKey = normalizeSupertagId(entryKey);
    if (normalizedEntryKey && normalizedEntryKey !== id) {
      diagnostics.push({
        code: 'invalid-tag-id',
        message: `Schema map key "${entryKey}" does not match normalized id "${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      continue;
    }
    if (normalizedDefs.has(id)) {
      diagnostics.push({
        code: 'duplicate-tag-id',
        message: `Duplicate normalized supertag id "${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      continue;
    }

    const seenFieldLower = new Set<string>();
    let fieldInvalid = false;
    for (const field of def.fields ?? []) {
      const rawKey = field?.key ?? '';
      if (isForbiddenPropertyKey(rawKey)) {
        diagnostics.push({
          code: 'forbidden-key',
          fieldKey: String(rawKey),
          message: `Forbidden field key "${String(rawKey)}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      const key = normalizePropertyKey(rawKey);
      if (!key) {
        diagnostics.push({
          code: 'invalid-field-key',
          fieldKey: String(rawKey),
          message: `Invalid field key "${String(rawKey)}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      const lower = key.toLowerCase();
      if (seenFieldLower.has(lower)) {
        diagnostics.push({
          code: 'duplicate-field-key',
          fieldKey: key,
          message: `Duplicate or case-colliding field key "${key}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      seenFieldLower.add(lower);
    }

    const parents: string[] = [];
    for (const rawParent of def.extends ?? []) {
      const parentId = normalizeSupertagId(rawParent);
      if (!parentId) {
        diagnostics.push({
          code: 'invalid-tag-id',
          message: `Invalid parent supertag id "${String(rawParent)}" on "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      if (!parents.includes(parentId)) parents.push(parentId);
    }

    normalizedDefs.set(id, { def, id, parents });
    if (fieldInvalid) quarantined.add(id);
  }

  let detectedCycle: readonly string[] | undefined;
  const mroCache = new Map<string, readonly string[]>();
  const visiting = new Set<string>();
  const stack: string[] = [];

  const computeMro = (id: string): readonly string[] | null => {
    if (quarantined.has(id)) return null;
    const cached = mroCache.get(id);
    if (cached) return cached;

    const entry = normalizedDefs.get(id);
    if (!entry) return null;

    if (visiting.has(id)) {
      const idx = stack.indexOf(id);
      const cyclePath = [...stack.slice(Math.max(0, idx)), id];
      if (!detectedCycle) detectedCycle = cyclePath;
      diagnostics.push({
        code: 'cycle',
        message: `Cyclic supertag inheritance detected: ${cyclePath.join(' -> ')}.`,
        schemaId: id,
      });
      for (const c of cyclePath) quarantined.add(c);
      return null;
    }

    visiting.add(id);
    stack.push(id);

    const parentMros: Array<readonly string[]> = [];
    let failed = false;
    for (const parentId of entry.parents) {
      if (!normalizedDefs.has(parentId)) {
        diagnostics.push({
          code: 'missing-parent',
          message: `Supertag "#${id}" extends unknown parent "#${parentId}".`,
          schemaId: id,
        });
        quarantined.add(id);
        failed = true;
        continue;
      }
      const pmro = computeMro(parentId);
      if (!pmro) {
        quarantined.add(id);
        failed = true;
        continue;
      }
      parentMros.push(pmro);
    }

    stack.pop();
    visiting.delete(id);

    if (failed) return null;

    const merged =
      entry.parents.length === 0
        ? [id]
        : (() => {
            const tail = c3Merge([...parentMros, entry.parents]);
            return tail ? [id, ...tail] : null;
          })();

    if (!merged) {
      diagnostics.push({
        code: 'inconsistent-mro',
        message: `Inconsistent C3 MRO precedence order on supertag "#${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      return null;
    }

    mroCache.set(id, merged);
    return merged;
  };

  for (const id of [...normalizedDefs.keys()].sort()) {
    computeMro(id);
  }

  const resolved: Record<string, ResolvedSupertagSchema> = {};

  for (const id of [...normalizedDefs.keys()].sort()) {
    if (quarantined.has(id)) continue;
    const mro = mroCache.get(id);
    if (!mro) continue;

    // Walk base-to-derived (reverse MRO) so parent invariants are checked against child overrides.
    const fieldsByLower = new Map<string, ResolvedSupertagField>();
    let schemaLocked = false;
    let schemaFailed = false;

    for (let i = mro.length - 1; i >= 0; i -= 1) {
      const ancestorId = mro[i];
      const ancestorEntry = normalizedDefs.get(ancestorId);
      if (!ancestorEntry) continue;
      if (ancestorEntry.def.locked) schemaLocked = true;

      for (const rawField of ancestorEntry.def.fields ?? []) {
        const key = normalizePropertyKey(rawField.key);
        if (!key) continue;
        const lower = key.toLowerCase();
        const incomingSensitivity: SupertagFieldSensitivity =
          rawField.sensitivity ?? 'public';
        const incomingLocked = Boolean(rawField.locked);
        const incomingRequired = Boolean(rawField.required);

        const existing = fieldsByLower.get(lower);
        if (!existing) {
          fieldsByLower.set(lower, {
            ...rawField,
            definedOn: ancestorId,
            key,
            locked: incomingLocked,
            required: incomingRequired,
            sensitivity: incomingSensitivity,
          });
          continue;
        }

        if (existing.key !== key) {
          diagnostics.push({
            code: 'duplicate-field-key',
            fieldKey: key,
            message: `Field key "${key}" on "#${ancestorId}" collides case-insensitively with "${existing.key}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        if (existing.type !== rawField.type) {
          diagnostics.push({
            code: 'field-type-conflict',
            fieldKey: key,
            message: `Field "${key}" type "${rawField.type}" on "#${ancestorId}" conflicts with inherited type "${existing.type}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        if (
          (existing.locked && rawField.locked === false) ||
          (existing.required && rawField.required === false) ||
          (rawField.sensitivity !== undefined &&
            SENSITIVITY_RANK[rawField.sensitivity] <
              SENSITIVITY_RANK[existing.sensitivity])
        ) {
          diagnostics.push({
            code: 'security-weakening',
            fieldKey: key,
            message: `Supertag "#${ancestorId}" weakens inherited security metadata for field "${key}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        fieldsByLower.set(lower, {
          ...existing,
          ...rawField,
          definedOn: existing.definedOn,
          key: existing.key,
          locked: existing.locked || incomingLocked,
          required: existing.required || incomingRequired,
          sensitivity: maxSensitivity(
            existing.sensitivity,
            incomingSensitivity
          ),
        });
      }
    }

    if (schemaFailed) {
      quarantined.add(id);
      continue;
    }

    const fieldsRecord: Record<string, ResolvedSupertagField> = {};
    for (const field of [...fieldsByLower.values()].sort((a, b) =>
      a.key.localeCompare(b.key)
    )) {
      fieldsRecord[field.key] = field;
    }

    resolved[id] = {
      ancestors: mro.slice(1),
      fields: fieldsRecord,
      id,
      locked: schemaLocked,
      mro,
    };
  }

  const quarantinedIds = [...quarantined].sort();
  const ok = diagnostics.length === 0;
  return {
    ...(detectedCycle ? { cycle: detectedCycle } : {}),
    diagnostics,
    ...(ok
      ? {}
      : { error: diagnostics[0]?.message ?? 'Invalid supertag registry.' }),
    ok,
    quarantinedIds,
    resolved,
  };
};

export const resolveEffectiveDocSchema = (
  supertags: readonly string[],
  registry: SupertagSchemaRegistry
): ResolvedEffectiveDocSchema => {
  const resolution = resolveSupertagRegistry(registry);
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const normalizedTags: string[] = [];
  const seenTags = new Set<string>();

  for (const raw of supertags) {
    const id = normalizeSupertagId(raw);
    if (!id || seenTags.has(id)) continue;
    seenTags.add(id);
    normalizedTags.push(id);
  }
  normalizedTags.sort();

  const fieldsByLower = new Map<string, ResolvedSupertagField>();
  let locked = false;

  for (const tagId of normalizedTags) {
    const schema = resolution.resolved[tagId];
    if (!schema) continue;
    if (schema.locked) locked = true;

    for (const field of Object.values(schema.fields)) {
      const lower = field.key.toLowerCase();
      const existing = fieldsByLower.get(lower);
      if (!existing) {
        fieldsByLower.set(lower, field);
        continue;
      }
      if (existing.key !== field.key) {
        diagnostics.push({
          code: 'duplicate-field-key',
          fieldKey: field.key,
          message: `Case-colliding fields "${existing.key}" and "${field.key}" across attached supertags.`,
          schemaId: tagId,
        });
        continue;
      }
      if (existing.type !== field.type) {
        diagnostics.push({
          code: 'field-type-conflict',
          fieldKey: field.key,
          message: `Field "${field.key}" has conflicting types "${existing.type}" and "${field.type}" across attached supertags.`,
          schemaId: tagId,
        });
        continue;
      }
      fieldsByLower.set(lower, {
        ...existing,
        locked: existing.locked || field.locked,
        required: existing.required || field.required,
        sensitivity: maxSensitivity(existing.sensitivity, field.sensitivity),
      });
    }
  }

  const fields: Record<string, ResolvedSupertagField> = {};
  const lockedFields: string[] = [];
  for (const field of [...fieldsByLower.values()].sort((a, b) =>
    a.key.localeCompare(b.key)
  )) {
    fields[field.key] = field;
    if (field.locked) lockedFields.push(field.key);
  }

  return {
    diagnostics,
    fields,
    locked,
    lockedFields,
    ok: diagnostics.length === 0,
    supertags: normalizedTags,
  };
};

export const expandSupertagDescendants = (
  registry: SupertagSchemaRegistry,
  tagId: string
): readonly string[] => {
  const target = normalizeSupertagId(tagId);
  if (!target) return [];
  const resolution = resolveSupertagRegistry(registry);
  const out = new Set<string>([target]);
  for (const schema of Object.values(resolution.resolved)) {
    if (schema.mro.includes(target)) {
      out.add(schema.id);
    }
  }
  return [...out].sort();
};

const isUnacceptedInsertNode = (node: Record<string, unknown>): boolean => {
  if (node.authoredInsert === true || node.suggestionInsert === true) {
    return true;
  }
  if (isPlainObject(node.authored) && node.authored.kind === 'insert') {
    return true;
  }
  for (const [key, val] of Object.entries(node)) {
    if (
      key.startsWith('suggestion_') &&
      isPlainObject(val) &&
      val.type === 'insert'
    ) {
      return true;
    }
  }
  return false;
};

const parseScalarLiteral = (rawInput: string): SupertagScalarValue => {
  const raw = rawInput.trim();
  if (raw.length === 0 || raw === 'null' || raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    const inner = raw.slice(1, -1);
    return raw.startsWith('"')
      ? inner
          .replaceAll('\\n', '\n')
          .replaceAll('\\"', '"')
          .replaceAll('\\\\', '\\')
      : inner.replaceAll("''", "'");
  }
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => {
        const parsed = parseScalarLiteral(item);
        return parsed === null ? '' : String(parsed);
      })
      .filter((item) => item.length > 0);
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return normalizeZero(n);
  }
  return raw;
};

const coerceScalarValue = (value: unknown): SupertagScalarValue | undefined => {
  if (value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? normalizeZero(value) : undefined;
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') items.push(item);
      else if (typeof item === 'number' && Number.isFinite(item)) {
        items.push(String(item));
      } else if (typeof item === 'boolean') {
        items.push(String(item));
      }
    }
    return items;
  }
  return undefined;
};

const collectAcceptedTextFromElement = (
  node: Record<string, unknown>
): string => {
  if (isUnacceptedInsertNode(node)) return '';
  if (typeof node.type === 'string' && SKIPPED_BLOCK_TYPES.has(node.type)) {
    return '';
  }
  if (typeof node.text === 'string') {
    if (node.code === true) return '';
    return node.text;
  }
  if (!Array.isArray(node.children)) return '';
  let out = '';
  for (const child of node.children) {
    if (!isPlainObject(child)) continue;
    if (typeof child.type === 'string' && child.type === 'supertag') {
      continue;
    }
    out += collectAcceptedTextFromElement(child);
  }
  return out;
};

export const extractInlinePropertiesFromNodes = (
  nodes: readonly unknown[]
): Readonly<{
  properties: Readonly<Record<string, SupertagScalarValue>>;
  supertags: readonly string[];
}> => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();

  const walk = (list: readonly unknown[]): void => {
    for (const rawNode of list) {
      if (!isPlainObject(rawNode)) continue;
      if (isUnacceptedInsertNode(rawNode)) continue;
      const nodeType = typeof rawNode.type === 'string' ? rawNode.type : '';
      if (nodeType && SKIPPED_BLOCK_TYPES.has(nodeType)) continue;

      if (nodeType === 'supertag') {
        const rawTag =
          typeof rawNode.tag === 'string'
            ? rawNode.tag
            : typeof rawNode.value === 'string'
              ? rawNode.value
              : '';
        const normalized = normalizeSupertagId(rawTag);
        if (normalized) tags.add(normalized);
        continue;
      }

      if (typeof rawNode.text === 'string') {
        if (rawNode.code === true) continue;
        INLINE_TAG_RE.lastIndex = 0;
        let match = INLINE_TAG_RE.exec(rawNode.text);
        while (match !== null) {
          const normalized = normalizeSupertagId(match[1] ?? '');
          if (normalized) tags.add(normalized);
          match = INLINE_TAG_RE.exec(rawNode.text);
        }
        continue;
      }

      if (Array.isArray(rawNode.children)) {
        const hasBlockChild = rawNode.children.some(
          (child) =>
            isPlainObject(child) &&
            Array.isArray(child.children) &&
            child.type !== 'supertag' &&
            child.type !== 'a' &&
            child.type !== 'link'
        );

        if (!hasBlockChild) {
          const lineText = collectAcceptedTextFromElement(rawNode);
          const lineMatch = INLINE_PROP_LINE_RE.exec(lineText);
          if (lineMatch) {
            const key = normalizePropertyKey(lineMatch[1] ?? '');
            if (key) {
              properties[key] = parseScalarLiteral(lineMatch[2] ?? '');
            }
          } else {
            INLINE_BRACKET_PROP_RE.lastIndex = 0;
            let bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            while (bMatch !== null) {
              const key = normalizePropertyKey(bMatch[1] ?? '');
              if (key) {
                properties[key] = parseScalarLiteral(bMatch[2] ?? '');
              }
              bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            }
          }
        }

        walk(rawNode.children);
      }
    }
  };

  walk(nodes);

  return {
    properties,
    supertags: [...tags].sort(),
  };
};

const parseStrictFrontmatterText = (
  rawYaml: string
): Readonly<{
  error?: string;
  fields: Readonly<Record<string, SupertagScalarValue>>;
  ok: boolean;
  tags: readonly string[];
  title?: string;
}> => {
  const fields: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();
  const seenKeys = new Set<string>();
  let title: string | undefined;

  const lines = rawYaml.replaceAll('\r\n', '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(line)) {
      return {
        error: `Unexpected indentation at frontmatter line ${i + 1}.`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      return {
        error: `Malformed frontmatter line ${i + 1}.`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const rawKey = line.slice(0, colonIdx).trim();
    if (isForbiddenPropertyKey(rawKey)) {
      return {
        error: `Forbidden frontmatter key "${rawKey}".`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenKeys.has(lowerKey)) {
      return {
        error: `Duplicate frontmatter key "${rawKey}".`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    seenKeys.add(lowerKey);

    const rest = line.slice(colonIdx + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return {
        error: `YAML anchors, aliases, and custom tags are forbidden in frontmatter.`,
        fields: {},
        ok: false,
        tags: [],
      };
    }

    let value: SupertagScalarValue;
    if (rest.length === 0) {
      const listItems: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const sub = lines[j];
        if (sub.trim().length === 0 || sub.trim().startsWith('#')) {
          j += 1;
          continue;
        }
        const itemMatch = /^\s+-\s+(.*)$/.exec(sub);
        if (!itemMatch) break;
        const parsedItem = parseScalarLiteral(itemMatch[1] ?? '');
        if (parsedItem !== null) listItems.push(String(parsedItem));
        j += 1;
      }
      if (j === i + 1) {
        value = null;
      } else {
        value = listItems;
        i = j - 1;
      }
    } else {
      if (
        (rest.startsWith('"') && !rest.endsWith('"')) ||
        (rest.startsWith("'") && !rest.endsWith("'")) ||
        (rest.startsWith('[') && !rest.endsWith(']'))
      ) {
        return {
          error: `Unterminated scalar or array in frontmatter key "${rawKey}".`,
          fields: {},
          ok: false,
          tags: [],
        };
      }
      value = parseScalarLiteral(rest);
    }

    if (lowerKey === 'title' && typeof value === 'string' && value.trim()) {
      title = value.trim();
    } else if (lowerKey === 'tags' || lowerKey === 'supertags') {
      const list = Array.isArray(value)
        ? value
        : typeof value === 'string'
          ? [value]
          : [];
      for (const item of list) {
        const normalized = normalizeSupertagId(item);
        if (normalized) tags.add(normalized);
      }
    } else {
      const normalizedKey = normalizePropertyKey(rawKey);
      if (normalizedKey) {
        fields[normalizedKey] = value;
      }
    }
    i += 1;
  }

  return {
    fields,
    ok: true,
    tags: [...tags].sort(),
    ...(title !== undefined ? { title } : {}),
  };
};

const serializeFrontmatterScalar = (value: SupertagScalarValue): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
  }
  return JSON.stringify(value);
};

const extractTitleFromNodes = (
  nodes: readonly unknown[]
): string | undefined => {
  for (const node of nodes) {
    if (!isPlainObject(node)) continue;
    if (isUnacceptedInsertNode(node)) continue;
    if (node.type === 'h1' || (node.type === 'heading' && node.level === 1)) {
      const text = collectAcceptedTextFromElement(node).trim();
      if (text.length > 0) return text;
    }
  }
  return undefined;
};

const extractRecordBackedSupertags = (
  document: Record<string, unknown>
): Readonly<{
  properties: Readonly<Record<string, SupertagScalarValue>>;
  supertags: readonly string[];
}> => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();
  const { records } = document;
  if (!isPlainObject(records)) return { properties, supertags: [] };

  const propsSet = records[SUPERTAG_PROPS_RECORD_SET];
  if (isPlainObject(propsSet)) {
    const propsRow = propsSet[SUPERTAG_PROPS_RECORD_KEY];
    if (isPlainObject(propsRow)) {
      for (const [rawKey, rawVal] of Object.entries(propsRow)) {
        const key = normalizePropertyKey(rawKey);
        if (!key) continue;
        const coerced = coerceScalarValue(rawVal);
        if (coerced !== undefined) properties[key] = coerced;
      }
    }
  }

  const tagsSet = records[SUPERTAG_TAGS_RECORD_SET];
  if (isPlainObject(tagsSet)) {
    const tagsRow = tagsSet[SUPERTAG_TAGS_RECORD_KEY];
    if (isPlainObject(tagsRow) && Array.isArray(tagsRow.tags)) {
      for (const rawTag of tagsRow.tags) {
        if (typeof rawTag !== 'string') continue;
        const normalized = normalizeSupertagId(rawTag);
        if (normalized) tags.add(normalized);
      }
    }
  }

  return {
    properties,
    supertags: [...tags].sort(),
  };
};

export const extractSupertagDocumentState = (
  document: unknown,
  options?: ExtractSupertagDocumentOptions
): ExtractedSupertagDocumentState => {
  if (!isPlainObject(document)) {
    return {
      hasFrontmatter: false,
      properties: {},
      sources: {},
      supertags: [],
      title: options?.fallbackTitle ?? 'Untitled',
    };
  }

  const children = Array.isArray(document.children) ? document.children : [];
  const rootNodes: unknown[] = [...children];
  if (isPlainObject(document.roots)) {
    for (const rootKey of Object.keys(document.roots).sort()) {
      const rootVal = document.roots[rootKey];
      if (Array.isArray(rootVal)) rootNodes.push(...rootVal);
    }
  }

  const properties: Record<string, SupertagScalarValue> = {};
  const sources: Record<string, SupertagPropertySource> = {};
  const tags = new Set<string>();
  let title: string | undefined;
  let hasFrontmatter = false;
  let frontmatterError: string | undefined;

  // 1. Lowest precedence: local meta['markdown.frontmatter']
  if (isPlainObject(document.meta)) {
    const fm = document.meta['markdown.frontmatter'];
    if (isPlainObject(fm) && typeof fm.value === 'string') {
      hasFrontmatter = true;
      if (fm.format === 'yaml' || fm.format === undefined) {
        const parsed = parseStrictFrontmatterText(fm.value);
        if (!parsed.ok) {
          frontmatterError = parsed.error ?? 'Malformed frontmatter.';
        } else {
          if (parsed.title) ({ title } = parsed);
          for (const tag of parsed.tags) tags.add(tag);
          for (const [k, v] of Object.entries(parsed.fields)) {
            properties[k] = v;
            sources[k] = 'frontmatter';
          }
        }
      }
    }
  }

  // 2. Second precedence: replicated accepted inline children
  const inline = extractInlinePropertiesFromNodes(rootNodes);
  for (const tag of inline.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(inline.properties)) {
    properties[k] = v;
    sources[k] = 'inline';
  }

  // 3. Highest precedence: replicated #1 records
  const rec = extractRecordBackedSupertags(document);
  for (const tag of rec.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(rec.properties)) {
    properties[k] = v;
    sources[k] = 'record';
  }

  const headingTitle = extractTitleFromNodes(children);
  const resolvedTitle =
    title ?? headingTitle ?? options?.fallbackTitle ?? 'Untitled';

  return {
    ...(frontmatterError ? { frontmatterError } : {}),
    hasFrontmatter,
    properties,
    sources,
    supertags: [...tags].sort(),
    title: resolvedTitle,
  };
};

const isValueValidForField = (
  value: SupertagScalarValue,
  field: SupertagFieldDefinition
): Readonly<{ code?: 'invalid-option' | 'invalid-type'; ok: boolean }> => {
  if (value === null) return { ok: true };
  switch (field.type) {
    case 'boolean': {
      return typeof value === 'boolean'
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'number': {
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'date': {
      return typeof value === 'string' && ISO_DATE_RE.test(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'url': {
      return typeof value === 'string' && SAFE_URL_RE.test(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'text':
    case 'relation': {
      return typeof value === 'string'
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'select': {
      if (typeof value !== 'string') return { code: 'invalid-type', ok: false };
      if (
        field.options &&
        field.options.length > 0 &&
        !field.options.includes(value)
      ) {
        return { code: 'invalid-option', ok: false };
      }
      return { ok: true };
    }
    case 'multi-select': {
      if (!Array.isArray(value)) return { code: 'invalid-type', ok: false };
      for (const item of value) {
        if (typeof item !== 'string') {
          return { code: 'invalid-type', ok: false };
        }
        if (
          field.options &&
          field.options.length > 0 &&
          !field.options.includes(item)
        ) {
          return { code: 'invalid-option', ok: false };
        }
      }
      return { ok: true };
    }
    default: {
      return { code: 'invalid-type', ok: false };
    }
  }
};

export const evaluateDocumentAgainstSchemas = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry
): SupertagValidationResult => {
  const resolution = resolveSupertagRegistry(registry);
  const issues: SupertagValidationIssue[] = [];
  const normalizedTags = new Set<string>();

  for (const raw of doc.supertags) {
    const id = normalizeSupertagId(raw);
    if (!id) continue;
    normalizedTags.add(id);
    if (resolution.quarantinedIds.includes(id)) {
      issues.push({
        code: 'quarantined-schema',
        message: `Supertag "#${id}" is quarantined due to a schema error.`,
        tag: id,
      });
    } else if (!resolution.resolved[id]) {
      issues.push({
        code: 'unknown-schema',
        message: `Unknown supertag "#${id}".`,
        tag: id,
      });
    }
  }

  // Enforce requiredOnCollection across resolved schemas
  if (doc.collection) {
    for (const [id, def] of Object.entries(registry.schemas ?? {})) {
      const normalizedId = normalizeSupertagId(def.id ?? id);
      if (!normalizedId || !resolution.resolved[normalizedId]) continue;
      if (def.requiredOnCollection === doc.collection) {
        const descendants = expandSupertagDescendants(registry, normalizedId);
        const hasRequired = descendants.some((tag) => normalizedTags.has(tag));
        if (!hasRequired) {
          issues.push({
            code: 'missing-required-tag',
            message: `Collection "${doc.collection}" requires supertag "#${normalizedId}".`,
            tag: normalizedId,
          });
        }
      }
    }
  }

  const effective = resolveEffectiveDocSchema([...normalizedTags], registry);
  for (const diag of effective.diagnostics) {
    issues.push({
      code: 'field-type-conflict',
      ...(diag.fieldKey ? { field: diag.fieldKey } : {}),
      message: diag.message,
      tag: diag.schemaId,
    });
  }

  for (const field of Object.values(effective.fields)) {
    const hasOwn = Object.hasOwn(doc.properties, field.key);
    const val = hasOwn
      ? (doc.properties[field.key] ?? null)
      : (field.defaultValue ?? null);
    if (
      field.required &&
      (val === null ||
        val === undefined ||
        val === '' ||
        (Array.isArray(val) && val.length === 0))
    ) {
      issues.push({
        code: 'missing-required-field',
        field: field.key,
        message: `Required field "${field.key}" (from #${field.definedOn}) is missing.`,
        tag: field.definedOn,
      });
      continue;
    }
    if (val !== null && val !== undefined) {
      const check = isValueValidForField(val, field);
      if (!check.ok) {
        issues.push({
          code: check.code ?? 'invalid-type',
          field: field.key,
          message: `Field "${field.key}" failed ${check.code ?? 'validation'} for type "${field.type}".`,
          tag: field.definedOn,
        });
      }
    }
  }

  return {
    issues,
    ok: issues.length === 0,
  };
};

const VALID_FILTER_OPS = new Set<SupertagBaseFilterOp>([
  'contains',
  'eq',
  'exists',
  'gt',
  'gte',
  'in',
  'lt',
  'lte',
  'neq',
]);

const VALID_VIEW_TYPES = new Set<SupertagBaseViewSpec['viewType']>([
  'board',
  'cards',
  'table',
]);

const ALLOWED_BASE_TOP_KEYS = new Set<string>([
  'columns',
  'filterTag',
  'filters',
  'groupBy',
  'limit',
  'name',
  'order',
  'sort',
  'type',
  'viewType',
  'views',
]);

const parseFilterShorthand = (raw: string): SupertagBaseFilterClause | null => {
  const trimmed = raw.trim();
  const existsMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+exists$/i.exec(
    trimmed
  );
  if (existsMatch) {
    const field = normalizePropertyKey(existsMatch[1] ?? '');
    return field ? { field, op: 'exists' } : null;
  }
  const inMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+in\s+(\[.*\])$/i.exec(
    trimmed
  );
  if (inMatch) {
    const field = normalizePropertyKey(inMatch[1] ?? '');
    if (!field) return null;
    const rawList = (inMatch[2] ?? '').slice(1, -1).trim();
    const values =
      rawList.length === 0
        ? []
        : rawList.split(',').map((item) => parseScalarLiteral(item));
    return { field, op: 'in', values };
  }
  const cmpMatch =
    /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s*(==|=|!=|>=|<=|>|<|contains)\s*(.+)$/i.exec(
      trimmed
    );
  if (!cmpMatch) return null;
  const field = normalizePropertyKey(cmpMatch[1] ?? '');
  if (!field) return null;
  const opRaw = (cmpMatch[2] ?? '').toLowerCase();
  const opMap: Readonly<
    Record<string, 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq'>
  > = {
    '!=': 'neq',
    '<': 'lt',
    '<=': 'lte',
    '=': 'eq',
    '==': 'eq',
    '>': 'gt',
    '>=': 'gte',
    contains: 'contains',
  };
  const op = opMap[opRaw];
  if (!op) return null;
  return {
    field,
    op,
    value: parseScalarLiteral(cmpMatch[3] ?? ''),
  };
};

export const parseSupertagBaseYaml = (
  yaml: string
): Readonly<{
  error?: string;
  ok: boolean;
  spec?: SupertagBaseViewSpec;
  views?: readonly SupertagBaseViewSpec[];
}> => {
  if (typeof yaml !== 'string' || yaml.trim().length === 0) {
    return { error: 'Empty .base YAML input.', ok: false };
  }
  if (utf8ByteLength(yaml) > 32_768) {
    return { error: '.base YAML exceeds 32 KB limit.', ok: false };
  }

  const lines = yaml.replaceAll('\r\n', '\n').split('\n');
  let name = 'Untitled View';
  let viewType: SupertagBaseViewSpec['viewType'] = 'table';
  let filterTag: string | undefined;
  let columns: string[] = [];
  const filters: SupertagBaseFilterClause[] = [];
  let sort: Readonly<{ direction: 'asc' | 'desc'; field: string }> | undefined;
  let groupBy: string | undefined;
  let limit: number | undefined;
  const multiViews: SupertagBaseViewSpec[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(rawLine)) {
      return { error: `Unexpected indentation at line ${i + 1}.`, ok: false };
    }
    const colon = rawLine.indexOf(':');
    if (colon <= 0) {
      return { error: `Invalid YAML line ${i + 1}.`, ok: false };
    }
    const key = rawLine.slice(0, colon).trim();
    if (isForbiddenPropertyKey(key) || !ALLOWED_BASE_TOP_KEYS.has(key)) {
      return {
        error: `Unsupported or forbidden .base key "${key}".`,
        ok: false,
      };
    }
    const rest = rawLine.slice(colon + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return {
        error: 'YAML anchors/aliases/tags are forbidden in .base.',
        ok: false,
      };
    }

    if (key === 'name') {
      const parsed = parseScalarLiteral(rest);
      name = parsed === null ? 'Untitled View' : String(parsed);
    } else if (key === 'viewType' || key === 'type') {
      const rawType = String(parseScalarLiteral(rest) ?? '').toLowerCase();
      if (!VALID_VIEW_TYPES.has(rawType as SupertagBaseViewSpec['viewType'])) {
        return { error: `Unsupported viewType "${rawType}".`, ok: false };
      }
      viewType = rawType as SupertagBaseViewSpec['viewType'];
    } else if (key === 'filterTag') {
      const normalized = normalizeSupertagId(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid filterTag "${rest}".`, ok: false };
      }
      filterTag = normalized;
    } else if (key === 'groupBy') {
      const normalized = normalizePropertyKey(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid groupBy field "${rest}".`, ok: false };
      }
      groupBy = normalized;
    } else if (key === 'limit') {
      const n = Number(parseScalarLiteral(rest));
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return {
          error: `Invalid limit "${rest}" (expected integer 1..500).`,
          ok: false,
        };
      }
      limit = n;
    } else if (key === 'columns' || key === 'order') {
      const nextCols: string[] = [];
      if (rest.startsWith('[') && rest.endsWith(']')) {
        const list = parseScalarLiteral(rest);
        if (Array.isArray(list)) {
          for (const item of list) {
            const col = normalizePropertyKey(item);
            if (!col) {
              return { error: `Invalid column key "${item}".`, ok: false };
            }
            nextCols.push(col);
          }
        }
      } else if (rest.length === 0) {
        let j = i + 1;
        while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
          const item = String(
            parseScalarLiteral(lines[j].replace(/^\s+-\s+/, '')) ?? ''
          );
          const col = normalizePropertyKey(item);
          if (!col) {
            return { error: `Invalid column key "${item}".`, ok: false };
          }
          nextCols.push(col);
          j += 1;
        }
        i = j - 1;
      }
      columns = nextCols;
    } else if (key === 'sort') {
      if (rest.length > 0) {
        const parts = String(parseScalarLiteral(rest) ?? '')
          .trim()
          .split(/\s+/);
        const field = normalizePropertyKey(parts[0] ?? '');
        const dir = (parts[1] ?? 'asc').toLowerCase();
        if (!field || (dir !== 'asc' && dir !== 'desc')) {
          return { error: `Invalid sort "${rest}".`, ok: false };
        }
        sort = { direction: dir, field };
      } else {
        let sortField = '';
        let sortDir: 'asc' | 'desc' = 'asc';
        let j = i + 1;
        while (j < lines.length && /^\s+/.test(lines[j])) {
          const sub = lines[j].trim();
          const sc = sub.indexOf(':');
          if (sc > 0) {
            const sk = sub.slice(0, sc).trim();
            const sv = String(parseScalarLiteral(sub.slice(sc + 1)) ?? '');
            if (sk === 'field' || sk === 'property') {
              sortField = normalizePropertyKey(sv);
            } else if (sk === 'direction') {
              if (sv !== 'asc' && sv !== 'desc') {
                return { error: `Invalid sort direction "${sv}".`, ok: false };
              }
              sortDir = sv;
            }
          }
          j += 1;
        }
        if (!sortField) return { error: 'Missing sort field.', ok: false };
        sort = { direction: sortDir, field: sortField };
        i = j - 1;
      }
    } else if (key === 'filters') {
      let j = i + 1;
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j].trim();
        if (sub.length === 0 || sub.startsWith('#')) {
          j += 1;
          continue;
        }
        if (sub.startsWith('- ')) {
          const expr = sub.slice(2).trim();
          if (expr.includes(':')) {
            // Structured object filter item
            let fField = '';
            let fOp: SupertagBaseFilterOp | '' = '';
            let fValue: SupertagScalarValue = null;
            let fValues: SupertagScalarValue[] | undefined;
            const consumePair = (pairLine: string): boolean => {
              const pc = pairLine.indexOf(':');
              if (pc <= 0) return false;
              const pk = pairLine.slice(0, pc).trim();
              const pv = pairLine.slice(pc + 1).trim();
              if (pk === 'field') {
                fField = normalizePropertyKey(
                  String(parseScalarLiteral(pv) ?? '')
                );
              } else if (pk === 'op') {
                const opCand = String(parseScalarLiteral(pv) ?? '');
                if (VALID_FILTER_OPS.has(opCand as SupertagBaseFilterOp)) {
                  fOp = opCand as SupertagBaseFilterOp;
                }
              } else if (pk === 'value') {
                fValue = parseScalarLiteral(pv);
              } else if (
                pk === 'values' &&
                pv.startsWith('[') &&
                pv.endsWith(']')
              ) {
                const inner = pv.slice(1, -1).trim();
                fValues =
                  inner.length === 0
                    ? []
                    : inner.split(',').map((item) => parseScalarLiteral(item));
              }
              return true;
            };
            consumePair(expr);
            let k = j + 1;
            while (
              k < lines.length &&
              /^\s{4,}/.test(lines[k]) &&
              !lines[k].trim().startsWith('- ')
            ) {
              consumePair(lines[k].trim());
              k += 1;
            }
            if (!fField || !fOp) {
              return {
                error: `Malformed structured filter at line ${j + 1}.`,
                ok: false,
              };
            }
            if (fOp === 'exists') filters.push({ field: fField, op: 'exists' });
            else if (fOp === 'in') {
              filters.push({
                field: fField,
                op: 'in',
                values: fValues ?? (Array.isArray(fValue) ? fValue : [fValue]),
              });
            } else {
              filters.push({ field: fField, op: fOp, value: fValue });
            }
            j = k;
            continue;
          }
          const parsedClause = parseFilterShorthand(
            String(parseScalarLiteral(expr) ?? expr)
          );
          if (!parsedClause) {
            return { error: `Invalid filter expression "${expr}".`, ok: false };
          }
          filters.push(parsedClause);
        }
        j += 1;
      }
      i = j - 1;
    } else if (key === 'views') {
      // Obsidian multi-view subset (`views:` list of view specs)
      let j = i + 1;
      let currentBlock: string[] = [];
      const flushBlock = (): string | null => {
        if (currentBlock.length === 0) return null;
        const subParsed = parseSupertagBaseYaml(currentBlock.join('\n'));
        if (!subParsed.ok || !subParsed.spec) {
          return subParsed.error ?? 'Invalid nested view in views[].';
        }
        multiViews.push(subParsed.spec);
        currentBlock = [];
        return null;
      };
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j];
        if (/^\s{2}-\s+/.test(sub)) {
          const err = flushBlock();
          if (err) return { error: err, ok: false };
          currentBlock.push(sub.replace(/^\s{2}-\s+/, ''));
        } else {
          currentBlock.push(sub.replace(/^\s{4}/, ''));
        }
        j += 1;
      }
      const err = flushBlock();
      if (err) return { error: err, ok: false };
      i = j - 1;
    }

    i += 1;
  }

  if (multiViews.length > 0) {
    const mergedViews = multiViews.map((v) => ({
      ...v,
      ...(filterTag && !v.filterTag ? { filterTag } : {}),
      filters: [...filters, ...v.filters],
    }));
    return {
      ok: true,
      spec: mergedViews[0],
      views: mergedViews,
    };
  }

  const spec: SupertagBaseViewSpec = {
    columns,
    ...(filterTag ? { filterTag } : {}),
    filters,
    ...(groupBy ? { groupBy } : {}),
    ...(limit !== undefined ? { limit } : {}),
    name,
    ...(sort ? { sort } : {}),
    viewType,
  };
  return { ok: true, spec, views: [spec] };
};

const fieldTypeToGeneratedColumnType = (
  fieldType: SupertagFieldType
): 'boolean' | 'number' | 'text' | null => {
  switch (fieldType) {
    case 'boolean': {
      return 'boolean';
    }
    case 'number': {
      return 'number';
    }
    case 'date':
    case 'relation':
    case 'select':
    case 'text':
    case 'url': {
      return 'text';
    }
    case 'multi-select': {
      return null;
    }
    default: {
      return null;
    }
  }
};

const sanitizeGeneratedColumnName = (
  key: string,
  usedLowerNames: Set<string>
): string => {
  let base = key.replaceAll(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(base)) base = `p_${base}`;
  base = base.slice(0, 49);
  if (VALID_GC_NAME_RE.test(base) && !usedLowerNames.has(base.toLowerCase())) {
    usedLowerNames.add(base.toLowerCase());
    return base;
  }
  const suffix = `_${fnv1aHex8(key)}`;
  const candidate = `${base.slice(0, 49 - suffix.length)}${suffix}`;
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
};

export const deriveSupertagGeneratedColumns = (
  registry: SupertagSchemaRegistry
): readonly SupertagGeneratedColumnSpec[] => {
  const resolution = resolveSupertagRegistry(registry);
  const typeByKey = new Map<
    string,
    'boolean' | 'conflict' | 'number' | 'text'
  >();

  for (const schema of Object.values(resolution.resolved)) {
    for (const field of Object.values(schema.fields)) {
      if (field.indexed === false) continue;
      const gcType = fieldTypeToGeneratedColumnType(field.type);
      if (!gcType) continue;
      const existing = typeByKey.get(field.key);
      if (!existing) {
        typeByKey.set(field.key, gcType);
      } else if (existing !== gcType) {
        typeByKey.set(field.key, 'conflict');
      }
    }
  }

  const usedLowerNames = new Set<string>();
  const specs: SupertagGeneratedColumnSpec[] = [];
  for (const key of [...typeByKey.keys()].sort()) {
    const gcType = typeByKey.get(key);
    if (!gcType || gcType === 'conflict') continue;
    const name = sanitizeGeneratedColumnName(key, usedLowerNames);
    specs.push({
      name,
      path: `properties.${key}`,
      storage: 'virtual',
      table: 'docs',
      type: gcType,
    });
  }

  return specs;
};

const countShapeFilterNodes = (filter: SupertagShapeFilter): number => {
  if (filter.op === 'and' || filter.op === 'or') {
    let total = 1;
    for (const child of filter.filters) total += countShapeFilterNodes(child);
    return total;
  }
  if (filter.op === 'not') return 1 + countShapeFilterNodes(filter.filter);
  return 1;
};

const scalarToShapePrimitive = (
  val: SupertagScalarValue
): SupertagShapePrimitive => {
  if (Array.isArray(val)) return val.join(',');
  return val as SupertagShapePrimitive;
};

export const compileSupertagBaseToShapeFilter = (
  spec: SupertagBaseViewSpec,
  registry: SupertagSchemaRegistry
): Readonly<{
  error?: string;
  filter?: SupertagShapeFilter;
  nodeCount: number;
  ok: boolean;
}> => {
  const clauses: SupertagShapeFilter[] = [];

  if (spec.filterTag) {
    const descendants = expandSupertagDescendants(registry, spec.filterTag);
    if (descendants.length === 1) {
      clauses.push({
        field: 'tags',
        op: 'contains',
        value: descendants[0],
      });
    } else if (descendants.length > 1) {
      clauses.push({
        filters: descendants.map((tag) => ({
          field: 'tags',
          op: 'contains',
          value: tag,
        })),
        op: 'or',
      });
    }
  }

  for (const clause of spec.filters) {
    const key = normalizePropertyKey(clause.field);
    if (!key) {
      return {
        error: `Invalid filter field "${clause.field}".`,
        nodeCount: 0,
        ok: false,
      };
    }
    const fieldPath = `properties.${key}`;
    if (clause.op === 'exists') {
      clauses.push({ field: fieldPath, op: 'exists' });
    } else if (clause.op === 'in') {
      clauses.push({
        field: fieldPath,
        op: 'in',
        values: clause.values.map(scalarToShapePrimitive),
      });
    } else {
      clauses.push({
        field: fieldPath,
        op: clause.op,
        value: scalarToShapePrimitive(clause.value),
      });
    }
  }

  const filter: SupertagShapeFilter | undefined =
    clauses.length === 0
      ? undefined
      : clauses.length === 1
        ? clauses[0]
        : { filters: clauses, op: 'and' };

  const nodeCount = filter ? countShapeFilterNodes(filter) : 0;
  if (nodeCount > SUPERTAG_MAX_SHAPE_FILTER_NODES) {
    return {
      error: `Compiled ShapeFilter has ${nodeCount} nodes (max ${SUPERTAG_MAX_SHAPE_FILTER_NODES}).`,
      nodeCount,
      ok: false,
    };
  }

  return {
    ...(filter ? { filter } : {}),
    nodeCount,
    ok: true,
  };
};

const getEffectiveDocProperty = (
  doc: SupertagDocumentRecord,
  field: string,
  registry: SupertagSchemaRegistry
): Readonly<{ exists: boolean; value: SupertagScalarValue }> => {
  if (Object.hasOwn(doc.properties, field)) {
    return { exists: true, value: doc.properties[field] ?? null };
  }
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const def = effective.fields[field];
  if (def && def.defaultValue !== undefined) {
    return { exists: true, value: def.defaultValue };
  }
  return { exists: false, value: null };
};

const matchesScalarEquality = (
  left: SupertagScalarValue,
  right: SupertagScalarValue
): boolean => {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, idx) => item === right[idx])
    );
  }
  return false;
};

/**
 * Matches `#9` `plitejs/workspace/query` 2-valued SQLite predicate semantics:
 * - missing property evaluates `false` for `neq` (while explicit `null`, `true`, or another value matches `neq(1)`)
 * - strict JSON type matching (boolean `true` never equals number `1`)
 */
const matchesBaseFilterClause = (
  doc: SupertagDocumentRecord,
  clause: SupertagBaseFilterClause,
  registry: SupertagSchemaRegistry
): boolean => {
  const { exists, value } = getEffectiveDocProperty(
    doc,
    clause.field,
    registry
  );

  if (clause.op === 'exists') return exists;
  if (!exists) return false;

  if (clause.op === 'in') {
    return clause.values.some((candidate) =>
      matchesScalarEquality(value, candidate)
    );
  }

  const target = clause.value;
  switch (clause.op) {
    case 'eq': {
      return matchesScalarEquality(value, target);
    }
    case 'neq': {
      return !matchesScalarEquality(value, target);
    }
    case 'gt': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value > target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value > target;
      }
      return false;
    }
    case 'gte': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value >= target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value >= target;
      }
      return false;
    }
    case 'lt': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value < target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value < target;
      }
      return false;
    }
    case 'lte': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value <= target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value <= target;
      }
      return false;
    }
    case 'contains': {
      if (Array.isArray(value)) {
        return typeof target === 'string' && value.includes(target);
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value.includes(target);
      }
      return false;
    }
    default: {
      return false;
    }
  }
};

const sortTypeRank = (value: SupertagScalarValue, exists: boolean): number => {
  if (!exists || value === null) return 99;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  return 4;
};

export const compareSupertagSortValues = (
  left: Readonly<{ exists: boolean; value: SupertagScalarValue }>,
  right: Readonly<{ exists: boolean; value: SupertagScalarValue }>,
  direction: 'asc' | 'desc'
): number => {
  const leftMissing = !left.exists || left.value === null;
  const rightMissing = !right.exists || right.value === null;
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;

  const mult = direction === 'desc' ? -1 : 1;
  const lr = sortTypeRank(left.value, left.exists);
  const rr = sortTypeRank(right.value, right.exists);
  if (lr !== rr) return (lr - rr) * mult;

  if (typeof left.value === 'boolean' && typeof right.value === 'boolean') {
    return (Number(left.value) - Number(right.value)) * mult;
  }
  if (typeof left.value === 'number' && typeof right.value === 'number') {
    return (left.value - right.value) * mult;
  }
  const ls = Array.isArray(left.value)
    ? left.value.join(',')
    : String(left.value);
  const rs = Array.isArray(right.value)
    ? right.value.join(',')
    : String(right.value);
  if (ls < rs) return -1 * mult;
  if (ls > rs) return 1 * mult;
  return 0;
};

export const evaluateSupertagBaseView = (
  spec: SupertagBaseViewSpec,
  docs: readonly SupertagDocumentRecord[],
  registry: SupertagSchemaRegistry
): SupertagBaseViewResult => {
  const allowedTags = spec.filterTag
    ? new Set(expandSupertagDescendants(registry, spec.filterTag))
    : null;

  const matched = docs.filter((doc) => {
    if (allowedTags) {
      const hasTag = doc.supertags.some((t) =>
        allowedTags.has(normalizeSupertagId(t))
      );
      if (!hasTag) return false;
    }
    for (const clause of spec.filters) {
      if (!matchesBaseFilterClause(doc, clause, registry)) return false;
    }
    return true;
  });

  const sorted = [...matched].sort((a, b) => {
    if (spec.sort) {
      const cmp = compareSupertagSortValues(
        getEffectiveDocProperty(a, spec.sort.field, registry),
        getEffectiveDocProperty(b, spec.sort.field, registry),
        spec.sort.direction
      );
      if (cmp !== 0) return cmp;
    }
    return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
  });

  const totalCount = sorted.length;
  const rows =
    spec.limit !== undefined && spec.limit >= 0
      ? sorted.slice(0, spec.limit)
      : sorted;

  const groups: SupertagBaseViewGroup[] = [];
  if (spec.groupBy) {
    const map = new Map<string, SupertagDocumentRecord[]>();
    for (const row of rows) {
      const prop = getEffectiveDocProperty(row, spec.groupBy, registry);
      const groupKey =
        !prop.exists || prop.value === null
          ? '(Uncategorized)'
          : Array.isArray(prop.value)
            ? prop.value.join(', ') || '(Uncategorized)'
            : String(prop.value);
      let bucket = map.get(groupKey);
      if (!bucket) {
        bucket = [];
        map.set(groupKey, bucket);
      }
      bucket.push(row);
    }
    for (const [key, bucket] of [...map.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    )) {
      groups.push({ key, rows: bucket });
    }
  } else {
    groups.push({ key: 'All', rows });
  }

  return { groups, rows, totalCount };
};

export const planSupertagCellPatch = (
  input: PlanSupertagCellPatchInput
): PlanSupertagCellPatchResult => {
  const key = normalizePropertyKey(input.field);
  if (!key) {
    return {
      errorCode: 'forbidden-key',
      errorMessage: `Invalid or forbidden property key "${input.field}".`,
      ok: false,
    };
  }
  const effective = resolveEffectiveDocSchema(
    input.doc.supertags,
    input.registry
  );
  if (!effective.ok) {
    return {
      errorCode: 'schema-error',
      errorMessage:
        effective.diagnostics[0]?.message ?? 'Effective schema conflict.',
      ok: false,
    };
  }
  const fieldDef = effective.fields[key];
  if (
    !input.allowLockedOverride &&
    (input.doc.locked || effective.locked || fieldDef?.locked)
  ) {
    return {
      errorCode: 'field-locked',
      errorMessage: `Property "${key}" is locked by supertag schema.`,
      ok: false,
    };
  }
  if (fieldDef && input.nextValue !== null) {
    const check = isValueValidForField(input.nextValue, fieldDef);
    if (!check.ok) {
      return {
        errorCode: check.code ?? 'invalid-type',
        errorMessage: `Value for "${key}" failed ${check.code ?? 'type'} validation.`,
        ok: false,
      };
    }
  }
  const previousValue = Object.hasOwn(input.doc.properties, key)
    ? (input.doc.properties[key] ?? null)
    : (fieldDef?.defaultValue ?? null);

  const nextProps: Record<string, SupertagScalarValue> = {
    ...input.doc.properties,
    [key]: input.nextValue,
  };
  const nextDoc: SupertagDocumentRecord = {
    ...input.doc,
    properties: nextProps,
  };

  return {
    nextDoc,
    ok: true,
    patch: {
      docId: input.doc.docId,
      field: key,
      nextValue: input.nextValue,
      previousValue,
      storageTarget: 'record',
    },
  };
};

export const applySupertagPropertyPatchToDocument = (
  document: unknown,
  patch: SupertagPropertyPatch
): unknown => {
  if (!isPlainObject(document)) return document;
  const existingRecords = isPlainObject(document.records)
    ? document.records
    : {};
  const existingPropsSet = isPlainObject(
    existingRecords[SUPERTAG_PROPS_RECORD_SET]
  )
    ? existingRecords[SUPERTAG_PROPS_RECORD_SET]
    : {};
  const existingPropsRow = isPlainObject(
    existingPropsSet[SUPERTAG_PROPS_RECORD_KEY]
  )
    ? existingPropsSet[SUPERTAG_PROPS_RECORD_KEY]
    : {};

  return {
    ...document,
    records: {
      ...existingRecords,
      [SUPERTAG_PROPS_RECORD_SET]: {
        ...existingPropsSet,
        [SUPERTAG_PROPS_RECORD_KEY]: {
          ...existingPropsRow,
          [patch.field]: patch.nextValue,
        },
      },
    },
  };
};

// --- Bounded deterministic inline /= formula parser & evaluator ---

type FormulaTokenKind =
  | 'comma'
  | 'dot'
  | 'eof'
  | 'ident'
  | 'lparen'
  | 'number'
  | 'op'
  | 'rparen'
  | 'string'
  | 'tag';

interface FormulaToken {
  readonly kind: FormulaTokenKind;
  readonly value: string;
}

type FormulaAst =
  | Readonly<{
      kind: 'binary';
      left: FormulaAst;
      op: string;
      right: FormulaAst;
    }>
  | Readonly<{ args: readonly FormulaAst[]; callee: string; kind: 'call' }>
  | Readonly<{ kind: 'literal'; value: InlineFormulaValue }>
  | Readonly<{ field: string; kind: 'prop'; object: string }>
  | Readonly<{
      aggregate: 'avg' | 'count' | 'max' | 'min' | 'sum';
      field?: string;
      kind: 'aggregate';
      tag: string;
      where?: FormulaAst;
    }>
  | Readonly<{ kind: 'unary'; op: string; operand: FormulaAst }>;

class FormulaLimitError extends Error {
  readonly code: InlineFormulaErrorCode;
  constructor(code: InlineFormulaErrorCode, message: string) {
    super(message);
    this.name = 'FormulaLimitError';
    this.code = code;
  }
}

const resolveFormulaLimits = (
  limits?: InlineFormulaLimits
): Required<InlineFormulaLimits> => ({
  maxAstDepth: Math.max(
    1,
    Math.min(
      limits?.maxAstDepth ?? DEFAULT_FORMULA_LIMITS.maxAstDepth,
      HARD_FORMULA_LIMITS.maxAstDepth
    )
  ),
  maxAstNodes: Math.max(
    1,
    Math.min(
      limits?.maxAstNodes ?? DEFAULT_FORMULA_LIMITS.maxAstNodes,
      HARD_FORMULA_LIMITS.maxAstNodes
    )
  ),
  maxExpressionLength: Math.max(
    1,
    Math.min(
      limits?.maxExpressionLength ?? DEFAULT_FORMULA_LIMITS.maxExpressionLength,
      HARD_FORMULA_LIMITS.maxExpressionLength
    )
  ),
  maxOutputBytes: Math.max(
    1,
    Math.min(
      limits?.maxOutputBytes ?? DEFAULT_FORMULA_LIMITS.maxOutputBytes,
      HARD_FORMULA_LIMITS.maxOutputBytes
    )
  ),
  maxSteps: Math.max(
    1,
    Math.min(
      limits?.maxSteps ?? DEFAULT_FORMULA_LIMITS.maxSteps,
      HARD_FORMULA_LIMITS.maxSteps
    )
  ),
});

const tokenizeFormula = (
  expr: string,
  limits: Required<InlineFormulaLimits>
): FormulaToken[] => {
  const tokens: FormulaToken[] = [];
  let i = 0;
  const maxTokens = limits.maxAstNodes * 4;

  while (i < expr.length) {
    if (tokens.length > maxTokens) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula token limit exceeded.'
      );
    }
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ',' });
      i += 1;
      continue;
    }
    if (ch === '.') {
      tokens.push({ kind: 'dot', value: '.' });
      i += 1;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||'
    ) {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/=<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let str = '';
      let closed = false;
      while (j < expr.length) {
        const c = expr[j];
        if (c === '\\' && j + 1 < expr.length) {
          const next = expr[j + 1];
          str += next === 'n' ? '\n' : next;
          j += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          j += 1;
          break;
        }
        str += c;
        j += 1;
      }
      if (!closed) {
        throw new FormulaLimitError(
          'invalid-syntax',
          'Unterminated string literal.'
        );
      }
      tokens.push({ kind: 'string', value: str });
      i = j;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_-]/.test(expr[j])) j += 1;
      const tag = expr.slice(i + 1, j);
      if (!tag) {
        throw new FormulaLimitError('invalid-syntax', 'Empty #supertag token.');
      }
      tokens.push({ kind: 'tag', value: tag });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      let dotSeen = false;
      while (j < expr.length) {
        const c = expr[j];
        if (/[0-9]/.test(c)) {
          j += 1;
          continue;
        }
        if (
          c === '.' &&
          !dotSeen &&
          j + 1 < expr.length &&
          /[0-9]/.test(expr[j + 1])
        ) {
          dotSeen = true;
          j += 1;
          continue;
        }
        break;
      }
      tokens.push({ kind: 'number', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_-]/.test(expr[j])) j += 1;
      tokens.push({ kind: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected character "${ch}".`
    );
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
};

const AGGREGATE_FUNCS = new Set(['avg', 'count', 'max', 'min', 'sum']);
const ALLOWED_FUNCS = new Set([
  'avg',
  'coalesce',
  'concat',
  'count',
  'if',
  'len',
  'lower',
  'max',
  'min',
  'round',
  'sum',
  'upper',
]);

const parseFormulaAst = (
  tokens: readonly FormulaToken[],
  limits: Required<InlineFormulaLimits>
): FormulaAst => {
  let pos = 0;
  let nodes = 0;

  const peek = (): FormulaToken => tokens[pos] ?? { kind: 'eof', value: '' };
  const consume = (): FormulaToken => {
    const tok = peek();
    pos += 1;
    return tok;
  };
  const bumpNode = (): void => {
    nodes += 1;
    if (nodes > limits.maxAstNodes) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula AST node limit exceeded.'
      );
    }
  };
  const checkDepth = (depth: number): void => {
    if (depth > limits.maxAstDepth) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula AST depth limit exceeded.'
      );
    }
  };

  const parseOr = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseAnd(depth + 1);
    while (
      (peek().kind === 'op' && peek().value === '||') ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'or')
    ) {
      consume();
      bumpNode();
      left = { kind: 'binary', left, op: 'or', right: parseAnd(depth + 1) };
    }
    return left;
  };

  const parseAnd = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseComparison(depth + 1);
    while (
      (peek().kind === 'op' && peek().value === '&&') ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'and')
    ) {
      consume();
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op: 'and',
        right: parseComparison(depth + 1),
      };
    }
    return left;
  };

  const parseComparison = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseAdditive(depth + 1);
    while (
      peek().kind === 'op' &&
      ['!=', '<', '<=', '=', '==', '>', '>='].includes(peek().value)
    ) {
      const op = consume().value;
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op: op === '=' ? '==' : op,
        right: parseAdditive(depth + 1),
      };
    }
    return left;
  };

  const parseAdditive = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseMultiplicative(depth + 1);
    while (
      peek().kind === 'op' &&
      (peek().value === '+' || peek().value === '-')
    ) {
      const op = consume().value;
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op,
        right: parseMultiplicative(depth + 1),
      };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseUnary(depth + 1);
    while (
      peek().kind === 'op' &&
      (peek().value === '*' || peek().value === '/')
    ) {
      const op = consume().value;
      bumpNode();
      left = { kind: 'binary', left, op, right: parseUnary(depth + 1) };
    }
    return left;
  };

  const parseUnary = (depth: number): FormulaAst => {
    checkDepth(depth);
    if (
      (peek().kind === 'op' &&
        (peek().value === '-' || peek().value === '!')) ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'not')
    ) {
      const rawOp = consume().value;
      const op = rawOp.toLowerCase() === 'not' ? '!' : rawOp;
      bumpNode();
      return { kind: 'unary', op, operand: parseUnary(depth + 1) };
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): FormulaAst => {
    checkDepth(depth);
    const tok = peek();
    if (tok.kind === 'number') {
      consume();
      bumpNode();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new FormulaLimitError('type-error', 'Non-finite number literal.');
      }
      return { kind: 'literal', value: normalizeZero(num) };
    }
    if (tok.kind === 'string') {
      consume();
      bumpNode();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.kind === 'lparen') {
      consume();
      const inner = parseOr(depth + 1);
      if (peek().kind !== 'rparen') {
        throw new FormulaLimitError('invalid-syntax', 'Expected closing ")".');
      }
      consume();
      return inner;
    }
    if (tok.kind === 'ident') {
      const name = consume().value;
      if (FORBIDDEN_FORMULA_IDENTS.has(name) || isForbiddenPropertyKey(name)) {
        throw new FormulaLimitError(
          'forbidden-ident',
          `Forbidden identifier "${name}".`
        );
      }
      const lower = name.toLowerCase();
      if (lower === 'true') {
        bumpNode();
        return { kind: 'literal', value: true };
      }
      if (lower === 'false') {
        bumpNode();
        return { kind: 'literal', value: false };
      }
      if (lower === 'null') {
        bumpNode();
        return { kind: 'literal', value: null };
      }
      if (peek().kind === 'dot') {
        consume();
        const fieldTok = consume();
        if (fieldTok.kind !== 'ident') {
          throw new FormulaLimitError(
            'invalid-syntax',
            'Expected property name after ".".'
          );
        }
        if (
          FORBIDDEN_FORMULA_IDENTS.has(fieldTok.value) ||
          isForbiddenPropertyKey(fieldTok.value)
        ) {
          throw new FormulaLimitError(
            'forbidden-ident',
            `Forbidden property identifier "${fieldTok.value}".`
          );
        }
        bumpNode();
        return { field: fieldTok.value, kind: 'prop', object: name };
      }
      if (peek().kind === 'lparen') {
        if (!ALLOWED_FUNCS.has(lower)) {
          throw new FormulaLimitError(
            'forbidden-ident',
            `Unsupported formula function "${name}".`
          );
        }
        consume();
        if (AGGREGATE_FUNCS.has(lower) && peek().kind === 'tag') {
          const tagTok = consume();
          const tag = normalizeSupertagId(tagTok.value);
          if (!tag) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `Invalid tag "#${tagTok.value}".`
            );
          }
          let field: string | undefined;
          if (peek().kind === 'dot') {
            consume();
            const fTok = consume();
            if (fTok.kind !== 'ident') {
              throw new FormulaLimitError(
                'invalid-syntax',
                'Expected field after #tag.'
              );
            }
            if (
              FORBIDDEN_FORMULA_IDENTS.has(fTok.value) ||
              isForbiddenPropertyKey(fTok.value)
            ) {
              throw new FormulaLimitError(
                'forbidden-ident',
                `Forbidden aggregate field "${fTok.value}".`
              );
            }
            field = fTok.value;
          }
          let where: FormulaAst | undefined;
          if (
            peek().kind === 'ident' &&
            peek().value.toLowerCase() === 'where'
          ) {
            consume();
            where = parseOr(depth + 1);
          }
          if (peek().kind !== 'rparen') {
            throw new FormulaLimitError(
              'invalid-syntax',
              'Expected ")" after aggregate expression.'
            );
          }
          consume();
          bumpNode();
          return {
            aggregate: lower as 'avg' | 'count' | 'max' | 'min' | 'sum',
            ...(field ? { field } : {}),
            kind: 'aggregate',
            tag,
            ...(where ? { where } : {}),
          };
        }

        const args: FormulaAst[] = [];
        if (peek().kind !== 'rparen') {
          args.push(parseOr(depth + 1));
          while (peek().kind === 'comma') {
            consume();
            args.push(parseOr(depth + 1));
          }
        }
        if (peek().kind !== 'rparen') {
          throw new FormulaLimitError(
            'invalid-syntax',
            'Expected ")" after arguments.'
          );
        }
        consume();
        bumpNode();
        return { args, callee: lower, kind: 'call' };
      }

      // Bare identifier refers to current row/doc property inside `where` or `this`
      bumpNode();
      return { field: name, kind: 'prop', object: 'row' };
    }

    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected token "${tok.value || tok.kind}".`
    );
  };

  const ast = parseOr(1);
  if (peek().kind !== 'eof') {
    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected trailing token "${peek().value}".`
    );
  }
  return ast;
};

const formatFormulaValue = (value: InlineFormulaValue): string => {
  if (value === null) return '';
  if (typeof value === 'number') return String(normalizeZero(value));
  return String(value);
};

export const evaluateInlineFormula = (
  expression: string,
  context: InlineFormulaContext,
  limitsInput?: InlineFormulaLimits
): InlineFormulaEvalResult => {
  const limits = resolveFormulaLimits(limitsInput);
  const raw = typeof expression === 'string' ? expression.trim() : '';
  const stripped = raw.startsWith('=') ? raw.slice(1).trim() : raw;

  if (stripped.length === 0) {
    return {
      errorCode: 'invalid-syntax',
      errorMessage: 'Formula expression is empty.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }
  if (stripped.length > limits.maxExpressionLength) {
    return {
      errorCode: 'limit-exceeded',
      errorMessage: `Formula length exceeds ${limits.maxExpressionLength} characters.`,
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }

  const cycleKey = context.currentDoc
    ? `${context.currentDoc.docId}:${stripped}`
    : stripped;
  if (context.visited?.has(cycleKey)) {
    return {
      errorCode: 'cycle',
      errorMessage: 'Formula evaluation cycle detected.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }

  let stepsUsed = 0;
  const chargeStep = (amount = 1): void => {
    stepsUsed += amount;
    if (stepsUsed > limits.maxSteps) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula step budget exceeded.'
      );
    }
  };

  const readDocProp = (
    doc: SupertagDocumentRecord | undefined,
    field: string
  ): InlineFormulaValue => {
    if (!doc) return null;
    if (field === 'title') return doc.title;
    if (field === 'docId') return doc.docId;
    if (Object.hasOwn(doc.properties, field)) {
      const val = doc.properties[field];
      if (Array.isArray(val)) return val.join(', ');
      return (val ?? null) as InlineFormulaValue;
    }
    if (context.registry) {
      const effective = resolveEffectiveDocSchema(
        doc.supertags,
        context.registry
      );
      const def = effective.fields[field];
      if (def && def.defaultValue !== undefined) {
        return Array.isArray(def.defaultValue)
          ? def.defaultValue.join(', ')
          : (def.defaultValue as InlineFormulaValue);
      }
    }
    return null;
  };

  const evalNode = (
    node: FormulaAst,
    rowDoc: SupertagDocumentRecord | undefined
  ): InlineFormulaValue => {
    chargeStep(1);
    switch (node.kind) {
      case 'literal': {
        return node.value;
      }
      case 'prop': {
        if (node.object === 'this') {
          return readDocProp(context.currentDoc, node.field);
        }
        if (node.object === 'row') {
          return readDocProp(rowDoc ?? context.currentDoc, node.field);
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unknown formula object "${node.object}".`
        );
      }
      case 'unary': {
        const val = evalNode(node.operand, rowDoc);
        if (node.op === '!') return !val;
        if (node.op === '-') {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new FormulaLimitError(
              'type-error',
              'Unary "-" requires a number.'
            );
          }
          return normalizeZero(-val);
        }
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unknown unary op "${node.op}".`
        );
      }
      case 'binary': {
        if (node.op === 'and') {
          const left = evalNode(node.left, rowDoc);
          if (!left) return false;
          return Boolean(evalNode(node.right, rowDoc));
        }
        if (node.op === 'or') {
          const left = evalNode(node.left, rowDoc);
          if (left) return true;
          return Boolean(evalNode(node.right, rowDoc));
        }
        const left = evalNode(node.left, rowDoc);
        const right = evalNode(node.right, rowDoc);
        switch (node.op) {
          case '==': {
            return left === right;
          }
          case '!=': {
            return left !== right;
          }
          case '<': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left < right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left < right;
            }
            return false;
          }
          case '<=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left <= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left <= right;
            }
            return false;
          }
          case '>': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left > right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left > right;
            }
            return false;
          }
          case '>=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left >= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left >= right;
            }
            return false;
          }
          case '+':
          case '-':
          case '*':
          case '/': {
            if (typeof left !== 'number' || typeof right !== 'number') {
              throw new FormulaLimitError(
                'type-error',
                `Operator "${node.op}" requires numeric operands.`
              );
            }
            if (node.op === '/' && right === 0) {
              throw new FormulaLimitError('div-zero', 'Division by zero.');
            }
            const res =
              node.op === '+'
                ? left + right
                : node.op === '-'
                  ? left - right
                  : node.op === '*'
                    ? left * right
                    : left / right;
            if (!Number.isFinite(res)) {
              throw new FormulaLimitError('type-error', 'Numeric overflow.');
            }
            return normalizeZero(res);
          }
          default: {
            throw new FormulaLimitError(
              'invalid-syntax',
              `Unknown binary op "${node.op}".`
            );
          }
        }
      }
      case 'call': {
        if (node.callee === 'if') {
          if (node.args.length !== 3) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'if() expects 3 arguments.'
            );
          }
          const cond = evalNode(node.args[0], rowDoc);
          return cond
            ? evalNode(node.args[1], rowDoc)
            : evalNode(node.args[2], rowDoc);
        }
        if (node.callee === 'coalesce') {
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (val !== null && val !== '') return val;
          }
          return null;
        }
        if (node.callee === 'concat') {
          let acc = '';
          for (const arg of node.args) {
            const part = formatFormulaValue(evalNode(arg, rowDoc));
            acc += part;
            if (utf8ByteLength(acc) > limits.maxOutputBytes) {
              throw new FormulaLimitError(
                'limit-exceeded',
                `Formula string output exceeds ${limits.maxOutputBytes} bytes.`
              );
            }
          }
          return acc;
        }
        if (node.callee === 'round') {
          if (node.args.length < 1 || node.args.length > 2) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'round() expects 1 or 2 arguments.'
            );
          }
          const num = evalNode(node.args[0], rowDoc);
          const digits = node.args[1] ? evalNode(node.args[1], rowDoc) : 0;
          if (typeof num !== 'number' || typeof digits !== 'number') {
            throw new FormulaLimitError(
              'type-error',
              'round() expects numeric arguments.'
            );
          }
          const clamped = Math.max(-12, Math.min(12, Math.trunc(digits)));
          const factor = 10 ** clamped;
          const rounded = Math.round(num * factor) / factor;
          if (!Number.isFinite(rounded)) {
            throw new FormulaLimitError('type-error', 'round() overflow.');
          }
          return normalizeZero(rounded);
        }
        if (
          node.callee === 'lower' ||
          node.callee === 'upper' ||
          node.callee === 'len'
        ) {
          if (node.args.length !== 1) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.callee}() expects 1 argument.`
            );
          }
          const val = formatFormulaValue(evalNode(node.args[0], rowDoc));
          if (node.callee === 'len') return val.length;
          return node.callee === 'lower'
            ? val.toLowerCase()
            : val.toUpperCase();
        }
        if (
          node.callee === 'min' ||
          node.callee === 'max' ||
          node.callee === 'sum' ||
          node.callee === 'avg'
        ) {
          const nums: number[] = [];
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
          }
          if (nums.length === 0) return node.callee === 'sum' ? 0 : null;
          if (node.callee === 'min') return normalizeZero(Math.min(...nums));
          if (node.callee === 'max') return normalizeZero(Math.max(...nums));
          const sum = nums.reduce((acc, n) => acc + n, 0);
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError('type-error', 'Numeric overflow.');
          }
          return normalizeZero(node.callee === 'avg' ? sum / nums.length : sum);
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unsupported function "${node.callee}".`
        );
      }
      case 'aggregate': {
        const docs = context.docs ?? [];
        const allowedTags = context.registry
          ? new Set(expandSupertagDescendants(context.registry, node.tag))
          : new Set([node.tag]);
        const nums: number[] = [];
        let matchedCount = 0;

        for (const doc of docs) {
          chargeStep(1);
          const hasTag = doc.supertags.some((t) =>
            allowedTags.has(normalizeSupertagId(t))
          );
          if (!hasTag) continue;
          if (node.where && !evalNode(node.where, doc)) continue;
          matchedCount += 1;
          if (node.aggregate === 'count') continue;
          if (!node.field) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.aggregate}() requires a #tag.field selector.`
            );
          }
          const val = readDocProp(doc, node.field);
          if (typeof val === 'number' && Number.isFinite(val)) {
            nums.push(val);
          }
        }

        if (node.aggregate === 'count') return matchedCount;
        if (nums.length === 0) return node.aggregate === 'sum' ? 0 : null;
        if (node.aggregate === 'min') return normalizeZero(Math.min(...nums));
        if (node.aggregate === 'max') return normalizeZero(Math.max(...nums));
        let sum = 0;
        for (const n of nums) {
          sum += n;
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError(
              'type-error',
              'Aggregate numeric overflow.'
            );
          }
        }
        return normalizeZero(
          node.aggregate === 'avg' ? sum / nums.length : sum
        );
      }
      default: {
        const exhaustive: never = node;
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unsupported formula node: ${String(exhaustive)}.`
        );
      }
    }
  };

  try {
    const tokens = tokenizeFormula(stripped, limits);
    const ast = parseFormulaAst(tokens, limits);
    const value = evalNode(ast, context.currentDoc);
    const formatted = formatFormulaValue(value);
    if (utf8ByteLength(formatted) > limits.maxOutputBytes) {
      return {
        errorCode: 'limit-exceeded',
        errorMessage: `Formula output exceeds ${limits.maxOutputBytes} bytes.`,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      formatted,
      ok: true,
      stepsUsed,
      value,
    };
  } catch (error) {
    if (error instanceof FormulaLimitError) {
      return {
        errorCode: error.code,
        errorMessage: error.message,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      errorCode: 'type-error',
      errorMessage: error instanceof Error ? error.message : String(error),
      formatted: '',
      ok: false,
      stepsUsed,
      value: null,
    };
  }
};

export const evaluateWorkspaceButtonDisabled = (
  button: WorkspaceButtonDefinition,
  context: InlineFormulaContext,
  limits?: InlineFormulaLimits
): Readonly<{ disabled: boolean; error?: string; reason?: string }> => {
  if (!button.disableIf || button.disableIf.trim().length === 0) {
    return { disabled: false };
  }
  const result = evaluateInlineFormula(button.disableIf, context, limits);
  if (!result.ok) {
    return {
      disabled: true,
      error: result.errorMessage ?? 'Button disableIf evaluation failed.',
      reason: result.errorCode ?? 'invalid-syntax',
    };
  }
  return {
    disabled: Boolean(result.value),
    ...(result.value ? { reason: 'disableIf-true' } : {}),
  };
};

export const planWorkspaceButtonExecution = (
  input: PlanWorkspaceButtonInput
): PlanWorkspaceButtonResult => {
  const { button } = input;
  if (button.requireRole && button.requireRole.length > 0) {
    const roles = new Set(input.actorRoles);
    const allowed = button.requireRole.some((role) => roles.has(role));
    if (!allowed) {
      return {
        errorCode: 'role-denied',
        errorMessage: `Actor lacks required role for button "${button.id}".`,
        ok: false,
      };
    }
  }

  const disabled = evaluateWorkspaceButtonDisabled(
    button,
    {
      currentDoc: input.sourceDoc,
      docs: input.contextDocs ?? [input.sourceDoc],
      registry: input.registry,
    },
    input.formulaLimits
  );
  if (disabled.disabled) {
    return {
      errorCode: 'button-disabled',
      errorMessage:
        disabled.error ?? `Button "${button.id}" is currently disabled.`,
      ok: false,
    };
  }

  const { action } = button;
  if (action.kind === 'createDoc') {
    const cleanTags: string[] = [];
    for (const raw of action.supertags) {
      const normalized = normalizeSupertagId(raw);
      if (normalized && !cleanTags.includes(normalized)) {
        cleanTags.push(normalized);
      }
    }
    cleanTags.sort();
    const cleanProps: Record<string, SupertagScalarValue> = {};
    for (const [rawKey, rawVal] of Object.entries(action.properties ?? {})) {
      const key = normalizePropertyKey(rawKey);
      if (!key) {
        return {
          errorCode: 'forbidden-key',
          errorMessage: `Invalid property key "${rawKey}" in createDoc button.`,
          ok: false,
        };
      }
      cleanProps[key] = rawVal;
    }
    const createdDoc: SupertagDocumentRecord = {
      docId:
        input.newDocId ??
        `doc-${fnv1aHex8(`${input.sourceDoc.docId}:${button.id}:${action.title}`)}`,
      properties: cleanProps,
      supertags: cleanTags,
      title: action.title.trim() || 'Untitled',
    };
    const validation = evaluateDocumentAgainstSchemas(
      createdDoc,
      input.registry
    );
    if (!validation.ok) {
      return {
        errorCode: 'validation-failed',
        errorMessage:
          validation.issues[0]?.message ??
          'Created doc failed schema validation.',
        ok: false,
      };
    }
    return {
      createdDoc,
      ok: true,
      targetDocId: createdDoc.docId,
    };
  }

  const targetDoc =
    action.targetDocId && action.targetDocId !== input.sourceDoc.docId
      ? input.targetDoc
      : (input.targetDoc ?? input.sourceDoc);

  if (!targetDoc) {
    return {
      errorCode: 'target-missing',
      errorMessage: `Target document "${action.targetDocId ?? input.sourceDoc.docId}" was not found.`,
      ok: false,
    };
  }

  const priorEffective = resolveEffectiveDocSchema(
    targetDoc.supertags,
    input.registry
  );

  if (action.kind === 'setProperty' || action.kind === 'toggleProperty') {
    const key = normalizePropertyKey(action.field);
    if (!key) {
      return {
        errorCode: 'forbidden-key',
        errorMessage: `Invalid property key "${action.field}".`,
        ok: false,
      };
    }
    const current = getEffectiveDocProperty(
      targetDoc,
      key,
      input.registry
    ).value;
    const nextValue: SupertagScalarValue =
      action.kind === 'toggleProperty' ? !current : action.value;
    const patched = planSupertagCellPatch({
      allowLockedOverride: input.allowLockedOverride,
      doc: targetDoc,
      field: key,
      nextValue,
      registry: input.registry,
    });
    if (!patched.ok || !patched.nextDoc) {
      return {
        errorCode:
          patched.errorCode === 'field-locked'
            ? 'field-locked'
            : patched.errorCode === 'forbidden-key'
              ? 'forbidden-key'
              : 'validation-failed',
        errorMessage: patched.errorMessage,
        ok: false,
      };
    }
    return {
      nextTargetDoc: patched.nextDoc,
      ok: true,
      targetDocId: targetDoc.docId,
    };
  }

  if (action.kind === 'addSupertag' || action.kind === 'removeSupertag') {
    const tag = normalizeSupertagId(action.tag);
    if (!tag) {
      return {
        errorCode: 'invalid-action',
        errorMessage: `Invalid supertag "${action.tag}".`,
        ok: false,
      };
    }
    if (
      !input.allowLockedOverride &&
      (targetDoc.locked ||
        (action.kind === 'removeSupertag' &&
          (priorEffective.locked || priorEffective.lockedFields.length > 0)))
    ) {
      return {
        errorCode: 'schema-locked',
        errorMessage: `Cannot ${action.kind} on locked document or schema.`,
        ok: false,
      };
    }
    const nextTags = new Set(
      targetDoc.supertags.map(normalizeSupertagId).filter(Boolean)
    );
    if (action.kind === 'addSupertag') nextTags.add(tag);
    else nextTags.delete(tag);

    const nextTargetDoc: SupertagDocumentRecord = {
      ...targetDoc,
      supertags: [...nextTags].sort(),
    };
    const validation = evaluateDocumentAgainstSchemas(
      nextTargetDoc,
      input.registry
    );
    if (!validation.ok) {
      return {
        errorCode: 'validation-failed',
        errorMessage:
          validation.issues[0]?.message ??
          'Target document failed schema validation.',
        ok: false,
      };
    }
    return {
      nextTargetDoc,
      ok: true,
      targetDocId: targetDoc.docId,
    };
  }

  return {
    errorCode: 'invalid-action',
    errorMessage: 'Unsupported workspace button action.',
    ok: false,
  };
};

// --- Two-world field redaction across SupertagDocumentRecord, EditorDocumentValue, and FTS5 ---

export const redactSupertagDocumentForViewer = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean
): RedactedSupertagDocResult => {
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const nextProps: Record<string, SupertagScalarValue> = {};
  const redactedFields: string[] = [];

  for (const key of Object.keys(doc.properties).sort()) {
    const def = effective.fields[key];
    if (canReadField(key, def)) {
      const propVal = doc.properties[key];
      if (propVal !== undefined) {
        nextProps[key] = propVal;
      }
    } else {
      redactedFields.push(key);
    }
  }

  return {
    doc: {
      ...doc,
      properties: nextProps,
    },
    redactedFields,
  };
};

const redactInlineNodesForViewer = (
  nodes: readonly unknown[],
  effective: ResolvedEffectiveDocSchema,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean,
  redactedSet: Set<string>
): unknown[] => {
  const out: unknown[] = [];
  for (const rawNode of nodes) {
    if (!isPlainObject(rawNode)) {
      out.push(rawNode);
      continue;
    }
    if (Array.isArray(rawNode.children)) {
      const hasBlockChild = rawNode.children.some(
        (child) =>
          isPlainObject(child) &&
          Array.isArray(child.children) &&
          child.type !== 'supertag' &&
          child.type !== 'a' &&
          child.type !== 'link'
      );
      if (!hasBlockChild) {
        const text = collectAcceptedTextFromElement(rawNode);
        const lineMatch = INLINE_PROP_LINE_RE.exec(text);
        if (lineMatch) {
          const key = normalizePropertyKey(lineMatch[1] ?? '');
          if (key && !canReadField(key, effective.fields[key])) {
            redactedSet.add(key);
            continue;
          }
        }
        INLINE_BRACKET_PROP_RE.lastIndex = 0;
        let hasDeniedBracket = false;
        let bMatch = INLINE_BRACKET_PROP_RE.exec(text);
        while (bMatch !== null) {
          const key = normalizePropertyKey(bMatch[1] ?? '');
          if (key && !canReadField(key, effective.fields[key])) {
            redactedSet.add(key);
            hasDeniedBracket = true;
          }
          bMatch = INLINE_BRACKET_PROP_RE.exec(text);
        }
        if (hasDeniedBracket) continue;
      }
      out.push({
        ...rawNode,
        children: redactInlineNodesForViewer(
          rawNode.children,
          effective,
          canReadField,
          redactedSet
        ),
      });
      continue;
    }
    out.push(rawNode);
  }
  return out;
};

export const redactEditorDocumentForViewer = (
  document: unknown,
  registry: SupertagSchemaRegistry,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean
): RedactedEditorDocumentResult => {
  if (!isPlainObject(document)) {
    return { document, ok: true, redactedFields: [] };
  }

  const extracted = extractSupertagDocumentState(document);
  if (extracted.frontmatterError) {
    return {
      document: null,
      frontmatterError: extracted.frontmatterError,
      ok: false,
      redactedFields: [],
    };
  }

  const effective = resolveEffectiveDocSchema(extracted.supertags, registry);
  const redactedSet = new Set<string>();
  const nextDoc: Record<string, unknown> = { ...document };

  // 1. Redact inline children and roots
  if (Array.isArray(document.children)) {
    nextDoc.children = redactInlineNodesForViewer(
      document.children,
      effective,
      canReadField,
      redactedSet
    );
  }
  if (isPlainObject(document.roots)) {
    const nextRoots: Record<string, unknown> = {};
    for (const [rootKey, rootVal] of Object.entries(document.roots)) {
      nextRoots[rootKey] = Array.isArray(rootVal)
        ? redactInlineNodesForViewer(
            rootVal,
            effective,
            canReadField,
            redactedSet
          )
        : rootVal;
    }
    nextDoc.roots = nextRoots;
  }

  // 2. Redact #1 records supertag_props
  if (isPlainObject(document.records)) {
    const nextRecords: Record<string, unknown> = { ...document.records };
    const propsSet = nextRecords[SUPERTAG_PROPS_RECORD_SET];
    if (isPlainObject(propsSet)) {
      const propsRow = propsSet[SUPERTAG_PROPS_RECORD_KEY];
      if (isPlainObject(propsRow)) {
        const nextRow: Record<string, unknown> = {};
        for (const key of Object.keys(propsRow).sort()) {
          const normalized = normalizePropertyKey(key);
          if (
            normalized &&
            canReadField(normalized, effective.fields[normalized])
          ) {
            nextRow[key] = propsRow[key];
          } else {
            redactedSet.add(normalized || key);
          }
        }
        nextRecords[SUPERTAG_PROPS_RECORD_SET] = {
          ...propsSet,
          [SUPERTAG_PROPS_RECORD_KEY]: nextRow,
        };
      }
    }
    nextDoc.records = nextRecords;
  }

  // 3. Redact meta['markdown.frontmatter'] by re-serializing only authorized keys
  if (
    isPlainObject(document.meta) &&
    isPlainObject(document.meta['markdown.frontmatter'])
  ) {
    const fm = document.meta['markdown.frontmatter'];
    if (typeof fm.value === 'string') {
      const parsed = parseStrictFrontmatterText(fm.value);
      if (!parsed.ok) {
        return {
          document: null,
          frontmatterError: parsed.error ?? 'Malformed frontmatter.',
          ok: false,
          redactedFields: [],
        };
      }
      const lines: string[] = [];
      if (parsed.title) {
        lines.push(`title: ${serializeFrontmatterScalar(parsed.title)}`);
      }
      if (parsed.tags.length > 0) {
        lines.push(`tags: ${serializeFrontmatterScalar(parsed.tags)}`);
      }
      for (const key of Object.keys(parsed.fields).sort()) {
        if (canReadField(key, effective.fields[key])) {
          lines.push(
            `${key}: ${serializeFrontmatterScalar(parsed.fields[key])}`
          );
        } else {
          redactedSet.add(key);
        }
      }
      nextDoc.meta = {
        ...document.meta,
        'markdown.frontmatter': {
          ...fm,
          value: lines.join('\n'),
        },
      };
    }
  }

  return {
    document: nextDoc,
    ok: true,
    redactedFields: [...redactedSet].sort(),
  };
};

export const createSupertagBodyTextExtractor = (
  options?: Readonly<{
    redactKeys?: ReadonlySet<string>;
    registry?: SupertagSchemaRegistry;
  }>
): ((document: unknown) => string) => {
  const deniedKeys = new Set<string>();
  if (options?.redactKeys) {
    for (const k of options.redactKeys) deniedKeys.add(k.toLowerCase());
  }
  if (options?.registry) {
    const resolution = resolveSupertagRegistry(options.registry);
    for (const schema of Object.values(resolution.resolved)) {
      for (const field of Object.values(schema.fields)) {
        if (field.sensitivity !== 'public') {
          deniedKeys.add(field.key.toLowerCase());
        }
      }
    }
  }

  const collectSafeLines = (nodes: readonly unknown[], out: string[]): void => {
    for (const rawNode of nodes) {
      if (!isPlainObject(rawNode)) continue;
      if (isUnacceptedInsertNode(rawNode)) continue;
      const nodeType = typeof rawNode.type === 'string' ? rawNode.type : '';
      if (nodeType && SKIPPED_BLOCK_TYPES.has(nodeType)) continue;
      if (Array.isArray(rawNode.children)) {
        const hasBlockChild = rawNode.children.some(
          (child) =>
            isPlainObject(child) &&
            Array.isArray(child.children) &&
            child.type !== 'supertag' &&
            child.type !== 'a' &&
            child.type !== 'link'
        );
        if (!hasBlockChild) {
          let text = collectAcceptedTextFromElement(rawNode).trim();
          if (text.length === 0) continue;
          const lineMatch = INLINE_PROP_LINE_RE.exec(text);
          if (lineMatch) {
            const key = normalizePropertyKey(lineMatch[1] ?? '');
            if (key && deniedKeys.has(key.toLowerCase())) continue;
          }
          text = text.replaceAll(
            INLINE_BRACKET_PROP_RE,
            (full, rawKey: string) => {
              const key = normalizePropertyKey(rawKey);
              return key && deniedKeys.has(key.toLowerCase()) ? '' : full;
            }
          );
          if (text.trim().length > 0) out.push(text.trim());
        } else {
          collectSafeLines(rawNode.children, out);
        }
      }
    }
  };

  return (document: unknown): string => {
    if (!isPlainObject(document)) return '';
    const chunks: string[] = [];
    if (Array.isArray(document.children)) {
      collectSafeLines(document.children, chunks);
    }
    if (isPlainObject(document.roots)) {
      for (const rootKey of Object.keys(document.roots).sort()) {
        const rootVal = document.roots[rootKey];
        if (Array.isArray(rootVal)) collectSafeLines(rootVal, chunks);
      }
    }
    return chunks.join('\n').trim();
  };
};
