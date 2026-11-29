import type { EditorJsonValue } from '../interfaces/json';
import type {
  EditorSchemaDerivedDefinition,
  EditorSchemaDefinition,
  EditorSchemaDeclaration,
  EditorSchemaDelta,
  EditorSchemaIdentity,
  EditorSchemaElementStructure,
  EditorSchemaUnknownPolicy,
  PropertyValueDescriptor,
  PropertyValueKind,
  SchemaContent,
  SchemaContentRoot,
  SchemaContentRootContribution,
  SchemaContentRootInput,
  SchemaContentRootOwnership,
  SchemaContentRootStructure,
  SchemaContentRule,
  SchemaElement,
  SchemaElementTarget,
  SchemaElementProperty,
  SchemaProperty,
  SchemaPropertyKey,
  SchemaPropertyLandingPolicy,
  SchemaRecordSet,
  SchemaTarget,
} from '../interfaces/schema';
import { failInvariant } from '../internal/fail-invariant';
import { getDefined } from '../internal/get-defined';
import { isDocumentRootKey } from './change/document-change';
import { jsonEqual } from './change/json';
import { cloneFrozen } from './clone';
import { readSchemaIdentity } from './document-shape';
import type { ContentRootSlots } from './identity-owner';
import { profileCoreDuration } from './profiling';
import {
  createElementIdMint,
  createReservedElementIdProperty,
  type ElementIdMint,
} from './reserved-element-id';
import { countCoreWork } from './work';

const BUILT_IN_GROUPS = [
  'all',
  'block',
  'element',
  'inline',
  'text',
  'textBlock',
] as const;
const BUILT_IN_GROUP_SET = new Set<string>(BUILT_IN_GROUPS);
const COMPLETE_SCHEMA_COMMON_FIELDS = ['root'] as const;
const COMPLETE_SCHEMA_LINEAGE_FIELDS = ['id', 'version'] as const;
const COMPLETE_SCHEMA_FIELDS = [
  ...COMPLETE_SCHEMA_COMMON_FIELDS,
  ...COMPLETE_SCHEMA_LINEAGE_FIELDS,
] as const;
const RESERVED_PRIMARY_ROOT = 'main';
const RESERVED_PROPERTY_KEYS = new Set([
  '__proto__',
  'children',
  'constructor',
  'prototype',
  'text',
  'type',
]);
const UNKNOWN_TYPE = '\u0000unknown-schema-type';

const DEFAULT_DERIVED_EDITOR_SCHEMA: EditorSchemaDefinition = Object.freeze({
  elements: Object.freeze({
    paragraph: Object.freeze({
      content: Object.freeze({
        allowed: Object.freeze({ kind: 'text' as const }),
        default: 'text' as const,
        min: 1,
      }),
    }),
  }),
  root: Object.freeze({
    allowed: Object.freeze({ kind: 'open-blocks' as const }),
    default: Object.freeze({ type: 'paragraph' }),
  }),
  unknown: 'preserve' as const,
});

const DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD: Readonly<{
  contribution: EditorSchemaDeclaration;
  pluginName: string;
}> = Object.freeze({
  contribution: DEFAULT_DERIVED_EDITOR_SCHEMA,
  pluginName: 'core:derived-base-schema',
});

const isCompleteSchemaDeclaration = (
  declaration: EditorSchemaDeclaration
): declaration is EditorSchemaDefinition => Object.hasOwn(declaration, 'root');

const isDerivedSchemaDefinition = (
  definition: EditorSchemaDefinition
): definition is EditorSchemaDerivedDefinition =>
  !Object.hasOwn(definition, 'id') && !Object.hasOwn(definition, 'version');

const createDerivedBaseSchemaRecord = (
  explicitRecords: readonly EditorSchemaContributionRecord[]
): EditorSchemaContributionRecord => {
  const ownsParagraph = explicitRecords.some(({ contribution }) =>
    Object.hasOwn(contribution.elements ?? {}, 'paragraph')
  );

  if (!ownsParagraph) {
    const inlineTypes = [
      ...new Set(
        explicitRecords.flatMap(({ contribution }) =>
          Object.entries(contribution.elements ?? {})
            .filter(
              ([, element]) =>
                element.inline === true || isInlineVoid(element.void)
            )
            .map(([type]) => type)
        )
      ),
    ].sort((left, right) => left.localeCompare(right));

    if (inlineTypes.length === 0) return DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD;

    return Object.freeze({
      contribution: Object.freeze({
        ...DEFAULT_DERIVED_EDITOR_SCHEMA,
        elements: Object.freeze({
          paragraph: Object.freeze({
            content: Object.freeze({
              allowed: Object.freeze({
                kind: 'any' as const,
                rules: Object.freeze([
                  Object.freeze({ kind: 'text' as const }),
                  Object.freeze({
                    kind: 'types' as const,
                    types: Object.freeze(inlineTypes),
                  }),
                ]),
              }),
              default: 'text' as const,
              min: 1,
            }),
          }),
        }),
      }),
      pluginName: DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD.pluginName,
    });
  }

  const ownsInlineParagraph = explicitRecords.some(({ contribution }) => {
    const paragraph = contribution.elements?.paragraph;

    return (
      paragraph !== undefined &&
      (paragraph.inline === true || isInlineVoid(paragraph.void))
    );
  });

  return Object.freeze({
    contribution: Object.freeze({
      ...DEFAULT_DERIVED_EDITOR_SCHEMA,
      elements: Object.freeze({}),
      ...(ownsInlineParagraph
        ? {
            root: Object.freeze({
              allowed: Object.freeze({ kind: 'open-blocks' as const }),
            }),
          }
        : {}),
    }),
    pluginName: DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD.pluginName,
  });
};

export type EditorSchemaContributionRecord = Readonly<{
  contribution: EditorSchemaDeclaration;
  pluginName: string;
}>;

/**
 * Exact equality for schema identities, including absent metadata.
 *
 * @internal
 */
export const areEditorSchemaIdentitiesEqual = (
  left: EditorSchemaIdentity | null,
  right: EditorSchemaIdentity | null
) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.kind === right.kind &&
    left.fingerprint === right.fingerprint &&
    (left.kind === 'derived' ||
      (right.kind === 'named' &&
        left.id === right.id &&
        left.version === right.version)));

const refuseSchemaIdentity = (): never => {
  throw new TypeError('Not a schema identity.');
};

/** @internal */
export const readEditorSchemaIdentity = (
  value: unknown
): EditorSchemaIdentity | undefined => {
  try {
    return readSchemaIdentity(value, refuseSchemaIdentity, 'schema');
  } catch {
    return undefined;
  }
};

export type EditorSchemaDiagnostic = Readonly<{
  code: string;
  plugins: readonly string[];
  message: string;
  path: string;
}>;

export class EditorSchemaCompileError extends Error {
  readonly diagnostics: readonly EditorSchemaDiagnostic[];

  constructor(diagnostics: readonly EditorSchemaDiagnostic[]) {
    const sorted = [...diagnostics].sort(
      (left, right) =>
        left.path.localeCompare(right.path) ||
        left.code.localeCompare(right.code) ||
        left.message.localeCompare(right.message) ||
        left.plugins.join('\u0000').localeCompare(right.plugins.join('\u0000'))
    );

    super(sorted.map(({ message }) => message).join('\n'));
    this.name = 'EditorSchemaCompileError';
    this.diagnostics = Object.freeze(
      sorted.map((diagnostic) =>
        Object.freeze({
          ...diagnostic,
          plugins: Object.freeze([...new Set(diagnostic.plugins)].sort()),
        })
      )
    );
  }
}

export type CompiledSchemaConstructionPlan =
  | Readonly<{
      kind: 'element';
      properties?: Readonly<Record<string, EditorJsonValue>>;
      type: string;
    }>
  | Readonly<{ kind: 'text' }>;

export type CompiledSchemaContentPrefixSlot = Readonly<{
  properties: Readonly<Record<string, EditorJsonValue>>;
  type: string;
}>;

type CompiledSchemaWrapperPlan = readonly string[];

export type CompiledSchemaContentProgram = Readonly<{
  allowedElementTypes: ReadonlySet<string>;
  allowsText: boolean;
  allowsUnknownElements: boolean;
  defaultPlan: CompiledSchemaConstructionPlan | null;
  max: number | null;
  min: number;
  prefix?: readonly CompiledSchemaContentPrefixSlot[];
  remainder?: CompiledSchemaContentProgram;
}>;

type CompiledSchemaContentRoot = Readonly<{
  content: CompiledSchemaContentProgram;
  ownership: SchemaContentRootOwnership;
  structure: SchemaContentRootStructure | null;
}>;

type CompiledSchemaElementBehavior = Readonly<{
  atom: boolean;
  contentMarks: boolean;
  inline: boolean;
  isolating: boolean;
  markableVoid: boolean;
  object: boolean;
  ownsExit: boolean;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
  voidKind: SchemaElement['void'] | null;
}>;

export type CompiledSchemaElement = Readonly<{
  behavior: CompiledSchemaElementBehavior;
  content: CompiledSchemaContentProgram | null;
  contentRoots: ReadonlyMap<string, CompiledSchemaContentRoot>;
  construction: Readonly<{
    materializedPropertyIds: ReadonlySet<string>;
    propertyIds: ReadonlySet<string>;
  }>;
  groups: ReadonlySet<string>;
  propertyIds: ReadonlySet<string>;
  slice: Readonly<{
    endMatter: boolean;
    plainText: boolean;
    preserveContext: boolean;
    replaceWhenCovered: boolean;
  }>;
  structure: EditorSchemaElementStructure | null;
  type: string;
}>;

type CompiledSchemaRoot = Readonly<{
  content: CompiledSchemaContentProgram;
  name: string | null;
}>;

type CompiledSchemaRecordSet = Readonly<{
  history: 'retain' | 'undo';
  namedBy?: SchemaRecordSet['namedBy'];
}>;

type StructuralCompiledSchemaRecordSet = Readonly<{
  history: 'retain' | 'undo';
  namedBy?: Readonly<{ set: string }>;
}>;

export type CompiledSchemaPropertyMergeStrategy = 'replace' | 'set';

type DeclaredPropertyReferences = NonNullable<
  SchemaElementProperty['references']
>;

type CompiledPropertyReferences = Readonly<{
  key: string;
  map: (
    value: EditorJsonValue,
    renamed: (name: string) => string | undefined
  ) => EditorJsonValue;
}>;

export type CompiledSchemaProperty = Readonly<{
  descriptor: PropertyValueDescriptor;
  exclusiveGroupIds: readonly string[];
  id: string;
  key: SchemaPropertyKey;
  lifecycle: Readonly<{
    copy: 'drop' | 'preserve';
    inclusive: boolean | null;
    landing?: Exclude<SchemaPropertyLandingPolicy, 'preserve'>;
    split: 'drop' | 'preserve';
    typeChange: 'drop' | 'preserve-if-allowed';
    /** Present only when declared, so a schema without it keeps its fingerprint. */
    unique?: true;
  }>;
  merge: CompiledSchemaPropertyMergeStrategy;
  owner: string;
  placement: 'element' | 'text';
  references?: CompiledPropertyReferences;
  role: 'content' | 'metadata';
  target: SchemaTarget | null;
}>;

export type CompiledSchemaPropertyKeyPrefix = Readonly<{
  prefix: string;
  propertyIds: readonly string[];
}>;

type CompiledSchemaPropertyLookup = Readonly<{
  exact: ReadonlyMap<string, readonly string[]>;
  prefixes: readonly CompiledSchemaPropertyKeyPrefix[];
}>;

export type CompiledSchemaVocabulary = Readonly<{
  elementTypes: readonly string[];
  groupNames: readonly string[];
  propertyIds: readonly string[];
  rootNames: readonly string[];
}>;

export type CompiledEditorSchema = Readonly<{
  diagnostics: readonly EditorSchemaDiagnostic[];
  elementIdMint: ElementIdMint;
  elements: Readonly<{
    allowedChildren: ReadonlyMap<string, ReadonlySet<string>>;
    allowedParents: ReadonlyMap<string, ReadonlySet<string>>;
    byType: ReadonlyMap<string, CompiledSchemaElement>;
    contentPrograms: ReadonlyMap<string, CompiledSchemaContentProgram>;
    defaultPlans: ReadonlyMap<string, CompiledSchemaConstructionPlan>;
    groups: ReadonlyMap<string, ReadonlySet<string>>;
    textGroups: ReadonlySet<string>;
    wrapperPlans: ReadonlyMap<string, CompiledSchemaWrapperPlan>;
  }>;
  everyElementHasId: boolean;
  identity: EditorSchemaIdentity;
  primaryRoot: CompiledSchemaRoot;
  properties: Readonly<{
    byId: ReadonlyMap<string, CompiledSchemaProperty>;
    conflictsByPropertyId: ReadonlyMap<string, ReadonlySet<string>>;
    elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
    lifecycle: ReadonlyMap<string, CompiledSchemaProperty['lifecycle']>;
    lookup: Readonly<{
      element: CompiledSchemaPropertyLookup;
      text: CompiledSchemaPropertyLookup;
    }>;
    mergeStrategies: ReadonlyMap<string, CompiledSchemaPropertyMergeStrategy>;
    membersByExclusiveGroup: ReadonlyMap<string, ReadonlySet<string>>;
    textAllowedByParentType: ReadonlyMap<string, ReadonlySet<string>>;
  }>;
  /** Record sets stay out of the identity, so declaring one never changes it. */
  recordSets: ReadonlyMap<string, CompiledSchemaRecordSet>;
  reservedElementId: CompiledSchemaProperty | null;
  revision: number;
  roots: ReadonlyMap<string, CompiledSchemaRoot>;
  unknown: EditorSchemaUnknownPolicy;
  vocabulary: CompiledSchemaVocabulary;
}>;

type StructuralPropertyValueDescriptor = Readonly<{
  default?: unknown;
  generated?: true;
  item?: StructuralPropertyValueDescriptor;
  kind: PropertyValueKind;
  omitDefault: boolean;
  required: boolean;
  validationVersion?: number;
  values?: readonly string[];
}>;

export type StructuralCompiledSchemaProperty = Omit<
  CompiledSchemaProperty,
  'descriptor' | 'references'
> &
  Readonly<{
    descriptor: StructuralPropertyValueDescriptor;
    references?: Readonly<{ key: string }>;
  }>;

/** Structural cache payload with no live validator or record-set closure. */
export type StructuralCompiledEditorSchema = Omit<
  CompiledEditorSchema,
  'elementIdMint' | 'properties' | 'recordSets' | 'reservedElementId'
> &
  Readonly<{
    properties: Omit<CompiledEditorSchema['properties'], 'byId'> &
      Readonly<{
        byId: ReadonlyMap<string, StructuralCompiledSchemaProperty>;
      }>;
    recordSets: ReadonlyMap<string, StructuralCompiledSchemaRecordSet>;
  }>;

export type CompiledSchemaTargetContext = Readonly<{
  /** Immediate parent first. */
  ancestors?: readonly string[];
  /** `null` addresses the implicit primary root. */
  root: string | null;
  type: string;
}>;

const getCompiledSchemaWrapperPlanKey = (
  parentProgramId: string,
  childType: string | null
) => `${parentProgramId}\u0000${childType ?? '\u0000text'}`;

const COMPILED_WRAPPER_PLAN_CACHE = new WeakMap<
  CompiledSchemaContentProgram,
  Map<string, CompiledSchemaWrapperPlan | null>
>();

const SCHEMA_REQUIRED_PARENT_DEPTH = new WeakMap<
  CompiledEditorSchema,
  number
>();

const targetParentDepth = (target: SchemaTarget | null): number => {
  if (!target) return 0;
  if (target.kind === 'parent') return 1 + targetParentDepth(target.target);
  if (target.kind === 'not') return targetParentDepth(target.target);
  if (target.kind === 'and' || target.kind === 'or') {
    let max = 0;

    for (const item of target.targets) {
      const depth = targetParentDepth(item);

      if (depth > max) max = depth;
    }

    return max;
  }

  return 0;
};

const requiredPropertyParentDepth = (schema: CompiledEditorSchema): number => {
  const cached = SCHEMA_REQUIRED_PARENT_DEPTH.get(schema);

  if (cached !== undefined) return cached;

  let max = 0;

  for (const property of schema.properties.byId.values()) {
    if (!property.descriptor.required) continue;
    const depth = targetParentDepth(property.target);

    if (depth > max) max = depth;
  }
  SCHEMA_REQUIRED_PARENT_DEPTH.set(schema, max);

  return max;
};

type EffectiveWrapperContent = Readonly<{
  allowedElementTypes: ReadonlySet<string>;
  allowsText: boolean;
  allowsUnknownElements: boolean;
  defaultPlan: CompiledSchemaConstructionPlan | null;
  prefix?: readonly CompiledSchemaContentPrefixSlot[];
}>;

const effectiveWrapperContent = (
  program: CompiledSchemaContentProgram,
  remainderOnly: boolean
): EffectiveWrapperContent | null => {
  if (remainderOnly) {
    const rest = program.remainder;

    if (!rest || rest.max === 0) return null;

    return rest;
  }
  if (program.max === 0) return null;
  if (program.prefix && program.remainder) {
    if (program.remainder.max === 0) {
      return {
        allowedElementTypes: new Set(program.prefix.map(({ type }) => type)),
        allowsText: false,
        allowsUnknownElements: false,
        defaultPlan: null,
        prefix: program.prefix,
      };
    }

    return {
      allowedElementTypes: new Set([
        ...program.remainder.allowedElementTypes,
        ...program.prefix.map(({ type }) => type),
      ]),
      allowsText: program.remainder.allowsText,
      allowsUnknownElements: program.remainder.allowsUnknownElements,
      defaultPlan: program.remainder.defaultPlan,
      prefix: program.prefix,
    };
  }

  return program;
};

const orderedCompiledAllowedTypes = (program: EffectiveWrapperContent) => {
  const preferred =
    program.defaultPlan?.kind === 'element' ? program.defaultPlan.type : null;

  return [
    ...(preferred && program.allowedElementTypes.has(preferred)
      ? [preferred]
      : []),
    ...[...program.allowedElementTypes]
      .filter((type) => type !== preferred)
      .sort((left, right) => left.localeCompare(right)),
  ];
};

const suppliedWrapperProperties = (
  parentProgram: EffectiveWrapperContent,
  type: string
): Readonly<Record<string, EditorJsonValue>> | undefined => {
  if (
    parentProgram.defaultPlan?.kind === 'element' &&
    parentProgram.defaultPlan.type === type &&
    parentProgram.defaultPlan.properties
  ) {
    return parentProgram.defaultPlan.properties;
  }
  const slot = parentProgram.prefix?.find((entry) => entry.type === type);

  return slot && Object.keys(slot.properties).length > 0
    ? slot.properties
    : undefined;
};

const wrapperParentContext = (
  parentProgram: string | CompiledSchemaContentProgram,
  context?: Readonly<{ ancestors?: readonly string[]; root?: string | null }>
): Readonly<{ ancestors: readonly string[]; root: string | null }> => {
  if (context) {
    return {
      ancestors: context.ancestors ?? [],
      root: context.root ?? null,
    };
  }
  if (typeof parentProgram === 'string') {
    if (parentProgram.startsWith('element:')) {
      return {
        ancestors: [parentProgram.slice('element:'.length)],
        root: null,
      };
    }
    if (parentProgram.startsWith('root:')) {
      return { ancestors: [], root: parentProgram.slice('root:'.length) };
    }
  }

  return { ancestors: [], root: null };
};

const hasUnfilledRequiredTextProperty = (
  schema: CompiledEditorSchema,
  type: string,
  context: CompiledSchemaTargetContext
): boolean => {
  for (const propertyId of schema.properties.textAllowedByParentType.get(
    type
  ) ?? []) {
    const property = schema.properties.byId.get(propertyId);

    if (
      property?.descriptor.required &&
      typeof property.key === 'string' &&
      matchesCompiledSchemaTarget(schema, property.target, context)
    ) {
      return true;
    }
  }

  return false;
};

const isUsableWrapperElement = (
  schema: CompiledEditorSchema,
  type: string,
  parentProgram: EffectiveWrapperContent,
  context: CompiledSchemaTargetContext,
  childType: string | null
): boolean => {
  const element = schema.elements.byType.get(type);

  if (!element?.content || element.content.max === 0) return false;
  if (
    element.behavior.void ||
    element.behavior.atom ||
    element.behavior.readOnly ||
    element.behavior.object ||
    element.contentRoots.size > 0
  ) {
    return false;
  }
  if (childType === null && element.behavior.inline) return false;

  const supplied = suppliedWrapperProperties(parentProgram, type);

  for (const propertyId of schema.properties.elementAllowedByType.get(type) ??
    []) {
    const property = schema.properties.byId.get(propertyId);

    if (
      !property?.descriptor.required ||
      typeof property.key !== 'string' ||
      Object.hasOwn(supplied ?? {}, property.key)
    ) {
      continue;
    }
    if (matchesCompiledSchemaTarget(schema, property.target, context)) {
      return false;
    }
  }

  if (element.content.prefix) {
    const slotAncestors = [type, ...(context.ancestors ?? [])];
    const singlePrefixSlot = element.content.prefix.length === 1;

    for (const slot of element.content.prefix) {
      const slotCarriesChild =
        singlePrefixSlot &&
        (slot.type === childType ||
          (childType === null &&
            schema.elements.byType.get(slot.type)?.content?.allowsText ===
              true));

      if (slotCarriesChild) continue;
      if (
        hasUnfilledRequiredTextProperty(schema, slot.type, {
          ancestors: slotAncestors,
          root: context.root,
          type: slot.type,
        })
      ) {
        return false;
      }
    }
  }

  return true;
};

export const resolveCompiledSchemaWrapperPlan = (
  schema: CompiledEditorSchema,
  parentProgram: string | CompiledSchemaContentProgram,
  childType: string | null,
  remainder = false,
  context?: Readonly<{ ancestors?: readonly string[]; root?: string | null }>
): CompiledSchemaWrapperPlan | null => {
  const rawParent =
    typeof parentProgram === 'string'
      ? schema.elements.contentPrograms.get(parentProgram)
      : parentProgram;

  if (!rawParent) return null;

  const parent = effectiveWrapperContent(rawParent, remainder);

  if (!parent) return null;

  const preservedUnknown =
    childType !== null &&
    schema.unknown === 'preserve' &&
    !schema.elements.byType.has(childType);

  const directAllowed =
    childType === null
      ? parent.allowsText
      : parent.allowedElementTypes.has(childType) ||
        (preservedUnknown && parent.allowsUnknownElements);

  if (directAllowed) {
    return Object.freeze([]);
  }

  const baseContext = wrapperParentContext(parentProgram, context);
  const key = JSON.stringify([
    preservedUnknown ? UNKNOWN_TYPE : childType,
    remainder,
    baseContext.root,
    baseContext.ancestors,
  ]);

  let cache = COMPILED_WRAPPER_PLAN_CACHE.get(rawParent);

  if (!cache) {
    cache = new Map();
    COMPILED_WRAPPER_PLAN_CACHE.set(rawParent, cache);
  }
  if (cache.has(key)) return cache.get(key) ?? null;

  return profileCoreDuration('schema-wrapper-plan-search', () => {
    const parentDepth = requiredPropertyParentDepth(schema);
    const seenKey = (type: string, ancestors: readonly string[]) =>
      parentDepth === 0
        ? type
        : JSON.stringify([type, ...ancestors.slice(0, parentDepth)]);
    const queue: Array<Readonly<{ path: readonly string[]; type: string }>> =
      [];
    const seen = new Set<string>();

    for (const type of orderedCompiledAllowedTypes(parent)) {
      if (
        !isUsableWrapperElement(
          schema,
          type,
          parent,
          {
            ancestors: baseContext.ancestors,
            root: baseContext.root,
            type,
          },
          childType
        )
      ) {
        continue;
      }
      const stateKey = seenKey(type, baseContext.ancestors);

      if (seen.has(stateKey)) continue;
      seen.add(stateKey);
      queue.push({ path: [type], type });
    }

    for (const current of queue) {
      const rawContent = schema.elements.contentPrograms.get(
        `element:${current.type}`
      );
      const content = rawContent
        ? effectiveWrapperContent(rawContent, false)
        : null;

      if (!content) continue;
      const matches =
        childType === null
          ? content.allowsText
          : content.allowedElementTypes.has(childType) ||
            (preservedUnknown && content.allowsUnknownElements);

      if (matches) {
        const plan = Object.freeze(current.path);

        cache.set(key, plan);
        return plan;
      }

      const nextAncestors = [
        ...current.path.toReversed(),
        ...baseContext.ancestors,
      ];

      for (const type of orderedCompiledAllowedTypes(content)) {
        const stateKey = seenKey(type, nextAncestors);

        if (
          seen.has(stateKey) ||
          !isUsableWrapperElement(
            schema,
            type,
            content,
            {
              ancestors: nextAncestors,
              root: baseContext.root,
              type,
            },
            childType
          )
        ) {
          continue;
        }
        seen.add(stateKey);
        queue.push({ path: [...current.path, type], type });
      }
    }

    cache.set(key, null);
    return null;
  });
};

type Source<TValue> = Readonly<{
  pluginName: string;
  path: string;
  value: TValue;
}>;

type MutableElement = Readonly<{
  behavior: CompiledSchemaElementBehavior;
  content: SchemaContent;
  contentRoots: Map<string, Source<SchemaContentRoot>>;
  directGroups: Set<string>;
  input: SchemaElement;
  source: Source<SchemaElement>;
  type: string;
}>;

type MutableContentProgram = {
  allowedElementTypes: Set<string>;
  allowsText: boolean;
  allowsUnknownElements: boolean;
  declaredDefaultPlan?: CompiledSchemaConstructionPlan | null;
  defaultPlan: CompiledSchemaConstructionPlan | null;
  max: number | null;
  min: number;
  prefix?: readonly CompiledSchemaContentPrefixSlot[];
  remainder?: MutableContentProgram;
  source: Source<SchemaContent>;
};

const CANONICAL_VOID_CONTENT = Object.freeze({
  allowed: Object.freeze({ kind: 'text' as const }),
  default: 'text' as const,
  max: 1,
  min: 1,
}) satisfies SchemaContent;

type MutableProperty = Omit<CompiledSchemaProperty, 'descriptor' | 'id'> &
  Readonly<{
    descriptor: PropertyValueDescriptor;
    semanticId?: string;
    source: Source<SchemaProperty | PropertyValueDescriptor>;
  }>;

const immutableCollectionMutation = () => {
  throw new Error('Compiled editor schemas are immutable.');
};

const freezeMap = <TKey, TValue>(source: ReadonlyMap<TKey, TValue>) => {
  const map = new Map(source);
  const immutable: Map<TKey, TValue> = new Proxy(map, {
    get(target, property) {
      if (property === 'clear' || property === 'delete' || property === 'set') {
        return immutableCollectionMutation;
      }
      if (property === 'forEach') {
        return (
          callback: (value: TValue, key: TKey, map: Map<TKey, TValue>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value, key) => {
            callback.call(thisArg, value, key, immutable);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return Object.freeze(immutable) as ReadonlyMap<TKey, TValue>;
};

const freezeSet = <TValue>(source: Iterable<TValue>) => {
  const set = new Set(source);
  const immutable: Set<TValue> = new Proxy(set, {
    get(target, property) {
      if (property === 'add' || property === 'clear' || property === 'delete') {
        return immutableCollectionMutation;
      }
      if (property === 'forEach') {
        return (
          callback: (value: TValue, key: TValue, set: Set<TValue>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value) => {
            callback.call(thisArg, value, value, immutable);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return Object.freeze(immutable) as ReadonlySet<TValue>;
};

const freezeSetMap = (
  source: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlyMap<string, ReadonlySet<string>> =>
  freezeMap(
    new Map(
      [...source]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, values]) => [key, freezeSet(values)] as const)
    )
  );

const referencesOf = (
  { references }: Readonly<{ references?: DeclaredPropertyReferences }>,
  { path, pluginName }: Readonly<{ path: string; pluginName: string }>
): CompiledPropertyReferences | undefined => {
  if (!references) return undefined;

  const { key, map } = references;

  if (typeof key !== 'string' || typeof map !== 'function') {
    compileFailure(
      'invalid-schema-declaration',
      `Schema declaration at ${path}.references must have a string key and a map function.`,
      [pluginName],
      `${path}.references`
    );
  }

  return Object.freeze({ key, map: map as CompiledPropertyReferences['map'] });
};

const compileFailure = (
  code: string,
  message: string,
  sources: ReadonlyArray<Source<unknown>> | readonly string[],
  path: string
): never => {
  const plugins = sources.map((source) =>
    typeof source === 'string' ? source : source.pluginName
  );

  throw new EditorSchemaCompileError([
    Object.freeze({ code, plugins, message, path }),
  ]);
};

const assertSchemaDeclarationOwnership = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];

  for (const { contribution, pluginName } of records) {
    if (isCompleteSchemaDeclaration(contribution)) {
      for (const field of COMPLETE_SCHEMA_COMMON_FIELDS) {
        if (Object.hasOwn(contribution, field)) continue;
        diagnostics.push(
          Object.freeze({
            code: 'missing-complete-schema-field',
            plugins: Object.freeze([pluginName]),
            message: `Complete schema definition "${pluginName}" must own schema field "${field}".`,
            path: `schema.${field}`,
          })
        );
      }
      if (
        Object.hasOwn(contribution, 'id') ||
        Object.hasOwn(contribution, 'version')
      ) {
        for (const field of ['id', 'version'] as const) {
          if (Object.hasOwn(contribution, field)) continue;
          diagnostics.push(
            Object.freeze({
              code: 'missing-complete-schema-field',
              plugins: Object.freeze([pluginName]),
              message: `Named schema definition "${pluginName}" must own schema field "${field}".`,
              path: `schema.${field}`,
            })
          );
        }
      }
      continue;
    }

    for (const field of COMPLETE_SCHEMA_FIELDS) {
      if (!Object.hasOwn(contribution, field)) continue;
      diagnostics.push(
        Object.freeze({
          code: 'partial-schema-complete-field',
          plugins: Object.freeze([pluginName]),
          message: `Partial schema contribution "${pluginName}" cannot declare complete schema field "${field}".`,
          path: `schema.${field}`,
        })
      );
    }
  }

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};

const collectSchemaKeyDiagnostics = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];
  const reportShape = (pluginName: string, path: string, shape: string) => {
    diagnostics.push(
      Object.freeze({
        code: 'invalid-schema-shape',
        plugins: Object.freeze([pluginName]),
        message: `Schema declaration at ${path} must be ${shape}.`,
        path,
      })
    );
  };
  const object = (
    value: unknown,
    pluginName: string,
    path: string
  ): Readonly<Record<string, unknown>> | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      reportShape(pluginName, path, 'a plain object');
      return null;
    }
    const prototype = Object.getPrototypeOf(value);
    const plainObject =
      prototype === Object.prototype ||
      prototype === null ||
      Object.getPrototypeOf(prototype) === null;

    if (!plainObject) {
      reportShape(pluginName, path, 'a plain object');
      return null;
    }

    return value as Readonly<Record<string, unknown>>;
  };
  const array = (
    value: unknown,
    pluginName: string,
    path: string
  ): readonly unknown[] | null => {
    if (Array.isArray(value)) return value;
    reportShape(pluginName, path, 'an array');
    return null;
  };
  const check = (
    value: unknown,
    allowed: readonly string[],
    pluginName: string,
    path: string,
    options: Readonly<{
      nonEnumerable?: readonly string[];
      symbols?: boolean;
    }> = {}
  ) => {
    const record = object(value, pluginName, path);

    if (!record) return null;
    const supported = new Set(allowed);
    const supportedNonEnumerable = new Set(options.nonEnumerable);

    for (const key of Reflect.ownKeys(record)) {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (typeof key === 'symbol' && options.symbols) continue;
      const supportedKey = typeof key === 'string' && supported.has(key);
      const supportedHiddenKey =
        typeof key === 'string' &&
        descriptor?.enumerable === false &&
        supportedNonEnumerable.has(key);

      if (
        supportedKey &&
        (descriptor?.enumerable !== false || supportedHiddenKey)
      ) {
        continue;
      }
      const label = typeof key === 'symbol' ? `[${String(key)}]` : key;

      diagnostics.push(
        Object.freeze({
          code: 'unknown-schema-key',
          plugins: Object.freeze([pluginName]),
          message: `Schema declaration at ${path} does not support key "${String(
            key
          )}".`,
          path: `${path}.${label}`,
        })
      );
    }

    return record;
  };
  const visitDescriptor = (value: unknown, owner: string, path: string) => {
    const descriptor = check(
      value,
      [
        'default',
        'generate',
        'item',
        'kind',
        'omitDefault',
        'required',
        'validate',
        'validationVersion',
        'values',
      ],
      owner,
      path,
      { nonEnumerable: ['generate', 'validate'] }
    );

    if (!descriptor) return;
    if (descriptor.item !== undefined) {
      visitDescriptor(descriptor.item, owner, `${path}.item`);
    }
  };
  const visitTarget = (value: unknown, owner: string, path: string): void => {
    if (value === null) return;
    const target = object(value, owner, path);

    if (!target) return;
    const keys =
      target.kind === 'and' || target.kind === 'or'
        ? ['kind', 'targets']
        : target.kind === 'group'
          ? ['group', 'kind']
          : target.kind === 'not' || target.kind === 'parent'
            ? ['kind', 'target']
            : target.kind === 'root'
              ? ['kind', 'root']
              : target.kind === 'type'
                ? ['kind', 'type']
                : target.kind === 'types'
                  ? ['kind', 'types']
                  : ['kind'];

    check(target, keys, owner, path);
    if (target.targets !== undefined) {
      array(target.targets, owner, `${path}.targets`)?.forEach(
        (child, index) => {
          visitTarget(child, owner, `${path}.targets.${index}`);
        }
      );
    }
    if (target.types !== undefined) {
      array(target.types, owner, `${path}.types`);
    }
    if (target.target !== undefined) {
      visitTarget(target.target, owner, `${path}.target`);
    }
  };
  const visitContentRule = (
    value: unknown,
    owner: string,
    path: string
  ): void => {
    const rule = object(value, owner, path);

    if (!rule) return;
    const keys =
      rule.kind === 'all' || rule.kind === 'any'
        ? ['kind', 'rules']
        : rule.kind === 'group'
          ? ['group', 'kind']
          : rule.kind === 'not'
            ? ['kind', 'rule']
            : rule.kind === 'type'
              ? ['kind', 'type']
              : rule.kind === 'types'
                ? ['kind', 'types']
                : ['kind'];

    check(rule, keys, owner, path);
    if (rule.rules !== undefined) {
      array(rule.rules, owner, `${path}.rules`)?.forEach((child, index) => {
        visitContentRule(child, owner, `${path}.rules.${index}`);
      });
    }
    if (rule.types !== undefined) {
      array(rule.types, owner, `${path}.types`);
    }
    if (rule.rule !== undefined) {
      visitContentRule(rule.rule, owner, `${path}.rule`);
    }
  };
  const visitContent = (value: unknown, owner: string, path: string) => {
    const content = check(
      value,
      ['allowed', 'default', 'max', 'min', 'prefix'],
      owner,
      path
    );

    if (!content) return;
    visitContentRule(content.allowed, owner, `${path}.allowed`);
    if (content.default && content.default !== 'text') {
      const entry = check(
        content.default,
        ['properties', 'type'],
        owner,
        `${path}.default`
      );

      if (entry?.properties !== undefined) {
        object(entry.properties, owner, `${path}.default.properties`);
      }
    }
    if (content.prefix !== undefined) {
      array(content.prefix, owner, `${path}.prefix`)?.forEach((slot, index) => {
        const at = `${path}.prefix.${index}`;
        const entry = check(slot, ['element', 'properties'], owner, at);

        if (!entry) return;
        if (entry.element !== undefined && typeof entry.element !== 'string') {
          check(
            entry.element,
            ['kind', 'source', 'type'],
            owner,
            `${at}.element`
          );
        }
        if (entry.properties !== undefined) {
          object(entry.properties, owner, `${at}.properties`);
        }
      });
    }
  };
  const visitContentRoot = (
    value: unknown,
    owner: string,
    path: string,
    targeted: boolean
  ) => {
    if (
      !targeted &&
      typeof value === 'object' &&
      value !== null &&
      Object.hasOwn(value, 'allowed')
    ) {
      visitContent(value, owner, path);
      return;
    }
    const root = check(
      value,
      targeted
        ? ['content', 'ownership', 'slot', 'structure', 'target']
        : ['content', 'ownership', 'structure'],
      owner,
      path
    );

    if (!root) return;
    visitContent(root.content, owner, `${path}.content`);
    if (root.structure !== undefined) {
      check(root.structure, ['kind'], owner, `${path}.structure`);
    }
    if (root.target !== undefined) {
      visitTarget(root.target, owner, `${path}.target`);
    }
  };

  for (const { contribution, pluginName } of records) {
    const complete = isCompleteSchemaDeclaration(contribution);
    const declaration = check(
      contribution,
      complete
        ? [
            'contentRoots',
            'elements',
            'groups',
            'id',
            'properties',
            'records',
            'root',
            'roots',
            'unknown',
            'version',
          ]
        : [
            'contentRoots',
            'elements',
            'groups',
            'properties',
            'records',
            'roots',
          ],
      pluginName,
      'schema'
    );

    if (!declaration) continue;
    const elements =
      declaration.elements === undefined
        ? null
        : object(declaration.elements, pluginName, 'elements');

    for (const [type, value] of Object.entries(elements ?? {})) {
      const path = `elements.${type}`;
      const element = check(
        value,
        [
          'atom',
          'content',
          'contentMarks',
          'contentRoots',
          'groups',
          'inline',
          'isolating',
          'markableVoid',
          'object',
          'ownsExit',
          'properties',
          'readOnly',
          'selectable',
          'slice',
          'structure',
          'void',
        ],
        pluginName,
        path
      );

      if (!element) continue;
      if (element.content !== undefined) {
        visitContent(element.content, pluginName, `${path}.content`);
      }
      if (element.groups !== undefined) {
        array(element.groups, pluginName, `${path}.groups`);
      }
      const contentRoots =
        element.contentRoots === undefined
          ? null
          : object(element.contentRoots, pluginName, `${path}.contentRoots`);

      for (const [slot, contentRoot] of Object.entries(contentRoots ?? {})) {
        visitContentRoot(
          contentRoot,
          pluginName,
          `${path}.contentRoots.${slot}`,
          false
        );
      }
      const properties =
        element.properties === undefined
          ? null
          : object(element.properties, pluginName, `${path}.properties`);

      for (const [key, descriptor] of Object.entries(properties ?? {})) {
        visitDescriptor(descriptor, pluginName, `${path}.properties.${key}`);
      }
      if (element.slice !== undefined) {
        check(
          element.slice,
          ['endMatter', 'plainText', 'preserveContext', 'replaceWhenCovered'],
          pluginName,
          `${path}.slice`
        );
      }
      if (element.structure !== undefined) {
        const structure = object(
          element.structure,
          pluginName,
          `${path}.structure`
        );
        const keys =
          structure?.kind === 'outline'
            ? ['kind', 'level']
            : structure?.kind === 'list'
              ? ['depth', 'kind', 'membership']
              : structure?.kind === 'grid'
                ? ['columnSpan', 'kind', 'role', 'rowSpan']
                : [
                    'columnSpan',
                    'depth',
                    'kind',
                    'level',
                    'membership',
                    'role',
                    'rowSpan',
                  ];

        check(element.structure, keys, pluginName, `${path}.structure`);
      }
    }
    const groups =
      declaration.groups === undefined
        ? null
        : object(declaration.groups, pluginName, 'groups');

    for (const [group, value] of Object.entries(groups ?? {})) {
      const groupPath = `groups.${group}`;
      const groupDeclaration = check(value, ['extends'], pluginName, groupPath);

      if (groupDeclaration?.extends !== undefined) {
        array(groupDeclaration.extends, pluginName, `${groupPath}.extends`);
      }
    }
    if (declaration.root !== undefined) {
      visitContent(declaration.root, pluginName, 'root');
    }
    const roots =
      declaration.roots === undefined
        ? null
        : object(declaration.roots, pluginName, 'roots');

    for (const [name, value] of Object.entries(roots ?? {})) {
      visitContent(value, pluginName, `roots.${name}`);
    }
    const recordSets =
      declaration.records === undefined
        ? null
        : object(declaration.records, pluginName, 'records');

    for (const [name, value] of Object.entries(recordSets ?? {})) {
      check(value, ['history', 'namedBy'], pluginName, `records.${name}`);
    }
    if (declaration.contentRoots !== undefined) {
      array(declaration.contentRoots, pluginName, 'contentRoots')?.forEach(
        (value, index) => {
          visitContentRoot(value, pluginName, `contentRoots.${index}`, true);
        }
      );
    }
    if (declaration.properties !== undefined) {
      array(declaration.properties, pluginName, 'properties')?.forEach(
        (value, index) => {
          const path = `properties.${index}`;
          const property = object(value, pluginName, path);
          const placement = property?.placement;

          if (!property) return;
          check(
            property,
            placement === 'text'
              ? [
                  'copy',
                  'exclusive',
                  'inclusive',
                  'key',
                  'placement',
                  'role',
                  'split',
                  'target',
                  'typeChange',
                  'value',
                ]
              : [
                  'copy',
                  'key',
                  'landing',
                  'placement',
                  'references',
                  'role',
                  'split',
                  'target',
                  'typeChange',
                  'unique',
                  'value',
                ],
            pluginName,
            path,
            { symbols: true }
          );
          if (property.exclusive !== undefined) {
            array(property.exclusive, pluginName, `${path}.exclusive`)?.forEach(
              (innerValue, groupIndex) => {
                const groupPath = `${path}.exclusive.${groupIndex}`;
                const group = check(
                  innerValue,
                  ['id', 'kind'],
                  pluginName,
                  groupPath
                );

                if (
                  group &&
                  (typeof group.id !== 'string' ||
                    group.id.length === 0 ||
                    group.kind !== 'exclusive')
                ) {
                  diagnostics.push(
                    Object.freeze({
                      code: 'invalid-schema-declaration',
                      plugins: Object.freeze([pluginName]),
                      message: `Schema declaration at ${groupPath} must be an exclusive property group with a non-empty id.`,
                      path: groupPath,
                    })
                  );
                }
              }
            );
          }
          if (
            property.key !== null &&
            typeof property.key === 'object' &&
            !Array.isArray(property.key)
          ) {
            check(property.key, ['kind', 'prefix'], pluginName, `${path}.key`);
          }
          if (property.references !== undefined) {
            check(
              property.references,
              ['key', 'map'],
              pluginName,
              `${path}.references`
            );
          }
          visitDescriptor(property.value, pluginName, `${path}.value`);
          if (property.target !== undefined) {
            visitTarget(property.target, pluginName, `${path}.target`);
          }
        }
      );
    }
  }

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};

const collectSchemaOwnershipConflictDiagnostics = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];
  const collect = (
    code: string,
    label: string,
    pathFor: (key: string) => string,
    declarationsFor: (
      contribution: EditorSchemaDeclaration
    ) => Readonly<Record<string, unknown>> | undefined
  ) => {
    const sources = new Map<string, Array<Source<unknown>>>();

    for (const record of records) {
      for (const [key, value] of Object.entries(
        declarationsFor(record.contribution) ?? {}
      )) {
        const source: Source<unknown> = {
          pluginName: record.pluginName,
          path: pathFor(key),
          value,
        };

        sources.set(key, [...(sources.get(key) ?? []), source]);
      }
    }

    for (const [key, owners] of sources) {
      if (owners.length < 2) continue;
      const names = owners.map(({ pluginName }) => pluginName);
      const ownership =
        names.length === 2
          ? `both "${names[0]}" and "${names[1]}"`
          : `plugins ${names.map((name) => `"${name}"`).join(', ')}`;

      diagnostics.push(
        Object.freeze({
          code,
          plugins: Object.freeze(names),
          message: `Schema ${label} "${key}" is owned by ${ownership}.`,
          path: pathFor(key),
        })
      );
    }
  };

  collect(
    'duplicate-group',
    'group',
    (key) => `groups.${key}`,
    ({ groups }) => groups
  );
  collect(
    'duplicate-element-type',
    'element type',
    (key) => `elements.${key}`,
    ({ elements }) => elements
  );
  collect(
    'duplicate-root',
    'root',
    (key) => `roots.${key}.content`,
    ({ roots }) => roots
  );

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};

function assertName(
  value: unknown,
  label: string,
  source: Source<unknown>
): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    compileFailure(
      'invalid-name',
      `${label} must be a non-empty string.`,
      [source],
      source.path
    );
  }
}

export const canonicalJson = <TValue>(
  value: TValue,
  owner = 'Schema value',
  ancestors = new Set<object>()
): TValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value;

    throw new Error(`${owner} must contain only finite JSON numbers, not -0.`);
  }
  if (typeof value !== 'object') {
    throw new Error(`${owner} must be JSON data.`);
  }
  if (ancestors.has(value)) throw new Error(`${owner} cannot be cyclic.`);

  const prototype = Object.getPrototypeOf(value);

  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    throw new Error(`${owner} must use plain JSON objects.`);
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(
        Array.from(value, (item) => canonicalJson(item, owner, ancestors))
      ) as TValue;
    }

    return Object.freeze(
      Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [
            key,
            canonicalJson(
              (value as Readonly<Record<string, unknown>>)[key],
              owner,
              ancestors
            ),
          ])
      )
    ) as TValue;
  } finally {
    ancestors.delete(value);
  }
};

const stableStringify = (value: unknown): string =>
  JSON.stringify(canonicalJson(value));

const omitDefaultBehaviorFlags = ({
  contentMarks,
  ownsExit,
  ...behavior
}: EditorSchemaContractElementBehavior): EditorSchemaContractElementBehavior =>
  Object.freeze({
    ...behavior,
    ...(contentMarks === false ? { contentMarks: false } : {}),
    ...(ownsExit ? { ownsExit } : {}),
  });

const ownsExitByKind = (
  behavior: Readonly<{ object: boolean; void: boolean }>
) => behavior.void || behavior.object;

const declaredContractBehavior = ({
  contentMarks,
  ownsExit,
  ...behavior
}: CompiledSchemaElementBehavior): EditorSchemaContractElementBehavior =>
  Object.freeze({
    ...behavior,
    ...(contentMarks ? {} : { contentMarks: false }),
    ...(ownsExit && !ownsExitByKind(behavior) ? { ownsExit } : {}),
  });

// Keep the reserved false bit in persisted fingerprints after removing the
// editable-island feature; ordinary element semantics did not change.
const canonicalSchemaElementBehavior = (
  behavior: EditorSchemaContractElementBehavior
) => ({ ...omitDefaultBehaviorFlags(behavior), editableIsland: false });

/**
 * Exact 64-bit FNV-1a over JavaScript UTF-16 code units.
 *
 * @internal
 */
export const hashSchemaIdentityString = (value: string) => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low = (low ^ value.charCodeAt(index)) >>> 0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low
    .toString(16)
    .padStart(8, '0')}`;
};

const canonicalDeclaration = (
  value: unknown,
  key: string | null = null,
  ancestors = new Set<object>()
): unknown => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'function') return '[function]';
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (ancestors.has(value)) return '[cycle]';

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items = value.map((item) =>
        canonicalDeclaration(item, null, ancestors)
      );

      if (
        key === 'extends' ||
        key === 'groups' ||
        key === 'properties' ||
        key === 'rules' ||
        key === 'targets' ||
        key === 'types'
      ) {
        return items.sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right))
        );
      }

      return items;
    }

    const record = value as Readonly<Record<PropertyKey, unknown>>;
    const isRuntimeValidation = (property: PropertyKey) =>
      property === 'validate' &&
      key !== 'references' &&
      typeof Object.getOwnPropertyDescriptor(record, property)?.value ===
        'function';
    const result = Object.fromEntries(
      Object.keys(record)
        .filter((property) => !isRuntimeValidation(property))
        .sort()
        .map((property) => {
          const descriptor = Object.getOwnPropertyDescriptor(record, property);

          return [
            property,
            descriptor && Object.hasOwn(descriptor, 'value')
              ? canonicalDeclaration(descriptor.value, property, ancestors)
              : '[accessor]',
          ];
        })
    ) as Record<string, unknown>;
    const exceptionalKeys = Reflect.ownKeys(record)
      .filter((property) => {
        if (isRuntimeValidation(property)) return false;
        if (typeof property === 'symbol') return true;
        const descriptor = Object.getOwnPropertyDescriptor(record, property);

        return descriptor?.enumerable === false;
      })
      .map((property) => {
        const descriptor = Object.getOwnPropertyDescriptor(record, property);

        return {
          key: String(property),
          kind: typeof property === 'symbol' ? 'symbol' : 'non-enumerable',
          value:
            descriptor && Object.hasOwn(descriptor, 'value')
              ? canonicalDeclaration(descriptor.value, null, ancestors)
              : '[accessor]',
        };
      })
      .sort((left, right) =>
        `${left.kind}:${left.key}`.localeCompare(`${right.kind}:${right.key}`)
      );

    if (exceptionalKeys.length > 0) {
      result['\u0000schemaOwnKeys'] = exceptionalKeys;
    }

    if (result.kind === 'set' && Array.isArray(result.default)) {
      result.default = [
        ...new Map(
          result.default.map((item) => [JSON.stringify(item), item] as const)
        ),
      ]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, item]) => item);
    }

    return result;
  } finally {
    ancestors.delete(value);
  }
};

const SCHEMA_CONTRIBUTION_DECLARATION_KEYS = new WeakMap<object, string>();

const remapSchemaType = (type: string, renames: ReadonlyMap<string, string>) =>
  renames.get(type) ?? type;

const remapSchemaContentRule = (
  rule: SchemaContentRule,
  renames: ReadonlyMap<string, string>
): SchemaContentRule => {
  if (!rule || typeof rule !== 'object') return rule;

  switch (rule.kind) {
    case 'type': {
      return Object.freeze({
        kind: 'type' as const,
        type: remapSchemaType(rule.type, renames),
      });
    }
    case 'types': {
      return Object.freeze({
        kind: 'types' as const,
        types: Object.freeze(
          rule.types.map((type) => remapSchemaType(type, renames))
        ),
      });
    }
    case 'all':
    case 'any': {
      return Object.freeze({
        kind: rule.kind,
        rules: Object.freeze(
          rule.rules.map((child) => remapSchemaContentRule(child, renames))
        ),
      });
    }
    case 'not': {
      return Object.freeze({
        kind: 'not' as const,
        rule: remapSchemaContentRule(rule.rule, renames),
      });
    }
    case 'group':
    case 'open-blocks':
    case 'text': {
      return rule;
    }
  }

  return rule;
};

const remapSchemaContent = (
  content: SchemaContent,
  renames: ReadonlyMap<string, string>
): SchemaContent =>
  Object.freeze({
    ...content,
    allowed: remapSchemaContentRule(content.allowed, renames),
    ...(content.prefix
      ? {
          prefix: Object.freeze(
            content.prefix.map((slot) =>
              Object.freeze({
                ...slot,
                element:
                  typeof slot.element === 'string'
                    ? remapSchemaType(slot.element, renames)
                    : Object.freeze({
                        ...slot.element,
                        type: remapSchemaType(slot.element.type, renames),
                      }),
              })
            )
          ),
        }
      : {}),
    ...(content.default && content.default !== 'text'
      ? {
          default: Object.freeze({
            ...content.default,
            type: remapSchemaType(content.default.type, renames),
          }),
        }
      : {}),
  });

const remapSchemaTarget = (
  target: SchemaTarget,
  renames: ReadonlyMap<string, string>
): SchemaTarget => {
  switch (target.kind) {
    case 'type': {
      return Object.freeze({
        kind: 'type' as const,
        type: remapSchemaType(target.type, renames),
      });
    }
    case 'types': {
      return Object.freeze({
        kind: 'types' as const,
        types: Object.freeze(
          target.types.map((type) => remapSchemaType(type, renames))
        ),
      });
    }
    case 'and':
    case 'or': {
      return Object.freeze({
        kind: target.kind,
        targets: Object.freeze(
          target.targets.map((child) => remapSchemaTarget(child, renames))
        ),
      });
    }
    case 'not':
    case 'parent': {
      return Object.freeze({
        kind: target.kind,
        target: remapSchemaTarget(target.target, renames),
      });
    }
    case 'group':
    case 'root': {
      return target;
    }
  }

  return failInvariant('Unexpected schema target');
};

const remapSchemaContentRootInput = (
  input: SchemaContentRootInput,
  renames: ReadonlyMap<string, string>
): SchemaContentRootInput =>
  'allowed' in input
    ? remapSchemaContent(input, renames)
    : Object.freeze({
        ...input,
        content: remapSchemaContent(input.content, renames),
      });

type ElementOverridePatch = Readonly<{
  content?: SchemaContent;
  groups?: readonly string[];
  type?: string;
}>;

type PropertyOverridePatch = Readonly<{
  target?: SchemaTarget | null;
}>;

const overriddenPropertyIds = new WeakMap<object, string>();
const compiledSchemaPropertyIdentity = Symbol('schema.property.identity');

const prepareEditorSchemaRecords = (
  records: readonly EditorSchemaContributionRecord[]
): readonly EditorSchemaContributionRecord[] => {
  const completeRecords = records.some(({ contribution }) =>
    isCompleteSchemaDeclaration(contribution)
  )
    ? records
    : Object.freeze([...records, createDerivedBaseSchemaRecord(records)]);
  const overrides = completeRecords.flatMap(({ contribution, pluginName }) =>
    (contribution.overrides ?? []).map((override) => ({
      pluginName,
      override,
    }))
  );

  if (overrides.length === 0) return completeRecords;

  const elementOwners = new Map<string, string>();

  for (const record of completeRecords) {
    for (const type of Object.keys(record.contribution.elements ?? {})) {
      elementOwners.set(`${record.pluginName}\u0000${type}`, type);
    }
  }

  const elementPatches = new Map<string, ElementOverridePatch>();
  const propertyPatches = new Map<string, PropertyOverridePatch>();
  const claimedFacets = new Map<string, string>();
  const claim = (key: string, pluginName: string) => {
    const known = claimedFacets.get(key);

    if (known) {
      throw new Error(
        `Schema override facet "${key}" is owned by both "${known}" and "${pluginName}".`
      );
    }
    claimedFacets.set(key, pluginName);
  };

  for (const { pluginName, override } of overrides) {
    if (override.kind === 'element') {
      const key = `${override.source}\u0000${override.element}`;

      if (!elementOwners.has(key)) {
        throw new Error(
          `Schema override from "${pluginName}" targets unknown element "${override.source}:${override.element}".`
        );
      }
      if (
        override.type !== undefined &&
        (typeof override.type !== 'string' || override.type.length === 0)
      ) {
        throw new Error(
          `Schema element type override from "${pluginName}" must be a non-empty string.`
        );
      }
      for (const facet of ['content', 'groups', 'type'] as const) {
        if (override[facet] !== undefined) {
          claim(
            `element:${override.source}:${override.element}:${facet}`,
            pluginName
          );
        }
      }
      elementPatches.set(
        key,
        Object.freeze({
          ...elementPatches.get(key),
          ...(override.content ? { content: override.content } : {}),
          ...(override.groups ? { groups: override.groups } : {}),
          ...(override.type !== undefined ? { type: override.type } : {}),
        })
      );
      continue;
    }

    const key = `${override.source}\u0000${override.id}`;

    for (const facet of ['target'] as const) {
      if (override[facet] !== undefined) {
        claim(
          `property:${override.source}:${override.id}:${facet}`,
          pluginName
        );
      }
    }
    propertyPatches.set(
      key,
      Object.freeze({
        ...propertyPatches.get(key),
        ...(override.target !== undefined ? { target: override.target } : {}),
      })
    );
  }

  const renames = new Map<string, string>();

  for (const [ownerKey, patch] of elementPatches) {
    if (patch.type === undefined) continue;
    const original = getDefined(elementOwners.get(ownerKey));
    renames.set(original, patch.type);
  }
  const finalTypes = new Map<string, string>();

  for (const [ownerKey, original] of elementOwners) {
    const finalType = renames.get(original) ?? original;
    const known = finalTypes.get(finalType);

    if (known && known !== ownerKey) {
      throw new Error(
        `Schema element type override produces duplicate final type "${finalType}".`
      );
    }
    finalTypes.set(finalType, ownerKey);
  }

  const usedPropertyPatches = new Set<string>();
  const prepared = completeRecords.map(({ contribution, pluginName }) => {
    const { overrides: _overrides, ...declaration } = contribution;
    const promotedProperties: SchemaElementProperty[] = [];
    const elements = Object.fromEntries(
      Object.entries(declaration.elements ?? {}).map(([type, element]) => {
        const patch = elementPatches.get(`${pluginName}\u0000${type}`);
        const finalType = patch?.type ?? type;
        const content = patch?.content ?? element.content;
        const propertyEntries = Object.entries(
          element.properties ?? {}
        ).flatMap(([key, descriptor]) => {
          const originalTarget = Object.freeze({
            kind: 'type' as const,
            type,
          });
          const id = getCompiledSchemaPropertyId({
            key,
            placement: 'element',
            target: originalTarget,
          });
          const patchKey = `${pluginName}\u0000${id}`;
          const propertyPatch = propertyPatches.get(patchKey);

          if (propertyPatch) usedPropertyPatches.add(patchKey);
          if (
            propertyPatch &&
            Object.hasOwn(propertyPatch, 'target') &&
            propertyPatch.target === null
          ) {
            throw new Error(
              `Schema property override "${pluginName}:${id}" cannot remove an element-property target.`
            );
          }
          const finalTarget = remapSchemaTarget(
            propertyPatch && Object.hasOwn(propertyPatch, 'target')
              ? getDefined(propertyPatch.target)
              : originalTarget,
            renames
          );
          const preparedDescriptor = Object.freeze(
            Object.create(
              Object.getPrototypeOf(descriptor),
              Object.getOwnPropertyDescriptors(descriptor)
            ) as PropertyValueDescriptor
          );

          if (propertyPatch || finalType !== type) {
            overriddenPropertyIds.set(preparedDescriptor, id);
          }
          if (finalTarget.kind === 'type' && finalTarget.type === finalType) {
            return [[key, preparedDescriptor] as const];
          }
          const promotedProperty = Object.freeze({
            copy: 'preserve' as const,
            key,
            landing: 'preserve' as const,
            placement: 'element' as const,
            role: 'content' as const,
            split: defaultSplitOf(preparedDescriptor),
            target: finalTarget,
            typeChange: 'drop' as const,
            value: preparedDescriptor,
          });

          overriddenPropertyIds.set(promotedProperty, id);
          promotedProperties.push(promotedProperty);

          return [];
        });
        const properties = element.properties
          ? Object.freeze(Object.fromEntries(propertyEntries))
          : undefined;

        return [
          finalType,
          Object.freeze({
            ...element,
            ...(properties ? { properties } : {}),
            ...(content
              ? { content: remapSchemaContent(content, renames) }
              : {}),
            ...(patch?.groups
              ? { groups: Object.freeze([...patch.groups]) }
              : {}),
            ...(element.contentRoots
              ? {
                  contentRoots: Object.freeze(
                    Object.fromEntries(
                      Object.entries(element.contentRoots).map(
                        ([slot, root]) => [
                          slot,
                          remapSchemaContentRootInput(root, renames),
                        ]
                      )
                    )
                  ),
                }
              : {}),
          }),
        ];
      })
    );
    const properties = [
      ...(declaration.properties ?? []).map((property) => {
        const id = getCompiledSchemaPropertyId(property);
        const patchKey = `${pluginName}\u0000${id}`;
        const patch = propertyPatches.get(patchKey);

        if (patch) usedPropertyPatches.add(patchKey);
        if (
          patch &&
          Object.hasOwn(patch, 'target') &&
          patch.target === null &&
          property.placement === 'element'
        ) {
          throw new Error(
            `Schema property override "${pluginName}:${id}" cannot remove an element-property target.`
          );
        }
        const target =
          patch && Object.hasOwn(patch, 'target')
            ? patch.target
            : property.target;

        const preparedProperty = {
          ...property,
          ...(target
            ? { target: remapSchemaTarget(target, renames) }
            : { target: undefined }),
        } as SchemaProperty;

        if (patch || getCompiledSchemaPropertyId(preparedProperty) !== id) {
          overriddenPropertyIds.set(preparedProperty, id);
        }

        return Object.freeze(preparedProperty);
      }),
      ...promotedProperties,
    ];

    return Object.freeze({
      contribution: Object.freeze({
        ...declaration,
        ...(declaration.elements ? { elements: Object.freeze(elements) } : {}),
        ...(properties.length > 0
          ? { properties: Object.freeze(properties) }
          : {}),
        ...(declaration.contentRoots
          ? {
              contentRoots: Object.freeze(
                declaration.contentRoots.map((root) =>
                  Object.freeze({
                    ...root,
                    content: remapSchemaContent(root.content, renames),
                    target: remapSchemaTarget(root.target, renames),
                  })
                )
              ),
            }
          : {}),
        ...(declaration.root
          ? { root: remapSchemaContent(declaration.root, renames) }
          : {}),
        ...(declaration.roots
          ? {
              roots: Object.freeze(
                Object.fromEntries(
                  Object.entries(declaration.roots).map(([name, root]) => [
                    name,
                    remapSchemaContent(root, renames),
                  ])
                )
              ),
            }
          : {}),
      }) as EditorSchemaDeclaration,
      pluginName,
    });
  });

  for (const key of propertyPatches.keys()) {
    if (!usedPropertyPatches.has(key)) {
      throw new Error(`Schema override targets unknown property "${key}".`);
    }
  }

  return Object.freeze(prepared);
};

const getSchemaContributionDeclarationKey = (
  contribution: EditorSchemaDeclaration
) => {
  const known = SCHEMA_CONTRIBUTION_DECLARATION_KEYS.get(contribution);

  if (known) return known;
  const key = hashSchemaIdentityString(
    JSON.stringify(canonicalDeclaration(contribution))
  );

  SCHEMA_CONTRIBUTION_DECLARATION_KEYS.set(contribution, key);

  return key;
};

export const getEditorSchemaDeclarationKey = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const prepared = prepareEditorSchemaRecords(records);

  assertSchemaDeclarationOwnership(prepared);
  const declarations = prepared
    .map(({ contribution, pluginName }) => ({
      contribution: getSchemaContributionDeclarationKey(contribution),
      pluginName,
    }))
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right))
    );

  return `schema-declaration:${hashSchemaIdentityString(
    JSON.stringify(declarations)
  )}`;
};

const sortedStrings = (values: Iterable<string>) =>
  [...new Set(values)].sort((left, right) => left.localeCompare(right));

const schemaVoidKinds: Readonly<
  Record<NonNullable<SchemaElement['void']>, true>
> = { block: true, inline: true, 'markable-inline': true };

const isSchemaVoidKind = (value: unknown) =>
  typeof value === 'string' && Object.hasOwn(schemaVoidKinds, value);

const isInlineVoid = (kind: SchemaElement['void']) =>
  kind === 'inline' || kind === 'markable-inline';

const compileElementBehavior = (
  source: Source<SchemaElement>
): CompiledSchemaElementBehavior => {
  const input = source.value;
  const voidKind = input.void ?? null;

  if (voidKind !== null && !isSchemaVoidKind(voidKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} has invalid void kind "${voidKind}".`,
      [source],
      source.path
    );
  }

  const inlineFromVoid = isInlineVoid(voidKind ?? undefined);

  if (inlineFromVoid && input.inline === false) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} cannot declare an inline void as block.`,
      [source],
      source.path
    );
  }

  const inline = input.inline ?? inlineFromVoid;
  const selectable = input.selectable ?? true;
  const atom = input.atom ?? isSchemaVoidKind(voidKind);
  const object = input.object ?? false;
  const ownsExit = input.ownsExit ?? false;
  const ownedByKind = ownsExitByKind({
    object,
    void: isSchemaVoidKind(voidKind),
  });

  if (
    input.contentMarks !== undefined &&
    typeof input.contentMarks !== 'boolean'
  ) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} contentMarks must be a boolean.`,
      [source],
      `${source.path}.contentMarks`
    );
  }
  if (input.contentMarks !== undefined && isSchemaVoidKind(voidKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} declares contentMarks, which only an element whose content admits text can declare.`,
      [source],
      `${source.path}.contentMarks`
    );
  }
  const contentMarks = input.contentMarks ?? true;

  if (ownsExit && (inline || ownedByKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} declares ownsExit, which only a block text element can declare; voids and objects always own their exit.`,
      [source],
      `${source.path}.ownsExit`
    );
  }

  if (
    object &&
    (inline ||
      voidKind !== null ||
      atom ||
      !selectable ||
      input.isolating === false ||
      Object.hasOwn(input.slice ?? {}, 'preserveContext'))
  ) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} has incompatible object behavior.`,
      [source],
      `${source.path}.object`
    );
  }

  const gridBoundary =
    input.structure?.kind === 'grid' && input.structure.role !== 'row';

  if (gridBoundary && input.isolating === false) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} is a grid or grid cell, which is always isolating.`,
      [source],
      `${source.path}.isolating`
    );
  }

  return Object.freeze({
    atom,
    contentMarks,
    inline,
    isolating: object || gridBoundary || (input.isolating ?? false),
    markableVoid: input.markableVoid ?? voidKind === 'markable-inline',
    object,
    ownsExit: ownsExit || ownedByKind,
    readOnly: input.readOnly ?? false,
    selectable,
    void: isSchemaVoidKind(voidKind),
    voidKind,
  });
};

const resolveGroupClosure = (
  group: string,
  parents: ReadonlyMap<string, readonly string[]>,
  cache: Map<string, ReadonlySet<string>>,
  visiting: string[] = []
): ReadonlySet<string> => {
  const cached = cache.get(group);

  if (cached) return cached;
  const cycleIndex = visiting.indexOf(group);

  if (cycleIndex !== -1) {
    const cycle = [...visiting.slice(cycleIndex), group];

    compileFailure(
      'group-cycle',
      `Schema groups contain a cycle: ${cycle.join(' -> ')}.`,
      [],
      `groups.${group}`
    );
  }

  const result = new Set([group]);

  for (const parent of parents.get(group) ?? []) {
    for (const inherited of resolveGroupClosure(parent, parents, cache, [
      ...visiting,
      group,
    ])) {
      result.add(inherited);
    }
  }

  const frozen = freezeSet(result);

  cache.set(group, frozen);

  return frozen;
};

const resolveMembership = (
  direct: ReadonlySet<string>,
  parents: ReadonlyMap<string, readonly string[]>,
  cache: Map<string, ReadonlySet<string>>
) => {
  const result = new Set<string>();

  for (const group of direct) {
    for (const inherited of resolveGroupClosure(group, parents, cache)) {
      result.add(inherited);
    }
  }

  return result;
};

const compileContentRule = (
  rule: SchemaContentRule,
  source: Source<SchemaContent>,
  elementTypes: ReadonlySet<string>,
  inlineTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  textGroups: ReadonlySet<string>,
  unknownPolicy: EditorSchemaUnknownPolicy
): Readonly<{
  allowsText: boolean;
  allowsUnknownElements: boolean;
  types: Set<string>;
}> => {
  switch (rule.kind) {
    case 'open-blocks': {
      return {
        allowsText: false,
        allowsUnknownElements: unknownPolicy === 'preserve',
        types: new Set(
          [...elementTypes].filter((type) => !inlineTypes.has(type))
        ),
      };
    }
    case 'text': {
      return {
        allowsText: true,
        allowsUnknownElements: false,
        types: new Set(),
      };
    }
    case 'type': {
      if (!elementTypes.has(rule.type)) {
        compileFailure(
          'unknown-element-type',
          `Schema content at ${source.path} references unknown element type "${rule.type}".`,
          [source],
          source.path
        );
      }

      return {
        allowsText: false,
        allowsUnknownElements: false,
        types: new Set([rule.type]),
      };
    }
    case 'types': {
      const types = new Set<string>();

      for (const type of rule.types) {
        if (!elementTypes.has(type)) {
          compileFailure(
            'unknown-element-type',
            `Schema content at ${source.path} references unknown element type "${type}".`,
            [source],
            source.path
          );
        }
        types.add(type);
      }

      return { allowsText: false, allowsUnknownElements: false, types };
    }
    case 'group': {
      const members = groups.get(rule.group);

      if (!members) {
        compileFailure(
          'unknown-group',
          `Schema content at ${source.path} references unknown group "${rule.group}".`,
          [source],
          source.path
        );
      }

      return {
        allowsText: textGroups.has(rule.group),
        allowsUnknownElements: false,
        types: new Set(members),
      };
    }
    case 'not': {
      const excluded = compileContentRule(
        rule.rule,
        source,
        elementTypes,
        inlineTypes,
        groups,
        textGroups,
        unknownPolicy
      );

      return {
        allowsText: !excluded.allowsText,
        allowsUnknownElements:
          unknownPolicy === 'preserve' && !excluded.allowsUnknownElements,
        types: new Set(
          [...elementTypes].filter((type) => !excluded.types.has(type))
        ),
      };
    }
    case 'any': {
      const result = {
        allowsText: false,
        allowsUnknownElements: false,
        types: new Set<string>(),
      };

      for (const child of rule.rules) {
        const compiled = compileContentRule(
          child,
          source,
          elementTypes,
          inlineTypes,
          groups,
          textGroups,
          unknownPolicy
        );

        result.allowsText ||= compiled.allowsText;
        result.allowsUnknownElements ||= compiled.allowsUnknownElements;
        for (const type of compiled.types) result.types.add(type);
      }

      return result;
    }
    case 'all': {
      let allowsText = true;
      let allowsUnknownElements = unknownPolicy === 'preserve';
      let types = new Set(elementTypes);

      for (const child of rule.rules) {
        const compiled = compileContentRule(
          child,
          source,
          elementTypes,
          inlineTypes,
          groups,
          textGroups,
          unknownPolicy
        );

        allowsText &&= compiled.allowsText;
        allowsUnknownElements &&= compiled.allowsUnknownElements;
        types = new Set([...types].filter((type) => compiled.types.has(type)));
      }

      return { allowsText, allowsUnknownElements, types };
    }
  }

  return compileFailure(
    'invalid-content-rule',
    `Schema content at ${source.path} uses unsupported rule kind "${String((rule as { kind?: unknown }).kind)}". Use schema.content.openBlocks() for open block content or schema.element.textBlock() for text content.`,
    [source],
    source.path
  );
};

const compileContent = (
  source: Source<SchemaContent>,
  elementTypes: ReadonlySet<string>,
  inlineTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  textGroups: ReadonlySet<string>,
  unknownPolicy: EditorSchemaUnknownPolicy
): MutableContentProgram => {
  const { value } = source;
  const min = value.min ?? 0;
  const max = value.max ?? null;

  if (!Number.isSafeInteger(min) || min < 0) {
    compileFailure(
      'invalid-cardinality',
      `Schema content at ${source.path} has invalid minimum ${min}.`,
      [source],
      source.path
    );
  }
  if (max !== null && (!Number.isSafeInteger(max) || max < min)) {
    compileFailure(
      'invalid-cardinality',
      `Schema content at ${source.path} has invalid maximum ${max}.`,
      [source],
      source.path
    );
  }

  const allowed = compileContentRule(
    value.allowed,
    source,
    elementTypes,
    inlineTypes,
    groups,
    textGroups,
    unknownPolicy
  );
  let defaultPlan: CompiledSchemaConstructionPlan | null = null;

  if (value.default === 'text') {
    if (!allowed.allowsText) {
      compileFailure(
        'invalid-content-default',
        `Schema content at ${source.path} defaults to text, but text is not allowed.`,
        [source],
        source.path
      );
    }
    defaultPlan = Object.freeze({ kind: 'text' });
  } else if (value.default) {
    if (!elementTypes.has(value.default.type)) {
      compileFailure(
        'unknown-element-type',
        `Schema content at ${source.path} defaults to unknown element type "${value.default.type}".`,
        [source],
        source.path
      );
    }
    if (!allowed.types.has(value.default.type)) {
      compileFailure(
        'invalid-content-default',
        `Schema content at ${source.path} defaults to disallowed element type "${value.default.type}".`,
        [source],
        source.path
      );
    }
    defaultPlan = Object.freeze({
      kind: 'element',
      ...(value.default.properties
        ? { properties: Object.freeze({ ...value.default.properties }) }
        : {}),
      type: value.default.type,
    });
  } else if (min > 0) {
    const candidateCount = allowed.types.size + (allowed.allowsText ? 1 : 0);

    if (candidateCount === 1 && allowed.allowsText) {
      defaultPlan = Object.freeze({ kind: 'text' });
    } else if (candidateCount === 1) {
      defaultPlan = Object.freeze({
        kind: 'element',
        type: allowed.types.values().next().value as string,
      });
    } else {
      const candidates = sortedStrings(allowed.types);

      compileFailure(
        'ambiguous-content-default',
        candidates.length === 0
          ? `Required schema content at ${source.path} has no constructible default.`
          : `Required schema content at ${
              source.path
            } needs an explicit default; candidates are ${candidates.join(
              ', '
            )}.`,
        [source],
        source.path
      );
    }
  }

  const remainder: MutableContentProgram =
    max === 0
      ? {
          allowedElementTypes: new Set(),
          allowsText: false,
          allowsUnknownElements: false,
          declaredDefaultPlan: defaultPlan,
          defaultPlan: null,
          max: 0,
          min: 0,
          source,
        }
      : {
          allowedElementTypes: allowed.types,
          allowsText: allowed.allowsText,
          allowsUnknownElements: allowed.allowsUnknownElements,
          defaultPlan,
          max,
          min,
          source,
        };

  if (!value.prefix) return remainder;
  if (value.prefix.length === 0) {
    compileFailure(
      'invalid-content-prefix',
      `Schema content at ${source.path} needs at least one required prefix slot.`,
      [source],
      `${source.path}.prefix`
    );
  }
  const prefix = value.prefix.map((slot, index) => {
    const type =
      typeof slot.element === 'string' ? slot.element : slot.element.type;
    const path = `${source.path}.prefix.${index}`;

    if (!elementTypes.has(type)) {
      compileFailure(
        'unknown-element-type',
        `Schema content at ${path} references unknown element type "${type}".`,
        [source],
        path
      );
    }
    if (inlineTypes.has(type)) {
      compileFailure(
        'invalid-content-prefix',
        `Schema content at ${path} puts inline element "${type}" in a prefix slot, which holds a block.`,
        [source],
        path
      );
    }

    return Object.freeze({
      type,
      properties: Object.freeze({ ...slot.properties }),
    });
  });

  return {
    ...remainder,
    allowedElementTypes: new Set([
      ...remainder.allowedElementTypes,
      ...prefix.map(({ type }) => type),
    ]),
    max: remainder.max === null ? null : remainder.max + prefix.length,
    min: remainder.min + prefix.length,
    prefix: Object.freeze(prefix),
    remainder,
  };
};

/**
 * Whether completion can reach an element's minimum in canonical children
 * within its maximum, or the counts that refuse it. An empty stretch that
 * admits text holds one empty text; a text default then merges into it, an
 * inline default arrives with a spacer text after it, and a block default
 * replaces the empty text with itself.
 */
const canonicalMinimumReach = (
  program: MutableContentProgram,
  isInline: (type: string) => boolean
): Readonly<{ min: number; reached: string }> | null => {
  const anchor =
    program.allowsText && (program.max === null || program.max > 0) ? 1 : 0;
  const plan = program.defaultPlan;

  if (program.min <= anchor || !plan) return null;
  if (plan.kind === 'text') {
    return { min: program.min, reached: `only ${anchor}` };
  }
  if (!isInline(plan.type)) return null;

  const units = Math.ceil((program.min - 1) / 2);
  const count = 2 * units + 1;

  return program.max === null || count <= program.max
    ? null
    : {
        min: program.min,
        reached: `${count}, past its maximum of ${program.max},`,
      };
};

const freezeContentProgram = (
  program: MutableContentProgram
): CompiledSchemaContentProgram =>
  Object.freeze({
    allowedElementTypes: freezeSet(program.allowedElementTypes),
    allowsText: program.allowsText,
    allowsUnknownElements: program.allowsUnknownElements,
    defaultPlan: program.defaultPlan,
    max: program.max,
    min: program.min,
    ...(program.prefix ? { prefix: program.prefix } : {}),
    ...(program.remainder
      ? { remainder: freezeContentProgram(program.remainder) }
      : {}),
  });

const cloneTarget = (
  target: SchemaTarget,
  source: Source<unknown>,
  elementTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  roots: ReadonlySet<string>
): SchemaTarget => {
  switch (target.kind) {
    case 'type': {
      if (!elementTypes.has(target.type)) {
        compileFailure(
          'unknown-element-type',
          `Schema target at ${source.path} references unknown element type "${target.type}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ kind: 'type', type: target.type });
    }
    case 'types': {
      const types = sortedStrings(target.types);

      if (types.length === 0) {
        compileFailure(
          'invalid-target',
          `Schema target at ${source.path} must reference at least one type.`,
          [source],
          source.path
        );
      }
      for (const type of types) {
        if (!elementTypes.has(type)) {
          compileFailure(
            'unknown-element-type',
            `Schema target at ${source.path} references unknown element type "${type}".`,
            [source],
            source.path
          );
        }
      }
      return Object.freeze({ kind: 'types', types: Object.freeze(types) });
    }
    case 'group': {
      if (!groups.has(target.group)) {
        compileFailure(
          'unknown-group',
          `Schema target at ${source.path} references unknown group "${target.group}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ group: target.group, kind: 'group' });
    }
    case 'root': {
      if (target.root === RESERVED_PRIMARY_ROOT) {
        compileFailure(
          'reserved-primary-root',
          'Schema targets cannot expose the internal primary root name "main".',
          [source],
          source.path
        );
      }
      if (target.root !== null && !roots.has(target.root)) {
        compileFailure(
          'unknown-root',
          `Schema target at ${source.path} references unknown root "${target.root}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ kind: 'root', root: target.root });
    }
    case 'parent': {
      return Object.freeze({
        kind: 'parent',
        target: cloneTarget(target.target, source, elementTypes, groups, roots),
      });
    }
    case 'not': {
      return Object.freeze({
        kind: 'not',
        target: cloneTarget(target.target, source, elementTypes, groups, roots),
      });
    }
    case 'and':
    case 'or': {
      if (target.targets.length < 2) {
        compileFailure(
          'invalid-target',
          `Schema target ${target.kind} at ${source.path} needs at least two operands.`,
          [source],
          source.path
        );
      }
      const targets = target.targets.map((child) =>
        cloneTarget(child, source, elementTypes, groups, roots)
      );

      targets.sort((left, right) =>
        canonicalTarget(left).localeCompare(canonicalTarget(right))
      );

      return Object.freeze({
        kind: target.kind,
        targets: Object.freeze(targets),
      });
    }
  }

  return failInvariant('Unexpected schema target');
};

const cloneElementTarget = (
  target: SchemaElementTarget,
  source: Source<unknown>,
  elementTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  roots: ReadonlySet<string>
): SchemaElementTarget => {
  const cloned = cloneTarget(
    target,
    source,
    elementTypes,
    groups,
    roots
  ) as SchemaElementTarget;
  const hasContextualTarget = (candidate: SchemaTarget): boolean => {
    if (candidate.kind === 'parent' || candidate.kind === 'root') return true;
    if (candidate.kind === 'not') {
      return hasContextualTarget(candidate.target);
    }
    if (candidate.kind === 'and' || candidate.kind === 'or') {
      return candidate.targets.some(hasContextualTarget);
    }

    return false;
  };

  if (hasContextualTarget(cloned)) {
    compileFailure(
      'invalid-content-root-target',
      `Schema content root target at ${source.path} must select element types without parent or root context.`,
      [source],
      source.path
    );
  }

  return cloned;
};

const canonicalTarget = (target: SchemaTarget | null): string => {
  if (!target) return 'all';

  switch (target.kind) {
    case 'type': {
      return `type:${JSON.stringify(target.type)}`;
    }
    case 'types': {
      return `types:${JSON.stringify(sortedStrings(target.types))}`;
    }
    case 'group': {
      return `group:${JSON.stringify(target.group)}`;
    }
    case 'root': {
      return `root:${JSON.stringify(target.root)}`;
    }
    case 'parent': {
      return `parent(${canonicalTarget(target.target)})`;
    }
    case 'not': {
      return `not(${canonicalTarget(target.target)})`;
    }
    case 'and':
    case 'or': {
      return `${target.kind}(${target.targets
        .map(canonicalTarget)
        .sort()
        .join(',')})`;
    }
  }

  return failInvariant('Unexpected schema target');
};

export const matchesCompiledSchemaTarget = (
  schema: Pick<CompiledEditorSchema, 'elements'>,
  target: SchemaTarget | null,
  context: CompiledSchemaTargetContext
): boolean => {
  if (!target) return true;

  switch (target.kind) {
    case 'type': {
      return context.type === target.type;
    }
    case 'types': {
      return target.types.includes(context.type);
    }
    case 'group': {
      return (
        schema.elements.groups.get(target.group)?.has(context.type) ?? false
      );
    }
    case 'root': {
      return context.root === target.root;
    }
    case 'parent': {
      const [parent, ...ancestors] = context.ancestors ?? [];

      return parent
        ? matchesCompiledSchemaTarget(schema, target.target, {
            ancestors,
            root: context.root,
            type: parent,
          })
        : false;
    }
    case 'not': {
      return !matchesCompiledSchemaTarget(schema, target.target, context);
    }
    case 'and': {
      return target.targets.every((child) =>
        matchesCompiledSchemaTarget(schema, child, context)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        matchesCompiledSchemaTarget(schema, child, context)
      );
    }
  }

  return failInvariant('Unexpected schema target');
};

const collectTargetAtoms = (
  target: SchemaTarget | null,
  types: Set<string>,
  groups: Set<string>
) => {
  if (!target) return;

  switch (target.kind) {
    case 'type': {
      types.add(target.type);
      break;
    }
    case 'types': {
      for (const type of target.types) types.add(type);
      break;
    }
    case 'group': {
      groups.add(target.group);
      break;
    }
    case 'parent':
    case 'not': {
      collectTargetAtoms(target.target, types, groups);
      break;
    }
    case 'and':
    case 'or': {
      for (const child of target.targets) {
        collectTargetAtoms(child, types, groups);
      }
      break;
    }
    case 'root': {
      break;
    }
  }
};

const getTargetDepth = (target: SchemaTarget | null): number => {
  if (!target) return 0;
  if (target.kind === 'parent') return 1 + getTargetDepth(target.target);
  if (target.kind === 'not') return getTargetDepth(target.target);
  if (target.kind === 'and' || target.kind === 'or') {
    return Math.max(0, ...target.targets.map(getTargetDepth));
  }

  return 0;
};

const representativeTypes = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'unknown'>,
  targets: ReadonlyArray<SchemaTarget | null>
) => {
  const exactTypes = new Set<string>();
  const groupNames = new Set<string>();

  for (const target of targets) {
    collectTargetAtoms(target, exactTypes, groupNames);
  }

  const representatives = new Map<string, string>();

  const types = [
    ...schema.elements.byType.keys(),
    ...(schema.unknown === 'preserve' ? [UNKNOWN_TYPE] : []),
  ];

  for (const type of types) {
    const signature = [
      ...[...exactTypes].sort().map((candidate) => type === candidate),
      ...[...groupNames]
        .sort()
        .map((group) => schema.elements.groups.get(group)?.has(type) ?? false),
    ].join(',');

    if (!representatives.has(signature)) representatives.set(signature, type);
  }

  return [...representatives.values()];
};

const targetCombinationIsSatisfiable = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'roots' | 'unknown'>,
  targets: ReadonlyArray<SchemaTarget | null>,
  fixedType?: string,
  cache?: Map<string, boolean>
) => {
  const roots: Array<string | null> = [null, ...schema.roots.keys()];
  const depth = Math.max(0, ...targets.map(getTargetDepth));

  if (fixedType && depth === 0) {
    const result = roots.some((root) =>
      targets.every((target) =>
        matchesCompiledSchemaTarget(schema, target, {
          ancestors: [],
          root,
          type: fixedType,
        })
      )
    );

    return result;
  }

  const cacheKey = `${fixedType ?? '*'}\u0000${targets
    .map(canonicalTarget)
    .sort()
    .join('\u0001')}`;
  const cached = cache?.get(cacheKey);

  if (cached !== undefined) return cached;

  const types = representativeTypes(schema, targets);
  const currentTypes = fixedType ? [fixedType] : types;

  const visitAncestors = (
    currentType: string,
    root: string | null,
    ancestors: string[],
    remaining: number
  ): boolean => {
    const context = { ancestors, root, type: currentType };

    if (
      targets.every((target) =>
        matchesCompiledSchemaTarget(schema, target, context)
      )
    ) {
      return true;
    }
    if (remaining === 0) return false;

    return types.some((type) =>
      visitAncestors(currentType, root, [...ancestors, type], remaining - 1)
    );
  };

  const result = currentTypes.some((type) =>
    roots.some((root) => visitAncestors(type, root, [], depth))
  );

  cache?.set(cacheKey, result);
  return result;
};

const canonicalizePropertyValue = (
  descriptor: PropertyValueDescriptor,
  value: unknown,
  source: Source<unknown>
): EditorJsonValue => {
  let canonical!: EditorJsonValue;

  if (descriptor.kind === 'set') {
    if (!Array.isArray(value)) {
      compileFailure(
        'invalid-property-default',
        `Set property default at ${source.path} must be an array.`,
        [source],
        source.path
      );
    }
    const itemDescriptor = (
      descriptor as PropertyValueDescriptor & {
        item?: PropertyValueDescriptor;
      }
    ).item;

    if (!itemDescriptor) {
      compileFailure(
        'invalid-property-descriptor',
        `Set property at ${source.path} needs an item descriptor.`,
        [source],
        source.path
      );
    }
    const items = new Map<string, EditorJsonValue>();

    for (const item of value as readonly unknown[]) {
      const compiled = canonicalizePropertyValue(
        getDefined(itemDescriptor),
        item,
        source
      );

      items.set(stableStringify(compiled), compiled);
    }

    canonical = Object.freeze(
      [...items]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, item]) => item)
    );
  } else {
    try {
      canonical = canonicalJson(value) as EditorJsonValue;
    } catch (error) {
      compileFailure(
        'invalid-property-default',
        `Schema property default at ${source.path} is not JSON: ${
          (error as Error).message
        }`,
        [source],
        source.path
      );
    }

    const validKind =
      descriptor.kind === 'json' ||
      (descriptor.kind === 'boolean' && typeof canonical === 'boolean') ||
      (descriptor.kind === 'enum' &&
        typeof canonical === 'string' &&
        (
          descriptor as PropertyValueDescriptor & {
            values: readonly string[];
          }
        ).values.includes(canonical)) ||
      (descriptor.kind === 'number' && typeof canonical === 'number') ||
      (descriptor.kind === 'string' && typeof canonical === 'string');

    if (!validKind) {
      compileFailure(
        'invalid-property-default',
        `Schema property default at ${source.path} does not match kind "${descriptor.kind}".`,
        [source],
        source.path
      );
    }
  }

  if (descriptor.validate) {
    let valid = false;

    try {
      valid = descriptor.validate(canonical);
    } catch (error) {
      compileFailure(
        'property-validation-failure',
        `Schema property validation at ${source.path} threw: ${
          (error as Error).message
        }`,
        [source],
        source.path
      );
    }
    if (!valid) {
      compileFailure(
        'property-validation-failure',
        `Schema property default at ${source.path} fails custom validation.`,
        [source],
        source.path
      );
    }
  }

  return canonical;
};

const clonePropertyDescriptor = (
  descriptor: PropertyValueDescriptor,
  source: Source<unknown>
): PropertyValueDescriptor => {
  if (
    !['boolean', 'enum', 'json', 'number', 'set', 'string'].includes(
      descriptor.kind
    ) ||
    typeof descriptor.omitDefault !== 'boolean' ||
    (descriptor.required !== undefined &&
      typeof descriptor.required !== 'boolean')
  ) {
    compileFailure(
      'invalid-property-descriptor',
      `Schema property at ${source.path} has an invalid value descriptor.`,
      [source],
      source.path
    );
  }

  const hasValidate = Object.hasOwn(descriptor, 'validate');
  const hasValidationVersion = Object.hasOwn(descriptor, 'validationVersion');
  const hasGenerate = Object.hasOwn(descriptor, 'generate');

  if (hasValidate !== hasValidationVersion) {
    compileFailure(
      'invalid-property-validation',
      `Schema property validation at ${source.path} must declare validate and validationVersion together.`,
      [source],
      source.path
    );
  }
  if (hasValidate) {
    if (typeof descriptor.validate !== 'function') {
      compileFailure(
        'invalid-property-validation',
        `Schema property validation at ${source.path} must provide a validator function.`,
        [source],
        source.path
      );
    }
    if (
      typeof descriptor.validationVersion !== 'number' ||
      !Number.isSafeInteger(descriptor.validationVersion) ||
      descriptor.validationVersion < 1
    ) {
      compileFailure(
        'invalid-property-validation',
        `Schema property validationVersion at ${source.path} must be a positive integer.`,
        [source],
        source.path
      );
    }
  }
  if (hasGenerate && typeof descriptor.generate !== 'function') {
    compileFailure(
      'invalid-property-generator',
      `Schema property generator at ${source.path} must be a function.`,
      [source],
      source.path
    );
  }

  let item: PropertyValueDescriptor | undefined;
  let values: readonly string[] | undefined;

  if (descriptor.kind === 'set') {
    const rawItem = (
      descriptor as PropertyValueDescriptor & {
        item?: PropertyValueDescriptor;
      }
    ).item;

    if (!rawItem) {
      compileFailure(
        'invalid-property-descriptor',
        `Set property at ${source.path} needs an item descriptor.`,
        [source],
        source.path
      );
    }
    item = clonePropertyDescriptor(getDefined(rawItem), source);
  } else if (descriptor.kind === 'enum') {
    const rawValues = (
      descriptor as PropertyValueDescriptor & {
        values?: readonly string[];
      }
    ).values;

    if (
      !Array.isArray(rawValues) ||
      rawValues.length === 0 ||
      rawValues.some(
        (value) => typeof value !== 'string' || value.length === 0
      ) ||
      new Set(rawValues).size !== rawValues.length
    ) {
      compileFailure(
        'invalid-property-descriptor',
        `Enum property at ${source.path} needs unique non-empty string values.`,
        [source],
        source.path
      );
    }
    values = Object.freeze([...getDefined(rawValues)]);
  }

  const hasDefault = Object.hasOwn(descriptor, 'default');
  let defaultValue: EditorJsonValue | undefined;

  if (hasDefault) {
    defaultValue = canonicalizePropertyValue(
      Object.freeze({
        ...descriptor,
        ...(item ? { item } : {}),
        ...(values ? { values } : {}),
      }),
      descriptor.default,
      source
    );
  }
  if (descriptor.omitDefault && !hasDefault) {
    compileFailure(
      'invalid-property-default',
      `Schema property at ${source.path} cannot omit a missing default.`,
      [source],
      source.path
    );
  }
  if (descriptor.required && (hasDefault || descriptor.omitDefault)) {
    compileFailure(
      'invalid-property-default',
      `Schema property at ${source.path} cannot combine required with default or omitDefault.`,
      [source],
      source.path
    );
  }
  if (
    hasGenerate &&
    (hasDefault || descriptor.omitDefault || descriptor.required)
  ) {
    compileFailure(
      'invalid-property-generator',
      `Schema property at ${source.path} cannot combine generate with default, omitDefault, or required.`,
      [source],
      source.path
    );
  }

  const cloned: Record<PropertyKey, unknown> = {
    ...(hasDefault ? { default: defaultValue } : {}),
    ...(item ? { item } : {}),
    kind: descriptor.kind,
    omitDefault: descriptor.omitDefault,
    required: descriptor.required ?? false,
    ...(hasValidationVersion
      ? { validationVersion: descriptor.validationVersion }
      : {}),
    ...(values ? { values } : {}),
  };

  if (descriptor.validate) {
    Object.defineProperty(cloned, 'validate', {
      enumerable: false,
      value: descriptor.validate,
    });
  }
  if (descriptor.generate) {
    Object.defineProperty(cloned, 'generate', {
      enumerable: false,
      value: descriptor.generate,
    });
  }

  return Object.freeze(cloned) as unknown as PropertyValueDescriptor;
};

const propertyKeyLabel = (key: SchemaPropertyKey) =>
  typeof key === 'string' ? key : `${key.prefix}*`;

export const unwrittenAs = (
  descriptor: PropertyValueDescriptor,
  value: unknown
) => {
  if (descriptor.generate !== undefined) return 'filled';
  if (
    !Object.hasOwn(descriptor, 'default') ||
    !jsonEqual(value, descriptor.default)
  ) {
    return null;
  }

  return descriptor.omitDefault ? 'left-out' : 'filled';
};

/** Canonical persisted identity for one schema property declaration. */
export const getCompiledSchemaPropertyId = (
  declaration: Readonly<{
    key: SchemaPropertyKey;
    placement: 'element' | 'text';
    target?: SchemaTarget | null;
  }>
): string => {
  const reflected = Reflect.get(declaration, compiledSchemaPropertyIdentity);
  const overridden =
    overriddenPropertyIds.get(declaration) ??
    (typeof reflected === 'string' ? reflected : undefined);

  if (overridden) return overridden;
  const selector =
    typeof declaration.key === 'string'
      ? `exact:${declaration.key}`
      : `prefix:${declaration.key.prefix}`;

  return `${declaration.placement}:${propertyKeyLabel(
    declaration.key
  )}@${hashSchemaIdentityString(
    `${selector}\u0000${canonicalTarget(declaration.target ?? null)}`
  )}`;
};

/**
 * Preserve one authored property's semantic identity after lowering.
 *
 * @internal
 */
export const preserveCompiledSchemaPropertyIdentity = <
  TProperty extends Readonly<{
    key: SchemaPropertyKey;
    placement: 'element' | 'text';
    target?: SchemaTarget | null;
  }>,
>(
  property: TProperty,
  authored: TProperty
): TProperty => {
  const preserved = { ...property };

  Object.defineProperty(preserved, compiledSchemaPropertyIdentity, {
    value: getCompiledSchemaPropertyId(authored),
  });

  return Object.freeze(preserved);
};

const propertySelectorsOverlap = (
  left: SchemaPropertyKey,
  right: SchemaPropertyKey
) => {
  if (typeof left === 'string') {
    return typeof right === 'string'
      ? left === right
      : left.startsWith(right.prefix);
  }
  if (typeof right === 'string') return right.startsWith(left.prefix);

  return (
    left.prefix.startsWith(right.prefix) || right.prefix.startsWith(left.prefix)
  );
};

const validatePropertyKey = (
  key: SchemaPropertyKey,
  placement: 'element' | 'text',
  source: Source<unknown>
) => {
  const reservedKeys =
    placement === 'element'
      ? [...RESERVED_PROPERTY_KEYS, 'id']
      : [...RESERVED_PROPERTY_KEYS];

  if (typeof key === 'string') {
    assertName(key, 'Schema property key', source);
    if (reservedKeys.includes(key)) {
      compileFailure(
        'reserved-property-key',
        `Schema ${placement} property at ${source.path} cannot claim reserved key "${key}".`,
        [source],
        source.path
      );
    }

    return key;
  }

  assertName(key.prefix, 'Schema property key prefix', source);
  const conflict = reservedKeys.find((reservedKey) =>
    reservedKey.startsWith(key.prefix)
  );

  if (conflict) {
    compileFailure(
      'reserved-property-key',
      `Schema ${placement} property prefix "${key.prefix}" claims reserved key "${conflict}".`,
      [source],
      source.path
    );
  }

  return Object.freeze({ kind: 'prefix' as const, prefix: key.prefix });
};

const canonicalDescriptor = (
  descriptor: PropertyValueDescriptor | StructuralPropertyValueDescriptor
): unknown => ({
  ...(Object.hasOwn(descriptor, 'default')
    ? { default: canonicalJson(descriptor.default) }
    : {}),
  ...(descriptor.kind === 'set'
    ? {
        item: canonicalDescriptor(
          (
            descriptor as PropertyValueDescriptor & {
              item: PropertyValueDescriptor;
            }
          ).item
        ),
      }
    : {}),
  ...(descriptor.kind === 'enum'
    ? {
        values: (
          descriptor as PropertyValueDescriptor & {
            values: readonly string[];
          }
        ).values,
      }
    : {}),
  kind: descriptor.kind,
  ...(('generated' in descriptor && descriptor.generated) ||
  ('generate' in descriptor && descriptor.generate)
    ? { generated: true }
    : {}),
  omitDefault: descriptor.omitDefault,
  required: descriptor.required,
  ...(descriptor.validationVersion
    ? { validationVersion: descriptor.validationVersion }
    : {}),
});

const compilePropertyLookup = (
  properties: readonly CompiledSchemaProperty[],
  placement: 'element' | 'text'
): CompiledSchemaPropertyLookup => {
  const exact = new Map<string, string[]>();
  const prefixes = new Map<string, string[]>();

  for (const property of properties) {
    if (property.placement !== placement) continue;
    const map = typeof property.key === 'string' ? exact : prefixes;
    const key =
      typeof property.key === 'string' ? property.key : property.key.prefix;
    const values = map.get(key) ?? [];

    values.push(property.id);
    map.set(key, values);
  }

  return Object.freeze({
    exact: freezeMap(
      new Map(
        [...exact]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, values]) => [key, Object.freeze(values.sort())] as const)
      )
    ),
    prefixes: Object.freeze(
      [...prefixes]
        .sort(
          ([left], [right]) =>
            right.length - left.length || left.localeCompare(right)
        )
        .map(([prefix, propertyIds]) =>
          Object.freeze({
            prefix,
            propertyIds: Object.freeze(propertyIds.sort()),
          })
        )
    ),
  });
};

export const resolveCompiledSchemaProperty = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties'> & {
    reservedElementId?: CompiledSchemaProperty | null;
  },
  placement: 'element' | 'text',
  key: string,
  context: CompiledSchemaTargetContext
): CompiledSchemaProperty | null => {
  if (placement === 'element' && key === 'id' && schema.reservedElementId) {
    return schema.reservedElementId;
  }

  const forbidsContentMarks =
    placement === 'text' &&
    context.type !== undefined &&
    schema.elements.byType.get(context.type)?.behavior.contentMarks === false;
  const lookup = schema.properties.lookup[placement];
  for (const id of lookup.exact.get(key) ?? []) {
    const property = schema.properties.byId.get(id);

    if (
      property &&
      !(forbidsContentMarks && property.role === 'content') &&
      matchesCompiledSchemaTarget(schema, property.target, context)
    ) {
      return property;
    }
  }

  for (const { prefix, propertyIds } of lookup.prefixes) {
    if (!key.startsWith(prefix)) continue;

    for (const id of propertyIds) {
      const property = schema.properties.byId.get(id);

      if (
        property &&
        !(forbidsContentMarks && property.role === 'content') &&
        matchesCompiledSchemaTarget(schema, property.target, context)
      ) {
        return property;
      }
    }
  }

  return null;
};

export const getCompiledPropertyMergeStrategy = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties'>,
  placement: 'element' | 'text',
  key: string,
  context: CompiledSchemaTargetContext
): CompiledSchemaPropertyMergeStrategy | null =>
  resolveCompiledSchemaProperty(schema, placement, key, context)?.merge ?? null;

export const schemaSetValuedResolver =
  (schema: Pick<CompiledEditorSchema, 'elements' | 'properties'>) =>
  (
    _node: unknown,
    key: string,
    context: Readonly<{
      ancestors: readonly string[];
      placement: 'element' | 'text';
      root: string | null;
      type: string;
    }>
  ): boolean =>
    getCompiledPropertyMergeStrategy(schema, context.placement, key, {
      ancestors: context.ancestors,
      root: context.root,
      type: context.type,
    }) === 'set';

export const getCompiledPropertyCandidates = (
  schema: Pick<CompiledEditorSchema, 'properties'> & {
    reservedElementId?: CompiledSchemaProperty | null;
  },
  placement: 'element' | 'text',
  key: string
) => {
  if (placement === 'element' && key === 'id' && schema.reservedElementId) {
    return [schema.reservedElementId];
  }

  const lookup = schema.properties.lookup[placement];
  const ids = [
    ...(lookup.exact.get(key) ?? []),
    ...lookup.prefixes.flatMap(({ prefix, propertyIds }) =>
      key.startsWith(prefix) ? propertyIds : []
    ),
  ];

  return ids.flatMap((id) => {
    const property = schema.properties.byId.get(id);

    return property ? [property] : [];
  });
};

const mixesMerges = (
  schema: Pick<CompiledEditorSchema, 'properties'>,
  ids: readonly string[]
): boolean => {
  const merges = new Set(
    ids.map((id) => schema.properties.byId.get(id)?.merge)
  );

  return merges.has('set') && merges.has('replace');
};

const placeDependentKeysBySchema = new WeakMap<object, Map<string, boolean>>();

/** @internal */
export const isPlaceDependentElementProperty = (
  schema: Pick<CompiledEditorSchema, 'properties'>,
  key: string
): boolean => {
  let byKey = placeDependentKeysBySchema.get(schema);

  if (byKey === undefined) {
    byKey = new Map();
    placeDependentKeysBySchema.set(schema, byKey);
  }

  let answer = byKey.get(key);

  if (answer === undefined) {
    answer = mixesMerges(
      schema,
      getCompiledPropertyCandidates(schema, 'element', key).map(({ id }) => id)
    );
    byKey.set(key, answer);
  }

  return answer;
};

const placeDependentBySchema = new WeakMap<object, boolean>();

/** @internal */
export const hasPlaceDependentElementProperty = (
  schema: Pick<CompiledEditorSchema, 'properties'>
): boolean => {
  const cached = placeDependentBySchema.get(schema);

  if (cached !== undefined) return cached;

  const { exact, prefixes } = schema.properties.lookup.element;
  const prefixIdsOf = (key: string) =>
    prefixes.flatMap(({ prefix, propertyIds }) =>
      key.startsWith(prefix) ? propertyIds : []
    );
  const result =
    [...exact.keys()].some((key) =>
      isPlaceDependentElementProperty(schema, key)
    ) ||
    prefixes.some(({ prefix }) => mixesMerges(schema, prefixIdsOf(prefix)));

  placeDependentBySchema.set(schema, result);

  return result;
};

type ContextAncestor =
  | Readonly<{ type?: unknown }>
  | Readonly<Record<string, unknown>>;

export const toCompiledTargetContext = (
  type: string,
  {
    ancestors = [],
    root,
  }: Readonly<{
    ancestors?: readonly ContextAncestor[];
    root?: string;
  }> = {}
): CompiledSchemaTargetContext => ({
  ancestors: ancestors.flatMap((ancestor) =>
    typeof ancestor.type === 'string' && ancestor.type.length > 0
      ? [ancestor.type]
      : []
  ),
  root: root === undefined || root === 'main' ? null : root,
  type,
});

export const toCompiledNodeContext = (
  node: Readonly<{ text?: unknown; type?: unknown }>,
  ancestors: readonly ContextAncestor[],
  root?: string
): CompiledSchemaTargetContext => {
  const typeOf = (at?: ContextAncestor) =>
    typeof at?.type === 'string' ? at.type : '';

  return typeof node.text === 'string'
    ? toCompiledTargetContext(typeOf(ancestors[0]), {
        ancestors: ancestors.slice(1),
        root,
      })
    : toCompiledTargetContext(typeOf(node), { ancestors, root });
};

const tracksPlacesBySchema = new WeakMap<object, boolean>();
const readsParentsBySchema = new WeakMap<object, boolean>();

const targetReadsParent = (target: SchemaTarget): boolean => {
  switch (target.kind) {
    case 'and':
    case 'or': {
      return target.targets.some(targetReadsParent);
    }
    case 'not': {
      return targetReadsParent(target.target);
    }
    case 'parent': {
      return true;
    }
    default: {
      return false;
    }
  }
};

/** @internal */
export const propertyTargetsReadParents = (
  schema: Pick<CompiledEditorSchema, 'properties'>
): boolean => {
  const cached = readsParentsBySchema.get(schema);

  if (cached !== undefined) return cached;

  const reads = [...schema.properties.byId.values()].some(
    (property) => property.target !== null && targetReadsParent(property.target)
  );

  readsParentsBySchema.set(schema, reads);

  return reads;
};

/**
 * Whether some declaration's target can fail at one place where its node
 * can stand and hold at another, so moving the node can leave its value
 * where the key has no place. For each type the node can have (a text's is
 * its parent's, which an undeclared element can be where the schema
 * preserves one), the target's context atoms, `parent` and `root`, take
 * every truth assignment, and a target whose answer changes tracks places.
 * Atoms count as independent, so the answer errs toward tracking.
 *
 * @internal
 */
export const tracksPlaces = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties' | 'unknown'>
): boolean => {
  const cached = tracksPlacesBySchema.get(schema);

  if (cached !== undefined) return cached;

  const types = [
    ...schema.elements.byType.keys(),
    ...(schema.unknown === 'preserve' ? [UNKNOWN_TYPE] : []),
  ];
  const atomsOf = (target: SchemaTarget, atoms: Set<string>) => {
    if (target.kind === 'and' || target.kind === 'or') {
      for (const child of target.targets) atomsOf(child, atoms);
    } else if (target.kind === 'not') {
      atomsOf(target.target, atoms);
    } else if (target.kind === 'parent' || target.kind === 'root') {
      atoms.add(canonicalTarget(target));
    }

    return atoms;
  };
  const holds = (
    target: SchemaTarget,
    type: string,
    truth: ReadonlyMap<string, boolean>
  ): boolean => {
    switch (target.kind) {
      case 'and': {
        return target.targets.every((child) => holds(child, type, truth));
      }
      case 'or': {
        return target.targets.some((child) => holds(child, type, truth));
      }
      case 'not': {
        return !holds(target.target, type, truth);
      }
      case 'type': {
        return target.type === type;
      }
      case 'types': {
        return target.types.includes(type);
      }
      case 'group': {
        return schema.elements.groups.get(target.group)?.has(type) ?? false;
      }
      default: {
        return getDefined(truth.get(canonicalTarget(target)));
      }
    }
  };
  const varies = (target: SchemaTarget, placement: 'element' | 'text') => {
    const atoms = [...atomsOf(target, new Set())];

    if (atoms.length > 12) return true;

    const answers = new Set<boolean>();

    for (const type of types) {
      for (let mask = 0; mask < 1 << atoms.length; mask += 1) {
        answers.add(
          holds(
            target,
            type,
            new Map(atoms.map((atom, bit) => [atom, (mask >> bit) % 2 === 1]))
          )
        );
      }
      // A text's type is its parent's, which changes with its place, so any
      // change across types counts; an element keeps its type.
      if (placement === 'element' && answers.size > 1) return true;
      if (placement === 'element') answers.clear();
    }

    return answers.size > 1;
  };
  const hasDisallowedContentMarks = [...schema.elements.byType.values()].some(
    (element) => !element.behavior.contentMarks
  );
  const hasAllowedContentMarks =
    schema.unknown === 'preserve' ||
    [...schema.elements.byType.values()].some(
      (element) =>
        (element.content?.allowsText ?? false) && element.behavior.contentMarks
    );
  const tracks = [...schema.properties.byId.values()].some(
    (property) =>
      (property.target !== null &&
        varies(property.target, property.placement)) ||
      (property.placement === 'text' &&
        property.role === 'content' &&
        hasDisallowedContentMarks &&
        hasAllowedContentMarks)
  );

  tracksPlacesBySchema.set(schema, tracks);

  return tracks;
};

const leftOutDefaultOf = ({ descriptor }: MutableProperty) =>
  unwrittenAs(descriptor, descriptor.default) === 'left-out'
    ? stableStringify(descriptor.default)
    : null;

const assertPropertyAgreesAcrossPlaces = (
  properties: readonly MutableProperty[]
) => {
  properties.forEach((left, index) => {
    for (const right of properties.slice(index + 1)) {
      if (
        left.placement !== right.placement ||
        !propertySelectorsOverlap(left.key, right.key)
      ) {
        continue;
      }
      const keys = [...new Set([left.key, right.key].map(propertyKeyLabel))];
      const label = `${left.placement} property ${keys
        .map((key) => `"${key}"`)
        .join(' and ')}`;
      const owners = `in declarations from "${left.owner}" and "${right.owner}"`;

      if (left.lifecycle.split !== right.lifecycle.split) {
        compileFailure(
          'property-split-by-place',
          `Schema ${label} drops on a split in one place and keeps in another, ${owners}.`,
          [left.source, right.source],
          right.source.path
        );
      }
      if (left.lifecycle.unique || right.lifecycle.unique) {
        compileFailure(
          'property-unique-declared-twice',
          `Schema ${label} is unique, so it takes one declaration, but ${left.source.path} from "${left.owner}" and ${right.source.path} from "${right.owner}" both declare it.`,
          [left.source, right.source],
          right.source.path
        );
      }
      if (
        (left.exclusiveGroupIds.length > 0 ||
          right.exclusiveGroupIds.length > 0) &&
        leftOutDefaultOf(left) !== leftOutDefaultOf(right)
      ) {
        compileFailure(
          'exclusive-property-default-by-place',
          `Schema ${label} is an exclusive group member whose default differs by place, ${owners}.`,
          [left.source, right.source],
          right.source.path
        );
      }
    }
  });
};

const compileEditorSchemaInternal = (
  inputRecords: readonly EditorSchemaContributionRecord[],
  revision: number,
  elementIdMint?: ElementIdMint
): CompiledEditorSchema => {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    compileFailure(
      'invalid-schema-revision',
      'Compiled schema revision must be a non-negative integer.',
      [],
      'revision'
    );
  }
  assertSchemaDeclarationOwnership(inputRecords);
  collectSchemaKeyDiagnostics(inputRecords);

  const explicitRecords = [...inputRecords].sort((left, right) =>
    left.pluginName.localeCompare(right.pluginName)
  );
  const duplicatePlugin = explicitRecords.find(
    (record, index) =>
      explicitRecords[index - 1]?.pluginName === record.pluginName
  );

  if (duplicatePlugin) {
    compileFailure(
      'duplicate-schema-contribution',
      `Editor plugin "${duplicatePlugin.pluginName}" contributes schema more than once.`,
      [duplicatePlugin.pluginName],
      'schema'
    );
  }

  const complete = explicitRecords.filter(({ contribution }) =>
    isCompleteSchemaDeclaration(contribution)
  );

  if (complete.length > 1) {
    compileFailure(
      'duplicate-complete-schema',
      `Schema contributions contain multiple complete schemas: ${complete
        .map(({ pluginName }) => pluginName)
        .join(', ')}.`,
      complete.map(({ pluginName }) => pluginName),
      'schema'
    );
  }

  const derivedBaseRecord = createDerivedBaseSchemaRecord(explicitRecords);
  const completeRecord: EditorSchemaContributionRecord =
    complete[0] ?? derivedBaseRecord;
  const records: readonly EditorSchemaContributionRecord[] = (
    complete.length === 0
      ? [...explicitRecords, derivedBaseRecord]
      : explicitRecords
  ).sort((left, right) => left.pluginName.localeCompare(right.pluginName));

  collectSchemaOwnershipConflictDiagnostics(records);
  const definition = completeRecord.contribution as EditorSchemaDefinition;
  const identitySource: Source<unknown> = {
    pluginName: completeRecord.pluginName,
    path: 'schema',
    value: definition,
  };

  const derived = isDerivedSchemaDefinition(definition);

  if (!derived) {
    assertName(definition.id, 'Editor schema id', identitySource);
    if (
      typeof definition.version !== 'number' ||
      !Number.isSafeInteger(definition.version) ||
      definition.version < 1
    ) {
      compileFailure(
        'invalid-schema-version',
        `Editor schema "${definition.id}" version must be a positive integer.`,
        [identitySource],
        'schema.version'
      );
    }
  }
  const unknownPolicy = definition.unknown ?? 'reject';

  if (unknownPolicy !== 'preserve' && unknownPolicy !== 'reject') {
    compileFailure(
      'invalid-unknown-policy',
      `${
        derived ? 'Derived editor schema' : `Editor schema "${definition.id}"`
      } unknown policy must be "preserve" or "reject".`,
      [identitySource],
      'schema.unknown'
    );
  }
  const groupParents = new Map<string, readonly string[]>(
    BUILT_IN_GROUPS.map((group) => [group, Object.freeze([])] as const)
  );
  const groupSources = new Map<string, Source<unknown>>();

  for (const record of records) {
    for (const [group, declaration] of Object.entries(
      record.contribution.groups ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<unknown> = {
        pluginName: record.pluginName,
        path: `groups.${group}`,
        value: declaration,
      };

      assertName(group, 'Schema group name', source);
      if (BUILT_IN_GROUP_SET.has(group)) {
        compileFailure(
          'reserved-group',
          `Schema group "${group}" is compiler-owned and cannot be redeclared.`,
          [source],
          source.path
        );
      }
      const known = groupSources.get(group);

      if (known) {
        compileFailure(
          'duplicate-group',
          `Schema group "${group}" is owned by both "${known.pluginName}" and "${record.pluginName}".`,
          [known, source],
          source.path
        );
      }
      const parents = sortedStrings(declaration.extends ?? []);

      groupSources.set(group, source);
      groupParents.set(group, Object.freeze(parents));
    }
  }

  for (const [group, parents] of groupParents) {
    for (const parent of parents) {
      if (!groupParents.has(parent)) {
        const source = getDefined(groupSources.get(group));

        compileFailure(
          'unknown-group',
          `Schema group "${group}" extends unknown group "${parent}".`,
          source ? [source] : [],
          `groups.${group}`
        );
      }
    }
  }
  const groupClosure = new Map<string, ReadonlySet<string>>();

  for (const group of [...groupParents.keys()].sort()) {
    resolveGroupClosure(group, groupParents, groupClosure);
  }

  const mutableElements = new Map<string, MutableElement>();

  for (const record of records) {
    for (const [type, input] of Object.entries(
      record.contribution.elements ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<SchemaElement> = {
        pluginName: record.pluginName,
        path: `elements.${type}`,
        value: input,
      };

      assertName(type, 'Schema element type', source);
      const known = mutableElements.get(type);

      if (known) {
        compileFailure(
          'duplicate-element-type',
          `Schema element type "${type}" is owned by both "${known.source.pluginName}" and "${record.pluginName}".`,
          [known.source, source],
          source.path
        );
      }

      const behavior = compileElementBehavior(source);
      const derivesVoidContent = behavior.void;

      if (derivesVoidContent && input.content) {
        compileFailure(
          'redundant-void-content',
          `Schema element "${type}" derives its canonical empty text child from void kind "${behavior.voidKind}" and cannot declare content.`,
          [source],
          `${source.path}.content`
        );
      }
      if (!derivesVoidContent && !input.content) {
        compileFailure(
          'missing-element-content',
          `Schema element "${type}" must declare content explicitly. Use schema.content.openBlocks() for open block content or schema.element.textBlock() for text content.`,
          [source],
          `${source.path}.content`
        );
      }
      const elementContent = derivesVoidContent
        ? CANONICAL_VOID_CONTENT
        : getDefined(input.content);
      const directGroups = new Set<string>([
        'all',
        'element',
        behavior.inline ? 'inline' : 'block',
      ]);

      for (const group of input.groups ?? []) {
        if (!groupParents.has(group)) {
          compileFailure(
            'unknown-group',
            `Schema element "${type}" references unknown group "${group}".`,
            [source],
            source.path
          );
        }
        if (group === 'text' || group === 'inline' || group === 'block') {
          compileFailure(
            'invalid-built-in-group',
            `Schema element "${type}" cannot declare compiler-owned group "${group}". Element and text membership is derived from the element definition.`,
            [source],
            source.path
          );
        }
        directGroups.add(group);
      }

      mutableElements.set(type, {
        behavior,
        content: elementContent,
        contentRoots: new Map(
          Object.entries(input.contentRoots ?? {}).map(
            ([slot, contentRoot]: [string, SchemaContentRootInput]) => [
              slot,
              {
                pluginName: record.pluginName,
                path: `${source.path}.contentRoots.${slot}`,
                value: Object.hasOwn(contentRoot, 'allowed')
                  ? Object.freeze({
                      content: contentRoot as SchemaContent,
                      ownership: 'exclusive' as const,
                    })
                  : (contentRoot as SchemaContentRoot),
              },
            ]
          )
        ),
        directGroups,
        input,
        source,
        type,
      });
    }
  }

  const elementTypes = new Set(mutableElements.keys());
  const inlineTypes = new Set(
    [...mutableElements].flatMap(([type, element]) =>
      element.behavior.inline ? [type] : []
    )
  );
  const textGroups = resolveMembership(
    new Set(['all', 'inline', 'text']),
    groupParents,
    groupClosure
  );
  const getMemberships = () => {
    const memberships = new Map<string, Set<string>>();

    for (const [type, element] of mutableElements) {
      memberships.set(
        type,
        resolveMembership(element.directGroups, groupParents, groupClosure)
      );
    }

    return memberships;
  };
  const toGroupMembers = (
    memberships: ReadonlyMap<string, ReadonlySet<string>>
  ) => {
    const groups = new Map<string, Set<string>>(
      [...groupParents.keys()].map((group) => [group, new Set()])
    );

    for (const [type, names] of memberships) {
      for (const group of names) groups.get(group)?.add(type);
    }

    return groups;
  };

  const initialMemberships = getMemberships();
  for (const [type, names] of initialMemberships) {
    const element = getDefined(mutableElements.get(type));
    const invalidClassification =
      names.has('text') ||
      names.has('inline') !== element.behavior.inline ||
      (element.behavior.inline &&
        (names.has('block') || names.has('textBlock')));

    if (invalidClassification) {
      const { source } = element;

      compileFailure(
        'invalid-built-in-group',
        `Schema element "${type}" has compiler-owned group membership that contradicts its behavior.`,
        [source],
        source.path
      );
    }
  }
  const initialGroups = toGroupMembers(initialMemberships);

  for (const element of mutableElements.values()) {
    if (!element.behavior.inline) {
      const source: Source<SchemaContent> = {
        pluginName: element.source.pluginName,
        path: `${element.source.path}.content`,
        value: element.content,
      };
      const program = compileContent(
        source,
        elementTypes,
        inlineTypes,
        initialGroups,
        textGroups,
        unknownPolicy
      );

      if (program.allowsText && !element.behavior.void) {
        element.directGroups.add('textBlock');
      } else {
        if (initialMemberships.get(element.type)?.has('textBlock')) {
          compileFailure(
            'invalid-built-in-group',
            `Schema element "${element.type}" declares compiler-owned group "textBlock", but its content admits no text.`,
            [element.source],
            element.source.path
          );
        }
        if (element.input.ownsExit) {
          compileFailure(
            'invalid-element-behavior',
            `Schema element "${element.type}" declares ownsExit but is not a text block.`,
            [element.source],
            `${element.source.path}.ownsExit`
          );
        }
      }
    }
  }

  const memberships = getMemberships();
  const mutableGroups = toGroupMembers(memberships);
  const rootsByName = new Map<string, Source<SchemaContent>>();
  const primaryRoot: Source<SchemaContent> = {
    pluginName: completeRecord.pluginName,
    path: 'root',
    value: definition.root,
  };

  for (const record of records) {
    for (const [name, root] of Object.entries(
      record.contribution.roots ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<SchemaContent> = {
        pluginName: record.pluginName,
        path: `roots.${name}`,
        value: root,
      };

      assertName(name, 'Schema root name', source);
      if (name === RESERVED_PRIMARY_ROOT) {
        compileFailure(
          'reserved-primary-root',
          'Named schema roots cannot declare "main"; use the singular root field.',
          [source],
          source.path
        );
      }
      if (!isDocumentRootKey(name)) {
        compileFailure(
          'invalid-root-name',
          `Invalid document root key ${name}.`,
          [source],
          source.path
        );
      }
      const known = rootsByName.get(name);

      if (known) {
        compileFailure(
          'duplicate-root',
          `Schema root "${name}" is owned by both "${known.pluginName}" and "${record.pluginName}".`,
          [known, source],
          source.path
        );
      }
      rootsByName.set(name, source);
    }
  }
  const compiledRecordSets = compileSchemaRecordSets(records);

  const rootNames = new Set(rootsByName.keys());
  const targetSchema = {
    elements: {
      byType: mutableElements,
      groups: mutableGroups,
    },
    roots: rootsByName,
    unknown: unknownPolicy,
  } as unknown as Pick<CompiledEditorSchema, 'elements' | 'roots' | 'unknown'>;
  const targetSatisfiabilityCache = new Map<string, boolean>();
  const assertContentRoot = (
    root: SchemaContentRoot,
    source: Source<unknown>
  ) => {
    if (root.ownership !== 'exclusive' && root.ownership !== 'shared') {
      compileFailure(
        'invalid-content-root-ownership',
        `Schema content root at ${source.path} ownership must be "exclusive" or "shared".`,
        [source],
        `${source.path}.ownership`
      );
    }
    if (root.structure === undefined) return;
    if (root.structure?.kind !== 'set') {
      compileFailure(
        'invalid-content-root-structure',
        `Schema content root at ${source.path} structure must be { kind: "set" }.`,
        [source],
        `${source.path}.structure`
      );
    }
    if (root.ownership !== 'exclusive') {
      compileFailure(
        'invalid-content-root-structure',
        `Schema content root at ${source.path} declares a set, which needs ownership "exclusive".`,
        [source],
        `${source.path}.structure`
      );
    }
  };

  for (const element of mutableElements.values()) {
    for (const [slot, root] of element.contentRoots) {
      assertName(slot, 'Schema content root slot', root);
      assertContentRoot(root.value, root);
    }
  }
  for (const record of records) {
    for (const [index, contribution] of (
      record.contribution.contentRoots ?? []
    ).entries()) {
      const source: Source<SchemaContentRootContribution> = {
        pluginName: record.pluginName,
        path: `contentRoots.${index}`,
        value: contribution,
      };

      assertName(contribution.slot, 'Schema content root slot', source);
      assertContentRoot(contribution, source);
      const projectedTarget = cloneElementTarget(
        contribution.target,
        {
          ...source,
          path: `${source.path}.target`,
        },
        elementTypes,
        mutableGroups,
        rootNames
      );
      let matched = false;

      for (const [type, element] of mutableElements) {
        if (
          !targetCombinationIsSatisfiable(
            targetSchema,
            [projectedTarget],
            type,
            targetSatisfiabilityCache
          )
        ) {
          continue;
        }
        matched = true;
        const previous = element.contentRoots.get(contribution.slot);

        if (previous) {
          compileFailure(
            'content-root-slot-conflict',
            `Schema content root slot "${contribution.slot}" for element type "${type}" is declared by both "${previous.pluginName}" and "${record.pluginName}".`,
            [previous, source],
            source.path
          );
        }
        element.contentRoots.set(
          contribution.slot,
          Object.freeze({
            pluginName: record.pluginName,
            path: source.path,
            value: Object.freeze({
              content: contribution.content,
              ownership: contribution.ownership,
              ...(contribution.structure
                ? { structure: contribution.structure }
                : {}),
            }),
          })
        );
      }
      if (!matched) {
        compileFailure(
          'unsatisfied-content-root-target',
          `Schema content root slot "${contribution.slot}" at ${source.path} does not target any element type.`,
          [source],
          `${source.path}.target`
        );
      }
    }
  }

  for (const element of mutableElements.values()) {
    for (const root of element.contentRoots.values()) {
      if (root.value.structure && !element.behavior.void) {
        compileFailure(
          'invalid-content-root-structure',
          `Schema content root at ${root.path} declares a set, which needs a void owner, and element type "${element.type}" is not void.`,
          [root],
          `${root.path}.structure`
        );
      }
    }
  }

  const assertRootHasNoInlineTypes = (
    program: MutableContentProgram,
    label: string,
    source: Source<SchemaContent>
  ) => {
    const inlineChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter((type) => inlineTypes.has(type))
    );

    if (inlineChildTypes.length === 0) return;

    const inlineChildren =
      inlineChildTypes.length === 1
        ? `inline element type "${inlineChildTypes[0]}"`
        : `inline element types ${inlineChildTypes
            .map((type) => `"${type}"`)
            .join(', ')}`;

    compileFailure(
      'inline-in-root-content',
      `${label} allows ${inlineChildren}, but a root holds blocks only. Use schema.content.openBlocks() or block types instead.`,
      [
        source,
        ...inlineChildTypes.map(
          (type) => getDefined(mutableElements.get(type)).source
        ),
      ],
      source.path
    );
  };

  const mutablePrograms = new Map<string, MutableContentProgram>();
  for (const element of mutableElements.values()) {
    const source: Source<SchemaContent> = {
      pluginName: element.source.pluginName,
      path: `${element.source.path}.content`,
      value: element.content,
    };
    const program = compileContent(
      source,
      elementTypes,
      inlineTypes,
      mutableGroups,
      textGroups,
      unknownPolicy
    );

    if (element.input.contentMarks !== undefined && !program.allowsText) {
      compileFailure(
        'invalid-element-behavior',
        `Schema element "${element.type}" declares contentMarks, which only an element whose content admits text can declare.`,
        [element.source],
        `${element.source.path}.contentMarks`
      );
    }

    const blockChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter(
        (type) => mutableElements.get(type)?.behavior.inline === false
      )
    );
    const inlineChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter(
        (type) => mutableElements.get(type)?.behavior.inline
      )
    );

    if (element.behavior.inline && blockChildTypes.length > 0) {
      const blockChildren =
        blockChildTypes.length === 1
          ? `block child type "${blockChildTypes[0]}"`
          : `block child types ${blockChildTypes
              .map((type) => `"${type}"`)
              .join(', ')}`;

      compileFailure(
        'inline-content-rejects-blocks',
        `Schema inline element "${element.type}" allows ${blockChildren}, but inline element content can contain only text and inline elements.`,
        [
          source,
          ...blockChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
        ],
        source.path
      );
    }
    if (element.behavior.inline && program.allowsUnknownElements) {
      compileFailure(
        'inline-content-rejects-unknown-elements',
        `Schema inline element "${element.type}" allows unknown element children, but undeclared elements cannot be proven inline.`,
        [source],
        source.path
      );
    }

    if (
      (program.allowsText || inlineChildTypes.length > 0) &&
      (blockChildTypes.length > 0 ||
        program.allowsUnknownElements ||
        (program.prefix?.length ?? 0) > 0)
    ) {
      const mixedWith = [
        ...(blockChildTypes.length > 0 ? ['blocks'] : []),
        ...(program.allowsUnknownElements ? ['undeclared elements'] : []),
        ...((program.prefix?.length ?? 0) > 0 ? ['a required prefix'] : []),
      ].join(' and ');
      const prefixSources = (program.prefix ?? []).map(
        (slot) => getDefined(mutableElements.get(slot.type)).source
      );

      compileFailure(
        'mixed-element-content',
        `Schema element "${element.type}" mixes text or inline content with ${mixedWith}. Use schema.element.textBlock() for text and inline elements, or schema.content.openBlocks() or block types for block content.`,
        [
          source,
          ...blockChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
          ...inlineChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
          ...prefixSources,
        ],
        source.path
      );
    }

    if (inlineChildTypes.length > 0) {
      const inlineChildren =
        inlineChildTypes.length === 1
          ? `inline child type "${inlineChildTypes[0]}"`
          : `inline child types ${inlineChildTypes
              .map((type) => `"${type}"`)
              .join(', ')}`;

      if (!program.allowsText) {
        compileFailure(
          'inline-content-requires-text',
          `Schema element "${element.type}" allows ${inlineChildren}, but canonical inline content requires text spacers.`,
          [source],
          source.path
        );
      }
      if (program.max !== null && program.max < 3) {
        compileFailure(
          'inline-content-requires-spacers',
          `Schema element "${element.type}" allows ${inlineChildren}, but maximum content cardinality ${program.max} cannot fit one inline child and its two canonical text spacers.`,
          [source],
          source.path
        );
      }
    }

    const reach = canonicalMinimumReach(program.remainder ?? program, (type) =>
      Boolean(mutableElements.get(type)?.behavior.inline)
    );

    if (reach !== null) {
      compileFailure(
        'unconstructible-content-minimum',
        `Schema element "${element.type}" requires ${reach.min} children after any prefix, but canonical content reaches ${reach.reached} with its default.`,
        [source],
        source.path
      );
    }

    mutablePrograms.set(`element:${element.type}`, program);
    for (const [slot, root] of element.contentRoots) {
      const contentSource: Source<SchemaContent> = {
        pluginName: root.pluginName,
        path: `${root.path}.content`,
        value: root.value.content,
      };

      assertName(slot, 'Schema content root slot', contentSource);
      const innerProgram = compileContent(
        contentSource,
        elementTypes,
        inlineTypes,
        mutableGroups,
        textGroups,
        unknownPolicy
      );

      if (innerProgram.allowsText) {
        compileFailure(
          'text-in-root-content',
          `Projected root grammar at ${contentSource.path} cannot allow text nodes.`,
          [contentSource],
          contentSource.path
        );
      }
      assertRootHasNoInlineTypes(
        innerProgram,
        `Projected root grammar at ${contentSource.path}`,
        contentSource
      );
      if (root.value.structure) {
        const joinable = [...innerProgram.allowedElementTypes].find((type) => {
          const behavior = mutableElements.get(type)?.behavior;

          return !behavior?.object && !behavior?.void;
        });

        if (joinable !== undefined || innerProgram.allowsUnknownElements) {
          compileFailure(
            'invalid-content-root-structure',
            `Schema content root at ${
              root.path
            } declares a set, whose members must each be an object or a void element, and ${
              joinable === undefined ? 'an unknown element' : `"${joinable}"`
            } is neither.`,
            [root],
            `${root.path}.structure`
          );
        }
      }
      mutablePrograms.set(`contentRoot:${element.type}:${slot}`, innerProgram);
    }
  }

  const primaryProgram = compileContent(
    primaryRoot,
    elementTypes,
    inlineTypes,
    mutableGroups,
    textGroups,
    unknownPolicy
  );

  if (primaryProgram.allowsText) {
    compileFailure(
      'text-in-root-content',
      'The primary root grammar cannot allow text nodes.',
      [primaryRoot],
      primaryRoot.path
    );
  }
  assertRootHasNoInlineTypes(
    primaryProgram,
    'The primary root grammar',
    primaryRoot
  );
  mutablePrograms.set('root', primaryProgram);
  for (const [name, source] of [...rootsByName].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const program = compileContent(
      source,
      elementTypes,
      inlineTypes,
      mutableGroups,
      textGroups,
      unknownPolicy
    );

    if (program.allowsText) {
      compileFailure(
        'text-in-root-content',
        `Named root "${name}" grammar cannot allow text nodes.`,
        [source],
        source.path
      );
    }
    assertRootHasNoInlineTypes(program, `Named root "${name}" grammar`, source);
    mutablePrograms.set(`root:${name}`, program);
  }

  const constructible = new Set<string>();
  const constructing: string[] = [];
  const validateElementConstruction = (type: string) => {
    if (constructible.has(type)) return;
    const cycleIndex = constructing.indexOf(type);

    if (cycleIndex !== -1) {
      const cycle = [...constructing.slice(cycleIndex), type];
      const element = getDefined(mutableElements.get(type));

      compileFailure(
        'cyclic-content-default',
        `Schema construction defaults contain a cycle: ${cycle.join(' -> ')}.`,
        [element.source],
        element.source.path
      );
    }

    constructing.push(type);
    const contentRootProgramIds = [
      ...(mutableElements.get(type)?.contentRoots.keys() ?? []),
    ].map((slot) => `contentRoot:${type}:${slot}`);

    for (const programId of [`element:${type}`, ...contentRootProgramIds]) {
      const program = mutablePrograms.get(programId);
      const plan =
        program?.declaredDefaultPlan ??
        program?.remainder?.declaredDefaultPlan ??
        program?.defaultPlan;

      if (plan?.kind === 'element') validateElementConstruction(plan.type);
      for (const slot of program?.prefix ?? []) {
        validateElementConstruction(slot.type);
      }
    }
    constructing.pop();
    constructible.add(type);
  };

  for (const program of mutablePrograms.values()) {
    const plan =
      program.declaredDefaultPlan ??
      program.remainder?.declaredDefaultPlan ??
      program.defaultPlan;

    if (plan?.kind === 'element') {
      validateElementConstruction(plan.type);
    }
    for (const slot of program.prefix ?? []) {
      validateElementConstruction(slot.type);
    }
  }

  const frozenPrograms = new Map<string, CompiledSchemaContentProgram>();
  const defaultPlans = new Map<string, CompiledSchemaConstructionPlan>();

  for (const [id, program] of [...mutablePrograms].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const frozen = freezeContentProgram(program);

    frozenPrograms.set(id, frozen);
    if (frozen.defaultPlan) defaultPlans.set(id, frozen.defaultPlan);
  }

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

  const compiledProperties = mutableProperties
    .map((property) => {
      const id = property.semanticId ?? getCompiledSchemaPropertyId(property);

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
  const canonicalModel = {
    elements: [...compiledElements].map(([type, element]) => ({
      behavior: canonicalSchemaElementBehavior(
        declaredContractBehavior(element.behavior)
      ),
      content: element.content
        ? canonicalContentProgram(element.content)
        : null,
      contentRoots: [...element.contentRoots].map(([slot, root]) => ({
        content: canonicalContentProgram(root.content),
        ownership: root.ownership,
        slot,
        ...(root.structure ? { structure: root.structure } : {}),
      })),
      construction: {
        materializedPropertyIds: sortedStrings(
          element.construction.materializedPropertyIds
        ),
        propertyIds: sortedStrings(element.construction.propertyIds),
      },
      groups: sortedStrings(element.groups),
      slice: canonicalSlicePolicy(element.slice),
      ...(element.structure ? { structure: element.structure } : {}),
      type,
    })),
    groups: [...mutableGroups]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([group, members]) => ({
        group,
        members: sortedStrings(members),
      })),
    properties: compiledProperties.map((property) => ({
      descriptor: canonicalDescriptor(property.descriptor),
      exclusiveGroupIds: property.exclusiveGroupIds,
      id: property.id,
      key:
        typeof property.key === 'string'
          ? { exact: property.key }
          : { prefix: property.key.prefix },
      lifecycle: property.lifecycle,
      merge: property.merge,
      placement: property.placement,
      ...(property.references
        ? { references: { key: property.references.key } }
        : {}),
      role: property.role,
      target: canonicalTarget(property.target),
    })),
    root: canonicalContentProgram(primaryProgram),
    roots: [...roots].map(([name, root]) => ({
      ...canonicalContentProgram(root.content),
      name,
    })),
    storageRevision: 4,
    unknown: unknownPolicy,
  };
  const fingerprint = `fnv1a64:${hashSchemaIdentityString(
    stableStringify(canonicalModel)
  )}`;
  const vocabulary = Object.freeze({
    elementTypes: Object.freeze(sortedStrings(elementTypes)),
    groupNames: Object.freeze(sortedStrings(groupParents.keys())),
    propertyIds: Object.freeze(compiledProperties.map(({ id }) => id)),
    rootNames: Object.freeze(sortedStrings(rootNames)),
  });
  const frozenGroups = freezeSetMap(mutableGroups);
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
  const everyElementHasId = true;

  return Object.freeze({
    diagnostics: Object.freeze([]),
    elementIdMint: mint,
    elements,
    everyElementHasId,
    identity: derived
      ? Object.freeze({ fingerprint, kind: 'derived' })
      : Object.freeze({
          fingerprint,
          id: definition.id,
          kind: 'named',
          version: definition.version,
        }),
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
    roots: freezeMap(roots),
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

const compileSchemaRecordSets = (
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

const toStructuralRecordSets = (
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

    if (!existingSet || existingSet.history !== currentSet.history) {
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

const EDITOR_SCHEMA_CONTRACT_FORMAT = 1 as const;

type EditorSchemaContractEntry<TValue> = readonly [string, TValue];

export type EditorSchemaContractContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  defaultPlan: CompiledSchemaConstructionPlan | null;
  max: number | null;
  min: number;
  prefix?: readonly CompiledSchemaContentPrefixSlot[];
  remainder?: EditorSchemaContractContentProgram;
}>;

const canonicalContentProgram = (
  program: CompiledSchemaContentProgram | EditorSchemaContractContentProgram
): Readonly<Record<string, unknown>> => ({
  allowedElementTypes: sortedStrings(program.allowedElementTypes),
  allowsText: program.allowsText,
  allowsUnknownElements: program.allowsUnknownElements,
  defaultPlan: program.defaultPlan,
  max: program.max,
  min: program.min,
  ...(program.prefix ? { prefix: program.prefix } : {}),
  ...(program.remainder
    ? { remainder: canonicalContentProgram(program.remainder) }
    : {}),
});

export type EditorSchemaContractContentRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  ownership: SchemaContentRootOwnership;
  structure?: SchemaContentRootStructure;
}>;

export type EditorSchemaContractElementBehavior = Readonly<
  Omit<CompiledSchemaElementBehavior, 'contentMarks' | 'ownsExit'> & {
    /** Present only where an element declares `contentMarks: false`. */
    contentMarks?: false;
    /**
     * Present only where a text block declares `ownsExit`; voids and objects
     * own their exit by kind and never carry it.
     */
    ownsExit?: true;
  }
>;

export type EditorSchemaContractElement = Readonly<{
  behavior: EditorSchemaContractElementBehavior;
  content: EditorSchemaContractContentProgram | null;
  contentRoots: ReadonlyArray<
    EditorSchemaContractEntry<EditorSchemaContractContentRoot>
  >;
  construction: Readonly<{
    materializedPropertyIds: readonly string[];
    propertyIds: readonly string[];
  }>;
  groups: readonly string[];
  propertyIds: readonly string[];
  slice: Readonly<
    Omit<CompiledSchemaElement['slice'], 'endMatter' | 'plainText'> & {
      endMatter?: boolean;
      plainText?: boolean;
    }
  >;
  structure?: EditorSchemaElementStructure;
  type: string;
}>;

export type EditorSchemaContractRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  name: string | null;
}>;

export type EditorSchemaContract = Readonly<{
  diagnostics: readonly EditorSchemaDiagnostic[];
  elements: Readonly<{
    allowedChildren: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
    allowedParents: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
    byType: readonly EditorSchemaContractElement[];
    contentPrograms: ReadonlyArray<
      EditorSchemaContractEntry<EditorSchemaContractContentProgram>
    >;
    defaultPlans: ReadonlyArray<
      EditorSchemaContractEntry<CompiledSchemaConstructionPlan>
    >;
    groups: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
    textGroups: readonly string[];
    wrapperPlans: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
  }>;
  fingerprint: string;
  formatVersion: typeof EDITOR_SCHEMA_CONTRACT_FORMAT;
  identity: EditorSchemaIdentity;
  primaryRoot: EditorSchemaContractRoot;
  properties: Readonly<{
    byId: readonly StructuralCompiledSchemaProperty[];
    conflictsByPropertyId: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
    elementAllowedByType: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
    lifecycle: ReadonlyArray<
      EditorSchemaContractEntry<CompiledSchemaProperty['lifecycle']>
    >;
    lookup: Readonly<{
      element: Readonly<{
        exact: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
        prefixes: readonly CompiledSchemaPropertyKeyPrefix[];
      }>;
      text: Readonly<{
        exact: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
        prefixes: readonly CompiledSchemaPropertyKeyPrefix[];
      }>;
    }>;
    mergeStrategies: ReadonlyArray<
      EditorSchemaContractEntry<CompiledSchemaPropertyMergeStrategy>
    >;
    membersByExclusiveGroup: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
    textAllowedByParentType: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
  }>;
  revision: number;
  roots: readonly EditorSchemaContractRoot[];
  /**
   * Storage wire revision of the compiled schema. Revision 1 stores every
   * written value, even one equal to its default, so a contract without it
   * describes an editor that dropped such writes. Revision 2 also stores spare
   * blocks, which an older editor would build with values of its own making.
   * Revision 3 stores a reserved element id on every element. Revision 4
   * includes set-structured content roots in the schema fingerprint.
   */
  storageRevision?: 1 | 2 | 3 | 4;
  unknown: EditorSchemaUnknownPolicy;
  vocabulary: CompiledSchemaVocabulary;
}>;

/**
 * The split policy of an element property whose declaration names none, so a
 * split never copies a generated value onto its second half.
 */
export const defaultSplitOf = (descriptor: PropertyValueDescriptor) =>
  descriptor.generate ? ('drop' as const) : ('preserve' as const);

/** Whether `target` holds wherever a node of its types stands. */
const isPlaceFreeTarget = (target: SchemaTarget | null): boolean => {
  if (!target) return true;

  switch (target.kind) {
    case 'parent':
    case 'root': {
      return false;
    }
    case 'not': {
      return isPlaceFreeTarget(target.target);
    }
    case 'and':
    case 'or': {
      return target.targets.every(isPlaceFreeTarget);
    }
    default: {
      return true;
    }
  }
};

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
const retypeDropOf = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'unknown'>,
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
  const preserves = schema.unknown === 'preserve';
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
  Readonly<{ dropped: ReadonlySet<string>; handover: ReadonlySet<string> }>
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

export type SchemaSides = Readonly<{
  after: CompiledEditorSchema;
  before: CompiledEditorSchema;
}>;

const ROOT_SLOTS = new WeakMap<CompiledEditorSchema, ContentRootSlots>();

export const contentRootSlotsOf = (schema: CompiledEditorSchema) => {
  let slots = ROOT_SLOTS.get(schema);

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
    ROOT_SLOTS.set(schema, slots);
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

export type EditorSchemaContractChangeKind =
  | 'element-added'
  | 'element-changed'
  | 'element-content-expanded'
  | 'element-content-restricted'
  | 'element-removed'
  | 'element-renamed'
  | 'property-added'
  | 'property-changed'
  | 'property-removed'
  | 'property-renamed'
  | 'property-required'
  | 'root-added'
  | 'root-changed'
  | 'root-content-expanded'
  | 'root-content-restricted'
  | 'root-removed'
  | 'storage-revision-changed'
  | 'unknown-policy-expanded'
  | 'unknown-policy-restricted';

export type EditorSchemaContractChange = Readonly<{
  from?: string;
  impact: 'compatible' | 'migration-required';
  kind: EditorSchemaContractChangeKind;
  path: string;
  to?: string;
}>;

export type EditorSchemaContractDiff = Readonly<{
  changes: readonly EditorSchemaContractChange[];
  fromFingerprint: string;
  requiresMigration: boolean;
  toFingerprint: string;
}>;

const freezeSortedStrings = (values: Iterable<string>) =>
  Object.freeze(sortedStrings(values));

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

// Paste flattening does not change valid document trees, so omit it from the persisted canonical fingerprint.
const canonicalSlicePolicy = ({
  endMatter,
  plainText: _plainText,
  ...policy
}: CompiledSchemaElement['slice'] | EditorSchemaContractElement['slice']) =>
  Object.freeze({ ...policy, ...(endMatter ? { endMatter: true } : {}) });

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

  return cloneFrozen({
    diagnostics: structural.diagnostics,
    elements: Object.freeze({
      allowedChildren: contractStringSets(structural.elements.allowedChildren),
      allowedParents: contractStringSets(structural.elements.allowedParents),
      byType: Object.freeze(
        [...structural.elements.byType.values()]
          .sort((left, right) => left.type.localeCompare(right.type))
          .map(contractElement)
      ),
      contentPrograms: mapEntries(
        structural.elements.contentPrograms,
        contractContentProgram
      ),
      defaultPlans: mapEntries(
        structural.elements.defaultPlans,
        (value) => value
      ),
      groups: contractStringSets(structural.elements.groups),
      textGroups: freezeSortedStrings(structural.elements.textGroups),
      wrapperPlans: mapEntries(structural.elements.wrapperPlans, (value) =>
        Object.freeze([...value])
      ),
    }),
    fingerprint: structural.identity.fingerprint,
    formatVersion: EDITOR_SCHEMA_CONTRACT_FORMAT,
    identity: structural.identity,
    primaryRoot: contractRoot(structural.primaryRoot),
    properties: Object.freeze({
      byId: Object.freeze(
        [...structural.properties.byId.values()].sort((left, right) =>
          left.id.localeCompare(right.id)
        )
      ),
      conflictsByPropertyId: contractStringSets(
        structural.properties.conflictsByPropertyId
      ),
      elementAllowedByType: contractStringSets(
        structural.properties.elementAllowedByType
      ),
      lifecycle: mapEntries(structural.properties.lifecycle, (value) => value),
      lookup: Object.freeze({
        element: Object.freeze({
          exact: mapEntries(
            structural.properties.lookup.element.exact,
            (value) => Object.freeze([...value])
          ),
          prefixes: structural.properties.lookup.element.prefixes,
        }),
        text: Object.freeze({
          exact: mapEntries(structural.properties.lookup.text.exact, (value) =>
            Object.freeze([...value])
          ),
          prefixes: structural.properties.lookup.text.prefixes,
        }),
      }),
      mergeStrategies: mapEntries(
        structural.properties.mergeStrategies,
        (value) => value
      ),
      membersByExclusiveGroup: contractStringSets(
        structural.properties.membersByExclusiveGroup
      ),
      textAllowedByParentType: contractStringSets(
        structural.properties.textAllowedByParentType
      ),
    }),
    revision: structural.revision,
    storageRevision: 4,
    roots: Object.freeze(
      [...structural.roots.values()]
        .sort((left, right) =>
          (left.name ?? '').localeCompare(right.name ?? '')
        )
        .map(contractRoot)
    ),
    unknown: structural.unknown,
    vocabulary: structural.vocabulary,
  });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isContractEntryArray = (
  value: unknown,
  isValue: (value: unknown) => boolean
) =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isValue(entry[1])
  );

const isContractConstructionPlan = (value: unknown) =>
  isRecord(value) &&
  (value.kind === 'text' ||
    (value.kind === 'element' &&
      typeof value.type === 'string' &&
      (value.properties === undefined || isRecord(value.properties))));

const isContractContentProgram = (value: unknown): boolean =>
  isRecord(value) &&
  isStringArray(value.allowedElementTypes) &&
  typeof value.allowsText === 'boolean' &&
  typeof value.allowsUnknownElements === 'boolean' &&
  (value.defaultPlan === null ||
    isContractConstructionPlan(value.defaultPlan)) &&
  Number.isSafeInteger(value.min) &&
  (value.min as number) >= 0 &&
  (value.max === null ||
    (Number.isSafeInteger(value.max) &&
      (value.max as number) >= (value.min as number))) &&
  (value.prefix === undefined ||
    (Array.isArray(value.prefix) &&
      value.prefix.length > 0 &&
      value.prefix.every(
        (slot) =>
          isRecord(slot) &&
          typeof slot.type === 'string' &&
          isRecord(slot.properties)
      ) &&
      isContractContentProgram(value.remainder))) &&
  (value.prefix !== undefined || value.remainder === undefined);

const isContractContentRoot = (value: unknown) =>
  isRecord(value) &&
  isContractContentProgram(value.content) &&
  (value.ownership === 'exclusive' || value.ownership === 'shared') &&
  (value.structure === undefined ||
    (isRecord(value.structure) && value.structure.kind === 'set'));

const isContractElementBehavior = (value: unknown) =>
  isRecord(value) &&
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
  typeof value.id === 'string' &&
  typeof value.key === 'string' &&
  value.kind === 'schema-property' &&
  value.placement === 'element';

const isContractElementStructure = (value: unknown) => {
  if (!isRecord(value)) return false;

  switch (value.kind) {
    case 'outline': {
      return isContractStructureProperty(value.level);
    }
    case 'list': {
      return (
        isContractStructureProperty(value.depth) &&
        (value.membership === null ||
          isContractStructureProperty(value.membership))
      );
    }
    case 'grid': {
      return (
        (value.role === 'cell' ||
          value.role === 'grid' ||
          value.role === 'row') &&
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
  typeof value.type === 'string' &&
  isContractElementBehavior(value.behavior) &&
  (value.content === null || isContractContentProgram(value.content)) &&
  isContractEntryArray(value.contentRoots, isContractContentRoot) &&
  isRecord(value.construction) &&
  isStringArray(value.construction.materializedPropertyIds) &&
  isStringArray(value.construction.propertyIds) &&
  isStringArray(value.groups) &&
  isStringArray(value.propertyIds) &&
  isRecord(value.slice) &&
  (value.slice.endMatter === undefined ||
    typeof value.slice.endMatter === 'boolean') &&
  (value.slice.plainText === undefined ||
    typeof value.slice.plainText === 'boolean') &&
  typeof value.slice.preserveContext === 'boolean' &&
  typeof value.slice.replaceWhenCovered === 'boolean' &&
  (value.structure === undefined ||
    isContractElementStructure(value.structure));

const isContractRoot = (value: unknown) =>
  isRecord(value) &&
  (value.name === null || typeof value.name === 'string') &&
  isContractContentProgram(value.content);

const isContractJsonValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isContractJsonValue(item, seen))
    : Object.values(value).every((item) => isContractJsonValue(item, seen));

  seen.delete(value);

  return valid;
};

const isContractTarget = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (!isRecord(value) || seen.has(value)) return false;
  seen.add(value);
  let valid: boolean;

  switch (value.kind) {
    case 'and':
    case 'or': {
      valid =
        Array.isArray(value.targets) &&
        value.targets.every((item) => isContractTarget(item, seen));
      break;
    }
    case 'group': {
      valid = typeof value.group === 'string';
      break;
    }
    case 'not':
    case 'parent': {
      valid = isContractTarget(value.target, seen);
      break;
    }
    case 'root': {
      valid = value.root === null || typeof value.root === 'string';
      break;
    }
    case 'type': {
      valid = typeof value.type === 'string';
      break;
    }
    case 'types': {
      valid = isStringArray(value.types);
      break;
    }
    default: {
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
    !['boolean', 'enum', 'json', 'number', 'set', 'string'].includes(
      String(value.kind)
    ) ||
    typeof value.omitDefault !== 'boolean' ||
    typeof value.required !== 'boolean'
  ) {
    return false;
  }
  seen.add(value);
  if (Object.hasOwn(value, 'default') && !isContractJsonValue(value.default)) {
    return false;
  }
  if (value.generated !== undefined && value.generated !== true) return false;
  const hasDefault = Object.hasOwn(value, 'default');

  if (value.required && (hasDefault || value.omitDefault)) return false;
  if (value.generated && (hasDefault || value.omitDefault || value.required)) {
    return false;
  }
  if (
    value.validationVersion !== undefined &&
    (!Number.isSafeInteger(value.validationVersion) ||
      (value.validationVersion as number) < 1)
  ) {
    return false;
  }
  if (value.kind === 'enum' && !isStringArray(value.values)) return false;
  if (value.kind === 'set' && !isContractDescriptor(value.item, seen)) {
    return false;
  }
  seen.delete(value);

  return true;
};

const isContractLanding = (value: unknown) =>
  value === undefined || value === 'adopt' || value === 'rebase';

const isContractUnique = (value: unknown) =>
  value === undefined || value === true;

const isContractProperty = (value: unknown) =>
  isRecord(value) &&
  isContractDescriptor(value.descriptor) &&
  isStringArray(value.exclusiveGroupIds) &&
  typeof value.id === 'string' &&
  (typeof value.key === 'string' ||
    (isRecord(value.key) &&
      value.key.kind === 'prefix' &&
      typeof value.key.prefix === 'string')) &&
  isRecord(value.lifecycle) &&
  (value.lifecycle.copy === 'drop' || value.lifecycle.copy === 'preserve') &&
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
      Object.keys(value.references).length === 1 &&
      typeof value.references.key === 'string')) &&
  (value.role === 'content' || value.role === 'metadata') &&
  (value.target === null || isContractTarget(value.target));

const isContractLookup = (value: unknown) =>
  isRecord(value) &&
  isContractEntryArray(value.exact, isStringArray) &&
  Array.isArray(value.prefixes) &&
  value.prefixes.every(
    (prefix) =>
      isRecord(prefix) &&
      typeof prefix.prefix === 'string' &&
      isStringArray(prefix.propertyIds)
  );

const isContractLifecycle = (value: unknown) =>
  isRecord(value) &&
  (value.copy === 'drop' || value.copy === 'preserve') &&
  (value.inclusive === null || typeof value.inclusive === 'boolean') &&
  isContractLanding(value.landing) &&
  (value.split === 'drop' || value.split === 'preserve') &&
  (value.typeChange === 'drop' || value.typeChange === 'preserve-if-allowed') &&
  isContractUnique(value.unique);

const isContractVocabulary = (value: unknown) =>
  isRecord(value) &&
  ['elementTypes', 'groupNames', 'propertyIds', 'rootNames'].every((key) =>
    isStringArray(value[key])
  );

const isEditorSchemaContractShape = (value: Record<string, unknown>) => {
  const { elements } = value;
  const { properties } = value;

  return (
    Array.isArray(value.diagnostics) &&
    value.diagnostics.every(
      (diagnostic) =>
        isRecord(diagnostic) &&
        typeof diagnostic.code === 'string' &&
        isStringArray(diagnostic.plugins) &&
        typeof diagnostic.message === 'string' &&
        typeof diagnostic.path === 'string'
    ) &&
    isRecord(elements) &&
    isContractEntryArray(elements.allowedChildren, isStringArray) &&
    isContractEntryArray(elements.allowedParents, isStringArray) &&
    Array.isArray(elements.byType) &&
    elements.byType.every(isContractElement) &&
    isContractEntryArray(elements.contentPrograms, isContractContentProgram) &&
    isContractEntryArray(elements.defaultPlans, isContractConstructionPlan) &&
    isContractEntryArray(elements.groups, isStringArray) &&
    isStringArray(elements.textGroups) &&
    isContractEntryArray(elements.wrapperPlans, isStringArray) &&
    isRecord(properties) &&
    Array.isArray(properties.byId) &&
    properties.byId.every(isContractProperty) &&
    isContractEntryArray(properties.conflictsByPropertyId, isStringArray) &&
    isContractEntryArray(properties.elementAllowedByType, isStringArray) &&
    isContractEntryArray(properties.lifecycle, isContractLifecycle) &&
    isRecord(properties.lookup) &&
    isContractLookup(properties.lookup.element) &&
    isContractLookup(properties.lookup.text) &&
    isContractEntryArray(properties.mergeStrategies, (item) =>
      ['replace', 'set'].includes(String(item))
    ) &&
    isContractEntryArray(properties.membersByExclusiveGroup, isStringArray) &&
    isContractEntryArray(properties.textAllowedByParentType, isStringArray) &&
    isContractRoot(value.primaryRoot) &&
    Array.isArray(value.roots) &&
    value.roots.every(isContractRoot) &&
    (value.storageRevision === undefined ||
      value.storageRevision === 1 ||
      value.storageRevision === 2 ||
      value.storageRevision === 3 ||
      value.storageRevision === 4) &&
    isContractVocabulary(value.vocabulary)
  );
};

const editorSchemaContractFingerprint = (contract: EditorSchemaContract) => {
  const content = canonicalContentProgram;
  const rootContent = canonicalContentProgram;
  const includeContentRootStructure = (contract.storageRevision ?? 0) >= 4;
  const canonicalModel = {
    elements: [...contract.elements.byType]
      .sort((left, right) => left.type.localeCompare(right.type))
      .map((element) => ({
        behavior: canonicalSchemaElementBehavior(element.behavior),
        content: element.content ? content(element.content) : null,
        contentRoots: [...element.contentRoots]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([slot, root]) => ({
            content: content(root.content),
            ownership: root.ownership,
            slot,
            ...(includeContentRootStructure && root.structure
              ? { structure: root.structure }
              : {}),
          })),
        construction: {
          materializedPropertyIds: sortedStrings(
            element.construction.materializedPropertyIds
          ),
          propertyIds: sortedStrings(element.construction.propertyIds),
        },
        groups: sortedStrings(element.groups),
        slice: canonicalSlicePolicy(element.slice),
        ...(element.structure ? { structure: element.structure } : {}),
        type: element.type,
      })),
    groups: [...contract.elements.groups]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([group, members]) => ({
        group,
        members: sortedStrings(members),
      })),
    properties: [...contract.properties.byId]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((property) => ({
        descriptor: canonicalDescriptor(property.descriptor),
        exclusiveGroupIds: sortedStrings(property.exclusiveGroupIds),
        id: property.id,
        key:
          typeof property.key === 'string'
            ? { exact: property.key }
            : { prefix: property.key.prefix },
        lifecycle: property.lifecycle,
        merge: property.merge,
        placement: property.placement,
        ...(property.references
          ? { references: { key: property.references.key } }
          : {}),
        role: property.role,
        target: canonicalTarget(property.target),
      })),
    root: rootContent(contract.primaryRoot.content),
    roots: [...contract.roots]
      .sort((left, right) => (left.name ?? '').localeCompare(right.name ?? ''))
      .map((root) => ({
        ...rootContent(root.content),
        name: root.name,
      })),
    ...(contract.storageRevision === undefined
      ? {}
      : { storageRevision: contract.storageRevision }),
    unknown: contract.unknown,
  };

  return `fnv1a64:${hashSchemaIdentityString(stableStringify(canonicalModel))}`;
};

/** Strictly recognize a generated schema contract before runtime use. */
export const readEditorSchemaContract = (
  value: unknown
): EditorSchemaContract | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.formatVersion !== EDITOR_SCHEMA_CONTRACT_FORMAT) return undefined;
  if (typeof value.fingerprint !== 'string' || value.fingerprint.length === 0) {
    return undefined;
  }
  const identity = readEditorSchemaIdentity(value.identity);

  if (!identity || identity.fingerprint !== value.fingerprint) return undefined;
  if (!isRecord(value.elements) || !isRecord(value.properties)) {
    return undefined;
  }
  if (!isRecord(value.primaryRoot) || !Array.isArray(value.roots)) {
    return undefined;
  }
  if (!isRecord(value.vocabulary) || !Array.isArray(value.diagnostics)) {
    return undefined;
  }
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 0) {
    return undefined;
  }
  if (value.unknown !== 'preserve' && value.unknown !== 'reject') {
    return undefined;
  }
  if (!isEditorSchemaContractShape(value)) return undefined;
  const contract = value as EditorSchemaContract;

  return editorSchemaContractFingerprint(contract) === contract.fingerprint
    ? contract
    : undefined;
};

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
    type: _type,
    ...shape
  } = element;

  return stableStringify(shape);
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
      propertyIds: _beforePropertyIds,
      slice: beforeSlice,
      ...beforeRest
    } = before;
    const {
      construction: _afterConstruction,
      content: afterContent,
      propertyIds: _afterPropertyIds,
      slice: afterSlice,
      ...afterRest
    } = after;
    const { plainText: beforePlainText, ...beforeSliceRest } = beforeSlice;
    const { plainText: afterPlainText, ...afterSliceRest } = afterSlice;

    if (
      stableStringify({ ...beforeRest, slice: beforeSliceRest }) !==
      stableStringify({ ...afterRest, slice: afterSliceRest })
    ) {
      changes.push(
        contractChange(
          'element-changed',
          `elements.${type}`,
          'migration-required'
        )
      );
    } else if (beforePlainText !== afterPlainText) {
      changes.push(
        contractChange('element-changed', `elements.${type}`, 'compatible')
      );
    }
    if (stableStringify(beforeContent) !== stableStringify(afterContent)) {
      const expanded =
        beforeContent !== null &&
        afterContent !== null &&
        contractContentIncludes(beforeContent, afterContent);

      changes.push(
        contractChange(
          expanded ? 'element-content-expanded' : 'element-content-restricted',
          `elements.${type}.content`,
          expanded ? 'compatible' : 'migration-required'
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
  for (const property of addedProperties) {
    if (renamedPropertyTo.has(property)) continue;
    const required = contractPropertyRequired(property);
    const requiresMigration = contractPropertyRequiresMaterialization(property);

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
      changes.push(contractChange('root-added', path, 'compatible'));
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

        changes.push(
          contractChange(
            expanded ? 'root-content-expanded' : 'root-content-restricted',
            `${path}.content`,
            expanded ? 'compatible' : 'migration-required'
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
    const expanded =
      previous.unknown === 'reject' && next.unknown === 'preserve';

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

const restoreContentProgram = (
  program: EditorSchemaContractContentProgram
): CompiledSchemaContentProgram => {
  const { remainder, ...rest } = program;

  return Object.freeze({
    ...rest,
    allowedElementTypes: freezeSet(program.allowedElementTypes),
    ...(remainder ? { remainder: restoreContentProgram(remainder) } : {}),
  });
};

const restoreContentRoot = (
  root: EditorSchemaContractContentRoot
): CompiledSchemaContentRoot =>
  Object.freeze({
    content: restoreContentProgram(root.content),
    ownership: root.ownership,
    structure: root.structure
      ? Object.freeze({ kind: root.structure.kind })
      : null,
  });

const restoreRoot = (root: EditorSchemaContractRoot): CompiledSchemaRoot =>
  Object.freeze({
    content: restoreContentProgram(root.content),
    name: root.name,
  });

const restoreEntries = <TValue, TResult>(
  entries: ReadonlyArray<EditorSchemaContractEntry<TValue>>,
  map: (value: TValue) => TResult
) => freezeMap(new Map(entries.map(([key, value]) => [key, map(value)])));

const restoreStringSets = (
  entries: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>
) => restoreEntries(entries, freezeSet);

const restoreElement = (
  element: EditorSchemaContractElement,
  compiledBehavior: CompiledSchemaElementBehavior
): CompiledSchemaElement =>
  Object.freeze({
    ...element,
    behavior: compiledBehavior,
    content: element.content ? restoreContentProgram(element.content) : null,
    contentRoots: restoreEntries(element.contentRoots, restoreContentRoot),
    construction: Object.freeze({
      materializedPropertyIds: freezeSet(
        element.construction.materializedPropertyIds
      ),
      propertyIds: freezeSet(element.construction.propertyIds),
    }),
    groups: freezeSet(element.groups),
    propertyIds: freezeSet(element.propertyIds),
    slice: Object.freeze({
      ...element.slice,
      endMatter: element.slice.endMatter ?? false,
      plainText: element.slice.plainText ?? false,
    }),
    structure: element.structure ?? null,
  });

/** Restore a generated structural contract and bind current live validators. */
export const restoreEditorSchemaContract = (
  input: unknown,
  records: readonly EditorSchemaContributionRecord[],
  revision?: number
): CompiledEditorSchema => {
  const contract = readEditorSchemaContract(input);

  if (!contract) {
    throw new Error('Invalid generated editor schema contract.');
  }
  const compiled = compileEditorSchemaContributions(records, {
    revision: contract.revision,
  });
  const expected = createEditorSchemaContract(compiled);

  if (stableStringify(expected) !== stableStringify(contract)) {
    throw new Error(
      'Generated editor schema contract does not match its source contributions.'
    );
  }

  const byType = freezeMap(
    new Map(
      contract.elements.byType.map((element) => [
        element.type,
        restoreElement(
          element,
          compiled.elements.byType.get(element.type)?.behavior ??
            failInvariant(`Missing compiled element "${element.type}"`)
        ),
      ])
    )
  );
  const byId = freezeMap(
    new Map(contract.properties.byId.map((property) => [property.id, property]))
  );
  const structural: StructuralCompiledEditorSchema = Object.freeze({
    diagnostics: contract.diagnostics,
    elements: Object.freeze({
      allowedChildren: restoreStringSets(contract.elements.allowedChildren),
      allowedParents: restoreStringSets(contract.elements.allowedParents),
      byType,
      contentPrograms: restoreEntries(
        contract.elements.contentPrograms,
        restoreContentProgram
      ),
      defaultPlans: restoreEntries(
        contract.elements.defaultPlans,
        (value) => value
      ),
      groups: restoreStringSets(contract.elements.groups),
      textGroups: freezeSet(contract.elements.textGroups),
      wrapperPlans: restoreEntries(contract.elements.wrapperPlans, (value) =>
        Object.freeze([...value])
      ),
    }),
    everyElementHasId: compiled.everyElementHasId,
    identity: contract.identity,
    primaryRoot: restoreRoot(contract.primaryRoot),
    properties: Object.freeze({
      byId,
      conflictsByPropertyId: restoreStringSets(
        contract.properties.conflictsByPropertyId
      ),
      elementAllowedByType: restoreStringSets(
        contract.properties.elementAllowedByType
      ),
      lifecycle: restoreEntries(
        contract.properties.lifecycle,
        (value) => value
      ),
      lookup: Object.freeze({
        element: Object.freeze({
          exact: restoreEntries(
            contract.properties.lookup.element.exact,
            (value) => Object.freeze([...value])
          ),
          prefixes: contract.properties.lookup.element.prefixes,
        }),
        text: Object.freeze({
          exact: restoreEntries(
            contract.properties.lookup.text.exact,
            (value) => Object.freeze([...value])
          ),
          prefixes: contract.properties.lookup.text.prefixes,
        }),
      }),
      mergeStrategies: restoreEntries(
        contract.properties.mergeStrategies,
        (value) => value
      ),
      membersByExclusiveGroup: restoreStringSets(
        contract.properties.membersByExclusiveGroup
      ),
      textAllowedByParentType: restoreStringSets(
        contract.properties.textAllowedByParentType
      ),
    }),
    recordSets: toStructuralRecordSets(compiled.recordSets),
    revision: contract.revision,
    roots: freezeMap(
      new Map(
        contract.roots.map((root) => [getDefined(root.name), restoreRoot(root)])
      )
    ),
    unknown: contract.unknown,
    vocabulary: contract.vocabulary,
  });

  return rebindCompiledEditorSchemaRuntimeValidations(
    structural,
    records,
    revision ?? contract.revision
  );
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
