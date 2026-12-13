import type {
  EditorSchemaElementStructure,
  PropertyValueDescriptor,
  SchemaProperty,
  SchemaPropertyKey,
  SchemaTarget,
} from '../../interfaces/schema';
import { getDefined } from '../../internal/get-defined';
import { freezeMap, freezeSet } from '../freeze-collections';
import { stableStringify } from './canonical';
import type { CompiledElementsStage } from './compile-elements';
import { uniqueRefusalOf } from './derived-queries';
import {
  assertPropertyAgreesAcrossPlaces,
  canonicalizePropertyValue,
  clonePropertyDescriptor,
  propertySelectorsOverlap,
  validatePropertyKey,
} from './properties';
import {
  cloneTarget,
  getCompiledSchemaPropertyId,
  isPlaceFreeTarget,
  targetCombinationIsSatisfiable,
} from './targets';
import {
  type CompiledPrefixSlotSpec,
  type CompiledPropertyReferences,
  type CompiledSchemaElement,
  type CompiledSchemaProperty,
  compiledSchemaPropertyIdentity,
  compileFailure,
  defaultSplitOf,
  EditorSchemaCompileError,
  type EditorSchemaDiagnostic,
  type MutableContentProgram,
  type MutableElement,
  type MutableProperty,
  overriddenPropertyIds,
  propertyKeyLabel,
  referencesOf,
  type Source,
} from './types';

export type CompiledPropertiesStage = Readonly<{
  byId: Map<string, CompiledSchemaProperty>;
  compiledElements: Map<string, CompiledSchemaElement>;
  compiledProperties: readonly CompiledSchemaProperty[];
  conflictsByPropertyId: Map<string, Set<string>>;
  membersByExclusiveGroup: Map<string, Set<string>>;
  mutableProperties: readonly MutableProperty[];
  prefixSlotSpecs: readonly CompiledPrefixSlotSpec[];
  propertyIdsByElement: Map<string, Set<string>>;
  propertySourcePaths: Map<string, string>;
  textIdsByParent: Map<string, Set<string>>;
}>;

export const compileSchemaPropertiesAndElements = (
  stage: CompiledElementsStage
): CompiledPropertiesStage => {
  const {
    elementTypes,
    frozenPrograms,
    memberships,
    mutableElements,
    mutableGroups,
    mutablePrograms,
    records,
    rootNames,
    targetSatisfiabilityCache,
    targetSchema,
  } = stage;

  const mutableProperties: MutableProperty[] = [];
  const addProperty = (
    raw: SchemaProperty | PropertyValueDescriptor,
    key: SchemaPropertyKey,
    placement: 'element' | 'text',
    target: SchemaTarget | null,
    lifecycle: Omit<
      CompiledSchemaProperty['lifecycle'],
      'copy' | 'landing' | 'unique'
    > & {
      copy?: unknown;
      expand?: unknown;
      landing?: unknown;
      unique?: unknown;
    },
    source: Source<SchemaProperty | PropertyValueDescriptor>,
    exclusiveGroupIds: readonly string[] = []
  ) => {
    const clonedKey = validatePropertyKey(key, placement, source);
    const clonedTarget = target
      ? cloneTarget(target, source, elementTypes, mutableGroups, rootNames)
      : null;
    const descriptor = clonePropertyDescriptor(
      'value' in raw ? raw.value : raw,
      source
    );
    if (descriptor.kind === 'counter') {
      compileFailure(
        'invalid-property-descriptor',
        `Schema ${placement} property at ${source.path} cannot use kind "counter" (record-set fields only).`,
        [source],
        source.path
      );
    }
    const role = 'value' in raw ? raw.role : 'content';
    const references =
      'value' in raw && raw.placement === 'element'
        ? referencesOf(raw, source)
        : undefined;
    const semanticId =
      overriddenPropertyIds.get(raw) ??
      Reflect.get(raw, compiledSchemaPropertyIdentity);
    const rawCopy = lifecycle.copy;

    if (rawCopy !== undefined && rawCopy !== 'drop' && rawCopy !== 'preserve') {
      compileFailure(
        'invalid-property-copy',
        `Schema property at ${source.path} has invalid copy policy.`,
        [source],
        source.path
      );
    }
    const copy = rawCopy === 'drop' ? 'drop' : 'preserve';
    const rawLanding = lifecycle.landing ?? 'preserve';

    if (
      rawLanding !== 'adopt' &&
      rawLanding !== 'preserve' &&
      rawLanding !== 'rebase'
    ) {
      compileFailure(
        'invalid-property-landing',
        `Schema property at ${source.path} has invalid landing policy.`,
        [source],
        source.path
      );
    }

    if (copy === 'drop' && descriptor.required) {
      compileFailure(
        'invalid-property-copy',
        `Schema property at ${source.path} required cannot use copy: drop.`,
        [source],
        source.path
      );
    }

    if (role !== 'content' && role !== 'metadata') {
      compileFailure(
        'invalid-property-role',
        `Schema property at ${source.path} has invalid role.`,
        [source],
        source.path
      );
    }

    const { unique } = lifecycle;
    const uniqueRefusal =
      unique === undefined
        ? null
        : uniqueRefusalOf({
            copy,
            key: clonedKey,
            landing: rawLanding,
            role,
            split: lifecycle.split,
            typeChange: lifecycle.typeChange,
            unique,
            value: descriptor,
          });

    if (uniqueRefusal) {
      compileFailure(
        'invalid-property-unique',
        `Schema property at ${source.path} ${uniqueRefusal}.`,
        [source],
        source.path
      );
    }

    const rawExpand = lifecycle.expand;

    if (
      rawExpand !== undefined &&
      rawExpand !== 'after' &&
      rawExpand !== 'before' &&
      rawExpand !== 'both' &&
      rawExpand !== 'none'
    ) {
      compileFailure(
        'invalid-property-expand',
        `Schema property at ${source.path} has invalid expand policy.`,
        [source],
        source.path
      );
    }
    if (placement === 'element' && rawExpand !== undefined) {
      compileFailure(
        'invalid-property-expand',
        `Schema element property at ${source.path} cannot declare expand.`,
        [source],
        source.path
      );
    }
    const defaultExpand =
      placement === 'text'
        ? lifecycle.inclusive === false
          ? 'none'
          : 'after'
        : null;

    if (
      placement === 'text' &&
      rawExpand !== undefined &&
      lifecycle.inclusive !== null &&
      lifecycle.inclusive !== (rawExpand === 'after' || rawExpand === 'both')
    ) {
      compileFailure(
        'invalid-property-expand',
        `Schema text property at ${source.path} inclusive contradicts expand.`,
        [source],
        source.path
      );
    }

    mutableProperties.push({
      descriptor,
      exclusiveGroupIds: Object.freeze(
        [...new Set(exclusiveGroupIds)].sort((left, right) =>
          left.localeCompare(right)
        )
      ),
      key: clonedKey,
      lifecycle: Object.freeze({
        copy,
        ...(rawExpand !== undefined && rawExpand !== defaultExpand
          ? { expand: rawExpand }
          : {}),
        inclusive: lifecycle.inclusive,
        ...(rawLanding === 'adopt' || rawLanding === 'rebase'
          ? { landing: rawLanding }
          : {}),
        split: lifecycle.split,
        typeChange: lifecycle.typeChange,
        ...(unique === undefined ? {} : { unique: true as const }),
      }),
      merge: descriptor.kind === 'set' ? 'set' : 'replace',
      owner: source.pluginName,
      placement,
      ...(references ? { references } : {}),
      role,
      ...(semanticId ? { semanticId } : {}),
      source,
      target: clonedTarget,
    });
  };

  for (const element of mutableElements.values()) {
    for (const [key, descriptor] of Object.entries(
      element.input.properties ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<PropertyValueDescriptor> = {
        pluginName: element.source.pluginName,
        path: `${element.source.path}.properties.${key}`,
        value: descriptor,
      };

      addProperty(
        descriptor,
        key,
        'element',
        Object.freeze({ kind: 'type', type: element.type }),
        Object.freeze({
          copy: 'preserve',
          inclusive: null,
          split: defaultSplitOf(descriptor),
          typeChange: 'drop',
        }),
        source
      );
    }
  }

  for (const record of records) {
    for (const [index, property] of (
      record.contribution.properties ?? []
    ).entries()) {
      const source: Source<SchemaProperty> = {
        pluginName: record.pluginName,
        path: `properties.${index}`,
        value: property,
      };

      if (property.placement === 'element') {
        const elementProperty = property;

        if (!elementProperty.target) {
          compileFailure(
            'missing-property-target',
            `Schema element property at ${source.path} requires a target.`,
            [source],
            source.path
          );
        }
        addProperty(
          property,
          property.key,
          'element',
          elementProperty.target,
          Object.freeze({
            copy: property.copy,
            inclusive: null,
            landing: property.landing,
            split: property.split,
            typeChange: property.typeChange,
            ...(Object.hasOwn(property, 'unique')
              ? { unique: property.unique }
              : {}),
          }),
          source
        );
      } else if (property.placement === 'text') {
        const textProperty = property;

        addProperty(
          property,
          property.key,
          'text',
          textProperty.target ?? null,
          Object.freeze({
            copy: property.copy,
            ...(textProperty.expand === undefined
              ? {}
              : { expand: textProperty.expand }),
            inclusive: textProperty.inclusive,
            split: property.split,
            typeChange: property.typeChange,
          }),
          source,
          (textProperty.exclusive ?? []).map(({ id }) => id)
        );
      } else {
        compileFailure(
          'invalid-property-placement',
          `Schema property at ${source.path} has invalid placement.`,
          [source],
          source.path
        );
      }
    }
  }

  const selectorDiagnostics: EditorSchemaDiagnostic[] = [];

  for (let leftIndex = 0; leftIndex < mutableProperties.length; leftIndex++) {
    const left = mutableProperties[leftIndex];

    for (
      let rightIndex = leftIndex + 1;
      rightIndex < mutableProperties.length;
      rightIndex++
    ) {
      const right = mutableProperties[rightIndex];

      if (
        left.placement !== right.placement ||
        !propertySelectorsOverlap(left.key, right.key) ||
        !targetCombinationIsSatisfiable(
          targetSchema,
          [left.target, right.target],
          undefined,
          targetSatisfiabilityCache
        )
      ) {
        continue;
      }

      selectorDiagnostics.push(
        Object.freeze({
          code: 'property-selector-conflict',
          plugins: Object.freeze([left.owner, right.owner]),
          message: `Schema ${
            left.placement
          } property selectors "${propertyKeyLabel(
            left.key
          )}" and "${propertyKeyLabel(
            right.key
          )}" overlap in declarations from "${left.owner}" and "${
            right.owner
          }".`,
          path: right.source.path,
        })
      );
    }
  }

  if (selectorDiagnostics.length > 0) {
    throw new EditorSchemaCompileError(selectorDiagnostics);
  }

  assertPropertyAgreesAcrossPlaces(mutableProperties);

  const referencesRefusalOf = (
    { descriptor, key, lifecycle, target }: MutableProperty,
    references: CompiledPropertyReferences
  ) => {
    if (lifecycle.unique) {
      return `is unique, so it cannot reference "${references.key}"`;
    }
    if (typeof key !== 'string') {
      return 'references elements, so it needs an exact key';
    }
    if (!isPlaceFreeTarget(target)) {
      return 'references elements, so it must target element types alone';
    }
    if (Object.hasOwn(descriptor, 'default')) {
      return 'references elements, so it cannot have a default value';
    }
    const usesReservedId = references.key === 'id';

    if (
      !usesReservedId &&
      !mutableProperties.some(
        (property) =>
          property.key === references.key &&
          property.lifecycle.unique &&
          property.descriptor.kind === 'string'
      )
    ) {
      return `references "${references.key}", which names no unique string element property`;
    }

    return null;
  };

  for (const property of mutableProperties) {
    const { references, source } = property;
    const refusal = references && referencesRefusalOf(property, references);

    if (refusal) {
      compileFailure(
        'invalid-property-references',
        `Schema property at ${source.path} ${refusal}.`,
        [source],
        source.path
      );
    }
  }

  const propertySourcePaths = new Map<string, string>();
  const compiledProperties = mutableProperties
    .map((property) => {
      const id = property.semanticId ?? getCompiledSchemaPropertyId(property);

      propertySourcePaths.set(id, property.source.path);

      return Object.freeze({
        descriptor: property.descriptor,
        exclusiveGroupIds: property.exclusiveGroupIds,
        id,
        key: property.key,
        lifecycle: property.lifecycle,
        merge: property.merge,
        owner: property.owner,
        placement: property.placement,
        ...(property.references ? { references: property.references } : {}),
        role: property.role,
        target: property.target,
      }) satisfies CompiledSchemaProperty;
    })
    .sort((left, right) => left.id.localeCompare(right.id));
  const byId = new Map<string, CompiledSchemaProperty>();

  for (const property of compiledProperties) {
    if (byId.has(property.id)) {
      compileFailure(
        'property-id-collision',
        `Compiled schema property ID collision for "${property.id}".`,
        [property.owner],
        'properties'
      );
    }
    byId.set(property.id, property);
  }
  const membersByExclusiveGroup = new Map<string, Set<string>>();

  for (const property of compiledProperties) {
    for (const groupId of property.exclusiveGroupIds) {
      const members = membersByExclusiveGroup.get(groupId) ?? new Set();

      members.add(property.id);
      membersByExclusiveGroup.set(groupId, members);
    }
  }
  const conflictsByPropertyId = new Map<string, Set<string>>();

  for (const property of compiledProperties) {
    const conflicts = new Set<string>();

    for (const groupId of property.exclusiveGroupIds) {
      for (const memberId of membersByExclusiveGroup.get(groupId) ?? []) {
        if (memberId !== property.id) conflicts.add(memberId);
      }
    }
    conflictsByPropertyId.set(property.id, conflicts);
  }

  const propertyIdsByElement = new Map<string, Set<string>>(
    [...elementTypes].map((type) => [type, new Set()])
  );
  const textIdsByParent = new Map<string, Set<string>>(
    [...elementTypes].map((type) => [type, new Set()])
  );

  for (const property of compiledProperties) {
    const destination =
      property.placement === 'element' ? propertyIdsByElement : textIdsByParent;
    const excludesContentMarks = (type: string) =>
      property.placement === 'text' &&
      property.role === 'content' &&
      mutableElements.get(type)?.behavior.contentMarks === false;
    const { target } = property;
    const directTypes = !target
      ? elementTypes
      : target.kind === 'type'
        ? [target.type]
        : target.kind === 'types'
          ? target.types
          : target.kind === 'group'
            ? (targetSchema.elements.groups.get(target.group) ?? [])
            : null;

    if (directTypes) {
      for (const type of directTypes) {
        if (!excludesContentMarks(type)) {
          destination.get(type)?.add(property.id);
        }
      }
      continue;
    }
    for (const type of elementTypes) {
      if (
        !excludesContentMarks(type) &&
        targetCombinationIsSatisfiable(
          targetSchema,
          [property.target],
          type,
          targetSatisfiabilityCache
        )
      ) {
        getDefined(destination.get(type)).add(property.id);
      }
    }
  }

  const referencedKeys = new Set(
    mutableProperties.flatMap(({ references }) =>
      references ? [references.key] : []
    )
  );
  const namesThroughReference = (property: CompiledSchemaProperty) =>
    property.references !== undefined ||
    (property.lifecycle.unique === true &&
      typeof property.key === 'string' &&
      referencedKeys.has(property.key));
  const refuseFixedReference = (
    program: MutableContentProgram,
    holder: 'default' | 'slot',
    path: string,
    key: string
  ) =>
    compileFailure(
      'invalid-property-references',
      `Schema content ${holder} at ${path} cannot fix "${key}", because a reference names elements through it.`,
      [program.source],
      `${path}.properties.${key}`
    );

  const prefixSlotSpecs: CompiledPrefixSlotSpec[] = [];

  for (const program of mutablePrograms.values()) {
    const plan =
      program.declaredDefaultPlan ??
      program.remainder?.declaredDefaultPlan ??
      program.defaultPlan;

    if (plan?.kind === 'element') {
      const path = `${program.source.path}.default`;

      for (const key of Object.keys(plan.properties ?? {})) {
        for (const id of propertyIdsByElement.get(plan.type) ?? []) {
          const property = byId.get(id);

          if (
            property?.placement === 'element' &&
            property.key === key &&
            namesThroughReference(property)
          ) {
            refuseFixedReference(program, 'default', path, key);
          }
        }
      }
    }

    for (const [index, slot] of (program.prefix ?? []).entries()) {
      const path = `${program.source.path}.prefix.${index}`;
      const allowedIds =
        propertyIdsByElement.get(slot.type) ?? new Set<string>();

      for (const [key, value] of Object.entries(slot.properties)) {
        const candidates = [...allowedIds]
          .map((id) => byId.get(id))
          .filter(
            (property): property is CompiledSchemaProperty =>
              property?.placement === 'element' && property.key === key
          );

        if (candidates.length !== 1) {
          compileFailure(
            'invalid-content-prefix-property',
            `Schema content slot at ${path} does not own one element property "${key}" on "${slot.type}".`,
            [program.source],
            `${path}.properties.${key}`
          );
        }
        const candidate = candidates[0];
        const source = {
          ...program.source,
          path: `${path}.properties.${key}`,
          value,
        };

        if (namesThroughReference(candidate)) {
          refuseFixedReference(program, 'slot', path, key);
        }
        const canonical = canonicalizePropertyValue(
          candidate.descriptor,
          value,
          source
        );

        if (stableStringify(canonical) !== stableStringify(value)) {
          compileFailure(
            'invalid-content-prefix-property',
            `Schema content slot property "${key}" at ${path} must use its canonical value.`,
            [program.source],
            source.path
          );
        }
        prefixSlotSpecs.push(
          Object.freeze({
            key,
            path: source.path,
            pluginName: program.source.pluginName,
            propertyId: candidate.id,
            slotPath: path,
            value,
          })
        );
      }

      for (const id of allowedIds) {
        const property = byId.get(id);

        if (
          property?.placement === 'element' &&
          typeof property.key === 'string' &&
          property.descriptor.required &&
          !Object.hasOwn(property.descriptor, 'default') &&
          !property.descriptor.generate &&
          !Object.hasOwn(slot.properties, property.key) &&
          (property.target === null || property.target.kind === 'type')
        ) {
          compileFailure(
            'missing-content-prefix-property',
            `Schema content slot at ${path} needs required property "${property.key}" on "${slot.type}".`,
            [program.source],
            `${path}.properties.${property.key}`
          );
        }
      }
    }
  }

  const compiledElements = new Map<string, CompiledSchemaElement>();

  const compileStructureProperty = (
    element: MutableElement,
    propertyIds: ReadonlySet<string>,
    key: unknown,
    field: string,
    numeric: boolean
  ) => {
    const path = `${element.source.path}.structure.${field}`;

    if (typeof key !== 'string' || key.length === 0) {
      compileFailure(
        'invalid-structure-property',
        `Schema element "${element.type}" structure field "${field}" must reference a non-empty element property key.`,
        [element.source],
        path
      );
    }
    const propertyKey = key as string;
    const candidates = [...propertyIds].flatMap((id) => {
      const property = byId.get(id);

      return property?.placement === 'element' && property.key === propertyKey
        ? [property]
        : [];
    });

    if (candidates.length !== 1) {
      compileFailure(
        'invalid-structure-property',
        `Schema element "${element.type}" structure field "${field}" must reference exactly one property allowed on that element.`,
        [element.source],
        path
      );
    }
    const [property] = candidates;

    if (numeric && property.descriptor.kind !== 'number') {
      compileFailure(
        'invalid-structure-property',
        `Schema element "${element.type}" structure field "${field}" must reference a number property.`,
        [element.source],
        path
      );
    }

    return Object.freeze({
      id: property.id,
      key: propertyKey,
      kind: 'schema-property' as const,
      placement: 'element' as const,
    });
  };

  const compileElementStructure = (
    element: MutableElement,
    propertyIds: ReadonlySet<string>
  ): EditorSchemaElementStructure | null => {
    const { structure } = element.input;

    if (!structure) return null;

    switch (structure.kind) {
      case 'outline': {
        return Object.freeze({
          kind: 'outline',
          level: compileStructureProperty(
            element,
            propertyIds,
            structure.level,
            'level',
            true
          ),
        });
      }
      case 'list': {
        return Object.freeze({
          depth: compileStructureProperty(
            element,
            propertyIds,
            structure.depth,
            'depth',
            true
          ),
          kind: 'list',
          membership:
            structure.membership === undefined
              ? null
              : compileStructureProperty(
                  element,
                  propertyIds,
                  structure.membership,
                  'membership',
                  false
                ),
        });
      }
      case 'grid': {
        if (
          structure.role !== 'cell' &&
          (structure.columnSpan !== undefined ||
            structure.rowSpan !== undefined)
        ) {
          compileFailure(
            'invalid-structure-grid',
            `Schema element "${element.type}" can declare grid spans only for the "cell" role.`,
            [element.source],
            `${element.source.path}.structure`
          );
        }
        if (structure.role !== 'grid' && structure.columnSizes !== undefined) {
          compileFailure(
            'invalid-structure-grid',
            `Schema element "${element.type}" can declare grid columnSizes only for the "grid" role.`,
            [element.source],
            `${element.source.path}.structure`
          );
        }
        if (
          structure.role !== 'cell' &&
          structure.role !== 'grid' &&
          structure.role !== 'row'
        ) {
          compileFailure(
            'invalid-structure-grid',
            `Schema element "${element.type}" has an invalid grid role.`,
            [element.source],
            `${element.source.path}.structure.role`
          );
        }

        return Object.freeze({
          ...(structure.columnSizes === undefined
            ? {}
            : {
                columnSizes: compileStructureProperty(
                  element,
                  propertyIds,
                  structure.columnSizes,
                  'columnSizes',
                  false
                ),
              }),
          columnSpan:
            structure.columnSpan === undefined
              ? null
              : compileStructureProperty(
                  element,
                  propertyIds,
                  structure.columnSpan,
                  'columnSpan',
                  true
                ),
          kind: 'grid',
          role: structure.role,
          rowSpan:
            structure.rowSpan === undefined
              ? null
              : compileStructureProperty(
                  element,
                  propertyIds,
                  structure.rowSpan,
                  'rowSpan',
                  true
                ),
        });
      }
      default: {
        return compileFailure(
          'invalid-structure-kind',
          `Schema element "${element.type}" has an unknown logical structure kind.`,
          [element.source],
          `${element.source.path}.structure.kind`
        );
      }
    }
  };

  for (const [type, element] of [...mutableElements].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const propertyIds = freezeSet<string>(
      propertyIdsByElement.get(type) ?? new Set<string>()
    );
    const materializedPropertyIds = freezeSet<string>(
      new Set(
        [...propertyIds].filter((id) => {
          const descriptor = byId.get(id)?.descriptor;

          return (
            !!descriptor &&
            (Object.hasOwn(descriptor, 'default') || !!descriptor.generate)
          );
        })
      )
    );
    const contentRoots = freezeMap(
      new Map(
        [...element.contentRoots]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([slot, root]) => [
            slot,
            Object.freeze({
              content: getDefined(
                frozenPrograms.get(`contentRoot:${type}:${slot}`)
              ),
              ownership: root.value.ownership,
              structure: root.value.structure
                ? Object.freeze({ kind: root.value.structure.kind })
                : null,
            }),
          ])
      )
    );
    const explicitPreserveContext = Object.hasOwn(
      element.input.slice ?? {},
      'preserveContext'
    );

    if (
      explicitPreserveContext &&
      (element.behavior.atom || element.behavior.void)
    ) {
      compileFailure(
        'invalid-slice-policy',
        `Schema element "${type}" cannot preserve slice context because it does not expose editable child content.`,
        [element.source],
        `${element.source.path}.slice.preserveContext`
      );
    }
    const preserveContext = element.input.slice?.preserveContext ?? false;
    const endMatter = element.input.slice?.endMatter ?? false;
    const plainText = element.input.slice?.plainText ?? false;
    const elementContent = getDefined(frozenPrograms.get(`element:${type}`));

    if (
      Object.hasOwn(element.input.slice ?? {}, 'endMatter') &&
      (element.behavior.inline ||
        element.behavior.void ||
        explicitPreserveContext)
    ) {
      compileFailure(
        'invalid-slice-policy',
        `Schema element "${type}" cannot declare end matter on an inline or void element or beside preserveContext.`,
        [element.source],
        `${element.source.path}.slice.endMatter`
      );
    }

    if (
      Object.hasOwn(element.input.slice ?? {}, 'plainText') &&
      (typeof element.input.slice?.plainText !== 'boolean' ||
        element.behavior.inline ||
        element.behavior.void ||
        element.behavior.atom ||
        element.behavior.object ||
        !elementContent?.allowsText)
    ) {
      compileFailure(
        'invalid-slice-policy',
        `Schema element "${type}" can only declare slice.plainText as a boolean on a block text element.`,
        [element.source],
        `${element.source.path}.slice.plainText`
      );
    }

    compiledElements.set(
      type,
      Object.freeze({
        behavior: element.behavior,
        content: elementContent,
        contentRoots,
        construction: Object.freeze({ materializedPropertyIds, propertyIds }),
        groups: freezeSet(memberships.get(type) ?? new Set<string>()),
        propertyIds,
        slice: Object.freeze({
          endMatter,
          plainText,
          preserveContext,
          replaceWhenCovered:
            element.input.slice?.replaceWhenCovered ?? !preserveContext,
        }),
        structure: compileElementStructure(element, propertyIds),
        type,
      })
    );
  }

  return {
    byId,
    compiledElements,
    compiledProperties,
    conflictsByPropertyId,
    membersByExclusiveGroup,
    mutableProperties,
    prefixSlotSpecs: Object.freeze(prefixSlotSpecs),
    propertyIdsByElement,
    propertySourcePaths,
    textIdsByParent,
  };
};
