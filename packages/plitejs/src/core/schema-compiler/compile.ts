import { getDefined } from '../../internal/get-defined';
import { freezeMap, freezeSet, freezeSetMap } from '../freeze-collections';
import { profileCoreDuration } from '../profiling';
import {
  createElementIdMint,
  createReservedElementIdProperty,
  type ElementIdMint,
} from '../reserved-element-id';
import { compileSchemaElementsAndPrograms } from './compile-elements';
import { compileSchemaPropertiesAndElements } from './compile-properties';
import { retypeDropOf } from './derived-queries';
import { readSchemaIdentity } from './fingerprint';
import { prepareEditorSchemaRecords } from './overrides';
import { compilePropertyLookup } from './properties';
import {
  collectCustomValueChecks,
  hasCustomRuntimeValidators,
} from './runtime-bindings';
import {
  type CompiledEditorSchema,
  type CompiledSchemaRoot,
  compileFailure,
  type EditorSchemaContributionRecord,
  sortedStrings,
} from './types';
import { isDerivedSchemaDefinition } from './validation';

const compileEditorSchemaInternal = (
  inputRecords: readonly EditorSchemaContributionRecord[],
  revision: number,
  elementIdMint?: ElementIdMint
): CompiledEditorSchema => {
  const elementStage = compileSchemaElementsAndPrograms(inputRecords, revision);
  const propertyStage = compileSchemaPropertiesAndElements(elementStage);
  const {
    closedLocalWrites,
    compiledRecordSets,
    defaultPlans,
    definition,
    elementTypes,
    frozenPrograms,
    groupParents,
    mutableGroups,
    rootNames,
    textGroups,
    unknownPolicy,
  } = elementStage;
  const {
    byId,
    compiledElements,
    compiledProperties,
    conflictsByPropertyId,
    membersByExclusiveGroup,
    mutableProperties,
    prefixSlotSpecs,
    propertyIdsByElement,
    propertySourcePaths,
    textIdsByParent,
  } = propertyStage;

  const allowedChildren = new Map<string, ReadonlySet<string>>();
  const allowedParents = new Map<string, Set<string>>(
    [...elementTypes].map((type) => [type, new Set()])
  );

  for (const [id, program] of frozenPrograms) {
    allowedChildren.set(id, program.allowedElementTypes);
    for (const type of program.allowedElementTypes) {
      allowedParents.get(type)?.add(id);
    }
  }

  const roots = new Map<string, CompiledSchemaRoot>();

  for (const name of sortedStrings(rootNames)) {
    roots.set(
      name,
      Object.freeze({
        content: getDefined(frozenPrograms.get(`root:${name}`)),
        name,
      })
    );
  }

  const elementLookup = compilePropertyLookup(compiledProperties, 'element');
  const textLookup = compilePropertyLookup(compiledProperties, 'text');
  const mergeStrategies = new Map(
    compiledProperties.map((property) => [property.id, property.merge] as const)
  );
  const lifecycle = new Map(
    compiledProperties.map(
      (property) => [property.id, property.lifecycle] as const
    )
  );
  const vocabulary = Object.freeze({
    elementTypes: Object.freeze(sortedStrings(elementTypes)),
    groupNames: Object.freeze(sortedStrings(groupParents.keys())),
    propertyIds: Object.freeze(compiledProperties.map(({ id }) => id)),
    rootNames: Object.freeze(sortedStrings(rootNames)),
  });
  const frozenGroups = freezeSetMap(mutableGroups);
  const frozenRoots = freezeMap(roots);
  const frozenPropertySourcePaths = freezeMap(propertySourcePaths);
  const elements = Object.freeze({
    allowedChildren: freezeMap(allowedChildren),
    allowedParents: freezeSetMap(allowedParents),
    byType: freezeMap(compiledElements),
    contentPrograms: freezeMap(frozenPrograms),
    defaultPlans: freezeMap(defaultPlans),
    groups: frozenGroups,
    prefixSlotSpecs,
    propertySourcePaths: frozenPropertySourcePaths,
    textGroups: freezeSet(textGroups),
  });
  const identityMeta = isDerivedSchemaDefinition(definition)
    ? Object.freeze({ kind: 'derived' as const })
    : Object.freeze({
        id: definition.id,
        kind: 'named' as const,
        version: definition.version,
      });

  for (const property of mutableProperties) {
    const refusal = property.lifecycle.unique
      ? retypeDropOf(
          { closedLocalWrites, elements, unknown: unknownPolicy },
          property,
          (type) => !compiledElements.get(type)?.behavior.void
        )
      : null;

    if (refusal) {
      compileFailure(
        'invalid-property-unique',
        `Schema property at ${property.source.path} unique needs ${refusal}.`,
        [property.source],
        property.source.path
      );
    }
  }

  const mint = elementIdMint ?? createElementIdMint();
  const reservedElementId = createReservedElementIdProperty(mint);

  const frozenById = freezeMap(byId);
  const hasCustomValidators = hasCustomRuntimeValidators(
    frozenById,
    compiledRecordSets
  );
  const customValueChecks = hasCustomValidators
    ? collectCustomValueChecks(
        frozenById,
        compiledRecordSets,
        prefixSlotSpecs,
        frozenPropertySourcePaths
      )
    : Object.freeze([]);
  const compiled: CompiledEditorSchema = Object.freeze({
    closedLocalWrites,
    customValueChecks,
    diagnostics: Object.freeze([]),
    elementIdMint: mint,
    elements,
    getIdentity: () => readSchemaIdentity(compiled),
    hasCustomValidators,
    identityMeta,
    primaryRoot: Object.freeze({
      content: getDefined(frozenPrograms.get('root')),
      name: null,
    }),
    properties: Object.freeze({
      byId: frozenById,
      conflictsByPropertyId: freezeSetMap(conflictsByPropertyId),
      elementAllowedByType: freezeSetMap(propertyIdsByElement),
      lifecycle: freezeMap(lifecycle),
      lookup: Object.freeze({ element: elementLookup, text: textLookup }),
      mergeStrategies: freezeMap(mergeStrategies),
      membersByExclusiveGroup: freezeSetMap(membersByExclusiveGroup),
      textAllowedByParentType: freezeSetMap(textIdsByParent),
    }),
    recordSets: compiledRecordSets,
    reservedElementId,
    revision,
    roots: frozenRoots,
    unknown: unknownPolicy,
    vocabulary,
  });

  return compiled;
};

export const compileEditorSchemaContributions = (
  records: readonly EditorSchemaContributionRecord[],
  options: Readonly<{ elementIdMint?: ElementIdMint; revision?: number }> = {}
): CompiledEditorSchema =>
  profileCoreDuration('schema-compile', () =>
    compileEditorSchemaInternal(
      prepareEditorSchemaRecords(records),
      options.revision ?? 0,
      options.elementIdMint
    )
  );
