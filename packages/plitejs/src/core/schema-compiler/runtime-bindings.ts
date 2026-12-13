import type {
  PropertyValueDescriptor,
  SchemaProperty,
} from '../../interfaces/schema';
import { freezeMap } from '../freeze-collections';
import {
  createElementIdMint,
  createReservedElementIdProperty,
  type ElementIdMint,
} from '../reserved-element-id';
import { stableStringify } from './canonical';
import { compileSchemaRecordSets } from './compile-records';
import { readSchemaIdentity } from './fingerprint';
import { isDeeplyFrozenDeclaration } from './overrides';
import {
  canonicalDescriptor,
  canonicalizePropertyValue,
  clonePropertyDescriptor,
} from './properties';
import { getCompiledSchemaPropertyId } from './targets';
import {
  type CompiledCustomValueCheck,
  type CompiledEditorSchema,
  type CompiledPrefixSlotSpec,
  type CompiledPropertyReferences,
  type CompiledSchemaProperty,
  type CompiledSchemaRecordConstraints,
  type CompiledSchemaRecordField,
  type CompiledSchemaRecordSet,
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

const pushDescriptorDefaultChecks = (
  checks: CompiledCustomValueCheck[],
  kind: 'property-default' | 'record-default',
  descriptor: PropertyValueDescriptor,
  sourcePath: string,
  pluginName: string
): void => {
  if (descriptor.kind === 'set') {
    const { item } = descriptor as PropertyValueDescriptor & {
      item: PropertyValueDescriptor;
    };

    pushDescriptorDefaultChecks(checks, kind, item, sourcePath, pluginName);
  }
  if (
    Object.hasOwn(descriptor, 'default') &&
    descriptorHasCustomValidator(descriptor)
  ) {
    checks.push(
      Object.freeze({
        descriptor,
        kind,
        source: Object.freeze({
          path: sourcePath,
          pluginName,
          value: descriptor.default,
        }),
      })
    );
  }
};

export const collectCustomValueChecks = (
  propertiesById: ReadonlyMap<string, CompiledSchemaProperty>,
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>,
  prefixSlotSpecs: readonly CompiledPrefixSlotSpec[],
  propertySourcePaths: ReadonlyMap<string, string>
): readonly CompiledCustomValueCheck[] => {
  const checks: CompiledCustomValueCheck[] = [];

  for (const property of propertiesById.values()) {
    pushDescriptorDefaultChecks(
      checks,
      'property-default',
      property.descriptor,
      propertySourcePaths.get(property.id) ?? property.id,
      property.owner
    );
  }

  for (const [setName, recordSet] of recordSets) {
    const owner = recordSet.owner ?? setName;

    if (recordSet.fields) {
      for (const [fieldName, field] of recordSet.fields) {
        pushDescriptorDefaultChecks(
          checks,
          'record-default',
          field.descriptor,
          `records.${setName}.fields.${fieldName}`,
          owner
        );
      }
    }
    if (recordSet.mixins) {
      for (const [tag, mixin] of recordSet.mixins) {
        for (const [fieldName, field] of mixin) {
          pushDescriptorDefaultChecks(
            checks,
            'record-default',
            field.descriptor,
            `records.${setName}.mixins.${tag}.${fieldName}`,
            owner
          );
        }
      }
    }
  }

  for (const spec of prefixSlotSpecs) {
    const candidate = propertiesById.get(spec.propertyId);

    if (candidate && descriptorHasCustomValidator(candidate.descriptor)) {
      checks.push(
        Object.freeze({
          descriptor: candidate.descriptor,
          key: spec.key,
          kind: 'prefix' as const,
          path: spec.path,
          pluginName: spec.pluginName,
          slotPath: spec.slotPath,
          value: spec.value,
        })
      );
    }
  }

  return Object.freeze(checks);
};

/**
 * Re-run custom property/record-field default and content-prefix slot validators
 * on warm cache, rebind, and blueprint hits. O(1) no-op when `checks` is empty.
 *
 * @internal
 */
export const revalidateCustomSchemaValues = (
  checks: readonly CompiledCustomValueCheck[],
  filter?: (check: CompiledCustomValueCheck) => boolean
): void => {
  if (checks.length === 0) return;

  for (const check of checks) {
    if (filter && !filter(check)) continue;
    if (check.kind === 'prefix') {
      const source: Source<unknown> = {
        path: check.path,
        pluginName: check.pluginName,
        value: check.value,
      };
      const canonical = canonicalizePropertyValue(
        check.descriptor,
        check.value,
        source
      );

      if (stableStringify(canonical) !== stableStringify(check.value)) {
        compileFailure(
          'invalid-content-prefix-property',
          `Schema content slot property "${check.key}" at ${check.slotPath} must use its canonical value.`,
          [source],
          source.path
        );
      }
    } else {
      canonicalizePropertyValue(
        check.descriptor,
        check.descriptor.default,
        check.source
      );
    }
  }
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
  const hasCustomValidators = hasCustomRuntimeValidators(
    frozenById,
    recordSets
  );
  const customValueChecks = hasCustomValidators
    ? collectCustomValueChecks(
        frozenById,
        recordSets,
        schema.elements.prefixSlotSpecs,
        schema.elements.propertySourcePaths
      )
    : Object.freeze([]);

  revalidateCustomSchemaValues(
    customValueChecks,
    (check) => check.kind === 'prefix'
  );

  const compiled: CompiledEditorSchema = Object.freeze({
    ...schema,
    customValueChecks,
    elementIdMint: mint,
    hasCustomValidators,
    properties: Object.freeze({
      ...schema.properties,
      byId: frozenById,
    }),
    recordSets,
    reservedElementId,
    revision,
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
    customValueChecks: _customValueChecks,
    elementIdMint: _elementIdMint,
    hasCustomValidators: _hasCustomValidators,
    recordSets,
    reservedElementId: _reservedElementId,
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
    customValueChecks: CompiledEditorSchema['customValueChecks'];
    hasCustomValidators: boolean;
    properties: CompiledEditorSchema['properties'];
    recordSets: CompiledEditorSchema['recordSets'];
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
    revalidateCustomSchemaValues(trieNode.value.customValueChecks);

    if (
      'elementIdMint' in schema &&
      (elementIdMint === undefined || schema.elementIdMint === elementIdMint) &&
      schema.revision === revision &&
      schema.properties === trieNode.value.properties &&
      schema.recordSets === trieNode.value.recordSets &&
      schema.hasCustomValidators === trieNode.value.hasCustomValidators
    ) {
      return schema;
    }

    const mint =
      elementIdMint ??
      ('elementIdMint' in schema
        ? schema.elementIdMint
        : createElementIdMint());
    const reservedElementId = createReservedElementIdProperty(mint);

    return Object.freeze({
      ...schema,
      customValueChecks: trieNode.value.customValueChecks,
      elementIdMint: mint,
      hasCustomValidators: trieNode.value.hasCustomValidators,
      properties: trieNode.value.properties,
      recordSets: trieNode.value.recordSets,
      reservedElementId,
      revision,
    });
  }

  const current = collectRuntimePropertyDescriptors(records);
  const recordSets = compileSchemaRecordSets(records);

  if (isBoundTo(schema, current, recordSets, revision, elementIdMint)) {
    revalidateCustomSchemaValues(
      schema.customValueChecks,
      (check) => check.kind !== 'record-default'
    );

    if (trieNode) {
      trieNode.value = {
        customValueChecks: schema.customValueChecks,
        hasCustomValidators: schema.hasCustomValidators,
        properties: schema.properties,
        recordSets: schema.recordSets,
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
      customValueChecks: compiled.customValueChecks,
      hasCustomValidators: compiled.hasCustomValidators,
      properties: compiled.properties,
      recordSets: compiled.recordSets,
    };
  }

  return compiled;
};
