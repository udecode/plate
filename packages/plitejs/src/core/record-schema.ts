import type { EditorJsonValue } from '../interfaces/json';
import type {
  PropertyValueDescriptor,
  RecordSetHandle,
  SchemaRecordSet,
} from '../interfaces/schema';
import { cloneJson, isRecord, jsonEqual } from './change/json';
import {
  type V4RecordPropDelta,
  normalizeV4SetValues,
  isSafeV4Key,
} from './change/v4/types';
import { isValidFractionalKey } from './fractional-index';
import { canonicalDescriptor } from './schema-compiler/properties';
import { matchesPropertyScalarKind } from './schema-compiler/property-kind';
import type {
  CompiledSchemaRecordField,
  CompiledSchemaRecordSet,
} from './schema-compiler/types';

/**
 * Define a typed record set handle that preserves exact field and set-member
 * inference across `schema.records`, `read.records`, `tx.records`,
 * `editor.update.records`, and selector `{ recordSet }` dependencies.
 */
export const defineRecordSet = <
  const TName extends string,
  const TSpec extends SchemaRecordSet,
>(
  name: TName,
  spec: TSpec
): RecordSetHandle<TName, TSpec> => {
  if (typeof name !== 'string' || name.length === 0) {
    throw new TypeError('Record set name must be a non-empty string.');
  }
  if (!isRecord(spec)) {
    throw new TypeError(`Record set "${name}" spec must be an object.`);
  }

  let normalizedSpec: TSpec = spec;
  const rawConstraints = spec.constraints;

  if (
    isRecord(rawConstraints) &&
    Array.isArray(rawConstraints.foreignKeys) &&
    rawConstraints.foreignKeys.some(
      (fk) => isRecord(fk) && isRecordSetHandle(fk.references)
    )
  ) {
    normalizedSpec = {
      ...spec,
      constraints: {
        ...rawConstraints,
        foreignKeys: rawConstraints.foreignKeys.map((fk) =>
          isRecord(fk) && isRecordSetHandle(fk.references)
            ? { ...fk, references: fk.references.name }
            : fk
        ),
      },
    };
  }

  return Object.freeze({
    name,
    spec: normalizedSpec,
    '~recordSet.handle': true as const,
  });
};

export const isRecordSetHandle = (value: unknown): value is RecordSetHandle =>
  isRecord(value) &&
  value['~recordSet.handle'] === true &&
  typeof value.name === 'string' &&
  isRecord(value.spec);

export const resolveRecordSetName = (set: string | RecordSetHandle): string =>
  typeof set === 'string' ? set : set.name;

const collectAllDeclaredFields = (
  spec: CompiledSchemaRecordSet
): ReadonlyMap<string, CompiledSchemaRecordField> => {
  const all = new Map<string, CompiledSchemaRecordField>();

  if (spec.fields) {
    for (const [key, field] of spec.fields) all.set(key, field);
  }
  if (spec.mixins) {
    for (const mixinFields of spec.mixins.values()) {
      for (const [key, field] of mixinFields) {
        if (!all.has(key)) all.set(key, field);
      }
    }
  }

  return all;
};

const activeTagsOf = (
  spec: CompiledSchemaRecordSet,
  record: Readonly<Record<string, unknown>>
): readonly string[] => {
  if (!spec.tagField || !spec.mixins || !Object.hasOwn(record, spec.tagField)) {
    return [];
  }
  const raw = record[spec.tagField];

  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string');
  }

  return [];
};

const validateDescriptorValue = (
  descriptor: PropertyValueDescriptor,
  value: unknown,
  label: string
): void => {
  if (descriptor.kind === 'set') {
    if (!Array.isArray(value)) {
      throw new Error(`${label} must be an array.`);
    }
    const itemDescriptor = (
      descriptor as PropertyValueDescriptor & {
        item?: PropertyValueDescriptor;
      }
    ).item;

    if (itemDescriptor) {
      for (const item of value) {
        validateDescriptorValue(itemDescriptor, item, `${label} item`);
      }
    }
  } else if (!matchesPropertyScalarKind(descriptor, value as EditorJsonValue)) {
    throw new Error(`${label} does not match kind "${descriptor.kind}".`);
  }

  if (descriptor.validate && !descriptor.validate(value)) {
    throw new Error(`${label} failed custom validation.`);
  }
};

const assertRecordFieldExists = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  fieldKey: string
): CompiledSchemaRecordField | undefined => {
  const allFields = collectAllDeclaredFields(spec);
  const declared = allFields.get(fieldKey);

  if (
    !declared &&
    (spec.fields !== undefined || spec.mixins !== undefined) &&
    spec.unknownFields === 'reject'
  ) {
    throw new Error(`Unknown field "${fieldKey}" on record set "${setName}".`);
  }

  return declared;
};

/**
 * Validate a complete record object against a compiled `SchemaRecordSet`
 * (typed `fields`, active `mixins`, dormant-field legality, `orderField`,
 * and `unknownFields` policy).
 */
type OmittedRequiredFieldsEntry = Readonly<{
  allowedSpecs: ReadonlySet<CompiledSchemaRecordSet> | undefined;
  isOmitted: (setName: string, fieldKey: string) => boolean;
}>;

const ACTIVE_OMITTED_REQUIRED_FIELDS_STACK: OmittedRequiredFieldsEntry[] = [];

/** Temporarily allow omitted required record fields (used when opening projected lens branches). */
export const withOmittedRequiredRecordFields = <T>(
  isOmitted: (setName: string, fieldKey: string) => boolean,
  fn: () => T,
  allowedSpecs?: ReadonlySet<CompiledSchemaRecordSet>
): T => {
  ACTIVE_OMITTED_REQUIRED_FIELDS_STACK.push({ allowedSpecs, isOmitted });
  try {
    return fn();
  } finally {
    ACTIVE_OMITTED_REQUIRED_FIELDS_STACK.pop();
  }
};

const isRequiredFieldOmitted = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  fieldKey: string
): boolean => {
  const entry = ACTIVE_OMITTED_REQUIRED_FIELDS_STACK.at(-1);

  if (!entry) return false;
  if (entry.allowedSpecs !== undefined && !entry.allowedSpecs.has(spec)) {
    return false;
  }

  return entry.isOmitted(setName, fieldKey);
};

const isCrdtRecordField = (field: CompiledSchemaRecordField): boolean => {
  const { kind } = field.descriptor as { kind?: unknown };

  return kind === 'counter' || kind === 'set';
};

/**
 * Returns true when a record set has wire-visible semantics (CRDT fields,
 * mutability, required fields, ACLs, constraints, ordering, or authored
 * attribution) that must stay in the live-sync contract. Plain immutable sets
 * with only optional scalar fields stay decoupled under `preserve-remote`.
 *
 * @internal
 */
export const isNonPlainRecordSet = (
  name: string,
  spec: CompiledSchemaRecordSet
): boolean => {
  if (name.startsWith('authored-')) return true;
  if (spec.mutable) return true;
  if (spec.history === 'retain') return true;
  if (spec.namedBy !== undefined && spec.namedBy !== null) return true;
  if (spec.suggestWritable === true) return true;
  if (spec.constraints !== undefined && spec.constraints !== null) return true;
  if (spec.scopeTags !== undefined && spec.scopeTags.length > 0) return true;
  if (
    spec.ownerField !== undefined ||
    spec.orderField !== undefined ||
    spec.tagField !== undefined
  ) {
    return true;
  }
  if (spec.fields) {
    for (const field of spec.fields.values()) {
      if (
        field.acl !== undefined ||
        field.descriptor.required ||
        isCrdtRecordField(field)
      ) {
        return true;
      }
    }
  }
  if (spec.mixins) {
    for (const mixin of spec.mixins.values()) {
      for (const field of mixin.values()) {
        if (
          field.acl !== undefined ||
          field.descriptor.required ||
          isCrdtRecordField(field)
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

export const validateRecordAgainstSet = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  id: string,
  record: Readonly<Record<string, unknown>>,
  options?: Readonly<{ preserveRemotePlain?: boolean }>
): void => {
  const allFields = collectAllDeclaredFields(spec);
  const hasSchema = spec.fields !== undefined || spec.mixins !== undefined;
  const preservePlainRemote =
    options?.preserveRemotePlain === true &&
    !isNonPlainRecordSet(setName, spec);

  for (const [key, value] of Object.entries(record)) {
    if (!isSafeV4Key(key)) {
      throw new Error(
        `Invalid field key "${String(key)}" on record "${id}" in "${setName}".`
      );
    }

    const declared = allFields.get(key);

    if (!declared) {
      if (
        hasSchema &&
        spec.unknownFields === 'reject' &&
        !preservePlainRemote
      ) {
        throw new Error(
          `Unknown field "${key}" on record "${id}" in "${setName}".`
        );
      }
    } else if (preservePlainRemote) {
      try {
        validateDescriptorValue(
          declared.descriptor,
          value,
          `Field "${key}" on record "${id}" in "${setName}"`
        );
      } catch {
        cloneJson(value);
      }
    } else {
      validateDescriptorValue(
        declared.descriptor,
        value,
        `Field "${key}" on record "${id}" in "${setName}"`
      );
    }

    if (spec.orderField === key && !isValidFractionalKey(value)) {
      throw new Error(
        `Order field "${key}" on record "${id}" in "${setName}" must be a valid fractional index key.`
      );
    }
  }

  if (spec.fields) {
    for (const [key, field] of spec.fields) {
      if (
        field.descriptor.required &&
        !Object.hasOwn(record, key) &&
        !isRequiredFieldOmitted(spec, setName, key)
      ) {
        throw new Error(
          `Missing required field "${key}" on record "${id}" in "${setName}".`
        );
      }
    }
  }

  if (spec.mixins) {
    for (const tag of activeTagsOf(spec, record)) {
      const mixinFields = spec.mixins.get(tag);

      if (!mixinFields) continue;
      for (const [key, field] of mixinFields) {
        if (
          field.descriptor.required &&
          !Object.hasOwn(record, key) &&
          !isRequiredFieldOmitted(spec, setName, key)
        ) {
          throw new Error(
            `Missing required mixin "${tag}" field "${key}" on record "${id}" in "${setName}".`
          );
        }
      }
    }
  }
};

/**
 * Materialize defaults and generators for a local `tx.records.put` before
 * emitting a canonical `patch_record` step, canonicalize set fields, and
 * validate the resulting record against `spec`.
 */
export const materializeRecordForPut = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  id: string,
  input: Readonly<Record<string, unknown>>
): Readonly<Record<string, EditorJsonValue>> => {
  const next: Record<string, EditorJsonValue> = {};

  for (const [key, value] of Object.entries(input)) {
    next[key] = cloneJson(value) as EditorJsonValue;
  }

  const applyFieldDefaults = (
    fields: ReadonlyMap<string, CompiledSchemaRecordField>
  ) => {
    for (const [key, { descriptor }] of fields) {
      if (!Object.hasOwn(next, key)) {
        if (descriptor.generate) {
          next[key] = cloneJson(descriptor.generate()) as EditorJsonValue;
        } else if (
          Object.hasOwn(descriptor, 'default') &&
          !descriptor.omitDefault
        ) {
          next[key] = cloneJson(descriptor.default) as EditorJsonValue;
        }
      } else if (
        descriptor.omitDefault &&
        Object.hasOwn(descriptor, 'default') &&
        jsonEqual(next[key], descriptor.default)
      ) {
        delete next[key];
      }

      if (Object.hasOwn(next, key) && descriptor.kind === 'set') {
        if (!Array.isArray(next[key])) {
          throw new Error(
            `Field "${key}" on record "${id}" in "${setName}" must be an array.`
          );
        }
        const normalized = normalizeV4SetValues(
          next[key] as readonly unknown[]
        );

        if (normalized.length > 0) next[key] = normalized as EditorJsonValue;
        else if (!descriptor.required) delete next[key];
        else next[key] = normalized as EditorJsonValue;
      }
    }
  };

  if (spec.fields) applyFieldDefaults(spec.fields);
  if (spec.mixins) {
    for (const tag of activeTagsOf(spec, next)) {
      const mixinFields = spec.mixins.get(tag);

      if (mixinFields) applyFieldDefaults(mixinFields);
    }
  }

  validateRecordAgainstSet(spec, setName, id, next);

  return next;
};

/**
 * Validate a `RecordPatchDelta` (`V4PropDelta`) before applying it to a record:
 * rejects overlapping keys across `set`/`unset`/`add`/`remove`, enforces
 * `kind: 'set'` for `add`/`remove`, checks field types and `orderField`, and
 * enforces `unknownFields`.
 */
export const assertNoOverlappingPropDeltaKeys = (
  delta: V4RecordPropDelta
): void => {
  const seen = new Set<string>();

  for (const key of Object.keys(delta.set ?? {})) {
    seen.add(key);
  }
  for (const key of delta.unset ?? []) {
    if (seen.has(key)) {
      throw new Error(
        `Record patch delta cannot specify "${key}" in multiple delta clauses.`
      );
    }
    seen.add(key);
  }
  for (const key of Object.keys(delta.increment ?? {})) {
    if (seen.has(key)) {
      throw new Error(
        `Record patch delta cannot specify "${key}" in multiple delta clauses.`
      );
    }
    seen.add(key);
  }
  for (const key of Object.keys(delta.add ?? {})) {
    if (seen.has(key)) {
      throw new Error(
        `Record patch delta cannot specify "${key}" in multiple delta clauses.`
      );
    }
  }
  for (const key of Object.keys(delta.remove ?? {})) {
    if (seen.has(key)) {
      throw new Error(
        `Record patch delta cannot specify "${key}" in multiple delta clauses.`
      );
    }
  }
};

export const validateRecordPatchDelta = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  id: string,
  delta: V4RecordPropDelta
): void => {
  assertNoOverlappingPropDeltaKeys(delta);

  const allFields = collectAllDeclaredFields(spec);
  const hasSchema = spec.fields !== undefined || spec.mixins !== undefined;

  if (delta.set) {
    for (const [key, value] of Object.entries(delta.set)) {
      const declared = assertRecordFieldExists(spec, setName, key);

      if (declared) {
        validateDescriptorValue(
          declared.descriptor,
          value,
          `Field "${key}" on record "${id}" in "${setName}"`
        );
      }
      if (spec.orderField === key && !isValidFractionalKey(value)) {
        throw new Error(
          `Order field "${key}" on record "${id}" in "${setName}" must be a valid fractional index key.`
        );
      }
    }
  }

  if (delta.unset) {
    for (const key of delta.unset) {
      const declared = assertRecordFieldExists(spec, setName, key);

      if (declared?.descriptor.required && spec.fields?.has(key)) {
        throw new Error(
          `Cannot unset required field "${key}" on record "${id}" in "${setName}".`
        );
      }
    }
  }

  const checkSetItems = (
    clause: 'add' | 'remove',
    entries: Readonly<Record<string, readonly unknown[]>> | undefined
  ) => {
    if (!entries) return;

    for (const [key, values] of Object.entries(entries)) {
      const declared = allFields.get(key);

      if (declared) {
        if (declared.descriptor.kind !== 'set') {
          throw new Error(
            `Cannot use "${clause}" on non-set field "${key}" in record set "${setName}".`
          );
        }
        const itemDescriptor = (
          declared.descriptor as PropertyValueDescriptor & {
            item?: PropertyValueDescriptor;
          }
        ).item;

        if (itemDescriptor) {
          for (const item of values) {
            validateDescriptorValue(
              itemDescriptor,
              item,
              `Field "${key}" ${clause} item on record "${id}" in "${setName}"`
            );
          }
        }
      } else if (hasSchema && spec.unknownFields === 'reject') {
        throw new Error(
          `Unknown field "${key}" on record "${id}" in "${setName}".`
        );
      }
    }
  };

  checkSetItems('add', delta.add);
  checkSetItems('remove', delta.remove);

  if (delta.increment) {
    for (const [key, amount] of Object.entries(delta.increment)) {
      if (!isSafeV4Key(key)) {
        throw new Error(
          `Invalid field key "${String(key)}" on record "${id}" in "${setName}".`
        );
      }
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
        throw new Error(
          `Increment for field "${key}" on record "${id}" in "${setName}" must be a safe integer.`
        );
      }

      const declared = allFields.get(key);

      if (declared) {
        if (declared.descriptor.kind !== 'counter') {
          throw new Error(
            `Cannot use "increment" on non-counter field "${key}" in record set "${setName}".`
          );
        }
      } else if (hasSchema && spec.unknownFields === 'reject') {
        throw new Error(
          `Unknown field "${key}" on record "${id}" in "${setName}".`
        );
      }
    }
  }
};

export const isRecordFieldSuggestWritable = (
  spec: CompiledSchemaRecordSet,
  fieldKey: string
): boolean => {
  if (spec.suggestWritable !== true) return false;
  if (spec.ownerField === fieldKey) return false;

  const baseField = spec.fields?.get(fieldKey);

  if (baseField?.acl?.suggestWritable === false) return false;

  if (spec.mixins) {
    for (const mixinFields of spec.mixins.values()) {
      const field = mixinFields.get(fieldKey);

      if (field?.acl?.suggestWritable === false) return false;
    }
  }

  return true;
};

export const canonicalCompiledRecordSet = (
  spec: CompiledSchemaRecordSet
): unknown => {
  const canonicalField = (field: CompiledSchemaRecordField) => ({
    ...(field.acl
      ? {
          acl: {
            ...(field.acl.scopeTags
              ? { scopeTags: [...field.acl.scopeTags] }
              : {}),
            ...(field.acl.sensitivity
              ? {
                  sensitivity: {
                    ...(field.acl.sensitivity.compartments
                      ? {
                          compartments: [...field.acl.sensitivity.compartments],
                        }
                      : {}),
                    level: field.acl.sensitivity.level,
                  },
                }
              : {}),
            ...(field.acl.suggestWritable !== undefined
              ? { suggestWritable: field.acl.suggestWritable }
              : {}),
          },
        }
      : {}),
    descriptor: canonicalDescriptor(field.descriptor),
  });

  return {
    ...(spec.constraints
      ? {
          constraints: {
            ...(spec.constraints.checks.length > 0
              ? {
                  checks: spec.constraints.checks.map((chk) => ({
                    ...(chk.fields ? { fields: [...chk.fields] } : {}),
                    ...(chk.message !== undefined
                      ? { message: chk.message }
                      : {}),
                    name: chk.name,
                  })),
                }
              : {}),
            ...(spec.constraints.foreignKeys.length > 0
              ? {
                  foreignKeys: spec.constraints.foreignKeys.map((fk) => ({
                    field: fk.field,
                    name: fk.name,
                    onDelete: fk.onDelete,
                    references: fk.references,
                  })),
                }
              : {}),
            ...(spec.constraints.unique.length > 0
              ? {
                  unique: spec.constraints.unique.map((uniq) => ({
                    fields: [...uniq.fields],
                    name: uniq.name,
                    nullsDistinct: uniq.nullsDistinct,
                  })),
                }
              : {}),
          },
        }
      : {}),
    ...(spec.fields
      ? {
          fields: Object.fromEntries(
            [...spec.fields].map(([key, field]) => [key, canonicalField(field)])
          ),
        }
      : {}),
    history: spec.history,
    ...(spec.mixins
      ? {
          mixins: Object.fromEntries(
            [...spec.mixins].map(([tag, fields]) => [
              tag,
              Object.fromEntries(
                [...fields].map(([key, field]) => [key, canonicalField(field)])
              ),
            ])
          ),
        }
      : {}),
    mutable: spec.mutable,
    ...(spec.namedBy ? { namedBy: { set: spec.namedBy.set } } : {}),
    ...(spec.orderField ? { orderField: spec.orderField } : {}),
    ...(spec.ownerField ? { ownerField: spec.ownerField } : {}),
    scope: spec.scope,
    ...(spec.scopeTags ? { scopeTags: [...spec.scopeTags] } : {}),
    ...(spec.suggestWritable ? { suggestWritable: true } : {}),
    ...(spec.tagField ? { tagField: spec.tagField } : {}),
    unknownFields: spec.unknownFields,
  };
};
