import type { EditorJsonValue } from '../../interfaces/json';
import type {
  EditorSchemaDeclaration,
  EditorSchemaIdentity,
  EditorSchemaElementStructure,
  EditorSchemaUnknownPolicy,
  PropertyValueDescriptor,
  PropertyValueKind,
  SchemaContent,
  SchemaContentRoot,
  SchemaContentRootOwnership,
  SchemaContentRootStructure,
  SchemaElement,
  SchemaElementProperty,
  SchemaProperty,
  SchemaPropertyKey,
  SchemaPropertyExpandPolicy,
  SchemaPropertyLandingPolicy,
  SchemaRecordFieldAcl,
  SchemaRecordForeignKeyOnDelete,
  SchemaRecordScope,
  SchemaRecordSet,
  SchemaTarget,
} from '../../interfaces/schema';
import type { ElementIdMint } from '../reserved-element-id';

export const BUILT_IN_GROUPS = [
  'all',
  'block',
  'element',
  'inline',
  'text',
  'textBlock',
] as const;
export const BUILT_IN_GROUP_SET = new Set<string>(BUILT_IN_GROUPS);
export const COMPLETE_SCHEMA_COMMON_FIELDS = ['root'] as const;
const COMPLETE_SCHEMA_LINEAGE_FIELDS = ['id', 'version'] as const;
export const COMPLETE_SCHEMA_FIELDS = [
  ...COMPLETE_SCHEMA_COMMON_FIELDS,
  ...COMPLETE_SCHEMA_LINEAGE_FIELDS,
] as const;
export const RESERVED_PRIMARY_ROOT = 'main';
export const RESERVED_PROPERTY_KEYS = new Set([
  '__proto__',
  'children',
  'constructor',
  'prototype',
  'text',
  'type',
]);
export const UNKNOWN_TYPE = '\u0000unknown-schema-type';

export type EditorSchemaContributionRecord = Readonly<{
  contribution: EditorSchemaDeclaration;
  pluginName: string;
}>;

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

export type CompiledSchemaWrapperPlan = readonly string[];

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

export type CompiledSchemaContentRoot = Readonly<{
  content: CompiledSchemaContentProgram;
  ownership: SchemaContentRootOwnership;
  structure: SchemaContentRootStructure | null;
}>;

export type CompiledSchemaElementBehavior = Readonly<{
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

export type CompiledSchemaRoot = Readonly<{
  content: CompiledSchemaContentProgram;
  name: string | null;
}>;

export type CompiledSchemaRecordField = Readonly<{
  acl?: SchemaRecordFieldAcl;
  descriptor: PropertyValueDescriptor;
}>;

export type StructuralCompiledSchemaRecordField = Readonly<{
  acl?: SchemaRecordFieldAcl;
  descriptor: StructuralPropertyValueDescriptor;
}>;

export type CompiledSchemaRecordForeignKey = Readonly<{
  field: string;
  fieldKind?: 'set' | 'string';
  name: string;
  onDelete: SchemaRecordForeignKeyOnDelete;
  references: string;
}>;

export type CompiledSchemaRecordUniqueConstraint = Readonly<{
  fields: readonly string[];
  name: string;
  nullsDistinct: boolean;
}>;

export type CompiledSchemaRecordCheckConstraint = Readonly<{
  check: (record: Readonly<Record<string, unknown>>, id: string) => boolean;
  fields?: readonly string[];
  message?: string;
  name: string;
}>;

type StructuralCompiledSchemaRecordCheckConstraint = Readonly<{
  fields?: readonly string[];
  message?: string;
  name: string;
}>;

export type CompiledSchemaRecordConstraints = Readonly<{
  checks: readonly CompiledSchemaRecordCheckConstraint[];
  foreignKeys: readonly CompiledSchemaRecordForeignKey[];
  unique: readonly CompiledSchemaRecordUniqueConstraint[];
}>;

export type StructuralCompiledSchemaRecordConstraints = Readonly<{
  checks: readonly StructuralCompiledSchemaRecordCheckConstraint[];
  foreignKeys: readonly CompiledSchemaRecordForeignKey[];
  unique: readonly CompiledSchemaRecordUniqueConstraint[];
}>;

export type CompiledSchemaRecordSet = Readonly<{
  constraints?: CompiledSchemaRecordConstraints;
  fields?: ReadonlyMap<string, CompiledSchemaRecordField>;
  history: 'retain' | 'undo';
  mixins?: ReadonlyMap<string, ReadonlyMap<string, CompiledSchemaRecordField>>;
  mutable: boolean;
  namedBy?: SchemaRecordSet['namedBy'];
  orderField?: string;
  owner?: string;
  ownerField?: string;
  scope: SchemaRecordScope;
  scopeTags?: readonly string[];
  suggestWritable?: boolean;
  tagField?: string;
  unknownFields: 'preserve' | 'reject';
}>;

export type StructuralCompiledSchemaRecordSet = Readonly<{
  constraints?: StructuralCompiledSchemaRecordConstraints;
  fields?: ReadonlyMap<string, StructuralCompiledSchemaRecordField>;
  history: 'retain' | 'undo';
  mixins?: ReadonlyMap<
    string,
    ReadonlyMap<string, StructuralCompiledSchemaRecordField>
  >;
  mutable: boolean;
  namedBy?: Readonly<{ set: string }>;
  orderField?: string;
  ownerField?: string;
  scope: SchemaRecordScope;
  scopeTags?: readonly string[];
  suggestWritable?: boolean;
  tagField?: string;
  unknownFields: 'preserve' | 'reject';
}>;

export type CompiledSchemaPropertyMergeStrategy = 'replace' | 'set';

export type DeclaredPropertyReferences = NonNullable<
  SchemaElementProperty['references']
>;

export type CompiledPropertyReferences = Readonly<{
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
    /** Present only when overriding the `inclusive`-derived default (`'after'` or `'none'`), keeping existing fingerprints stable. */
    expand?: SchemaPropertyExpandPolicy;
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

type CompiledSchemaPropertyKeyPrefix = Readonly<{
  prefix: string;
  propertyIds: readonly string[];
}>;

export type CompiledSchemaPropertyLookup = Readonly<{
  exact: ReadonlyMap<string, readonly string[]>;
  prefixes: readonly CompiledSchemaPropertyKeyPrefix[];
}>;

type CompiledSchemaVocabulary = Readonly<{
  elementTypes: readonly string[];
  groupNames: readonly string[];
  propertyIds: readonly string[];
  rootNames: readonly string[];
}>;

export type CompiledPrefixSlotSpec = Readonly<{
  key: string;
  path: string;
  pluginName: string;
  propertyId: string;
  slotPath: string;
  value: EditorJsonValue;
}>;

export type CompiledCustomValueCheck =
  | Readonly<{
      descriptor: PropertyValueDescriptor;
      kind: 'property-default' | 'record-default';
      source: Source<unknown>;
    }>
  | Readonly<{
      descriptor: PropertyValueDescriptor;
      key: string;
      kind: 'prefix';
      path: string;
      pluginName: string;
      slotPath: string;
      value: EditorJsonValue;
    }>;

export type CompiledEditorSchema = Readonly<{
  /** True only for an explicit complete `defineEditorSchema(..., { unknown: 'preserve' })`. */
  closedLocalWrites: boolean;
  customValueChecks: readonly CompiledCustomValueCheck[];
  diagnostics: readonly EditorSchemaDiagnostic[];
  elementIdMint: ElementIdMint;
  elements: Readonly<{
    allowedChildren: ReadonlyMap<string, ReadonlySet<string>>;
    allowedParents: ReadonlyMap<string, ReadonlySet<string>>;
    byType: ReadonlyMap<string, CompiledSchemaElement>;
    contentPrograms: ReadonlyMap<string, CompiledSchemaContentProgram>;
    defaultPlans: ReadonlyMap<string, CompiledSchemaConstructionPlan>;
    groups: ReadonlyMap<string, ReadonlySet<string>>;
    prefixSlotSpecs: readonly CompiledPrefixSlotSpec[];
    propertySourcePaths: ReadonlyMap<string, string>;
    textGroups: ReadonlySet<string>;
  }>;
  getIdentity: () => EditorSchemaIdentity;
  hasCustomValidators: boolean;
  identityMeta: Readonly<
    { kind: 'derived' } | { id: string; kind: 'named'; version: number }
  >;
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

export type StructuralPropertyValueDescriptor = Readonly<{
  default?: unknown;
  generated?: true;
  item?: StructuralPropertyValueDescriptor;
  kind: PropertyValueKind;
  omitDefault: boolean;
  required: boolean;
  validationVersion?: number;
  values?: readonly string[];
}>;

export type StructuralCompiledSchemaProperty = Readonly<{
  descriptor: StructuralPropertyValueDescriptor;
  exclusiveGroupIds: readonly string[];
  id: string;
  key: SchemaPropertyKey;
  lifecycle: Readonly<{
    copy: 'drop' | 'preserve';
    expand?: SchemaPropertyExpandPolicy;
    inclusive: boolean | null;
    landing?: Exclude<SchemaPropertyLandingPolicy, 'preserve'>;
    split: 'drop' | 'preserve';
    typeChange: 'drop' | 'preserve-if-allowed';
    unique?: true;
  }>;
  merge: 'replace' | 'set';
  owner: string;
  placement: 'element' | 'text';
  references?: Readonly<{ key: string }>;
  role: 'content' | 'metadata';
  target: SchemaTarget | null;
}>;

/** Structural cache payload with no live validator or record-set closure. */
export type StructuralCompiledEditorSchema = Omit<
  CompiledEditorSchema,
  | 'customValueChecks'
  | 'elementIdMint'
  | 'hasCustomValidators'
  | 'properties'
  | 'recordSets'
  | 'reservedElementId'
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

export type Source<TValue> = Readonly<{
  pluginName: string;
  path: string;
  value: TValue;
}>;

export type MutableElement = Readonly<{
  behavior: CompiledSchemaElementBehavior;
  content: SchemaContent;
  contentRoots: Map<string, Source<SchemaContentRoot>>;
  directGroups: Set<string>;
  input: SchemaElement;
  source: Source<SchemaElement>;
  type: string;
}>;

export type MutableContentProgram = {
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

export const CANONICAL_VOID_CONTENT = Object.freeze({
  allowed: Object.freeze({ kind: 'text' as const }),
  default: 'text' as const,
  max: 1,
  min: 1,
}) satisfies SchemaContent;

export type MutableProperty = Omit<
  CompiledSchemaProperty,
  'descriptor' | 'id'
> &
  Readonly<{
    descriptor: PropertyValueDescriptor;
    semanticId?: string;
    source: Source<SchemaProperty | PropertyValueDescriptor>;
  }>;

export const referencesOf = (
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

export const compileFailure = (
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

export function assertName(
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

export const sortedStrings = (values: Iterable<string>) =>
  [...new Set(values)].sort((left, right) => left.localeCompare(right));

const schemaVoidKinds: Readonly<
  Record<NonNullable<SchemaElement['void']>, true>
> = { block: true, inline: true, 'markable-inline': true };

export const isSchemaVoidKind = (value: unknown) =>
  typeof value === 'string' && Object.hasOwn(schemaVoidKinds, value);

export const isInlineVoid = (kind: SchemaElement['void']) =>
  kind === 'inline' || kind === 'markable-inline';

export const freezeSortedStrings = (values: Iterable<string>) =>
  Object.freeze(sortedStrings(values));

export const overriddenPropertyIds = new WeakMap<object, string>();
export const compiledSchemaPropertyIdentity = Symbol(
  'schema.property.identity'
);

export const propertyKeyLabel = (key: SchemaPropertyKey) =>
  typeof key === 'string' ? key : `${key.prefix}*`;

/**
 * The split policy of an element property whose declaration names none, so a
 * split never copies a generated value onto its second half.
 */
export const defaultSplitOf = (descriptor: PropertyValueDescriptor) =>
  descriptor.generate ? ('drop' as const) : ('preserve' as const);

export const EDITOR_SCHEMA_CONTRACT_FORMAT = 2 as const;

type EditorSchemaContractEntry<TValue> = readonly [string, TValue];

/** Serialized content grammar program for an element or document root. */
export type EditorSchemaContractContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  defaultPlan:
    | Readonly<{
        kind: 'element';
        properties?: Readonly<Record<string, EditorJsonValue>>;
        type: string;
      }>
    | Readonly<{ kind: 'text' }>
    | null;
  max: number | null;
  min: number;
  prefix?: ReadonlyArray<
    Readonly<{
      properties: Readonly<Record<string, EditorJsonValue>>;
      type: string;
    }>
  >;
  remainder?: EditorSchemaContractContentProgram;
}>;

/** Serialized child content-root declaration on an element contract. */
export type EditorSchemaContractContentRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  ownership: SchemaContentRootOwnership;
  structure?: SchemaContentRootStructure;
}>;

/** Serialized behavioral flags on an element contract. */
export type EditorSchemaContractElementBehavior = Readonly<{
  atom: boolean;
  /** Present only where an element declares `contentMarks: false`. */
  contentMarks?: false;
  inline: boolean;
  isolating: boolean;
  markableVoid: boolean;
  object: boolean;
  /**
   * Present only where a text block declares `ownsExit`; voids and objects
   * own their exit by kind and never carry it.
   */
  ownsExit?: true;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
  voidKind: SchemaElement['void'] | null;
}>;

/** Serialized element declaration in a schema contract. */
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
  slice: Readonly<{
    endMatter?: boolean;
    plainText?: boolean;
    preserveContext: boolean;
    replaceWhenCovered: boolean;
  }>;
  structure?: EditorSchemaElementStructure;
  type: string;
}>;

/** Serialized root content declaration in a schema contract. */
export type EditorSchemaContractRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  name: string | null;
}>;

/** Deterministic validator-free JSON contract for a compiled editor schema. */
export type EditorSchemaContract = Readonly<{
  elements: Readonly<{
    byType: readonly EditorSchemaContractElement[];
    groups: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
  }>;
  fingerprint: string;
  formatVersion: typeof EDITOR_SCHEMA_CONTRACT_FORMAT;
  identity: EditorSchemaIdentity;
  primaryRoot: EditorSchemaContractRoot;
  properties: Readonly<{
    byId: readonly StructuralCompiledSchemaProperty[];
    textAllowedByParentType: ReadonlyArray<
      EditorSchemaContractEntry<readonly string[]>
    >;
  }>;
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
}>;

export type SchemaSides = Readonly<{
  after: CompiledEditorSchema;
  before: CompiledEditorSchema;
}>;

export const textPropertyExpandOf = (
  lifecycle: Pick<CompiledSchemaProperty['lifecycle'], 'expand' | 'inclusive'>
): SchemaPropertyExpandPolicy =>
  lifecycle.expand ?? (lifecycle.inclusive === false ? 'none' : 'after');

export const expandsAtStart = (expand: SchemaPropertyExpandPolicy): boolean =>
  expand === 'before' || expand === 'both';

export const expandsAtEnd = (expand: SchemaPropertyExpandPolicy): boolean =>
  expand === 'after' || expand === 'both';

/** Classification for one schema-level difference between two editor contracts. */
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

/** Single compatibility or migration-requiring change between two schema contracts. */
export type EditorSchemaContractChange = Readonly<{
  from?: string;
  impact: 'compatible' | 'migration-required';
  kind: EditorSchemaContractChangeKind;
  path: string;
  to?: string;
}>;

/** Full structural diff between two compiled editor schema contracts. */
export type EditorSchemaContractDiff = Readonly<{
  changes: readonly EditorSchemaContractChange[];
  fromFingerprint: string;
  requiresMigration: boolean;
  toFingerprint: string;
}>;
