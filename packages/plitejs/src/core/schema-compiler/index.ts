export {
  areEditorSchemaIdentitiesEqual,
  canonicalJson,
  createSchemaMismatchError,
  hasIncompatiblePersistedRepair,
  hashSchemaIdentityString,
  isPersistedSchemaCompatible,
  isSchemaMismatchError,
  readEditorSchemaIdentity,
} from './canonical';
export { compileEditorSchemaContributions } from './compile';
export {
  createEditorSchemaContract,
  readEditorSchemaContract,
} from './contract';
export {
  createCompiledEditorSchemaDelta,
  diffEditorSchemaContracts,
} from './delta';
export {
  contentRootSlotsOf,
  crossesUniqueTarget,
  handoverKeysOf,
  holdsUniqueKey,
  internedUniquePropertiesOf,
  isSupportedGeneratedElementProperty,
  isWildcardSchemaRootName,
  resolveCompiledSchemaRoot,
  splitDroppedContentKeysOf,
  splitDroppedKeysOf,
  uniquePropertiesOf,
  uniqueRefusalOf,
} from './derived-queries';
export {
  getEditorSchemaDeclarationKey,
  isDeeplyFrozenDeclaration,
} from './overrides';
export {
  getCompiledPropertyCandidates,
  getCompiledPropertyMergeStrategy,
  registerSetValuedResolver,
  resolveCompiledSchemaProperty,
  schemaSetValuedResolver,
  tracksPlaces,
  unwrittenAs,
} from './properties';
export {
  rebindCompiledEditorSchemaRuntimeValidations,
  revalidateCustomSchemaValues,
  stripCompiledEditorSchemaRuntimeValidations,
} from './runtime-bindings';
export {
  getCompiledSchemaPropertyId,
  matchesCompiledSchemaTarget,
  preserveCompiledSchemaPropertyIdentity,
  toCompiledNodeContext,
  toCompiledTargetContext,
} from './targets';
export {
  defaultSplitOf,
  expandsAtEnd,
  expandsAtStart,
  textPropertyExpandOf,
  type CompiledEditorSchema,
  type CompiledSchemaConstructionPlan,
  type CompiledSchemaContentProgram,
  type CompiledSchemaElement,
  type CompiledSchemaProperty,
  type CompiledSchemaTargetContext,
  type EditorSchemaContract,
  type EditorSchemaContractChange,
  type EditorSchemaContractChangeKind,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractContentRoot,
  type EditorSchemaContractDiff,
  type EditorSchemaContractElement,
  type EditorSchemaContractRoot,
  type EditorSchemaContributionRecord,
  type SchemaSides,
  type StructuralCompiledEditorSchema,
} from './types';
export { resolveCompiledSchemaWrapperPlan } from './wrapper-plan';
