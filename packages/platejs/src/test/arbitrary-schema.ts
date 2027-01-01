import type { Json } from '../core';

type ContractDescriptor = Readonly<{
  default?: Json;
  generated?: boolean;
  item?: ContractDescriptor;
  kind: string;
  omitDefault?: boolean;
  required?: boolean;
  validationVersion?: number;
  values?: readonly Json[];
}>;

export type ContractProperty = Readonly<{
  descriptor: ContractDescriptor;
  exclusiveGroupIds: readonly string[];
  id: string;
  key: string | Readonly<{ prefix: string }>;
  lifecycle: Readonly<{ unique?: boolean }>;
  role?: string;
}>;

export type EditorSchemaContractContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  defaultPlan:
    | Readonly<{
        kind: 'element';
        properties?: Readonly<Record<string, Json>>;
        type: string;
      }>
    | Readonly<{ kind: 'text' }>
    | null;
  max: number | null;
  min: number;
  prefix?: ReadonlyArray<
    Readonly<{ properties: Readonly<Record<string, Json>>; type: string }>
  >;
  remainder?: EditorSchemaContractContentProgram;
}>;

export type EditorSchemaContractElement = Readonly<{
  behavior: Readonly<{ contentMarks?: false; inline: boolean; void: boolean }>;
  construction: Readonly<{ materializedPropertyIds: readonly string[] }>;
  content: EditorSchemaContractContentProgram | null;
  propertyIds: readonly string[];
  structure?: Readonly<Record<string, unknown>>;
  type: string;
}>;

/** Schema fields used to generate valid nodes and property values. */
export type EditorSchemaContract = Readonly<{
  elements: Readonly<{ byType: readonly EditorSchemaContractElement[] }>;
  primaryRoot: Readonly<{ content: EditorSchemaContractContentProgram }>;
  properties: Readonly<{
    byId: readonly ContractProperty[];
    textAllowedByParentType: ReadonlyArray<
      readonly [string, readonly string[]]
    >;
  }>;
}>;

/** Context passed to a custom property value generator in `createEditorArbitrary`. */
export type EditorArbitraryPropertyContext = Readonly<{
  /** Element type owning this property, or the enclosing parent element type for text marks. */
  elementType: string;
  /** Property key or prefix being generated. */
  key: string;
  /** Property placement in the schema contract. */
  placement: 'element' | 'text';
  /** Uniform `[0, 1)` random number source for deterministic generation. */
  random: () => number;
  /** Whether the schema contract marks this property as required. */
  required: boolean;
}>;

/** Options controlling synthetic document generation in `createEditorArbitrary`. */
export type EditorArbitraryOptions = Readonly<{
  /** Maximum children generated for unconstrained containers. Defaults to `4`. */
  maxChildren?: number;
  /** Maximum element nesting depth before falling back to shallow valid leaves. Defaults to `3`. */
  maxDepth?: number;
  /**
   * Optional generators keyed by exact property key or prefix string.
   * Use this to supply valid values for properties with custom runtime validators.
   */
  propertyValues?: Readonly<
    Record<string, (context: EditorArbitraryPropertyContext) => Json>
  >;
}>;

export type GenerationState = {
  maxChildren: number;
  maxDepth: number;
  nextSuffix: () => number;
  nextUnique: (propertyId: string) => number;
  propertyValues: NonNullable<EditorArbitraryOptions['propertyValues']>;
  random: () => number;
};

export const SAMPLE_WORDS = [
  'alpha',
  'beta',
  'gamma',
  'delta',
  'draft',
  'editor',
  'schema',
  'block',
] as const;

export const createSeededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const pickIndex = (random: () => number, length: number): number =>
  Math.min(length - 1, Math.floor(random() * length));

export const pickFrom = <T>(random: () => number, items: readonly T[]): T =>
  items[pickIndex(random, items.length)];

export const pickInt = (
  random: () => number,
  min: number,
  max: number
): number => {
  if (max <= min) return min;

  return min + Math.floor(random() * (max - min + 1));
};

export const isDeepEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export const gridRole = (element: EditorSchemaContractElement | null) => {
  if (element?.structure?.kind === 'grid') return element.structure.role;
  if (element?.type === 'table') return 'grid';
  return element?.type === 'tableRow' ? 'row' : undefined;
};

const propertyKeyName = (property: ContractProperty): string =>
  typeof property.key === 'string' ? property.key : property.key.prefix;

const resolvePropertyWriteKey = (
  property: ContractProperty,
  nextSuffix: () => number
): string =>
  typeof property.key === 'string'
    ? property.key
    : `${property.key.prefix}k${nextSuffix()}`;

export const cloneJson = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneJson(v);
    return out as T;
  }
  return value;
};

const generateDescriptorValue = (
  descriptor: ContractDescriptor,
  random: () => number,
  uniqueCounter: (() => number) | null,
  keyLabel: string
): Json => {
  if (descriptor.default !== undefined && uniqueCounter === null) {
    if (descriptor.kind === 'enum' && descriptor.values?.length) {
      return pickFrom(random, descriptor.values);
    }

    return cloneJson(descriptor.default);
  }

  switch (descriptor.kind) {
    case 'boolean': {
      return true;
    }
    case 'enum': {
      return descriptor.values && descriptor.values.length > 0
        ? pickFrom(random, descriptor.values)
        : '';
    }
    case 'number': {
      return uniqueCounter ? uniqueCounter() : pickInt(random, 1, 3);
    }
    case 'string': {
      if (uniqueCounter) {
        return `${keyLabel}-${uniqueCounter()}`;
      }

      return pickFrom(random, SAMPLE_WORDS);
    }
    case 'set': {
      const itemDescriptor = descriptor.item;

      if (!itemDescriptor) return [];
      const first = generateDescriptorValue(
        itemDescriptor,
        random,
        null,
        keyLabel
      );

      return [first];
    }
    case 'object': {
      return {};
    }
    case 'json': {
      return uniqueCounter
        ? { id: uniqueCounter() }
        : { value: pickFrom(random, SAMPLE_WORDS) };
    }
    default: {
      return '';
    }
  }
};

export const createContractIndex = (contract: EditorSchemaContract) => {
  const elementsByType = new Map<string, EditorSchemaContractElement>(
    contract.elements.byType.map((element) => [element.type, element])
  );
  const propertiesById = new Map<string, ContractProperty>(
    contract.properties.byId.map((property) => [property.id, property])
  );
  const textPropsByParent = new Map<string, readonly ContractProperty[]>(
    contract.properties.textAllowedByParentType.map(([parentType, ids]) => [
      parentType,
      ids
        .map((id) => propertiesById.get(id))
        .filter(
          (property): property is ContractProperty => property !== undefined
        ),
    ])
  );

  const leafScore = new Map<string, number>();

  for (const element of contract.elements.byType) {
    if (element.behavior.void || element.content?.allowsText) {
      leafScore.set(element.type, 1);
    }
  }

  for (const _pass of contract.elements.byType) {
    let changed = false;

    for (const element of contract.elements.byType) {
      if (leafScore.has(element.type) || !element.content) continue;
      const candidateTypes =
        element.content.defaultPlan?.kind === 'element'
          ? [
              element.content.defaultPlan.type,
              ...element.content.allowedElementTypes,
            ]
          : element.content.allowedElementTypes;
      let best = Number.POSITIVE_INFINITY;

      for (const childType of candidateTypes) {
        const childScore = leafScore.get(childType);

        if (childScore !== undefined && childScore + 1 < best) {
          best = childScore + 1;
        }
      }
      if (Number.isFinite(best)) {
        leafScore.set(element.type, best);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const pickElementType = (
    allowedTypes: readonly string[],
    defaultType: string | undefined,
    preferShallow: boolean,
    random: () => number
  ): string | null => {
    const known = allowedTypes.filter((type) => elementsByType.has(type));

    if (known.length === 0) {
      return defaultType && elementsByType.has(defaultType)
        ? defaultType
        : null;
    }

    if (preferShallow) {
      const sorted = [...known].sort(
        (left, right) =>
          (leafScore.get(left) ?? Number.POSITIVE_INFINITY) -
          (leafScore.get(right) ?? Number.POSITIVE_INFINITY)
      );
      const bestScore =
        (sorted[0] !== undefined ? leafScore.get(sorted[0]) : undefined) ??
        Number.POSITIVE_INFINITY;
      const shallowest = sorted.filter(
        (type) =>
          (leafScore.get(type) ?? Number.POSITIVE_INFINITY) === bestScore
      );

      if (defaultType && shallowest.includes(defaultType)) {
        return defaultType;
      }

      return pickFrom(random, shallowest);
    }

    return pickFrom(random, known);
  };

  return {
    elementsByType,
    pickElementType,
    propertiesById,
    textPropsByParent,
  };
};

export const applyProperties = (
  target: Record<string, unknown>,
  properties: readonly ContractProperty[],
  materializedIds: ReadonlySet<string>,
  elementType: string,
  placement: 'element' | 'text',
  allowContentMarks: boolean,
  state: GenerationState
) => {
  const usedExclusiveGroups = new Set<string>();
  const orderedProperties = [...properties].sort((left, right) => {
    const leftMandatory =
      left.descriptor.required || materializedIds.has(left.id) ? 0 : 1;
    const rightMandatory =
      right.descriptor.required || materializedIds.has(right.id) ? 0 : 1;

    return leftMandatory - rightMandatory;
  });

  for (const property of orderedProperties) {
    if (
      placement === 'text' &&
      !allowContentMarks &&
      property.role === 'content'
    ) {
      continue;
    }

    if (
      property.exclusiveGroupIds.some((groupId) =>
        usedExclusiveGroups.has(groupId)
      )
    ) {
      continue;
    }

    const keyLabel = propertyKeyName(property);
    const hasOverride = Object.hasOwn(state.propertyValues, keyLabel);
    const isMandatory =
      property.descriptor.required || materializedIds.has(property.id);

    if (keyLabel in target) {
      for (const groupId of property.exclusiveGroupIds) {
        usedExclusiveGroups.add(groupId);
      }
      continue;
    }

    // Skip un-overridden custom-validated optional properties and generated
    // optional metadata so contract-only generation does not guess validator rules.
    if (!isMandatory) {
      if (
        !hasOverride &&
        (property.descriptor.validationVersion !== undefined ||
          property.descriptor.generated === true ||
          property.role === 'metadata')
      ) {
        continue;
      }
      if (state.random() > 0.35) continue;
    }

    const writeKey = resolvePropertyWriteKey(property, state.nextSuffix);
    const uniqueCounter =
      property.lifecycle.unique || property.descriptor.generated
        ? () => state.nextUnique(property.id)
        : null;

    let value: Json;

    const override = state.propertyValues[keyLabel];

    if (override) {
      value = override({
        elementType,
        key: keyLabel,
        placement,
        random: state.random,
        required: isMandatory,
      });
    } else if (
      elementType === 'heading' &&
      keyLabel === 'level' &&
      property.descriptor.default === undefined
    ) {
      value = pickInt(state.random, 1, 6);
    } else if (elementType === 'table' && keyLabel === 'columnWidths') {
      value = [pickInt(state.random, 24, 480)];
    } else if (elementType === 'tableCell' && keyLabel === 'borders') {
      value = {
        bottom: { style: 'solid', width: pickInt(state.random, 0, 5) },
      };
    } else {
      value = generateDescriptorValue(
        property.descriptor,
        state.random,
        uniqueCounter,
        keyLabel
      );
    }

    if (
      !isMandatory &&
      property.descriptor.omitDefault &&
      property.descriptor.default !== undefined &&
      isDeepEqual(value, property.descriptor.default)
    ) {
      continue;
    }

    target[writeKey] = value;
    for (const groupId of property.exclusiveGroupIds) {
      usedExclusiveGroups.add(groupId);
    }
  }
};
