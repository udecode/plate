import type {
  PropertyValueDescriptor,
  SchemaPropertyKey,
} from '../../interfaces/schema';
import type { ContentRootSlots } from '../identity-owner';
import { countCoreWork } from '../work';
import { isPlaceFreeTarget, matchesCompiledSchemaTarget } from './targets';
import {
  type CompiledEditorSchema,
  type CompiledSchemaProperty,
  type StructuralCompiledSchemaProperty,
  UNKNOWN_TYPE,
} from './types';

/**
 * Whether a write can store the value `property` generates for the blocks a
 * pending change can need: an element property with an exact key, a value
 * other than a set, a target that reads neither its parent nor the root, and
 * no content role, since a rejected split compares content values, which an
 * `as` member would hide.
 */
export const isSupportedGeneratedElementProperty = (
  property: CompiledSchemaProperty | StructuralCompiledSchemaProperty
) =>
  property.placement === 'element' &&
  (('generated' in property.descriptor &&
    property.descriptor.generated === true) ||
    ('generate' in property.descriptor &&
      typeof property.descriptor.generate === 'function')) &&
  typeof property.key === 'string' &&
  property.descriptor.kind !== 'set' &&
  isPlaceFreeTarget(property.target) &&
  property.role !== 'content';

export const uniqueRefusalOf = (
  declaration: Readonly<{
    copy: unknown;
    key: SchemaPropertyKey;
    landing: unknown;
    role: unknown;
    split: unknown;
    typeChange: unknown;
    unique: unknown;
    value: PropertyValueDescriptor;
  }>
) => {
  if (declaration.unique !== true) return 'unique must be true';
  if (typeof declaration.value.generate !== 'function') {
    return 'unique needs a generator';
  }
  if (declaration.value.kind === 'set') return 'unique cannot hold a set';
  if (typeof declaration.key !== 'string') return 'unique needs an exact key';
  if (declaration.copy !== 'drop') return 'unique requires copy: drop';
  if (declaration.split !== 'drop') return 'unique requires split: drop';
  if (declaration.landing !== 'preserve') {
    return 'unique requires landing: preserve';
  }
  if (declaration.typeChange !== 'preserve-if-allowed') {
    return 'unique requires typeChange: preserve-if-allowed';
  }
  if (declaration.role !== 'metadata') return 'unique requires role: metadata';

  return null;
};

const contentPlaceOf = (programId: string) => {
  const [kind, type, slot] = programId.split(':');

  if (kind === 'root') return type ? `root "${type}"` : 'the root';
  if (kind === 'contentRoot') return `content root "${slot}" of "${type}"`;

  return `element "${type}"`;
};

/**
 * The requirement `property` misses, which lets a retype drop its value, or
 * null when it meets them all: metadata under an exact key whose target holds
 * wherever its types stand and on every type that can take a held type's
 * place. A retype keeps a node's place, so each content, a root's included,
 * that admits a held type that `binds` admits only held types, counting an
 * undeclared type wherever the schema preserves one, and an undeclared element
 * admits every type.
 */
export const retypeDropOf = (
  schema: Pick<
    CompiledEditorSchema,
    'closedLocalWrites' | 'elements' | 'unknown'
  >,
  property: Pick<
    CompiledSchemaProperty,
    'key' | 'placement' | 'role' | 'target'
  >,
  binds: (type: string) => boolean = () => true
) => {
  if (
    property.placement !== 'element' ||
    property.role !== 'metadata' ||
    typeof property.key !== 'string'
  ) {
    return 'element metadata under an exact key';
  }
  if (!isPlaceFreeTarget(property.target)) {
    return 'a target that holds wherever its types stand';
  }

  const holds = (type: string) =>
    matchesCompiledSchemaTarget(schema, property.target, { root: null, type });
  // Under closed-local 'preserve', unknown elements are opaque and local writes
  // cannot create or retype into undeclared types, so only open-local derived
  // schemas admit them as local retype targets.
  const preserves = schema.unknown === 'preserve' && !schema.closedLocalWrites;
  const places = [...schema.elements.contentPrograms].map(
    ([programId, program]) =>
      [
        contentPlaceOf(programId),
        [
          ...program.allowedElementTypes,
          ...(preserves && program.allowsUnknownElements ? [UNKNOWN_TYPE] : []),
        ],
      ] as const
  );

  if (places.some(([, types]) => types.includes(UNKNOWN_TYPE))) {
    places.push([
      'an undeclared element',
      [...schema.elements.byType.keys(), UNKNOWN_TYPE],
    ]);
  }
  for (const [place, types] of places) {
    const held = types.find((type) => holds(type) && binds(type));
    const missed = types.find((type) => !holds(type));

    if (held !== undefined && missed !== undefined) {
      return `a target that holds on every type that can take a held type's place, but ${place} admits "${held}" and ${
        missed === UNKNOWN_TYPE ? 'an undeclared type' : `"${missed}"`
      }`;
    }
  }

  return null;
};

const SPLIT_KEYS = new WeakMap<
  CompiledEditorSchema,
  Readonly<{
    dropped: ReadonlySet<string>;
    droppedContent: ReadonlySet<string>;
    handover: ReadonlySet<string>;
  }>
>();

const splitKeysOf = (schema: CompiledEditorSchema) => {
  let keys = SPLIT_KEYS.get(schema);

  if (!keys) {
    const declarations = new Map<string, CompiledSchemaProperty[]>();

    for (const property of schema.properties.byId.values()) {
      if (typeof property.key !== 'string') continue;
      declarations.set(property.key, [
        ...(declarations.get(property.key) ?? []),
        property,
      ]);
    }
    if (schema.reservedElementId) {
      declarations.set('id', [schema.reservedElementId]);
    }

    const dropped = [...declarations].filter(([, properties]) =>
      properties.every(
        (property) =>
          property.placement === 'element' &&
          property.lifecycle.split === 'drop'
      )
    );

    keys = {
      dropped: new Set(dropped.map(([key]) => key)),
      droppedContent: new Set(
        dropped.flatMap(([key, properties]) =>
          properties.some((property) => property.role !== 'metadata')
            ? [key]
            : []
        )
      ),
      handover: new Set(
        dropped.flatMap(([key, properties]) =>
          properties.every((property) => !retypeDropOf(schema, property))
            ? [key]
            : []
        )
      ),
    };
    SPLIT_KEYS.set(schema, keys);
  }

  return keys;
};

/**
 * Element keys a split leaves off its second half, such as Plate's block id,
 * which generates there instead: every declaration of the key drops it on
 * split, content keys included. Two lines of a split always differ on them,
 * so comparing an emptied line with a split line ignores every one.
 */
export const splitDroppedKeysOf = (schema: CompiledEditorSchema) =>
  splitKeysOf(schema).dropped;

/**
 * Content keys from {@link splitDroppedKeysOf}, such as a list's `listStart` or
 * `listRestart`: rejecting an empty left half must keep them rather than
 * discarding the half via `stand`.
 */
export const splitDroppedContentKeysOf = (schema: CompiledEditorSchema) =>
  splitKeysOf(schema).droppedContent;

/**
 * Those of {@link splitDroppedKeysOf} no retype can drop, so a line can take
 * their values from the line whose place it takes. Only element metadata
 * passes, so no content value moves.
 */
export const handoverKeysOf = (schema: CompiledEditorSchema) =>
  splitKeysOf(schema).handover;

const UNIQUE_PROPERTIES = new WeakMap<
  CompiledEditorSchema,
  ReadonlyMap<string, CompiledSchemaProperty>
>();

export const uniquePropertiesOf = (schema: CompiledEditorSchema) => {
  let byKey = UNIQUE_PROPERTIES.get(schema);

  if (!byKey) {
    byKey = new Map([
      ...[...schema.properties.byId.values()].flatMap((property) =>
        property.lifecycle.unique && typeof property.key === 'string'
          ? [[property.key, property] as const]
          : []
      ),
      ...(schema.reservedElementId
        ? [['id', schema.reservedElementId] as const]
        : []),
    ]);
    UNIQUE_PROPERTIES.set(schema, byKey);
  }

  return byKey;
};

const UNIQUE_PROPERTY_LISTS = new WeakMap<
  CompiledEditorSchema,
  readonly string[]
>();
const UNIQUE_PROPERTY_LISTS_BY_KEYS = new Map<string, readonly string[]>();

export const internedUniquePropertiesOf = (schema: CompiledEditorSchema) => {
  let list = UNIQUE_PROPERTY_LISTS.get(schema);

  if (!list) {
    const keys = [...uniquePropertiesOf(schema).keys()].toSorted();
    const id = JSON.stringify(keys);

    list = UNIQUE_PROPERTY_LISTS_BY_KEYS.get(id) ?? Object.freeze(keys);
    UNIQUE_PROPERTY_LISTS_BY_KEYS.set(id, list);
    UNIQUE_PROPERTY_LISTS.set(schema, list);
  }

  return list;
};

const ROOT_SLOTS = new WeakMap<object, ContentRootSlots>();

export const contentRootSlotsOf = (schema: CompiledEditorSchema) => {
  let slots = ROOT_SLOTS.get(schema.elements);

  if (!slots) {
    const declared = [...schema.elements.byType].flatMap(([type, element]) =>
      element.contentRoots.size > 0
        ? [
            [
              type,
              // A record lists array-index keys first, so the slots take
              // the order schema.element(type).contentRoots reads in.
              Object.freeze(
                Object.keys(Object.fromEntries(element.contentRoots))
              ),
            ] as const,
          ]
        : []
    );
    slots = Object.freeze({
      byType: new Map(declared),
      signature: JSON.stringify(declared),
    });
    ROOT_SLOTS.set(schema.elements, slots);
  }

  return slots;
};

const UNIQUE_CROSSINGS = new WeakMap<
  CompiledEditorSchema,
  Map<string, boolean>
>();

/**
 * Whether one of the types `from` and `to` holds a unique key the other does
 * not, so a retype between them replaces the element the value names.
 */
export const crossesUniqueTarget = (
  schema: CompiledEditorSchema,
  from: string,
  to: string
) => {
  let crossings = UNIQUE_CROSSINGS.get(schema);

  if (!crossings) {
    crossings = new Map();
    UNIQUE_CROSSINGS.set(schema, crossings);
  }

  const pair = JSON.stringify([from, to]);
  let crosses = crossings.get(pair);

  if (crosses === undefined) {
    crosses = false;
    for (const property of uniquePropertiesOf(schema).values()) {
      if (property === schema.reservedElementId) continue;
      countCoreWork('uniqueCrossingChecks');
      if (
        matchesCompiledSchemaTarget(schema, property.target, {
          root: null,
          type: from,
        }) !==
        matchesCompiledSchemaTarget(schema, property.target, {
          root: null,
          type: to,
        })
      ) {
        crosses = true;
        break;
      }
    }
    crossings.set(pair, crosses);
  }

  return crosses;
};

export const holdsUniqueKey = (
  schema: CompiledEditorSchema,
  type: string,
  key: string
) => {
  const property = uniquePropertiesOf(schema).get(key);

  return (
    property !== undefined &&
    matchesCompiledSchemaTarget(schema, property.target, { root: null, type })
  );
};

/** True for optional named-root family prefixes such as `'header:*'` or `'footer:*'`. */
export const isWildcardSchemaRootName = (name: string): boolean =>
  name.length > 2 && name.endsWith(':*');

/** Resolve a concrete document root name against exact and `prefix:*` declared schema roots. */
export const resolveCompiledSchemaRoot = (
  schema: CompiledEditorSchema,
  root: string
) => {
  if (isWildcardSchemaRootName(root)) {
    return undefined;
  }

  const exact = schema.roots.get(root);

  if (exact) return exact;

  for (const [name, compiled] of schema.roots) {
    if (
      isWildcardSchemaRootName(name) &&
      root.startsWith(name.slice(0, -1)) &&
      root.length > name.length - 1
    ) {
      return compiled;
    }
  }

  return undefined;
};
