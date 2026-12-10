import type {
  EditorSchemaDelta,
  SchemaPropertyKey,
} from '../../interfaces/schema';
import {
  canonicalContentProgram,
  canonicalJson,
  canonicalSlicePolicy,
  stableStringify,
} from './canonical';
import { readEditorSchemaContract } from './contract';
import { isWildcardSchemaRootName } from './derived-queries';
import { canonicalDescriptor } from './properties';
import { canonicalTarget } from './targets';
import {
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
  type CompiledSchemaElement,
  type CompiledSchemaProperty,
  type CompiledSchemaRoot,
  type EditorSchemaContract,
  type EditorSchemaContractChange,
  type EditorSchemaContractChangeKind,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractDiff,
  type EditorSchemaContractElement,
  type EditorSchemaContractRoot,
  sortedStrings,
  type StructuralCompiledSchemaProperty,
} from './types';

const contractContentIncludes = (
  previous: EditorSchemaContractContentProgram,
  next: EditorSchemaContractContentProgram
) => {
  const nextTypes = new Set(next.allowedElementTypes);

  if (
    stableStringify(previous.prefix ?? null) !==
    stableStringify(next.prefix ?? null)
  ) {
    return false;
  }
  if (previous.remainder && next.remainder) {
    return contractContentIncludes(previous.remainder, next.remainder);
  }
  if (previous.remainder || next.remainder) return false;

  return (
    previous.allowedElementTypes.every((type) => nextTypes.has(type)) &&
    (!previous.allowsText || next.allowsText) &&
    (!previous.allowsUnknownElements || next.allowsUnknownElements) &&
    next.min <= previous.min &&
    (next.max === null || (previous.max !== null && next.max >= previous.max))
  );
};

const contractElementRenameSignature = (
  element: EditorSchemaContractElement
) => {
  const {
    construction: _construction,
    propertyIds: _propertyIds,
    slice,
    type: _type,
    ...shape
  } = element;

  return stableStringify({
    ...shape,
    slice: canonicalSlicePolicy(slice),
  });
};

const contractPropertyKey = (key: SchemaPropertyKey) =>
  typeof key === 'string' ? key : `${key.prefix}*`;

const contractPropertyRenameSignature = (
  property: StructuralCompiledSchemaProperty
) => {
  const { id: _id, key: _key, owner: _owner, ...shape } = property;

  return stableStringify(shape);
};

const contractPropertySemanticSignature = (
  property: StructuralCompiledSchemaProperty
) => {
  const { key: _key, owner: _owner, ...shape } = property;

  return stableStringify(shape);
};

const contractPropertyRequired = (property: StructuralCompiledSchemaProperty) =>
  property.descriptor.required;

const contractPropertyRequiresMaterialization = (
  property: StructuralCompiledSchemaProperty
) =>
  contractPropertyRequired(property) ||
  property.descriptor.generated === true ||
  (Object.hasOwn(property.descriptor, 'default') &&
    !property.descriptor.omitDefault);

const pairContractRenames = <TValue>(
  removed: readonly TValue[],
  added: readonly TValue[],
  signature: (value: TValue) => string
) => {
  const removedByShape = new Map<string, TValue[]>();
  const addedByShape = new Map<string, TValue[]>();

  for (const value of removed) {
    const shape = signature(value);

    removedByShape.set(shape, [...(removedByShape.get(shape) ?? []), value]);
  }
  for (const value of added) {
    const shape = signature(value);

    addedByShape.set(shape, [...(addedByShape.get(shape) ?? []), value]);
  }

  const pairs: Array<[TValue, TValue]> = [];

  for (const [shape, previous] of removedByShape) {
    const next = addedByShape.get(shape);

    if (previous.length === 1 && next?.length === 1) {
      pairs.push([previous[0], next[0]]);
    }
  }

  return pairs;
};

const contractChange = (
  kind: EditorSchemaContractChangeKind,
  path: string,
  impact: EditorSchemaContractChange['impact'],
  identity: Readonly<{ from?: string; to?: string }> = {}
): EditorSchemaContractChange =>
  Object.freeze({ impact, kind, path, ...identity });

/** Classify structural compatibility without inventing a semantic migration. */
export const diffEditorSchemaContracts = (
  previousInput: unknown,
  nextInput: unknown
): EditorSchemaContractDiff => {
  const previous = readEditorSchemaContract(previousInput);
  const next = readEditorSchemaContract(nextInput);

  if (!previous || !next) {
    throw new Error('Cannot diff an invalid generated editor schema contract.');
  }

  const changes: EditorSchemaContractChange[] = [];
  const previousElements = new Map(
    previous.elements.byType.map((element) => [element.type, element])
  );
  const nextElements = new Map(
    next.elements.byType.map((element) => [element.type, element])
  );
  const removedElements = [...previousElements.values()].filter(
    ({ type }) => !nextElements.has(type)
  );
  const addedElements = [...nextElements.values()].filter(
    ({ type }) => !previousElements.has(type)
  );
  const elementRenames = pairContractRenames(
    removedElements,
    addedElements,
    contractElementRenameSignature
  );
  const renamedElementFrom = new Set(elementRenames.map(([value]) => value));
  const renamedElementTo = new Set(elementRenames.map(([, value]) => value));

  for (const [from, to] of elementRenames) {
    changes.push(
      contractChange(
        'element-renamed',
        `elements.${from.type}`,
        'migration-required',
        { from: from.type, to: to.type }
      )
    );
  }
  for (const element of removedElements) {
    if (renamedElementFrom.has(element)) continue;
    changes.push(
      contractChange(
        'element-removed',
        `elements.${element.type}`,
        'migration-required',
        { from: element.type }
      )
    );
  }
  const contentBoundsChanged = (
    before: EditorSchemaContract['primaryRoot']['content'],
    after: EditorSchemaContract['primaryRoot']['content']
  ): boolean =>
    !before.allowsUnknownElements ||
    before.allowsUnknownElements !== after.allowsUnknownElements ||
    before.allowsText !== after.allowsText ||
    before.min !== after.min ||
    before.max !== after.max ||
    stableStringify(before.prefix ?? null) !==
      stableStringify(after.prefix ?? null) ||
    Boolean(before.remainder) !== Boolean(after.remainder) ||
    (before.remainder !== undefined &&
      after.remainder !== undefined &&
      contentBoundsChanged(before.remainder, after.remainder));

  for (const element of addedElements) {
    if (renamedElementTo.has(element)) continue;

    changes.push(
      contractChange(
        'element-added',
        `elements.${element.type}`,
        'compatible',
        {
          to: element.type,
        }
      )
    );
  }
  for (const [type, before] of previousElements) {
    const after = nextElements.get(type);

    if (!after || stableStringify(before) === stableStringify(after)) continue;
    const {
      construction: _beforeConstruction,
      content: beforeContent,
      contentRoots: beforeContentRoots,
      propertyIds: _beforePropertyIds,
      slice: beforeSlice,
      ...beforeRest
    } = before;
    const {
      construction: _afterConstruction,
      content: afterContent,
      contentRoots: afterContentRoots,
      propertyIds: _afterPropertyIds,
      slice: afterSlice,
      ...afterRest
    } = after;

    if (
      stableStringify({
        ...beforeRest,
        slice: canonicalSlicePolicy(beforeSlice),
      }) !==
      stableStringify({
        ...afterRest,
        slice: canonicalSlicePolicy(afterSlice),
      })
    ) {
      changes.push(
        contractChange(
          'element-changed',
          `elements.${type}`,
          'migration-required'
        )
      );
    } else if (
      Boolean(beforeSlice.plainText) !== Boolean(afterSlice.plainText)
    ) {
      changes.push(
        contractChange('element-changed', `elements.${type}`, 'compatible')
      );
    }
    if (
      stableStringify(beforeContentRoots) !== stableStringify(afterContentRoots)
    ) {
      const beforeRootMap = new Map(beforeContentRoots);
      const afterRootMap = new Map(afterContentRoots);
      const rootNames = new Set([
        ...beforeRootMap.keys(),
        ...afterRootMap.keys(),
      ]);

      for (const slot of rootNames) {
        const beforeSlot = beforeRootMap.get(slot);
        const afterSlot = afterRootMap.get(slot);

        if (!beforeSlot && afterSlot) {
          changes.push(
            contractChange(
              'element-changed',
              `elements.${type}.contentRoots.${slot}`,
              'migration-required'
            )
          );
          continue;
        }
        if (beforeSlot && !afterSlot) {
          changes.push(
            contractChange(
              'element-changed',
              `elements.${type}.contentRoots.${slot}`,
              'migration-required'
            )
          );
          continue;
        }
        if (beforeSlot && afterSlot) {
          const { content: beforeSlotContent, ...beforeSlotRest } = beforeSlot;
          const { content: afterSlotContent, ...afterSlotRest } = afterSlot;
          const metaChanged =
            stableStringify(beforeSlotRest) !== stableStringify(afterSlotRest);
          const contentChanged =
            stableStringify(beforeSlotContent) !==
            stableStringify(afterSlotContent);
          const expanded =
            !metaChanged &&
            (!contentChanged ||
              contractContentIncludes(beforeSlotContent, afterSlotContent));
          const wireIncompatible =
            previous.unknown === 'preserve' &&
            contentChanged &&
            contentBoundsChanged(beforeSlotContent, afterSlotContent);

          if (metaChanged || contentChanged) {
            changes.push(
              contractChange(
                expanded
                  ? 'element-content-expanded'
                  : 'element-content-restricted',
                `elements.${type}.contentRoots.${slot}`,
                expanded && !wireIncompatible
                  ? 'compatible'
                  : 'migration-required'
              )
            );
          }
        }
      }
    }
    if (stableStringify(beforeContent) !== stableStringify(afterContent)) {
      const expanded =
        beforeContent !== null &&
        afterContent !== null &&
        contractContentIncludes(beforeContent, afterContent);
      const wireIncompatible =
        previous.unknown === 'preserve' &&
        beforeContent !== null &&
        afterContent !== null &&
        contentBoundsChanged(beforeContent, afterContent);

      changes.push(
        contractChange(
          expanded ? 'element-content-expanded' : 'element-content-restricted',
          `elements.${type}.content`,
          expanded && !wireIncompatible ? 'compatible' : 'migration-required'
        )
      );
    }
  }

  const previousProperties = new Map(
    previous.properties.byId.map((property) => [property.id, property])
  );
  const nextProperties = new Map(
    next.properties.byId.map((property) => [property.id, property])
  );
  const removedProperties = [...previousProperties.values()].filter(
    (property) => !nextProperties.has(property.id)
  );
  const addedProperties = [...nextProperties.values()].filter(
    (property) => !previousProperties.has(property.id)
  );
  const propertyRenames = pairContractRenames(
    removedProperties,
    addedProperties,
    contractPropertyRenameSignature
  );
  const renamedPropertyFrom = new Set(propertyRenames.map(([value]) => value));
  const renamedPropertyTo = new Set(propertyRenames.map(([, value]) => value));

  for (const [from, to] of propertyRenames) {
    changes.push(
      contractChange(
        'property-renamed',
        `properties.${from.id}`,
        'migration-required',
        { from: contractPropertyKey(from.key), to: contractPropertyKey(to.key) }
      )
    );
  }
  for (const property of removedProperties) {
    if (renamedPropertyFrom.has(property)) continue;
    changes.push(
      contractChange(
        'property-removed',
        `properties.${property.id}`,
        'migration-required',
        { from: contractPropertyKey(property.key) }
      )
    );
  }
  const previousDeclaredTypes = new Set(previousElements.keys());
  const nextElementGroups = new Map<string, ReadonlySet<string>>(
    [...nextElements.entries()].map(([type, element]) => [
      type,
      new Set(element.groups),
    ])
  );
  const propertyTargetMayMatchPrevious = (targetAst: unknown): boolean => {
    if (targetAst === null || targetAst === undefined) {
      return previousDeclaredTypes.size > 0;
    }
    const evalType = (
      node: unknown,
      type: string,
      groups: ReadonlySet<string>
    ): { may: boolean; must: boolean } => {
      if (node === null || node === undefined) return { may: true, must: true };
      if (typeof node !== 'object') return { may: true, must: false };
      const rec = node as Record<string, unknown>;

      switch (rec.kind) {
        case 'type': {
          const hit = rec.type === type;
          return { may: hit, must: hit };
        }
        case 'types': {
          const hit = Array.isArray(rec.types) && rec.types.includes(type);
          return { may: hit, must: hit };
        }
        case 'group': {
          const hit = typeof rec.group === 'string' && groups.has(rec.group);
          return { may: hit, must: hit };
        }
        case 'root':
        case 'parent': {
          return { may: true, must: false };
        }
        case 'not': {
          const inner = evalType(rec.target, type, groups);
          return { may: !inner.must, must: !inner.may };
        }
        case 'and': {
          let may = true;
          let must = true;
          for (const child of (rec.targets as unknown[]) ?? []) {
            const r = evalType(child, type, groups);
            may &&= r.may;
            must &&= r.must;
          }
          return { may, must };
        }
        case 'or': {
          let may = false;
          let must = false;
          for (const child of (rec.targets as unknown[]) ?? []) {
            const r = evalType(child, type, groups);
            may ||= r.may;
            must ||= r.must;
          }
          return { may, must };
        }
        default: {
          return { may: true, must: false };
        }
      }
    };

    for (const type of previousDeclaredTypes) {
      const groups = nextElementGroups.get(type) ?? new Set<string>();
      if (evalType(targetAst, type, groups).may) return true;
    }

    return false;
  };

  for (const property of addedProperties) {
    if (renamedPropertyTo.has(property)) continue;
    const required = contractPropertyRequired(property);
    const affectsWireContract =
      previous.unknown === 'preserve' &&
      (property.merge === 'set' ||
        property.lifecycle.unique === true ||
        property.lifecycle.split === 'drop' ||
        property.lifecycle.copy === 'drop' ||
        property.exclusiveGroupIds.length > 0 ||
        (property.placement === 'text' &&
          (property.role === 'metadata' ||
            Object.hasOwn(property.descriptor, 'default')))) &&
      propertyTargetMayMatchPrevious(property.target);
    const requiresMigration =
      contractPropertyRequiresMaterialization(property) || affectsWireContract;

    changes.push(
      contractChange(
        required ? 'property-required' : 'property-added',
        `properties.${property.id}`,
        requiresMigration ? 'migration-required' : 'compatible',
        { to: contractPropertyKey(property.key) }
      )
    );
  }
  for (const [id, before] of previousProperties) {
    const after = nextProperties.get(id);

    if (!after) continue;
    const beforeKey = contractPropertyKey(before.key);
    const afterKey = contractPropertyKey(after.key);

    if (beforeKey !== afterKey) {
      changes.push(
        contractChange(
          'property-renamed',
          `properties.${before.id}`,
          'migration-required',
          { from: beforeKey, to: afterKey }
        )
      );
    }
    if (
      contractPropertySemanticSignature(before) ===
      contractPropertySemanticSignature(after)
    ) {
      continue;
    }
    const becameRequired =
      !contractPropertyRequired(before) && contractPropertyRequired(after);
    // A stored document keeps every value it holds when its default starts
    // being left out, so only leaving the default out reads it unchanged.
    const leavesDefaultOut =
      !before.descriptor.omitDefault &&
      contractPropertySemanticSignature({
        ...before,
        descriptor: { ...before.descriptor, omitDefault: true },
      }) === contractPropertySemanticSignature(after);

    changes.push(
      contractChange(
        becameRequired ? 'property-required' : 'property-changed',
        `properties.${before.id}`,
        leavesDefaultOut ? 'compatible' : 'migration-required'
      )
    );
  }

  const compareRoot = (
    path: string,
    before: EditorSchemaContractRoot | undefined,
    after: EditorSchemaContractRoot | undefined
  ) => {
    if (!before && after) {
      const requiresMigration =
        after.content.min > 0 &&
        (after.name === null || !isWildcardSchemaRootName(after.name));

      changes.push(
        contractChange(
          'root-added',
          path,
          requiresMigration ? 'migration-required' : 'compatible'
        )
      );
    } else if (before && !after) {
      changes.push(contractChange('root-removed', path, 'migration-required'));
    } else if (
      before &&
      after &&
      stableStringify(before) !== stableStringify(after)
    ) {
      if (before.name !== after.name) {
        changes.push(
          contractChange('root-changed', path, 'migration-required')
        );
      }
      if (stableStringify(before.content) !== stableStringify(after.content)) {
        const expanded = contractContentIncludes(before.content, after.content);
        const wireIncompatible =
          previous.unknown === 'preserve' &&
          contentBoundsChanged(before.content, after.content);

        changes.push(
          contractChange(
            expanded ? 'root-content-expanded' : 'root-content-restricted',
            `${path}.content`,
            expanded && !wireIncompatible ? 'compatible' : 'migration-required'
          )
        );
      }
    }
  };

  compareRoot('roots.main', previous.primaryRoot, next.primaryRoot);
  const previousRoots = new Map(
    previous.roots.map((root) => [root.name ?? 'main', root])
  );
  const nextRoots = new Map(
    next.roots.map((root) => [root.name ?? 'main', root])
  );

  for (const name of new Set([...previousRoots.keys(), ...nextRoots.keys()])) {
    if (name === 'main') continue;
    compareRoot(`roots.${name}`, previousRoots.get(name), nextRoots.get(name));
  }

  if (previous.storageRevision !== next.storageRevision) {
    const hasStructuredContentRoot = (contract: EditorSchemaContract) =>
      contract.elements.byType.some((element) =>
        element.contentRoots.some(([, root]) => root.structure !== undefined)
      );
    const compatibleRevision =
      (previous.storageRevision === undefined &&
        next.storageRevision === 1 &&
        !previous.properties.byId.some(
          ({ descriptor }) => descriptor.omitDefault
        )) ||
      (previous.storageRevision === 3 &&
        next.storageRevision === 4 &&
        !hasStructuredContentRoot(previous) &&
        !hasStructuredContentRoot(next));

    changes.push(
      contractChange(
        'storage-revision-changed',
        'storageRevision',
        compatibleRevision ? 'compatible' : 'migration-required',
        {
          from: String(previous.storageRevision ?? 0),
          to: String(next.storageRevision ?? 0),
        }
      )
    );
  }

  if (previous.unknown !== next.unknown) {
    const rank = (policy: EditorSchemaContract['unknown']) =>
      policy === 'reject' ? 0 : 1;
    const expanded = rank(next.unknown) > rank(previous.unknown);

    changes.push(
      contractChange(
        expanded ? 'unknown-policy-expanded' : 'unknown-policy-restricted',
        'unknown',
        expanded ? 'compatible' : 'migration-required',
        { from: previous.unknown, to: next.unknown }
      )
    );
  }

  const sorted = Object.freeze(
    changes.sort(
      (left, right) =>
        left.path.localeCompare(right.path) ||
        left.kind.localeCompare(right.kind)
    )
  );

  return Object.freeze({
    changes: sorted,
    fromFingerprint: previous.fingerprint,
    requiresMigration: sorted.some(
      ({ impact }) => impact === 'migration-required'
    ),
    toFingerprint: next.fingerprint,
  });
};

const canonicalCompiledContent = (
  content: CompiledSchemaContentProgram | null
) => (content ? canonicalContentProgram(content) : null);

const canonicalCompiledElement = (element: CompiledSchemaElement | null) =>
  element
    ? {
        behavior: element.behavior,
        content: canonicalCompiledContent(element.content),
        contentRoots: [...element.contentRoots].map(([slot, root]) => ({
          content: canonicalCompiledContent(root.content),
          ownership: root.ownership,
          slot,
          ...(root.structure ? { structure: root.structure } : {}),
        })),
        groups: sortedStrings(element.groups),
        propertyIds: sortedStrings(element.propertyIds),
        slice: element.slice,
        ...(element.structure ? { structure: element.structure } : {}),
      }
    : null;

const canonicalCompiledConstruction = (
  element: CompiledSchemaElement | null
) =>
  element
    ? {
        content: canonicalCompiledContent(element.content),
        contentRoots: [...element.contentRoots].map(([slot, root]) => ({
          content: canonicalCompiledContent(root.content),
          ownership: root.ownership,
          slot,
          ...(root.structure ? { structure: root.structure } : {}),
        })),
        materializedPropertyIds: sortedStrings(
          element.construction.materializedPropertyIds
        ),
        propertyIds: sortedStrings(element.construction.propertyIds),
      }
    : null;

const canonicalCompiledProperty = (property: CompiledSchemaProperty | null) =>
  property
    ? {
        descriptor: canonicalDescriptor(property.descriptor),
        key: property.key,
        lifecycle: property.lifecycle,
        merge: property.merge,
        placement: property.placement,
        ...(property.references
          ? { references: { key: property.references.key } }
          : {}),
        role: property.role,
        target: canonicalTarget(property.target),
      }
    : null;

const canonicalCompiledPropertyConstruction = (
  property: CompiledSchemaProperty | null
) =>
  property &&
  property.placement === 'element' &&
  Object.hasOwn(property.descriptor, 'default')
    ? {
        default: canonicalJson(property.descriptor.default),
        omitDefault: property.descriptor.omitDefault,
        required: property.descriptor.required,
      }
    : null;

const getPropertyAffectedElementTypes = (
  schema: CompiledEditorSchema | null,
  propertyIds: readonly string[],
  placement?: CompiledSchemaProperty['placement']
) => {
  if (!schema || propertyIds.length === 0) return [];
  const affected = new Set<string>();

  for (const propertyId of propertyIds) {
    const property = schema.properties.byId.get(propertyId);

    if (!property || (placement && property.placement !== placement)) continue;
    const allowedByType =
      property.placement === 'element'
        ? schema.properties.elementAllowedByType
        : schema.properties.textAllowedByParentType;

    for (const [type, allowedPropertyIds] of allowedByType) {
      if (allowedPropertyIds.has(propertyId)) affected.add(type);
    }
  }

  return [...affected];
};

const canonicalCompiledRoot = (root: CompiledSchemaRoot | null) =>
  root ? canonicalCompiledContent(root.content) : null;

const changedKeys = <TKey extends string | null>(
  keys: Iterable<TKey>,
  changed: (key: TKey) => boolean
) => [...new Set(keys)].filter(changed);

/** Compare two compiled publications without treating live validators as data. */
export const createCompiledEditorSchemaDelta = (
  previous: CompiledEditorSchema | null,
  next: CompiledEditorSchema | null
): EditorSchemaDelta | null => {
  if (previous === next) return null;
  const elementTypes = sortedStrings([
    ...(previous?.elements.byType.keys() ?? []),
    ...(next?.elements.byType.keys() ?? []),
  ]);
  const propertyIds = sortedStrings([
    ...(previous?.properties.byId.keys() ?? []),
    ...(next?.properties.byId.keys() ?? []),
  ]);
  const rootNames = sortedStrings([
    ...(previous?.roots.keys() ?? []),
    ...(next?.roots.keys() ?? []),
  ]);
  const unknownPolicyChanged = previous?.unknown !== next?.unknown;
  const changedPropertyIds = unknownPolicyChanged
    ? propertyIds
    : changedKeys(
        propertyIds,
        (id) =>
          stableStringify(
            canonicalCompiledProperty(previous?.properties.byId.get(id) ?? null)
          ) !==
          stableStringify(
            canonicalCompiledProperty(next?.properties.byId.get(id) ?? null)
          )
      );
  const directChangedElementTypes = unknownPolicyChanged
    ? elementTypes
    : changedKeys(
        elementTypes,
        (type) =>
          !Object.is(
            stableStringify(
              canonicalCompiledElement(
                previous?.elements.byType.get(type) ?? null
              )
            ),
            stableStringify(
              canonicalCompiledElement(next?.elements.byType.get(type) ?? null)
            )
          )
      );
  const changedElementTypes = sortedStrings([
    ...directChangedElementTypes,
    ...getPropertyAffectedElementTypes(previous, changedPropertyIds),
    ...getPropertyAffectedElementTypes(next, changedPropertyIds),
  ]);
  const constructionPropertyIds = changedPropertyIds.filter(
    (id) =>
      stableStringify(
        canonicalCompiledPropertyConstruction(
          previous?.properties.byId.get(id) ?? null
        )
      ) !==
      stableStringify(
        canonicalCompiledPropertyConstruction(
          next?.properties.byId.get(id) ?? null
        )
      )
  );
  const directChangedConstructionTypes = unknownPolicyChanged
    ? elementTypes
    : changedKeys(
        elementTypes,
        (type) =>
          stableStringify(
            canonicalCompiledConstruction(
              previous?.elements.byType.get(type) ?? null
            )
          ) !==
          stableStringify(
            canonicalCompiledConstruction(
              next?.elements.byType.get(type) ?? null
            )
          )
      );
  const changedConstructionTypes = sortedStrings([
    ...directChangedConstructionTypes,
    ...getPropertyAffectedElementTypes(
      previous,
      constructionPropertyIds,
      'element'
    ),
    ...getPropertyAffectedElementTypes(
      next,
      constructionPropertyIds,
      'element'
    ),
  ]);
  const roots: Array<string | null> = [null, ...rootNames];
  const changedRoots = unknownPolicyChanged
    ? roots
    : changedKeys(roots, (name) => {
        const previousRoot = name
          ? (previous?.roots.get(name) ?? null)
          : (previous?.primaryRoot ?? null);
        const nextRoot = name
          ? (next?.roots.get(name) ?? null)
          : (next?.primaryRoot ?? null);

        return (
          stableStringify(canonicalCompiledRoot(previousRoot)) !==
          stableStringify(canonicalCompiledRoot(nextRoot))
        );
      });

  if (
    changedElementTypes.length === 0 &&
    changedConstructionTypes.length === 0 &&
    changedPropertyIds.length === 0 &&
    changedRoots.length === 0
  ) {
    return null;
  }

  return Object.freeze({
    constructionTypes: Object.freeze(changedConstructionTypes),
    elementTypes: Object.freeze(changedElementTypes),
    propertyIds: Object.freeze(changedPropertyIds),
    roots: Object.freeze(changedRoots),
  });
};
