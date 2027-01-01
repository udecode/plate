import {
  expandSupertagDescendants,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';
import {
  type SupertagFieldDefinition,
  type SupertagFieldType,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  isScalarList,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';

/** A document as the supertag functions see it. */
export interface SupertagDocumentRecord {
  readonly cloudSafePrivate?: boolean;
  readonly collection?: string;
  readonly docId: string;
  readonly locked?: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

/** Something in a document that its schemas do not allow. */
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

/** Every issue of a document. It is fine when there is none. */
export interface SupertagValidationResult {
  readonly issues: readonly SupertagValidationIssue[];
  readonly ok: boolean;
}

/** A change of one property, for the caller to store in the records of the document. */
export interface SupertagPropertyPatch {
  readonly docId: string;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly previousValue: SupertagScalarValue;
  readonly storageTarget: 'record';
}

/** What `planSupertagCellPatch` needs. Only an admin path should set `allowLockedOverride`. */
export interface PlanSupertagCellPatchInput {
  readonly allowLockedOverride?: boolean;
  readonly doc: SupertagDocumentRecord;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly registry: SupertagSchemaRegistry;
}

/** The patch and the document after it, or why the change is refused. */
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

export const refuse = <Code extends string>(
  errorCode: Code,
  errorMessage: string
) => ({ errorCode, errorMessage, ok: false as const });

const DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const URL_TEXT = /^https?:\/\/[^\s]+$/i;
const isText = (value: unknown) => typeof value === 'string';
const FITS: Readonly<Record<SupertagFieldType, (value: unknown) => boolean>> = {
  boolean: (value) => typeof value === 'boolean',
  date: (value) => typeof value === 'string' && DATE.test(value),
  'multi-select': (value) => Array.isArray(value) && value.every(isText),
  number: Number.isFinite,
  relation: isText,
  select: isText,
  text: isText,
  url: (value) => typeof value === 'string' && URL_TEXT.test(value),
};
/** Why a field refuses a value. Every field can be empty. */
const problemOf = (
  value: SupertagScalarValue,
  { options, type }: SupertagFieldDefinition
): 'invalid-option' | 'invalid-type' | null => {
  if (value === null) return null;
  if (!Object.hasOwn(FITS, type) || !FITS[type](value)) return 'invalid-type';
  const isChoice = type === 'select' || type === 'multi-select';
  if (!isChoice || !options?.length) return null;
  const chosen = isScalarList(value) ? value : [String(value)];
  return chosen.every((option) => options.includes(option))
    ? null
    : 'invalid-option';
};
const isBlank = (value: SupertagScalarValue) =>
  value === null || value === '' || (isScalarList(value) && value.length === 0);

/** Checks the supertags and the properties of a document against the registry. */
export const evaluateDocumentAgainstSchemas = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry
): SupertagValidationResult => {
  const { quarantinedIds, resolved } = resolveSupertagRegistry(registry);
  const issues: SupertagValidationIssue[] = [];
  const tags = doc.supertags.map(normalizeSupertagId).filter(Boolean);
  for (const tag of tags) {
    if (quarantinedIds.includes(tag)) {
      issues.push({
        code: 'quarantined-schema',
        message: `Supertag "#${tag}" is quarantined due to a schema error.`,
        tag,
      });
    } else if (!Object.hasOwn(resolved, tag)) {
      issues.push({
        code: 'unknown-schema',
        message: `Unknown supertag "#${tag}".`,
        tag,
      });
    }
  }
  for (const [name, def] of Object.entries(registry.schemas ?? {})) {
    const tag = normalizeSupertagId(def.id ?? name);
    if (
      doc.collection &&
      def.requiredOnCollection === doc.collection &&
      Object.hasOwn(resolved, tag) &&
      !expandSupertagDescendants(registry, tag).some((id) => tags.includes(id))
    ) {
      issues.push({
        code: 'missing-required-tag',
        message: `Collection "${doc.collection}" requires supertag "#${tag}".`,
        tag,
      });
    }
  }

  const effective = resolveEffectiveDocSchema(tags, registry);
  for (const { fieldKey, message, schemaId } of effective.diagnostics) {
    issues.push({
      code: 'field-type-conflict',
      field: fieldKey,
      message,
      tag: schemaId,
    });
  }
  for (const field of Object.values(effective.fields)) {
    const { definedOn, key, type } = field;
    const value =
      (Object.hasOwn(doc.properties, key)
        ? doc.properties[key]
        : field.defaultValue) ?? null;
    const code =
      field.required && isBlank(value)
        ? 'missing-required-field'
        : problemOf(value, field);
    if (!code) continue;
    issues.push({
      code,
      field: key,
      message:
        code === 'missing-required-field'
          ? `Required field "${key}" (from #${definedOn}) is missing.`
          : `Field "${key}" failed ${code} for type "${type}".`,
      tag: definedOn,
    });
  }
  return { issues, ok: issues.length === 0 };
};

/** Plans the change of one property. A locked document, schema or field refuses it. */
export const planSupertagCellPatch = ({
  allowLockedOverride,
  doc,
  field,
  nextValue,
  registry,
}: PlanSupertagCellPatchInput): PlanSupertagCellPatchResult => {
  const key = normalizePropertyKey(field);
  if (!key) {
    return refuse(
      'forbidden-key',
      `Invalid or forbidden property key "${field}".`
    );
  }
  const schema = resolveEffectiveDocSchema(doc.supertags, registry);
  if (!schema.ok) return refuse('schema-error', schema.diagnostics[0].message);
  const def = Object.hasOwn(schema.fields, key) ? schema.fields[key] : null;
  if (!allowLockedOverride && (doc.locked || schema.locked || def?.locked)) {
    return refuse(
      'field-locked',
      `Property "${key}" is locked by supertag schema.`
    );
  }
  const { properties } = doc;
  const problem = def && problemOf(nextValue, def);
  if (problem) {
    return refuse(problem, `Value for "${key}" failed ${problem} validation.`);
  }
  return {
    nextDoc: { ...doc, properties: { ...properties, [key]: nextValue } },
    ok: true,
    patch: {
      docId: doc.docId,
      field: key,
      nextValue,
      previousValue:
        (Object.hasOwn(properties, key)
          ? properties[key]
          : def?.defaultValue) ?? null,
      storageTarget: 'record',
    },
  };
};
