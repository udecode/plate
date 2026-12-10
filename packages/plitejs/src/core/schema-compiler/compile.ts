import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { getDefined } from '../../internal/get-defined';
import { freezeMap, freezeSet, freezeSetMap } from '../freeze-collections';
import { profileCoreDuration } from '../profiling';
import {
  createElementIdMint,
  createReservedElementIdProperty,
  type ElementIdMint,
} from '../reserved-element-id';
import { declaredContractBehavior } from './canonical';
import { compileSchemaElementsAndPrograms } from './compile-elements';
import { compileSchemaPropertiesAndElements } from './compile-properties';
import { retypeDropOf } from './derived-queries';
import { computeSchemaFingerprint } from './fingerprint';
import { prepareEditorSchemaRecords } from './overrides';
import { compilePropertyLookup } from './properties';
import {
  type CompiledEditorSchema,
  type CompiledSchemaRoot,
  type CompiledSchemaWrapperPlan,
  compileFailure,
  type EditorSchemaContributionRecord,
  sortedStrings,
} from './types';
import { isDerivedSchemaDefinition } from './validation';
import { getCompiledSchemaWrapperPlanKey } from './wrapper-plan';

const compileEditorSchemaInternal = (
  inputRecords: readonly EditorSchemaContributionRecord[],
  revision: number,
  elementIdMint?: ElementIdMint
): CompiledEditorSchema => {
  const elementStage = compileSchemaElementsAndPrograms(inputRecords, revision);
  const propertyStage = compileSchemaPropertiesAndElements(elementStage);
  const {
    compiledRecordSets,
    defaultPlans,
    definition,
    elementTypes,
    frozenPrograms,
    groupParents,
    mutableGroups,
    primaryProgram,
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
    propertyIdsByElement,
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

  const wrapperPlans = new Map<string, CompiledSchemaWrapperPlan>();

  for (const [programId, program] of frozenPrograms) {
    const emptyPlan = Object.freeze([]) as CompiledSchemaWrapperPlan;

    if (program.allowsText) {
      wrapperPlans.set(
        getCompiledSchemaWrapperPlanKey(programId, null),
        emptyPlan
      );
    }
    for (const type of program.allowedElementTypes) {
      wrapperPlans.set(
        getCompiledSchemaWrapperPlanKey(programId, type),
        emptyPlan
      );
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
  const elements = Object.freeze({
    allowedChildren: freezeMap(allowedChildren),
    allowedParents: freezeSetMap(allowedParents),
    byType: freezeMap(compiledElements),
    contentPrograms: freezeMap(frozenPrograms),
    defaultPlans: freezeMap(defaultPlans),
    groups: frozenGroups,
    textGroups: freezeSet(textGroups),
    wrapperPlans: freezeMap(wrapperPlans),
  });
  const identityMeta = isDerivedSchemaDefinition(definition)
    ? Object.freeze({ kind: 'derived' as const })
    : Object.freeze({
        id: definition.id,
        kind: 'named' as const,
        version: definition.version,
      });
  let cachedIdentity: EditorSchemaIdentity | undefined;
  const getIdentity = (): EditorSchemaIdentity => {
    if (cachedIdentity) return cachedIdentity;
    const fingerprint = computeSchemaFingerprint({
      elements: [...elements.byType].map(([type, element]) => ({
        behavior: declaredContractBehavior(element.behavior),
        content: element.content,
        contentRoots: [...element.contentRoots],
        construction: element.construction,
        groups: element.groups,
        slice: element.slice,
        ...(element.structure ? { structure: element.structure } : {}),
        type,
      })),
      groups: [...frozenGroups],
      primaryRootContent: primaryProgram,
      properties: compiledProperties,
      roots: [...frozenRoots].map(([name, root]) => ({
        content: root.content,
        name,
      })),
      storageRevision: 4,
      unknown: unknownPolicy,
    });
    cachedIdentity =
      identityMeta.kind === 'derived'
        ? Object.freeze({ fingerprint, kind: 'derived' as const })
        : Object.freeze({
            fingerprint,
            id: identityMeta.id,
            kind: 'named' as const,
            version: identityMeta.version,
          });

    return cachedIdentity;
  };

  for (const property of mutableProperties) {
    const refusal = property.lifecycle.unique
      ? retypeDropOf(
          { elements, unknown: unknownPolicy },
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

  return Object.freeze({
    diagnostics: Object.freeze([]),
    elementIdMint: mint,
    elements,
    getIdentity,
    identityMeta,
    primaryRoot: Object.freeze({
      content: getDefined(frozenPrograms.get('root')),
      name: null,
    }),
    properties: Object.freeze({
      byId: freezeMap(byId),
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
