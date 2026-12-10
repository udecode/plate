import type {
  PropertyValueDescriptor,
  SchemaProperty,
  SchemaRecordField,
  SchemaRecordFieldAcl,
  SchemaRecordForeignKeyOnDelete,
  SchemaRecordSet,
} from '../../interfaces/schema';
import { freezeMap } from '../freeze-collections';
import { isRecordSetHandle } from '../record-schema';
import {
  createElementIdMint,
  createReservedElementIdProperty,
  type ElementIdMint,
} from '../reserved-element-id';
import { stableStringify } from './canonical';
import { readSchemaIdentity } from './fingerprint';
import { isDeeplyFrozenDeclaration } from './overrides';
import {
  canonicalDescriptor,
  canonicalizePropertyValue,
  clonePropertyDescriptor,
} from './properties';
import { getCompiledSchemaPropertyId } from './targets';
import {
  assertName,
  type CompiledEditorSchema,
  type CompiledPropertyReferences,
  type CompiledSchemaProperty,
  type CompiledSchemaRecordCheckConstraint,
  type CompiledSchemaRecordConstraints,
  type CompiledSchemaRecordField,
  type CompiledSchemaRecordForeignKey,
  type CompiledSchemaRecordSet,
  type CompiledSchemaRecordUniqueConstraint,
  compileFailure,
  type EditorSchemaContributionRecord,
  overriddenPropertyIds,
  referencesOf,
  type Source,
  type StructuralCompiledEditorSchema,
  type StructuralCompiledSchemaProperty,
  type StructuralCompiledSchemaRecordConstraints,
  type StructuralCompiledSchemaRecordField,
  type StructuralCompiledSchemaRecordSet,
  type StructuralPropertyValueDescriptor,
} from './types';

type RuntimePropertyDescriptor = Readonly<{
  descriptor: PropertyValueDescriptor;
  references?: CompiledPropertyReferences;
  source: Source<SchemaProperty | PropertyValueDescriptor>;
}>;

const collectRuntimePropertyDescriptors = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const descriptors = new Map<string, RuntimePropertyDescriptor>();

  for (const record of records) {
    for (const [type, element] of Object.entries(
      record.contribution.elements ?? {}
    )) {
      for (const [key, descriptor] of Object.entries(
        element.properties ?? {}
      )) {
        descriptors.set(
          overriddenPropertyIds.get(descriptor) ??
            getCompiledSchemaPropertyId({
              key,
              placement: 'element',
              target: Object.freeze({ kind: 'type', type }),
            }),
          Object.freeze({
            descriptor,
            source: {
              pluginName: record.pluginName,
              path: `elements.${type}.properties.${key}`,
              value: descriptor,
            },
          })
        );
      }
    }
    for (const [index, property] of (
      record.contribution.properties ?? []
    ).entries()) {
      const source = {
        pluginName: record.pluginName,
        path: `properties.${index}`,
        value: property,
      };
      const references =
        property.placement === 'element'
          ? referencesOf(property, source)
          : undefined;

      descriptors.set(
        getCompiledSchemaPropertyId(property),
        Object.freeze({
          descriptor: property.value,
          ...(references ? { references } : {}),
          source,
        })
      );
    }
  }

  return descriptors;
};

type RuntimeComparablePropertyDescriptor =
  | PropertyValueDescriptor
  | StructuralPropertyValueDescriptor;

const getRuntimeValidationBinding = (
  descriptor: RuntimeComparablePropertyDescriptor
) => {
  const validate = Reflect.get(descriptor, 'validate');

  return typeof validate === 'function' ? validate : null;
};

const getRuntimeGeneratorBinding = (
  descriptor: RuntimeComparablePropertyDescriptor
) => {
  const generate = Reflect.get(descriptor, 'generate');

  return typeof generate === 'function' ? generate : null;
};

const haveEquivalentRuntimeValidationBindings = (
  left: RuntimeComparablePropertyDescriptor,
  right: RuntimeComparablePropertyDescriptor
): boolean => {
  if (
    getRuntimeValidationBinding(left) !== getRuntimeValidationBinding(right) ||
    getRuntimeGeneratorBinding(left) !== getRuntimeGeneratorBinding(right)
  ) {
    return false;
  }
  if (left.kind !== 'set' || right.kind !== 'set') {
    return left.kind === right.kind;
  }

  const leftItem = (
    left as RuntimeComparablePropertyDescriptor & {
      item?: RuntimeComparablePropertyDescriptor;
    }
  ).item;
  const rightItem = (
    right as RuntimeComparablePropertyDescriptor & {
      item?: RuntimeComparablePropertyDescriptor;
    }
  ).item;

  return Boolean(
    leftItem &&
    rightItem &&
    haveEquivalentRuntimeValidationBindings(leftItem, rightItem)
  );
};

const UNSAFE_OWNER_FIELDS = new Set([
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

const compileScopeTags = (
  tags: unknown,
  source: Source<unknown>,
  path: string
): readonly string[] | undefined => {
  if (tags === undefined) return undefined;
  if (
    !Array.isArray(tags) ||
    tags.some((tag) => typeof tag !== 'string' || tag.length === 0)
  ) {
    compileFailure(
      'invalid-record-set-acl',
      `Schema record set scopeTags at ${path} must be an array of non-empty strings.`,
      [source],
      path
    );
  }

  return Object.freeze([...new Set(tags as readonly string[])].sort());
};

const compileRecordFieldMap = (
  rawFields: unknown,
  setName: string,
  setSuggestWritable: boolean,
  source: Source<unknown>,
  basePath: string
): ReadonlyMap<string, CompiledSchemaRecordField> => {
  if (
    typeof rawFields !== 'object' ||
    rawFields === null ||
    Array.isArray(rawFields)
  ) {
    compileFailure(
      'invalid-record-set-fields',
      `Schema record set "${setName}" fields at ${basePath} must be an object.`,
      [source],
      basePath
    );
  }

  const compiled = new Map<string, CompiledSchemaRecordField>();

  for (const [key, entry] of Object.entries(
    rawFields as Record<string, SchemaRecordField>
  ).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    const fieldPath = `${basePath}.${key}`;
    const fieldSource = { ...source, path: fieldPath, value: entry };

    assertName(key, 'Schema record field name', fieldSource);
    if (UNSAFE_OWNER_FIELDS.has(key)) {
      compileFailure(
        'invalid-record-set-fields',
        `Schema record field "${key}" at ${fieldPath} uses a reserved name.`,
        [fieldSource],
        fieldPath
      );
    }

    let rawDescriptor: PropertyValueDescriptor;
    let acl: SchemaRecordFieldAcl | undefined;

    if (
      typeof entry === 'object' &&
      entry !== null &&
      'property' in entry &&
      typeof entry.property === 'object' &&
      entry.property !== null
    ) {
      for (const extraKey of Object.keys(entry)) {
        if (extraKey !== 'acl' && extraKey !== 'property') {
          compileFailure(
            'invalid-record-set-fields',
            `Unknown option "${extraKey}" on record field at ${fieldPath}.`,
            [fieldSource],
            fieldPath
          );
        }
      }
      rawDescriptor = entry.property;

      if (entry.acl !== undefined) {
        if (
          typeof entry.acl !== 'object' ||
          entry.acl === null ||
          Array.isArray(entry.acl)
        ) {
          compileFailure(
            'invalid-record-set-acl',
            `Record field acl at ${fieldPath}.acl must be an object.`,
            [fieldSource],
            `${fieldPath}.acl`
          );
        }
        for (const aclKey of Object.keys(entry.acl)) {
          if (
            aclKey !== 'scopeTags' &&
            aclKey !== 'sensitivity' &&
            aclKey !== 'suggestWritable'
          ) {
            compileFailure(
              'invalid-record-set-acl',
              `Unknown option "${aclKey}" on record field acl at ${fieldPath}.acl.`,
              [fieldSource],
              `${fieldPath}.acl`
            );
          }
        }
        let sensitivity: SchemaRecordFieldAcl['sensitivity'];

        if (entry.acl.sensitivity !== undefined) {
          const rawSens = entry.acl.sensitivity;

          if (
            typeof rawSens !== 'object' ||
            rawSens === null ||
            Array.isArray(rawSens) ||
            typeof rawSens.level !== 'string' ||
            rawSens.level.length === 0
          ) {
            compileFailure(
              'invalid-record-set-acl',
              `Record field acl.sensitivity at ${fieldPath}.acl must have a non-empty level string.`,
              [fieldSource],
              `${fieldPath}.acl.sensitivity`
            );
          }
          let comps: readonly string[] | undefined;

          if (rawSens.compartments !== undefined) {
            if (
              !Array.isArray(rawSens.compartments) ||
              rawSens.compartments.some(
                (c) => typeof c !== 'string' || c.length === 0
              )
            ) {
              compileFailure(
                'invalid-record-set-acl',
                `Record field acl.sensitivity.compartments at ${fieldPath}.acl must be an array of non-empty strings.`,
                [fieldSource],
                `${fieldPath}.acl.sensitivity`
              );
            }
            const unique = [...new Set(rawSens.compartments)].sort((a, b) =>
              a < b ? -1 : a > b ? 1 : 0
            );

            if (unique.length > 0) comps = Object.freeze(unique);
          }
          sensitivity = Object.freeze({
            ...(comps ? { compartments: comps } : {}),
            level: rawSens.level,
          });
        }
        if (
          entry.acl.suggestWritable !== undefined &&
          typeof entry.acl.suggestWritable !== 'boolean'
        ) {
          compileFailure(
            'invalid-record-set-acl',
            `Record field acl.suggestWritable at ${fieldPath}.acl must be a boolean.`,
            [fieldSource],
            `${fieldPath}.acl`
          );
        }
        if (entry.acl.suggestWritable !== undefined && !setSuggestWritable) {
          compileFailure(
            'invalid-record-set-acl',
            `Record field acl.suggestWritable at ${fieldPath}.acl requires suggestWritable: true on record set "${setName}".`,
            [fieldSource],
            `${fieldPath}.acl`
          );
        }
        const scopeTags = compileScopeTags(
          entry.acl.scopeTags,
          fieldSource,
          `${fieldPath}.acl.scopeTags`
        );

        acl = Object.freeze({
          ...(scopeTags ? { scopeTags } : {}),
          ...(sensitivity ? { sensitivity } : {}),
          ...(entry.acl.suggestWritable !== undefined
            ? { suggestWritable: entry.acl.suggestWritable }
            : {}),
        });
      }
    } else if (typeof entry === 'object' && entry !== null && 'kind' in entry) {
      rawDescriptor = entry;
    } else {
      compileFailure(
        'invalid-record-set-fields',
        `Schema record field "${key}" at ${fieldPath} must be a property descriptor or { property, acl }.`,
        [fieldSource],
        fieldPath
      );
      continue;
    }

    const descriptor = clonePropertyDescriptor(
      rawDescriptor,
      fieldSource,
      true
    );

    compiled.set(
      key,
      Object.freeze({
        ...(acl ? { acl } : {}),
        descriptor,
      })
    );
  }

  return freezeMap(compiled);
};

const compileRecordConstraints = (
  rawConstraints: unknown,
  setName: string,
  mutable: boolean,
  unknownFields: 'preserve' | 'reject',
  fields: ReadonlyMap<string, CompiledSchemaRecordField> | undefined,
  mixins:
    | ReadonlyMap<string, ReadonlyMap<string, CompiledSchemaRecordField>>
    | undefined,
  source: Source<unknown>
): CompiledSchemaRecordConstraints | undefined => {
  if (rawConstraints === undefined) return undefined;

  const basePath = `records.${setName}.constraints`;

  if (
    typeof rawConstraints !== 'object' ||
    rawConstraints === null ||
    Array.isArray(rawConstraints)
  ) {
    compileFailure(
      'invalid-record-set-constraints',
      `Schema record set "${setName}" constraints must be an object.`,
      [source],
      basePath
    );
  }

  const raw = rawConstraints as Readonly<{
    checks?: unknown;
    foreignKeys?: unknown;
    unique?: unknown;
  }>;
  const hasFieldSchema = fields !== undefined || mixins !== undefined;

  const findDeclaredFieldDescriptors = (
    fieldKey: string
  ): readonly PropertyValueDescriptor[] => {
    const out: PropertyValueDescriptor[] = [];
    const baseField = fields?.get(fieldKey);

    if (baseField) out.push(baseField.descriptor);
    if (mixins) {
      for (const mixinFields of mixins.values()) {
        const mixinField = mixinFields.get(fieldKey);

        if (mixinField) out.push(mixinField.descriptor);
      }
    }

    return out;
  };

  const assertSafeConstraintName = (
    value: unknown,
    label: string,
    path: string,
    seen: Set<string>
  ): string => {
    const itemSource = { ...source, path, value };

    assertName(value, label, itemSource);
    if (UNSAFE_OWNER_FIELDS.has(value)) {
      compileFailure(
        'invalid-record-set-constraints',
        `${label} "${value}" at ${path} uses a reserved name.`,
        [itemSource],
        path
      );
    }
    if (seen.has(value)) {
      compileFailure(
        'invalid-record-set-constraints',
        `Duplicate ${label} "${value}" on record set "${setName}".`,
        [itemSource],
        path
      );
    }
    seen.add(value);

    return value;
  };

  const assertSafeFieldKey = (value: unknown, path: string): string => {
    const fieldSource = { ...source, path, value };

    assertName(value, 'Schema record constraint field', fieldSource);
    if (UNSAFE_OWNER_FIELDS.has(value)) {
      compileFailure(
        'invalid-record-set-constraints',
        `Schema record constraint field "${value}" at ${path} uses a reserved name.`,
        [fieldSource],
        path
      );
    }

    return value;
  };

  const foreignKeys: CompiledSchemaRecordForeignKey[] = [];

  if (raw.foreignKeys !== undefined) {
    if (!Array.isArray(raw.foreignKeys)) {
      return compileFailure(
        'invalid-record-set-constraints',
        `Schema record set "${setName}" constraints.foreignKeys must be an array.`,
        [source],
        `${basePath}.foreignKeys`
      );
    }

    const rawForeignKeys: readonly unknown[] = raw.foreignKeys;
    const seenFkNames = new Set<string>();

    for (let i = 0; i < rawForeignKeys.length; i += 1) {
      const entry = rawForeignKeys[i];
      const fkPath = `${basePath}.foreignKeys.${i}`;

      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Foreign key declaration at ${fkPath} must be an object.`,
          [source],
          fkPath
        );
      }

      const rawFk = entry as Readonly<Record<string, unknown>>;
      const fkName = assertSafeConstraintName(
        rawFk.name,
        'foreign key name',
        `${fkPath}.name`,
        seenFkNames
      );
      const field = assertSafeFieldKey(rawFk.field, `${fkPath}.field`);
      const refValue = rawFk.references;
      const references = isRecordSetHandle(refValue)
        ? refValue.name
        : typeof refValue === 'string' && refValue.length > 0
          ? refValue
          : '';

      if (references.length === 0) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Foreign key "${fkName}" references must be a non-empty record set name or handle.`,
          [source],
          `${fkPath}.references`
        );
      }

      const rawOnDelete = rawFk.onDelete ?? 'restrict';

      if (
        rawOnDelete !== 'cascade' &&
        rawOnDelete !== 'restrict' &&
        rawOnDelete !== 'set-null'
      ) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Foreign key "${fkName}" onDelete must be "cascade", "restrict", or "set-null".`,
          [source],
          `${fkPath}.onDelete`
        );
      }
      const onDelete: SchemaRecordForeignKeyOnDelete = rawOnDelete;

      const descriptors = findDeclaredFieldDescriptors(field);

      if (
        hasFieldSchema &&
        descriptors.length === 0 &&
        unknownFields !== 'preserve'
      ) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Foreign key "${fkName}" field "${field}" is not declared on record set "${setName}".`,
          [source],
          `${fkPath}.field`
        );
      }

      let fieldKind: 'set' | 'string' | undefined;

      for (const desc of descriptors) {
        const isStringScalar = desc.kind === 'string';
        const isStringSet =
          desc.kind === 'set' &&
          (desc as PropertyValueDescriptor & { item?: PropertyValueDescriptor })
            .item?.kind === 'string';

        if (!isStringScalar && !isStringSet) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fkName}" field "${field}" on record set "${setName}" must have kind "string" or "set" of "string".`,
            [source],
            `${fkPath}.field`
          );
        }
        fieldKind = isStringSet ? 'set' : 'string';
      }

      if (onDelete === 'set-null') {
        if (!mutable) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fkName}" onDelete "set-null" requires mutable: true on record set "${setName}".`,
            [source],
            `${fkPath}.onDelete`
          );
        }
        if (fieldKind !== 'set' && descriptors.some((desc) => desc.required)) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fkName}" onDelete "set-null" cannot target required field "${field}" on record set "${setName}".`,
            [source],
            `${fkPath}.onDelete`
          );
        }
      }

      foreignKeys.push(
        Object.freeze({
          field,
          ...(fieldKind ? { fieldKind } : {}),
          name: fkName,
          onDelete,
          references,
        })
      );
    }
  }

  const unique: CompiledSchemaRecordUniqueConstraint[] = [];

  if (raw.unique !== undefined) {
    if (!Array.isArray(raw.unique)) {
      return compileFailure(
        'invalid-record-set-constraints',
        `Schema record set "${setName}" constraints.unique must be an array.`,
        [source],
        `${basePath}.unique`
      );
    }

    const rawUniqueList: readonly unknown[] = raw.unique;
    const seenUniqueNames = new Set<string>();

    for (let i = 0; i < rawUniqueList.length; i += 1) {
      const entry = rawUniqueList[i];
      const uniqPath = `${basePath}.unique.${i}`;

      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Unique constraint declaration at ${uniqPath} must be an object.`,
          [source],
          uniqPath
        );
      }

      const rawUniq = entry as Readonly<Record<string, unknown>>;
      const uniqName = assertSafeConstraintName(
        rawUniq.name,
        'unique constraint name',
        `${uniqPath}.name`,
        seenUniqueNames
      );

      if (!Array.isArray(rawUniq.fields) || rawUniq.fields.length === 0) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Unique constraint "${uniqName}" must declare a non-empty fields array.`,
          [source],
          `${uniqPath}.fields`
        );
      }

      const rawUniqFields: readonly unknown[] = rawUniq.fields;
      const seenFields = new Set<string>();
      const uniqFields: string[] = [];

      for (let j = 0; j < rawUniqFields.length; j += 1) {
        const field = assertSafeFieldKey(
          rawUniqFields[j],
          `${uniqPath}.fields.${j}`
        );

        if (seenFields.has(field)) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Unique constraint "${uniqName}" contains duplicate field "${field}".`,
            [source],
            `${uniqPath}.fields.${j}`
          );
        }
        if (
          hasFieldSchema &&
          unknownFields !== 'preserve' &&
          findDeclaredFieldDescriptors(field).length === 0
        ) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Unique constraint "${uniqName}" field "${field}" is not declared on record set "${setName}".`,
            [source],
            `${uniqPath}.fields.${j}`
          );
        }
        seenFields.add(field);
        uniqFields.push(field);
      }

      if (
        rawUniq.nullsDistinct !== undefined &&
        typeof rawUniq.nullsDistinct !== 'boolean'
      ) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Unique constraint "${uniqName}" nullsDistinct must be a boolean when set.`,
          [source],
          `${uniqPath}.nullsDistinct`
        );
      }

      unique.push(
        Object.freeze({
          fields: Object.freeze(uniqFields),
          name: uniqName,
          nullsDistinct: rawUniq.nullsDistinct !== false,
        })
      );
    }
  }

  const checks: CompiledSchemaRecordCheckConstraint[] = [];

  if (raw.checks !== undefined) {
    if (!Array.isArray(raw.checks)) {
      return compileFailure(
        'invalid-record-set-constraints',
        `Schema record set "${setName}" constraints.checks must be an array.`,
        [source],
        `${basePath}.checks`
      );
    }

    const rawChecksList: readonly unknown[] = raw.checks;
    const seenCheckNames = new Set<string>();

    for (let i = 0; i < rawChecksList.length; i += 1) {
      const entry = rawChecksList[i];
      const chkPath = `${basePath}.checks.${i}`;

      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return compileFailure(
          'invalid-record-set-constraints',
          `Check constraint declaration at ${chkPath} must be an object.`,
          [source],
          chkPath
        );
      }

      const rawChk = entry as Readonly<Record<string, unknown>>;
      const chkName = assertSafeConstraintName(
        rawChk.name,
        'check constraint name',
        `${chkPath}.name`,
        seenCheckNames
      );

      if (typeof rawChk.check !== 'function') {
        return compileFailure(
          'invalid-record-set-constraints',
          `Check constraint "${chkName}" must provide a check function.`,
          [source],
          `${chkPath}.check`
        );
      }
      if (rawChk.message !== undefined && typeof rawChk.message !== 'string') {
        return compileFailure(
          'invalid-record-set-constraints',
          `Check constraint "${chkName}" message must be a string when set.`,
          [source],
          `${chkPath}.message`
        );
      }
      const chkMessage =
        typeof rawChk.message === 'string' ? rawChk.message : undefined;

      let chkFields: readonly string[] | undefined;

      if (rawChk.fields !== undefined) {
        if (!Array.isArray(rawChk.fields)) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Check constraint "${chkName}" fields must be an array of field names.`,
            [source],
            `${chkPath}.fields`
          );
        }
        const rawChkFields: readonly unknown[] = rawChk.fields;
        const validated: string[] = [];

        for (let j = 0; j < rawChkFields.length; j += 1) {
          validated.push(
            assertSafeFieldKey(rawChkFields[j], `${chkPath}.fields.${j}`)
          );
        }
        chkFields = Object.freeze([...new Set(validated)].sort());
      }

      checks.push(
        Object.freeze({
          check: rawChk.check as CompiledSchemaRecordCheckConstraint['check'],
          ...(chkFields ? { fields: chkFields } : {}),
          ...(chkMessage !== undefined ? { message: chkMessage } : {}),
          name: chkName,
        })
      );
    }
  }

  if (foreignKeys.length === 0 && unique.length === 0 && checks.length === 0) {
    return undefined;
  }

  foreignKeys.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  unique.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  checks.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return Object.freeze({
    checks: Object.freeze(checks),
    foreignKeys: Object.freeze(foreignKeys),
    unique: Object.freeze(unique),
  });
};

export const compileSchemaRecordSets = (
  records: readonly EditorSchemaContributionRecord[]
): ReadonlyMap<string, CompiledSchemaRecordSet> => {
  const recordSets = new Map<
    string,
    CompiledSchemaRecordSet &
      Readonly<{
        pluginName: string;
      }>
  >();

  for (const record of records) {
    for (const [name, rawEntry] of Object.entries(
      record.contribution.records ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const set: SchemaRecordSet = isRecordSetHandle(rawEntry)
        ? rawEntry.spec
        : rawEntry;
      const source = {
        pluginName: record.pluginName,
        path: `records.${name}`,
        value: set,
      };

      assertName(name, 'Schema record set name', source);
      if (name === 'shared-state' || name === 'record-meta') {
        compileFailure(
          'reserved-record-set',
          `Schema record set "${name}" is reserved by the editor schema.`,
          [source],
          `records.${name}`
        );
      }

      const scope = set.scope ?? 'document';

      if (scope !== 'document' && scope !== 'session') {
        compileFailure(
          'invalid-record-set-scope',
          `Schema record set "${name}" scope must be "document" or "session".`,
          [source],
          `records.${name}.scope`
        );
      }

      if (set.mutable !== undefined && typeof set.mutable !== 'boolean') {
        compileFailure(
          'invalid-record-set-mutable',
          `Schema record set "${name}" mutable must be a boolean when set.`,
          [source],
          `records.${name}.mutable`
        );
      }

      const mutable = set.mutable === true;

      if (set.history !== undefined && set.history !== 'retain') {
        compileFailure(
          'invalid-record-set-history',
          `Schema record set "${name}" history must be "retain" when set.`,
          [source],
          `records.${name}.history`
        );
      }
      if (scope === 'session' && set.history !== undefined) {
        compileFailure(
          'invalid-record-set-scope',
          `Session record set "${name}" cannot set history.`,
          [source],
          `records.${name}.history`
        );
      }

      if (
        set.suggestWritable !== undefined &&
        typeof set.suggestWritable !== 'boolean'
      ) {
        compileFailure(
          'invalid-record-set-history',
          `Schema record set "${name}" suggestWritable must be a boolean when set.`,
          [source],
          `records.${name}.suggestWritable`
        );
      }
      if (scope === 'session' && set.suggestWritable !== undefined) {
        compileFailure(
          'invalid-record-set-scope',
          `Session record set "${name}" cannot set suggestWritable.`,
          [source],
          `records.${name}.suggestWritable`
        );
      }
      if (set.ownerField !== undefined) {
        if (scope === 'session') {
          compileFailure(
            'invalid-record-set-scope',
            `Session record set "${name}" cannot set ownerField.`,
            [source],
            `records.${name}.ownerField`
          );
        }
        if (
          typeof set.ownerField !== 'string' ||
          set.ownerField.length === 0 ||
          UNSAFE_OWNER_FIELDS.has(set.ownerField)
        ) {
          compileFailure(
            'invalid-record-set-owner-field',
            `Schema record set "${name}" ownerField must be a safe non-empty string when set.`,
            [source],
            `records.${name}.ownerField`
          );
        }
        if (set.suggestWritable !== true) {
          compileFailure(
            'invalid-record-set-owner-field',
            `Schema record set "${name}" ownerField requires suggestWritable: true.`,
            [source],
            `records.${name}.ownerField`
          );
        }
      }
      const { namedBy } = set;

      if (namedBy !== undefined) {
        if (scope === 'session') {
          compileFailure(
            'invalid-record-set-scope',
            `Session record set "${name}" cannot declare namedBy.`,
            [source],
            `records.${name}.namedBy`
          );
        }
        if (
          typeof namedBy !== 'object' ||
          namedBy === null ||
          Reflect.ownKeys(namedBy).some(
            (key) => key !== 'keep' && key !== 'names' && key !== 'set'
          ) ||
          typeof namedBy.names !== 'function' ||
          (namedBy.keep !== undefined && typeof namedBy.keep !== 'function') ||
          typeof namedBy.set !== 'string'
        ) {
          compileFailure(
            'invalid-record-set-names',
            `Schema record set "${name}" namedBy takes a set name, a names function and an optional keep function.`,
            [source],
            `records.${name}.namedBy`
          );
        }
      }

      if (
        set.orderField !== undefined &&
        (typeof set.orderField !== 'string' ||
          set.orderField.length === 0 ||
          UNSAFE_OWNER_FIELDS.has(set.orderField))
      ) {
        compileFailure(
          'invalid-record-set-order-field',
          `Schema record set "${name}" orderField must be a safe non-empty string when set.`,
          [source],
          `records.${name}.orderField`
        );
      }

      if (
        set.tagField !== undefined &&
        (typeof set.tagField !== 'string' ||
          set.tagField.length === 0 ||
          UNSAFE_OWNER_FIELDS.has(set.tagField))
      ) {
        compileFailure(
          'invalid-record-set-tag-field',
          `Schema record set "${name}" tagField must be a safe non-empty string when set.`,
          [source],
          `records.${name}.tagField`
        );
      }

      if (
        set.unknownFields !== undefined &&
        set.unknownFields !== 'preserve' &&
        set.unknownFields !== 'reject'
      ) {
        compileFailure(
          'invalid-record-set-fields',
          `Schema record set "${name}" unknownFields must be "reject" or "preserve".`,
          [source],
          `records.${name}.unknownFields`
        );
      }

      const scopeTags = compileScopeTags(
        set.scopeTags,
        source,
        `records.${name}.scopeTags`
      );
      const fields =
        set.fields !== undefined
          ? compileRecordFieldMap(
              set.fields,
              name,
              set.suggestWritable === true,
              source,
              `records.${name}.fields`
            )
          : undefined;

      if (set.orderField !== undefined && fields !== undefined) {
        const orderDesc = fields.get(set.orderField)?.descriptor;

        if (orderDesc && orderDesc.kind !== 'string') {
          compileFailure(
            'invalid-record-set-order-field',
            `Schema record set "${name}" orderField "${set.orderField}" must have kind "string".`,
            [source],
            `records.${name}.orderField`
          );
        }
      }

      if (set.tagField !== undefined && fields !== undefined) {
        const tagDesc = fields.get(set.tagField)?.descriptor;

        if (tagDesc) {
          const validTagKind =
            tagDesc.kind === 'string' ||
            tagDesc.kind === 'enum' ||
            (tagDesc.kind === 'set' &&
              ((
                tagDesc as PropertyValueDescriptor & {
                  item?: PropertyValueDescriptor;
                }
              ).item?.kind === 'string' ||
                (
                  tagDesc as PropertyValueDescriptor & {
                    item?: PropertyValueDescriptor;
                  }
                ).item?.kind === 'enum'));

          if (!validTagKind) {
            compileFailure(
              'invalid-record-set-tag-field',
              `Schema record set "${name}" tagField "${set.tagField}" must be string, enum, or set of string/enum.`,
              [source],
              `records.${name}.tagField`
            );
          }
        }
      }

      let mixins:
        | ReadonlyMap<string, ReadonlyMap<string, CompiledSchemaRecordField>>
        | undefined;

      if (set.mixins !== undefined) {
        if (!set.tagField) {
          compileFailure(
            'invalid-record-set-mixins',
            `Schema record set "${name}" mixins require tagField to be declared.`,
            [source],
            `records.${name}.mixins`
          );
        }
        if (
          typeof set.mixins !== 'object' ||
          set.mixins === null ||
          Array.isArray(set.mixins)
        ) {
          compileFailure(
            'invalid-record-set-mixins',
            `Schema record set "${name}" mixins must be an object.`,
            [source],
            `records.${name}.mixins`
          );
        }

        const mixinMap = new Map<
          string,
          ReadonlyMap<string, CompiledSchemaRecordField>
        >();
        const seenCanonical = new Map<string, string>();

        if (fields) {
          for (const [fieldKey, field] of fields) {
            seenCanonical.set(
              fieldKey,
              JSON.stringify(canonicalDescriptor(field.descriptor))
            );
          }
        }

        for (const [tag, rawMixinFields] of Object.entries(set.mixins).sort(
          ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
        )) {
          assertName(tag, 'Schema record mixin tag', {
            ...source,
            path: `records.${name}.mixins.${tag}`,
            value: rawMixinFields,
          });
          const compiledMixin = compileRecordFieldMap(
            rawMixinFields,
            name,
            set.suggestWritable === true,
            source,
            `records.${name}.mixins.${tag}`
          );

          for (const [fieldKey, field] of compiledMixin) {
            const sig = JSON.stringify(canonicalDescriptor(field.descriptor));
            const prior = seenCanonical.get(fieldKey);

            if (prior !== undefined && prior !== sig) {
              compileFailure(
                'invalid-record-set-mixins',
                `Schema record set "${name}" mixin "${tag}" field "${fieldKey}" conflicts with an existing field descriptor.`,
                [source],
                `records.${name}.mixins.${tag}.${fieldKey}`
              );
            }
            seenCanonical.set(fieldKey, sig);
          }
          mixinMap.set(tag, compiledMixin);
        }
        mixins = freezeMap(mixinMap);
      }

      const constraints = compileRecordConstraints(
        set.constraints,
        name,
        mutable,
        set.unknownFields ?? 'reject',
        fields,
        mixins,
        source
      );

      const known = recordSets.get(name);

      if (known) {
        compileFailure(
          'duplicate-record-set',
          `Schema record set "${name}" is declared by both "${known.pluginName}" and "${record.pluginName}".`,
          [known.pluginName, record.pluginName],
          source.path
        );
      }

      recordSets.set(name, {
        ...(constraints ? { constraints } : {}),
        ...(fields ? { fields } : {}),
        history: set.history ?? 'undo',
        ...(mixins ? { mixins } : {}),
        mutable,
        ...(namedBy
          ? {
              namedBy: Object.freeze({
                ...(namedBy.keep ? { keep: namedBy.keep } : {}),
                names: namedBy.names,
                set: namedBy.set,
              }),
            }
          : {}),
        ...(set.orderField ? { orderField: set.orderField } : {}),
        ...(set.ownerField ? { ownerField: set.ownerField } : {}),
        pluginName: record.pluginName,
        scope,
        ...(scopeTags ? { scopeTags } : {}),
        ...(set.suggestWritable ? { suggestWritable: true } : {}),
        ...(set.tagField ? { tagField: set.tagField } : {}),
        unknownFields: set.unknownFields ?? 'reject',
      });
    }
  }
  for (const [name, sourceSet] of recordSets) {
    const { constraints, namedBy, pluginName } = sourceSet;

    if (namedBy) {
      const naming = recordSets.get(namedBy.set);

      if (!naming || naming.namedBy || naming.scope === 'session') {
        compileFailure(
          'invalid-record-set-names',
          `Schema record set "${name}" is named by "${namedBy.set}", which must be another declared document record set that no set names.`,
          [pluginName],
          `records.${name}.namedBy.set`
        );
      }
    }

    if (constraints) {
      for (const fk of constraints.foreignKeys) {
        const target = recordSets.get(fk.references);

        if (!target) {
          return compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fk.name}" on record set "${name}" references undeclared record set "${fk.references}".`,
            [pluginName],
            `records.${name}.constraints.foreignKeys.${fk.name}`
          );
        }
        if (sourceSet.scope === 'document' && target.scope === 'session') {
          compileFailure(
            'invalid-record-set-constraints',
            `Document record set "${name}" foreign key "${fk.name}" cannot reference session record set "${fk.references}".`,
            [pluginName],
            `records.${name}.constraints.foreignKeys.${fk.name}`
          );
        }
        if (target.namedBy !== undefined) {
          compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fk.name}" on record set "${name}" cannot reference record set "${fk.references}" because it declares namedBy.`,
            [pluginName],
            `records.${name}.constraints.foreignKeys.${fk.name}`
          );
        }
        if (
          (fk.onDelete === 'cascade' || fk.onDelete === 'set-null') &&
          sourceSet.history !== target.history
        ) {
          compileFailure(
            'invalid-record-set-constraints',
            `Foreign key "${fk.name}" with onDelete "${fk.onDelete}" requires "${name}" and "${fk.references}" to share the same history policy.`,
            [pluginName],
            `records.${name}.constraints.foreignKeys.${fk.name}`
          );
        }
      }
    }
  }

  return freezeMap(
    new Map(
      [...recordSets]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(
          ([name, { pluginName: _plugin, ...set }]) =>
            [name, Object.freeze(set)] as const
        )
    )
  );
};

const toStructuralRecordFieldMap = (
  fields: ReadonlyMap<string, CompiledSchemaRecordField>
): ReadonlyMap<string, StructuralCompiledSchemaRecordField> =>
  freezeMap(
    new Map(
      [...fields].map(([key, field]) => [
        key,
        Object.freeze({
          ...(field.acl ? { acl: field.acl } : {}),
          descriptor: toStructuralPropertyDescriptor(field.descriptor),
        }),
      ])
    )
  );

const haveEquivalentFieldMaps = (
  existing:
    | ReadonlyMap<
        string,
        CompiledSchemaRecordField | StructuralCompiledSchemaRecordField
      >
    | undefined,
  current: ReadonlyMap<string, CompiledSchemaRecordField> | undefined
): boolean => {
  if (existing === undefined && current === undefined) return true;
  if (!existing || !current || existing.size !== current.size) return false;

  for (const [key, currentField] of current) {
    const existingField = existing.get(key);

    if (!existingField) return false;
    if (
      Boolean(existingField.acl?.suggestWritable) !==
        Boolean(currentField.acl?.suggestWritable) ||
      (existingField.acl?.suggestWritable === false) !==
        (currentField.acl?.suggestWritable === false) ||
      JSON.stringify(existingField.acl?.scopeTags ?? null) !==
        JSON.stringify(currentField.acl?.scopeTags ?? null) ||
      JSON.stringify(existingField.acl?.sensitivity ?? null) !==
        JSON.stringify(currentField.acl?.sensitivity ?? null) ||
      JSON.stringify(canonicalDescriptor(existingField.descriptor)) !==
        JSON.stringify(canonicalDescriptor(currentField.descriptor)) ||
      !haveEquivalentRuntimeValidationBindings(
        existingField.descriptor,
        currentField.descriptor
      )
    ) {
      return false;
    }
  }

  return true;
};

const toStructuralRecordConstraints = (
  constraints: CompiledSchemaRecordConstraints
): StructuralCompiledSchemaRecordConstraints =>
  Object.freeze({
    checks: Object.freeze(
      constraints.checks.map((chk) =>
        Object.freeze({
          ...(chk.fields ? { fields: chk.fields } : {}),
          ...(chk.message !== undefined ? { message: chk.message } : {}),
          name: chk.name,
        })
      )
    ),
    foreignKeys: constraints.foreignKeys,
    unique: constraints.unique,
  });

const haveEquivalentRecordConstraints = (
  existing:
    | CompiledSchemaRecordConstraints
    | StructuralCompiledSchemaRecordConstraints
    | undefined,
  current: CompiledSchemaRecordConstraints | undefined
): boolean => {
  if (existing === undefined && current === undefined) return true;
  if (!existing || !current) return false;
  if (
    existing.foreignKeys.length !== current.foreignKeys.length ||
    existing.unique.length !== current.unique.length ||
    existing.checks.length !== current.checks.length
  ) {
    return false;
  }

  for (let i = 0; i < current.foreignKeys.length; i += 1) {
    const a = existing.foreignKeys[i];
    const b = current.foreignKeys[i];

    if (
      !a ||
      a.name !== b.name ||
      a.field !== b.field ||
      a.fieldKind !== b.fieldKind ||
      a.onDelete !== b.onDelete ||
      a.references !== b.references
    ) {
      return false;
    }
  }

  for (let i = 0; i < current.unique.length; i += 1) {
    const a = existing.unique[i];
    const b = current.unique[i];

    if (
      !a ||
      a.name !== b.name ||
      a.nullsDistinct !== b.nullsDistinct ||
      a.fields.length !== b.fields.length ||
      a.fields.some((f, idx) => f !== b.fields[idx])
    ) {
      return false;
    }
  }

  for (let i = 0; i < current.checks.length; i += 1) {
    const a = existing.checks[i];
    const b = current.checks[i];

    if (
      !a ||
      !('check' in a) ||
      a.check !== b.check ||
      a.name !== b.name ||
      a.message !== b.message ||
      (a.fields?.length ?? 0) !== (b.fields?.length ?? 0) ||
      (a.fields ?? []).some((f, idx) => f !== b.fields?.[idx])
    ) {
      return false;
    }
  }

  return true;
};

const toStructuralRecordSets = (
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>
): ReadonlyMap<string, StructuralCompiledSchemaRecordSet> =>
  freezeMap(
    new Map(
      [...recordSets].map(([name, set]) => [
        name,
        Object.freeze({
          ...(set.constraints
            ? { constraints: toStructuralRecordConstraints(set.constraints) }
            : {}),
          ...(set.fields
            ? { fields: toStructuralRecordFieldMap(set.fields) }
            : {}),
          history: set.history,
          ...(set.mixins
            ? {
                mixins: freezeMap(
                  new Map(
                    [...set.mixins].map(([tag, fields]) => [
                      tag,
                      toStructuralRecordFieldMap(fields),
                    ])
                  )
                ),
              }
            : {}),
          mutable: set.mutable,
          ...(set.namedBy
            ? { namedBy: Object.freeze({ set: set.namedBy.set }) }
            : {}),
          ...(set.orderField ? { orderField: set.orderField } : {}),
          ...(set.ownerField ? { ownerField: set.ownerField } : {}),
          scope: set.scope,
          ...(set.scopeTags ? { scopeTags: set.scopeTags } : {}),
          ...(set.suggestWritable ? { suggestWritable: true } : {}),
          ...(set.tagField ? { tagField: set.tagField } : {}),
          unknownFields: set.unknownFields,
        }),
      ])
    )
  );

const haveEquivalentRecordSetBindings = (
  existing: ReadonlyMap<
    string,
    CompiledSchemaRecordSet | StructuralCompiledSchemaRecordSet
  >,
  current: ReadonlyMap<string, CompiledSchemaRecordSet>
): boolean => {
  if (existing.size !== current.size) return false;

  for (const [name, currentSet] of current) {
    const existingSet = existing.get(name);

    if (
      !existingSet ||
      existingSet.history !== currentSet.history ||
      existingSet.mutable !== currentSet.mutable ||
      existingSet.scope !== currentSet.scope ||
      existingSet.orderField !== currentSet.orderField ||
      existingSet.ownerField !== currentSet.ownerField ||
      existingSet.tagField !== currentSet.tagField ||
      existingSet.unknownFields !== currentSet.unknownFields ||
      Boolean(existingSet.suggestWritable) !==
        Boolean(currentSet.suggestWritable) ||
      JSON.stringify(existingSet.scopeTags ?? null) !==
        JSON.stringify(currentSet.scopeTags ?? null) ||
      !haveEquivalentRecordConstraints(
        existingSet.constraints,
        currentSet.constraints
      ) ||
      !haveEquivalentFieldMaps(existingSet.fields, currentSet.fields)
    ) {
      return false;
    }
    if (currentSet.mixins === undefined) {
      if (existingSet.mixins !== undefined) return false;
    } else {
      if (
        !existingSet.mixins ||
        existingSet.mixins.size !== currentSet.mixins.size
      ) {
        return false;
      }
      for (const [tag, currentMixin] of currentSet.mixins) {
        if (
          !haveEquivalentFieldMaps(existingSet.mixins.get(tag), currentMixin)
        ) {
          return false;
        }
      }
    }
    if (currentSet.namedBy === undefined) {
      if (existingSet.namedBy !== undefined) return false;
      continue;
    }
    if (
      !existingSet.namedBy ||
      !('names' in existingSet.namedBy) ||
      existingSet.namedBy.set !== currentSet.namedBy.set ||
      existingSet.namedBy.names !== currentSet.namedBy.names ||
      existingSet.namedBy.keep !== currentSet.namedBy.keep
    ) {
      return false;
    }
  }

  return true;
};

const descriptorHasCustomValidator = (
  descriptor: PropertyValueDescriptor
): boolean =>
  descriptor.validate !== undefined ||
  (descriptor.kind === 'set' &&
    descriptorHasCustomValidator(
      (
        descriptor as PropertyValueDescriptor & {
          item: PropertyValueDescriptor;
        }
      ).item
    ));

export const hasCustomRuntimeValidators = (
  propertiesById: ReadonlyMap<string, CompiledSchemaProperty>,
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>
): boolean => {
  for (const property of propertiesById.values()) {
    if (descriptorHasCustomValidator(property.descriptor)) return true;
  }
  for (const recordSet of recordSets.values()) {
    if ((recordSet.constraints?.checks.length ?? 0) > 0) return true;
    if (recordSet.fields) {
      for (const field of recordSet.fields.values()) {
        if (descriptorHasCustomValidator(field.descriptor)) return true;
      }
    }
    if (recordSet.mixins) {
      for (const mixin of recordSet.mixins.values()) {
        for (const field of mixin.values()) {
          if (descriptorHasCustomValidator(field.descriptor)) return true;
        }
      }
    }
  }

  return false;
};

const replaceCompiledPropertyDescriptors = (
  schema: CompiledEditorSchema | StructuralCompiledEditorSchema,
  descriptors: ReadonlyMap<string, RuntimePropertyDescriptor>,
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>,
  revision: number,
  elementIdMint?: ElementIdMint
): CompiledEditorSchema => {
  const byId = new Map<string, CompiledSchemaProperty>();

  for (const [id, { references: _references, ...property }] of schema.properties
    .byId) {
    const runtime = descriptors.get(id);

    if (!runtime) {
      throw new Error(`Missing runtime schema property descriptor "${id}".`);
    }
    byId.set(
      id,
      Object.freeze({
        ...property,
        descriptor: runtime.descriptor,
        ...(runtime.references ? { references: runtime.references } : {}),
      })
    );
  }

  const mint =
    elementIdMint ??
    ('elementIdMint' in schema ? schema.elementIdMint : createElementIdMint());
  const reservedElementId = createReservedElementIdProperty(mint);
  const frozenById = freezeMap(byId);
  const hasCustom = hasCustomRuntimeValidators(frozenById, recordSets);

  if (hasCustom) {
    for (const [programId, program] of schema.elements.contentPrograms) {
      for (const [index, slot] of (program.prefix ?? []).entries()) {
        const path = `${programId}.prefix.${index}`;
        const allowedIds =
          schema.properties.elementAllowedByType.get(slot.type) ??
          new Set<string>();

        for (const [key, value] of Object.entries(slot.properties)) {
          const candidates = [...allowedIds]
            .map((id) => frozenById.get(id))
            .filter(
              (property): property is CompiledSchemaProperty =>
                property?.placement === 'element' && property.key === key
            );

          if (candidates.length !== 1) continue;
          const candidate = candidates[0];
          const source: Source<unknown> = {
            path: `${path}.properties.${key}`,
            pluginName: candidate.owner,
            value,
          };
          const canonical = canonicalizePropertyValue(
            candidate.descriptor,
            value,
            source
          );

          if (stableStringify(canonical) !== stableStringify(value)) {
            compileFailure(
              'invalid-content-prefix-property',
              `Schema content slot property "${key}" at ${path} must use its canonical value.`,
              [source],
              source.path
            );
          }
        }
      }
    }
  }

  const validationMeta = hasCustom ? Object.freeze({}) : schema.identityMeta;
  const compiled: CompiledEditorSchema = Object.freeze({
    ...schema,
    elementIdMint: mint,
    properties: Object.freeze({
      ...schema.properties,
      byId: frozenById,
    }),
    recordSets,
    reservedElementId,
    revision,
    validationMeta,
  });

  return compiled;
};

const toStructuralPropertyDescriptor = (
  descriptor: PropertyValueDescriptor
): StructuralPropertyValueDescriptor => {
  const item =
    descriptor.kind === 'set'
      ? toStructuralPropertyDescriptor(
          (
            descriptor as PropertyValueDescriptor & {
              item: PropertyValueDescriptor;
            }
          ).item
        )
      : null;
  const values =
    descriptor.kind === 'enum'
      ? (
          descriptor as PropertyValueDescriptor & {
            values: readonly string[];
          }
        ).values
      : null;
  return Object.freeze({
    ...(Object.hasOwn(descriptor, 'default')
      ? { default: descriptor.default }
      : {}),
    ...(item ? { item } : {}),
    ...(descriptor.generate ? { generated: true as const } : {}),
    kind: descriptor.kind,
    omitDefault: descriptor.omitDefault,
    required: descriptor.required,
    ...(descriptor.validationVersion
      ? { validationVersion: descriptor.validationVersion }
      : {}),
    ...(values ? { values } : {}),
  });
};

/**
 * Cache only structural schema data, never live validator or record-set closures.
 *
 * @internal
 */
export const stripCompiledEditorSchemaRuntimeValidations = (
  schema: CompiledEditorSchema
): StructuralCompiledEditorSchema => {
  const {
    elementIdMint: _elementIdMint,
    recordSets,
    reservedElementId: _reservedElementId,
    validationMeta: _validationMeta,
    ...rest
  } = schema;
  const byId = new Map<string, StructuralCompiledSchemaProperty>();

  for (const [id, property] of rest.properties.byId) {
    const { references, ...structural } = property;

    byId.set(
      id,
      Object.freeze({
        ...structural,
        descriptor: toStructuralPropertyDescriptor(property.descriptor),
        ...(references ? { references: { key: references.key } } : {}),
      })
    );
  }

  const stripped: StructuralCompiledEditorSchema = Object.freeze({
    ...rest,
    getIdentity: () => readSchemaIdentity(stripped),
    properties: Object.freeze({
      ...rest.properties,
      byId: freezeMap(byId),
    }),
    recordSets: toStructuralRecordSets(recordSets),
  });

  return stripped;
};

const isBoundTo = (
  schema: CompiledEditorSchema | StructuralCompiledEditorSchema,
  current: ReadonlyMap<string, RuntimePropertyDescriptor>,
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>,
  revision: number,
  elementIdMint?: ElementIdMint
): schema is CompiledEditorSchema =>
  'elementIdMint' in schema &&
  (elementIdMint === undefined || schema.elementIdMint === elementIdMint) &&
  schema.revision === revision &&
  haveEquivalentRecordSetBindings(schema.recordSets, recordSets) &&
  schema.properties.byId.size === current.size &&
  [...schema.properties.byId].every(([id, property]) => {
    const runtime = current.get(id);

    return Boolean(
      runtime &&
      (property.references === undefined
        ? runtime.references === undefined
        : 'map' in property.references &&
          property.references.map === runtime.references?.map) &&
      haveEquivalentRuntimeValidationBindings(
        property.descriptor,
        runtime.descriptor
      )
    );
  });

type RebindTrieNode = {
  children?: WeakMap<object, RebindTrieNode>;
  value?: Readonly<{
    properties: CompiledEditorSchema['properties'];
    recordSets: CompiledEditorSchema['recordSets'];
    validationMeta: object;
  }>;
};

const REBIND_CACHE_ROOT = new WeakMap<object, RebindTrieNode>();

/**
 * Bind one reused structural schema to the current configuration.
 *
 * @internal
 */
export const rebindCompiledEditorSchemaRuntimeValidations = (
  schema: CompiledEditorSchema | StructuralCompiledEditorSchema,
  records: readonly EditorSchemaContributionRecord[],
  revision: number,
  elementIdMint?: ElementIdMint
): CompiledEditorSchema => {
  const cacheable = records.every((record) =>
    isDeeplyFrozenDeclaration(record.contribution)
  );
  let trieNode: RebindTrieNode | null = null;

  if (cacheable) {
    let node: RebindTrieNode = REBIND_CACHE_ROOT.get(schema) ?? {};

    if (!REBIND_CACHE_ROOT.has(schema)) {
      REBIND_CACHE_ROOT.set(schema, node);
    }

    for (const record of records) {
      const { contribution } = record;
      let { children } = node;

      if (!children) {
        children = new WeakMap();
        node.children = children;
      }
      let next = children.get(contribution);

      if (!next) {
        next = {};
        children.set(contribution, next);
      }
      node = next;
    }
    trieNode = node;
  }

  if (trieNode?.value) {
    const mint =
      elementIdMint ??
      ('elementIdMint' in schema
        ? schema.elementIdMint
        : createElementIdMint());
    const reservedElementId = createReservedElementIdProperty(mint);

    return Object.freeze({
      ...schema,
      elementIdMint: mint,
      properties: trieNode.value.properties,
      recordSets: trieNode.value.recordSets,
      reservedElementId,
      revision,
      validationMeta: trieNode.value.validationMeta,
    });
  }

  const current = collectRuntimePropertyDescriptors(records);
  const recordSets = compileSchemaRecordSets(records);

  if (isBoundTo(schema, current, recordSets, revision, elementIdMint)) {
    const validationMeta = schema.validationMeta ?? schema.identityMeta;

    if (trieNode) {
      trieNode.value = {
        properties: schema.properties,
        recordSets: schema.recordSets,
        validationMeta,
      };
    }
    return schema;
  }

  const descriptors = new Map<string, RuntimePropertyDescriptor>();

  for (const id of schema.properties.byId.keys()) {
    const runtime = current.get(id);

    if (!runtime) {
      throw new Error(`Missing current schema property descriptor "${id}".`);
    }
    descriptors.set(id, {
      ...runtime,
      descriptor: clonePropertyDescriptor(runtime.descriptor, runtime.source),
    });
  }

  const compiled = replaceCompiledPropertyDescriptors(
    schema,
    descriptors,
    recordSets,
    revision,
    elementIdMint
  );

  if (trieNode) {
    trieNode.value = {
      properties: compiled.properties,
      recordSets: compiled.recordSets,
      validationMeta: compiled.validationMeta ?? compiled.identityMeta,
    };
  }

  return compiled;
};
