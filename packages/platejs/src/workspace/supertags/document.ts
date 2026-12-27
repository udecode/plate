import {
  expandSupertagDescendants,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';
import {
  type SupertagFieldDefinition,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';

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

const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const SAFE_URL_RE = /^https?:\/\/[^\s]+$/i;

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

/** Evaluates evaluate document against schemas in the workspace supertags schema, migration, and query engine. */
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

  return { issues, ok: issues.length === 0 };
};

/** Evaluates plan supertag cell patch in the workspace supertags schema, migration, and query engine. */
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

  const nextDoc: SupertagDocumentRecord = {
    ...input.doc,
    properties: {
      ...input.doc.properties,
      [key]: input.nextValue,
    },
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
