export {
  areEditorSchemaIdentitiesEqual,
  canonicalJson,
  hashSchemaIdentityString,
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
  splitDroppedKeysOf,
  uniquePropertiesOf,
  uniqueRefusalOf,
} from './derived-queries';
export { getEditorSchemaDeclarationKey } from './overrides';
export {
  getCompiledPropertyCandidates,
  getCompiledPropertyMergeStrategy,
  hasPlaceDependentElementProperty,
  isPlaceDependentElementProperty,
  resolveCompiledSchemaProperty,
  schemaSetValuedResolver,
  tracksPlaces,
  unwrittenAs,
} from './properties';
export {
  rebindCompiledEditorSchemaRuntimeValidations,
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
  EditorSchemaCompileError,
  type CompiledEditorSchema,
  type CompiledSchemaConstructionPlan,
  type CompiledSchemaContentPrefixSlot,
  type CompiledSchemaContentProgram,
  type CompiledSchemaElement,
  type CompiledSchemaProperty,
  type CompiledSchemaPropertyKeyPrefix,
  type CompiledSchemaPropertyMergeStrategy,
  type CompiledSchemaTargetContext,
  type CompiledSchemaVocabulary,
  type EditorSchemaContract,
  type EditorSchemaContractChange,
  type EditorSchemaContractChangeKind,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractContentRoot,
  type EditorSchemaContractDiff,
  type EditorSchemaContractElement,
  type EditorSchemaContractElementBehavior,
  type EditorSchemaContractRoot,
  type EditorSchemaContributionRecord,
  type EditorSchemaDiagnostic,
  type SchemaSides,
  type StructuralCompiledEditorSchema,
  type StructuralCompiledSchemaProperty,
} from './types';
export { resolveCompiledSchemaWrapperPlan } from './wrapper-plan';
