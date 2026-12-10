import { cloneFrozen } from '../clone';
import { isEditorJsonValue } from '../value-codec';
import {
  declaredContractBehavior,
  readEditorSchemaIdentity,
} from './canonical';
import { computeSchemaFingerprint } from './fingerprint';
import { isPropertyValueKind } from './property-kind';
import { stripCompiledEditorSchemaRuntimeValidations } from './runtime-bindings';
import {
  targetCombinationIsSatisfiable,
  type TargetSchemaLookup,
} from './targets';
import {
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
  type CompiledSchemaContentRoot,
  type CompiledSchemaElement,
  type CompiledSchemaRoot,
  EDITOR_SCHEMA_CONTRACT_FORMAT,
  type EditorSchemaContract,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractContentRoot,
  type EditorSchemaContractElement,
  type EditorSchemaContractRoot,
  freezeSortedStrings,
  isSchemaVoidKind,
} from './types';

const mapEntries = <TValue, TResult>(
  source: ReadonlyMap<string, TValue>,
  map: (value: TValue) => TResult
) =>
  Object.freeze(
    [...source]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]): readonly [string, TResult] =>
        Object.freeze([key, map(value)])
      )
  );

const contractContentProgram = (
  program: CompiledSchemaContentProgram
): EditorSchemaContractContentProgram =>
  Object.freeze({
    allowedElementTypes: freezeSortedStrings(program.allowedElementTypes),
    allowsText: program.allowsText,
    allowsUnknownElements: program.allowsUnknownElements,
    defaultPlan: program.defaultPlan,
    max: program.max,
    min: program.min,
    ...(program.prefix ? { prefix: program.prefix } : {}),
    ...(program.remainder
      ? { remainder: contractContentProgram(program.remainder) }
      : {}),
  });

const contractContentRoot = (
  root: CompiledSchemaContentRoot
): EditorSchemaContractContentRoot =>
  Object.freeze({
    content: contractContentProgram(root.content),
    ownership: root.ownership,
    ...(root.structure ? { structure: root.structure } : {}),
  });

const contractSlicePolicy = ({
  endMatter,
  plainText,
  ...policy
}: CompiledSchemaElement['slice']) =>
  Object.freeze({
    ...policy,
    ...(endMatter ? { endMatter: true } : {}),
    ...(plainText ? { plainText: true } : {}),
  });

const contractElement = (
  element: CompiledSchemaElement
): EditorSchemaContractElement =>
  Object.freeze({
    behavior: declaredContractBehavior(element.behavior),
    content: element.content ? contractContentProgram(element.content) : null,
    contentRoots: mapEntries(element.contentRoots, contractContentRoot),
    construction: Object.freeze({
      materializedPropertyIds: freezeSortedStrings(
        element.construction.materializedPropertyIds
      ),
      propertyIds: freezeSortedStrings(element.construction.propertyIds),
    }),
    groups: freezeSortedStrings(element.groups),
    propertyIds: freezeSortedStrings(element.propertyIds),
    slice: contractSlicePolicy(element.slice),
    ...(element.structure ? { structure: element.structure } : {}),
    type: element.type,
  });

const contractRoot = (root: CompiledSchemaRoot): EditorSchemaContractRoot =>
  Object.freeze({
    content: contractContentProgram(root.content),
    name: root.name,
  });

const contractStringSets = (source: ReadonlyMap<string, ReadonlySet<string>>) =>
  mapEntries(source, freezeSortedStrings);

/** Serialize one compiled schema into deterministic validator-free JSON data. */
export const createEditorSchemaContract = (
  schema: CompiledEditorSchema
): EditorSchemaContract => {
  const structural = stripCompiledEditorSchemaRuntimeValidations(schema);
  const identity = structural.getIdentity();

  return cloneFrozen({
    elements: Object.freeze({
      byType: Object.freeze(
        [...structural.elements.byType.values()]
          .sort((left, right) => left.type.localeCompare(right.type))
          .map(contractElement)
      ),
      groups: contractStringSets(structural.elements.groups),
    }),
    fingerprint: identity.fingerprint,
    formatVersion: EDITOR_SCHEMA_CONTRACT_FORMAT,
    identity,
    primaryRoot: contractRoot(structural.primaryRoot),
    properties: Object.freeze({
      byId: Object.freeze(
        [...structural.properties.byId.values()].sort((left, right) =>
          left.id.localeCompare(right.id)
        )
      ),
      textAllowedByParentType: contractStringSets(
        structural.properties.textAllowedByParentType
      ),
    }),
    roots: Object.freeze(
      [...structural.roots.values()]
        .sort((left, right) =>
          (left.name ?? '').localeCompare(right.name ?? '')
        )
        .map(contractRoot)
    ),
    storageRevision: 4,
    unknown: structural.unknown,
  });
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
};

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  !Object.is(value, -0);

const hasOnlyKeys = (
  record: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>
) => Object.keys(record).every((key) => allowed.has(key));

const isContractJsonRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  isRecord(value) && isEditorJsonValue(value);

const TEXT_PLAN_KEYS = new Set(['kind']);
const ELEMENT_PLAN_KEYS = new Set(['kind', 'properties', 'type']);
const CONTENT_PROGRAM_KEYS = new Set([
  'allowedElementTypes',
  'allowsText',
  'allowsUnknownElements',
  'defaultPlan',
  'max',
  'min',
  'prefix',
  'remainder',
]);
const PREFIX_SLOT_KEYS = new Set(['properties', 'type']);
const CONTENT_ROOT_KEYS = new Set(['content', 'ownership', 'structure']);
const CONTENT_ROOT_STRUCTURE_KEYS = new Set(['kind']);
const BEHAVIOR_KEYS = new Set([
  'atom',
  'contentMarks',
  'inline',
  'isolating',
  'markableVoid',
  'object',
  'ownsExit',
  'readOnly',
  'selectable',
  'void',
  'voidKind',
]);
const STRUCTURE_PROPERTY_KEYS = new Set(['id', 'key', 'kind', 'placement']);
const OUTLINE_STRUCTURE_KEYS = new Set(['kind', 'level']);
const LIST_STRUCTURE_KEYS = new Set(['depth', 'kind', 'membership']);
const GRID_STRUCTURE_KEYS = new Set([
  'columnSizes',
  'columnSpan',
  'kind',
  'role',
  'rowSpan',
]);
const SLICE_KEYS = new Set([
  'endMatter',
  'plainText',
  'preserveContext',
  'replaceWhenCovered',
]);
const CONSTRUCTION_KEYS = new Set(['materializedPropertyIds', 'propertyIds']);
const ELEMENT_KEYS = new Set([
  'behavior',
  'content',
  'contentRoots',
  'construction',
  'groups',
  'propertyIds',
  'slice',
  'structure',
  'type',
]);
const ROOT_KEYS = new Set(['content', 'name']);
const TARGET_LOGICAL_KEYS = new Set(['kind', 'targets']);
const TARGET_GROUP_KEYS = new Set(['group', 'kind']);
const TARGET_WRAPPER_KEYS = new Set(['kind', 'target']);
const TARGET_ROOT_KEYS = new Set(['kind', 'root']);
const TARGET_TYPE_KEYS = new Set(['kind', 'type']);
const TARGET_TYPES_KEYS = new Set(['kind', 'types']);
const DESCRIPTOR_KEYS = new Set([
  'default',
  'generated',
  'item',
  'kind',
  'omitDefault',
  'required',
  'validationVersion',
  'values',
]);
const PREFIX_KEY_KEYS = new Set(['kind', 'prefix']);
const LIFECYCLE_KEYS = new Set([
  'copy',
  'expand',
  'inclusive',
  'landing',
  'split',
  'typeChange',
  'unique',
]);
const REFERENCES_KEYS = new Set(['key']);
const PROPERTY_KEYS = new Set([
  'descriptor',
  'exclusiveGroupIds',
  'id',
  'key',
  'lifecycle',
  'merge',
  'owner',
  'placement',
  'references',
  'role',
  'target',
]);
const ELEMENTS_SECTION_KEYS = new Set(['byType', 'groups']);
const PROPERTIES_SECTION_KEYS = new Set(['byId', 'textAllowedByParentType']);
const V2_CONTRACT_KEYS = new Set([
  'elements',
  'fingerprint',
  'formatVersion',
  'identity',
  'primaryRoot',
  'properties',
  'roots',
  'storageRevision',
  'unknown',
]);

const isDenseArray = (
  value: unknown,
  predicate: (item: unknown) => boolean
): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;

  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !predicate(value[index])) return false;
  }

  return true;
};

const isStringArray = (value: unknown): value is readonly string[] =>
  isDenseArray(value, (item) => typeof item === 'string');

const isContractEntryArray = (
  value: unknown,
  isValue: (value: unknown) => boolean
) =>
  isDenseArray(
    value,
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      Object.hasOwn(entry, 0) &&
      Object.hasOwn(entry, 1) &&
      typeof entry[0] === 'string' &&
      isValue(entry[1])
  );

const isContractConstructionPlan = (value: unknown) =>
  isRecord(value) &&
  ((value.kind === 'text' && hasOnlyKeys(value, TEXT_PLAN_KEYS)) ||
    (value.kind === 'element' &&
      hasOnlyKeys(value, ELEMENT_PLAN_KEYS) &&
      typeof value.type === 'string' &&
      (value.properties === undefined ||
        isContractJsonRecord(value.properties))));

const isContractContentProgram = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    !isRecord(value) ||
    seen.has(value) ||
    !hasOnlyKeys(value, CONTENT_PROGRAM_KEYS)
  ) {
    return false;
  }
  seen.add(value);
  const valid =
    isStringArray(value.allowedElementTypes) &&
    typeof value.allowsText === 'boolean' &&
    typeof value.allowsUnknownElements === 'boolean' &&
    (value.defaultPlan === null ||
      isContractConstructionPlan(value.defaultPlan)) &&
    isNonNegativeInteger(value.min) &&
    (value.max === null ||
      (isNonNegativeInteger(value.max) && value.max >= value.min)) &&
    (value.prefix === undefined ||
      (Array.isArray(value.prefix) &&
        value.prefix.length > 0 &&
        isDenseArray(
          value.prefix,
          (slot) =>
            isRecord(slot) &&
            hasOnlyKeys(slot, PREFIX_SLOT_KEYS) &&
            typeof slot.type === 'string' &&
            isContractJsonRecord(slot.properties)
        ) &&
        isContractContentProgram(value.remainder, seen))) &&
    (value.prefix !== undefined || value.remainder === undefined);

  seen.delete(value);

  return valid;
};

const isContractContentRoot = (value: unknown) =>
  isRecord(value) &&
  hasOnlyKeys(value, CONTENT_ROOT_KEYS) &&
  isContractContentProgram(value.content) &&
  (value.ownership === 'exclusive' || value.ownership === 'shared') &&
  (value.structure === undefined ||
    (isRecord(value.structure) &&
      hasOnlyKeys(value.structure, CONTENT_ROOT_STRUCTURE_KEYS) &&
      value.structure.kind === 'set'));

const isContractElementBehavior = (value: unknown) =>
  isRecord(value) &&
  hasOnlyKeys(value, BEHAVIOR_KEYS) &&
  [
    'atom',
    'inline',
    'isolating',
    'markableVoid',
    'object',
    'readOnly',
    'selectable',
    'void',
  ].every((key) => typeof value[key] === 'boolean') &&
  (value.contentMarks === undefined || value.contentMarks === false) &&
  (value.ownsExit === undefined || value.ownsExit === true) &&
  (value.voidKind === null || isSchemaVoidKind(value.voidKind));

const isContractStructureProperty = (value: unknown) =>
  isRecord(value) &&
  hasOnlyKeys(value, STRUCTURE_PROPERTY_KEYS) &&
  typeof value.id === 'string' &&
  typeof value.key === 'string' &&
  value.kind === 'schema-property' &&
  value.placement === 'element';

const isContractElementStructure = (value: unknown) => {
  if (!isRecord(value)) return false;

  switch (value.kind) {
    case 'outline': {
      return (
        hasOnlyKeys(value, OUTLINE_STRUCTURE_KEYS) &&
        isContractStructureProperty(value.level)
      );
    }
    case 'list': {
      return (
        hasOnlyKeys(value, LIST_STRUCTURE_KEYS) &&
        isContractStructureProperty(value.depth) &&
        (value.membership === null ||
          isContractStructureProperty(value.membership))
      );
    }
    case 'grid': {
      return (
        hasOnlyKeys(value, GRID_STRUCTURE_KEYS) &&
        (value.role === 'cell' ||
          value.role === 'grid' ||
          value.role === 'row') &&
        (value.columnSizes === undefined ||
          value.columnSizes === null ||
          isContractStructureProperty(value.columnSizes)) &&
        (value.columnSpan === null ||
          isContractStructureProperty(value.columnSpan)) &&
        (value.rowSpan === null || isContractStructureProperty(value.rowSpan))
      );
    }
    default: {
      return false;
    }
  }
};

const isContractElement = (value: unknown) =>
  isRecord(value) &&
  hasOnlyKeys(value, ELEMENT_KEYS) &&
  typeof value.type === 'string' &&
  isContractElementBehavior(value.behavior) &&
  (value.content === null || isContractContentProgram(value.content)) &&
  isContractEntryArray(value.contentRoots, isContractContentRoot) &&
  isRecord(value.construction) &&
  hasOnlyKeys(value.construction, CONSTRUCTION_KEYS) &&
  isStringArray(value.construction.materializedPropertyIds) &&
  isStringArray(value.construction.propertyIds) &&
  isStringArray(value.groups) &&
  isStringArray(value.propertyIds) &&
  isRecord(value.slice) &&
  hasOnlyKeys(value.slice, SLICE_KEYS) &&
  (value.slice.endMatter === undefined ||
    typeof value.slice.endMatter === 'boolean') &&
  (value.slice.plainText === undefined ||
    typeof value.slice.plainText === 'boolean') &&
  typeof value.slice.preserveContext === 'boolean' &&
  typeof value.slice.replaceWhenCovered === 'boolean' &&
  (value.structure === undefined ||
    isContractElementStructure(value.structure));

const isContractRoot = (value: unknown, requirePrimary = false) =>
  isRecord(value) &&
  hasOnlyKeys(value, ROOT_KEYS) &&
  (requirePrimary
    ? value.name === null
    : value.name === null || typeof value.name === 'string') &&
  isContractContentProgram(value.content);

const isContractTarget = (
  value: unknown,
  seen = new WeakSet<object>(),
  budget = { remaining: 256 }
): boolean => {
  if (!isRecord(value) || seen.has(value) || budget.remaining <= 0) {
    return false;
  }
  budget.remaining -= 1;
  seen.add(value);
  let valid: boolean;

  switch (value.kind) {
    case 'and':
    case 'or': {
      valid =
        hasOnlyKeys(value, TARGET_LOGICAL_KEYS) &&
        isDenseArray(value.targets, (item) =>
          isContractTarget(item, seen, budget)
        );
      break;
    }
    case 'group': {
      valid =
        hasOnlyKeys(value, TARGET_GROUP_KEYS) &&
        typeof value.group === 'string';
      break;
    }
    case 'not':
    case 'parent': {
      valid =
        hasOnlyKeys(value, TARGET_WRAPPER_KEYS) &&
        isContractTarget(value.target, seen, budget);
      break;
    }
    case 'root': {
      valid =
        hasOnlyKeys(value, TARGET_ROOT_KEYS) &&
        (value.root === null || typeof value.root === 'string');
      break;
    }
    case 'type': {
      valid =
        hasOnlyKeys(value, TARGET_TYPE_KEYS) && typeof value.type === 'string';
      break;
    }
    case 'types': {
      valid =
        hasOnlyKeys(value, TARGET_TYPES_KEYS) && isStringArray(value.types);
      break;
    }
    default: {
      seen.delete(value);

      return false;
    }
  }

  seen.delete(value);

  return valid;
};

const isContractDescriptor = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    !isRecord(value) ||
    seen.has(value) ||
    !hasOnlyKeys(value, DESCRIPTOR_KEYS) ||
    !isPropertyValueKind(value.kind) ||
    typeof value.omitDefault !== 'boolean' ||
    typeof value.required !== 'boolean'
  ) {
    return false;
  }
  seen.add(value);
  if (Object.hasOwn(value, 'default') && !isEditorJsonValue(value.default)) {
    seen.delete(value);

    return false;
  }
  if (value.generated !== undefined && value.generated !== true) {
    seen.delete(value);

    return false;
  }
  const hasDefault = Object.hasOwn(value, 'default');

  if (value.required && (hasDefault || value.omitDefault)) {
    seen.delete(value);

    return false;
  }
  if (value.generated && (hasDefault || value.omitDefault || value.required)) {
    seen.delete(value);

    return false;
  }
  if (
    value.validationVersion !== undefined &&
    (!isNonNegativeInteger(value.validationVersion) ||
      value.validationVersion < 1)
  ) {
    seen.delete(value);

    return false;
  }
  if (value.kind === 'enum') {
    if (!isStringArray(value.values)) {
      seen.delete(value);

      return false;
    }
  } else if (Object.hasOwn(value, 'values')) {
    seen.delete(value);

    return false;
  }
  if (value.kind === 'set') {
    if (!isContractDescriptor(value.item, seen)) {
      seen.delete(value);

      return false;
    }
  } else if (Object.hasOwn(value, 'item')) {
    seen.delete(value);

    return false;
  }
  seen.delete(value);

  return true;
};

const isContractExpand = (value: unknown) =>
  value === undefined ||
  value === 'after' ||
  value === 'before' ||
  value === 'both' ||
  value === 'none';

const isContractLanding = (value: unknown) =>
  value === undefined || value === 'adopt' || value === 'rebase';

const isContractUnique = (value: unknown) =>
  value === undefined || value === true;

const isContractProperty = (value: unknown) =>
  isRecord(value) &&
  hasOnlyKeys(value, PROPERTY_KEYS) &&
  isContractDescriptor(value.descriptor) &&
  isStringArray(value.exclusiveGroupIds) &&
  typeof value.id === 'string' &&
  (typeof value.key === 'string' ||
    (isRecord(value.key) &&
      hasOnlyKeys(value.key, PREFIX_KEY_KEYS) &&
      value.key.kind === 'prefix' &&
      typeof value.key.prefix === 'string')) &&
  isRecord(value.lifecycle) &&
  hasOnlyKeys(value.lifecycle, LIFECYCLE_KEYS) &&
  (value.lifecycle.copy === 'drop' || value.lifecycle.copy === 'preserve') &&
  isContractExpand(value.lifecycle.expand) &&
  (value.lifecycle.inclusive === null ||
    typeof value.lifecycle.inclusive === 'boolean') &&
  isContractLanding(value.lifecycle.landing) &&
  (value.lifecycle.split === 'drop' || value.lifecycle.split === 'preserve') &&
  (value.lifecycle.typeChange === 'drop' ||
    value.lifecycle.typeChange === 'preserve-if-allowed') &&
  isContractUnique(value.lifecycle.unique) &&
  (value.merge === 'replace' || value.merge === 'set') &&
  typeof value.owner === 'string' &&
  (value.placement === 'element' || value.placement === 'text') &&
  (value.references === undefined ||
    (value.placement === 'element' &&
      isRecord(value.references) &&
      hasOnlyKeys(value.references, REFERENCES_KEYS) &&
      typeof value.references.key === 'string')) &&
  (value.role === 'content' || value.role === 'metadata') &&
  (value.target === null || isContractTarget(value.target));

const isEditorSchemaContractCoreShape = (value: Record<string, unknown>) => {
  const { elements } = value;
  const { properties } = value;
  const isV2 = value.formatVersion === EDITOR_SCHEMA_CONTRACT_FORMAT;

  return (
    (!isV2 || hasOnlyKeys(value, V2_CONTRACT_KEYS)) &&
    isRecord(elements) &&
    (!isV2 || hasOnlyKeys(elements, ELEMENTS_SECTION_KEYS)) &&
    isDenseArray(elements.byType, isContractElement) &&
    isContractEntryArray(elements.groups, isStringArray) &&
    isRecord(properties) &&
    (!isV2 || hasOnlyKeys(properties, PROPERTIES_SECTION_KEYS)) &&
    isDenseArray(properties.byId, isContractProperty) &&
    isContractEntryArray(properties.textAllowedByParentType, isStringArray) &&
    isContractRoot(value.primaryRoot, true) &&
    isDenseArray(value.roots, (root) => isContractRoot(root)) &&
    (value.storageRevision === undefined ||
      value.storageRevision === 1 ||
      value.storageRevision === 2 ||
      value.storageRevision === 3 ||
      value.storageRevision === 4)
  );
};

const sameStringArray = (left: readonly string[], right: readonly string[]) => {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (!Object.hasOwn(left, index) || left[index] !== right[index]) {
      return false;
    }
  }

  return true;
};

const derivedTablesMatchContract = (contract: EditorSchemaContract) => {
  const elementsByType = new Map<string, EditorSchemaContractElement>();

  for (const element of contract.elements.byType) {
    if (elementsByType.has(element.type)) return false;
    elementsByType.set(element.type, element);
  }

  const groups = new Map<string, ReadonlySet<string>>();

  for (const [name, members] of contract.elements.groups) {
    if (groups.has(name)) return false;
    const memberSet = new Set<string>();

    for (const member of members) {
      if (!elementsByType.has(member)) return false;
      memberSet.add(member);
    }
    groups.set(name, memberSet);
  }

  const roots = new Map<string, EditorSchemaContractRoot>();

  for (const root of contract.roots) {
    if (root.name === null || roots.has(root.name)) return false;
    roots.set(root.name, root);
  }

  const seenPropertyIds = new Set<string>();

  for (const property of contract.properties.byId) {
    if (seenPropertyIds.has(property.id)) return false;
    seenPropertyIds.add(property.id);
  }

  const elementTypes = [...elementsByType.keys()];
  const propertyIdsByElement = new Map<string, Set<string>>(
    elementTypes.map((type) => [type, new Set()])
  );
  const textIdsByParent = new Map<string, Set<string>>(
    elementTypes.map((type) => [type, new Set()])
  );
  const targetSchema: TargetSchemaLookup = {
    elements: { byType: elementsByType, groups },
    roots,
    unknown: contract.unknown,
  };
  const targetSatisfiabilityCache = new Map<string, boolean>();

  for (const property of contract.properties.byId) {
    const destination =
      property.placement === 'element' ? propertyIdsByElement : textIdsByParent;
    const excludesContentMarks = (type: string) =>
      property.placement === 'text' &&
      property.role === 'content' &&
      elementsByType.get(type)?.behavior.contentMarks === false;
    const { target } = property;
    const directTypes = !target
      ? elementTypes
      : target.kind === 'type'
        ? [target.type]
        : target.kind === 'types'
          ? target.types
          : target.kind === 'group'
            ? [...(groups.get(target.group) ?? [])]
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
        destination.get(type)?.add(property.id);
      }
    }
  }

  for (const element of contract.elements.byType) {
    const expectedIds = freezeSortedStrings(
      propertyIdsByElement.get(element.type) ?? []
    );

    if (!sameStringArray(element.propertyIds, expectedIds)) return false;
  }

  const expectedTextAllowed = contractStringSets(textIdsByParent);

  if (
    contract.properties.textAllowedByParentType.length !==
    expectedTextAllowed.length
  ) {
    return false;
  }

  return contract.properties.textAllowedByParentType.every(
    ([type, ids], index) =>
      type === expectedTextAllowed[index][0] &&
      sameStringArray(ids, expectedTextAllowed[index][1])
  );
};

const editorSchemaContractFingerprint = (contract: EditorSchemaContract) =>
  computeSchemaFingerprint({
    elements: contract.elements.byType,
    groups: contract.elements.groups,
    primaryRootContent: contract.primaryRoot.content,
    properties: contract.properties.byId,
    roots: contract.roots,
    ...(contract.storageRevision === undefined
      ? {}
      : { storageRevision: contract.storageRevision }),
    unknown: contract.unknown,
  });

/**
 * Strictly recognize a generated schema contract (v2, or historical v1 for
 * migrations) and verify its semantic fingerprint before use.
 */
export const readEditorSchemaContract = (
  value: unknown
): EditorSchemaContract | undefined => {
  try {
    if (!isRecord(value)) return undefined;
    if (
      value.formatVersion !== EDITOR_SCHEMA_CONTRACT_FORMAT &&
      value.formatVersion !== 1
    ) {
      return undefined;
    }
    if (
      typeof value.fingerprint !== 'string' ||
      value.fingerprint.length === 0
    ) {
      return undefined;
    }
    const identity = readEditorSchemaIdentity(value.identity);

    if (!identity || identity.fingerprint !== value.fingerprint) {
      return undefined;
    }
    if (
      value.unknown !== 'preserve' &&
      value.unknown !== 'preserve-remote' &&
      value.unknown !== 'reject'
    ) {
      return undefined;
    }
    if (
      value.formatVersion === 1 &&
      (!isRecord(value.vocabulary) ||
        !Array.isArray(value.diagnostics) ||
        !isNonNegativeInteger(value.revision))
    ) {
      return undefined;
    }
    if (!isEditorSchemaContractCoreShape(value)) return undefined;

    const rawElements = value.elements as EditorSchemaContract['elements'];
    const rawProperties =
      value.properties as EditorSchemaContract['properties'];
    const normalized: EditorSchemaContract = cloneFrozen({
      elements: Object.freeze({
        byType: rawElements.byType,
        groups: rawElements.groups,
      }),
      fingerprint: value.fingerprint,
      formatVersion: EDITOR_SCHEMA_CONTRACT_FORMAT,
      identity,
      primaryRoot: value.primaryRoot as EditorSchemaContractRoot,
      properties: Object.freeze({
        byId: rawProperties.byId,
        textAllowedByParentType: rawProperties.textAllowedByParentType,
      }),
      roots: value.roots as readonly EditorSchemaContractRoot[],
      ...(value.storageRevision === undefined
        ? {}
        : {
            storageRevision: value.storageRevision as 1 | 2 | 3 | 4,
          }),
      unknown: value.unknown,
    });

    if (
      editorSchemaContractFingerprint(normalized) !== normalized.fingerprint ||
      !derivedTablesMatchContract(normalized)
    ) {
      return undefined;
    }

    return normalized;
  } catch {
    return undefined;
  }
};
