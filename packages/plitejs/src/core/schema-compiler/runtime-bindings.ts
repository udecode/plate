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
import { clonePropertyDescriptor } from './properties';
import { getCompiledSchemaPropertyId } from './targets';
import {
  assertName,
  type CompiledEditorSchema,
  type CompiledPropertyReferences,
  type CompiledSchemaProperty,
  type CompiledSchemaRecordSet,
  compileFailure,
  type EditorSchemaContributionRecord,
  overriddenPropertyIds,
  referencesOf,
  type Source,
  type StructuralCompiledEditorSchema,
  type StructuralCompiledSchemaProperty,
  type StructuralCompiledSchemaRecordSet,
  type StructuralPropertyValueDescriptor,
} from './types';

export type RuntimePropertyDescriptor = Readonly<{
  descriptor: PropertyValueDescriptor;
  references?: CompiledPropertyReferences;
  source: Source<SchemaProperty | PropertyValueDescriptor>;
}>;

export const collectRuntimePropertyDescriptors = (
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

export type RuntimeComparablePropertyDescriptor =
  | PropertyValueDescriptor
  | StructuralPropertyValueDescriptor;

export const getRuntimeValidationBinding = (
  descriptor: RuntimeComparablePropertyDescriptor
) => {
  const validate = Reflect.get(descriptor, 'validate');

  return typeof validate === 'function' ? validate : null;
};

export const getRuntimeGeneratorBinding = (
  descriptor: RuntimeComparablePropertyDescriptor
) => {
  const generate = Reflect.get(descriptor, 'generate');

  return typeof generate === 'function' ? generate : null;
};

export const haveEquivalentRuntimeValidationBindings = (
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
    for (const [name, set] of Object.entries(
      record.contribution.records ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source = {
        pluginName: record.pluginName,
        path: `records.${name}`,
        value: set,
      };

      assertName(name, 'Schema record set name', source);
      if (set.history !== undefined && set.history !== 'retain') {
        compileFailure(
          'invalid-record-set-history',
          `Schema record set "${name}" history must be "retain" when set.`,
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
      if (set.ownerField !== undefined) {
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

      if (
        namedBy !== undefined &&
        (typeof namedBy !== 'object' ||
          namedBy === null ||
          Reflect.ownKeys(namedBy).some(
            (key) => key !== 'keep' && key !== 'names' && key !== 'set'
          ) ||
          typeof namedBy.names !== 'function' ||
          (namedBy.keep !== undefined && typeof namedBy.keep !== 'function') ||
          typeof namedBy.set !== 'string')
      ) {
        compileFailure(
          'invalid-record-set-names',
          `Schema record set "${name}" namedBy takes a set name, a names function and an optional keep function.`,
          [source],
          `records.${name}.namedBy`
        );
      }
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
        history: set.history ?? 'undo',
        ...(namedBy
          ? {
              namedBy: Object.freeze({
                ...(namedBy.keep ? { keep: namedBy.keep } : {}),
                names: namedBy.names,
                set: namedBy.set,
              }),
            }
          : {}),
        ...(set.ownerField ? { ownerField: set.ownerField } : {}),
        ...(set.suggestWritable ? { suggestWritable: true } : {}),
        pluginName: record.pluginName,
      });
    }
  }
  for (const [name, { namedBy, pluginName }] of recordSets) {
    if (!namedBy) continue;
    const naming = recordSets.get(namedBy.set);

    if (!naming || naming.namedBy) {
      compileFailure(
        'invalid-record-set-names',
        `Schema record set "${name}" is named by "${namedBy.set}", which must be another declared record set that no set names.`,
        [pluginName],
        `records.${name}.namedBy.set`
      );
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

export const toStructuralRecordSets = (
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>
): ReadonlyMap<string, StructuralCompiledSchemaRecordSet> =>
  freezeMap(
    new Map(
      [...recordSets].map(([name, set]) => [
        name,
        Object.freeze({
          history: set.history,
          ...(set.namedBy
            ? { namedBy: Object.freeze({ set: set.namedBy.set }) }
            : {}),
          ...(set.ownerField ? { ownerField: set.ownerField } : {}),
          ...(set.suggestWritable ? { suggestWritable: true } : {}),
        }),
      ])
    )
  );

export const haveEquivalentRecordSetBindings = (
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
      existingSet.ownerField !== currentSet.ownerField ||
      Boolean(existingSet.suggestWritable) !==
        Boolean(currentSet.suggestWritable)
    ) {
      return false;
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

export const replaceCompiledPropertyDescriptors = (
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
  const compiled: CompiledEditorSchema = Object.freeze({
    ...schema,
    elementIdMint: mint,
    properties: Object.freeze({
      ...schema.properties,
      byId: freezeMap(byId),
    }),
    recordSets,
    reservedElementId,
    revision,
  });

  return compiled;
};

export const toStructuralPropertyDescriptor = (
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

  return Object.freeze({
    ...rest,
    properties: Object.freeze({
      ...rest.properties,
      byId: freezeMap(byId),
    }),
    recordSets: toStructuralRecordSets(recordSets),
  });
};

export const isBoundTo = (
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
  const current = collectRuntimePropertyDescriptors(records);
  const recordSets = compileSchemaRecordSets(records);

  if (isBoundTo(schema, current, recordSets, revision, elementIdMint)) {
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

  return replaceCompiledPropertyDescriptors(
    schema,
    descriptors,
    recordSets,
    revision,
    elementIdMint
  );
};
