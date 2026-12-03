/** @platejs-curated-entrypoint */

export * from 'plitejs';
// Runtime values are re-exported by name so modules importing them from this
// file compile to direct `plitejs` imports. Through the star export alone, the
// build wraps them in one namespace object that keeps all of core.
export {
  ContentSlice,
  DocumentChange,
  EditorIndexCycleError,
  EditorLensError,
  EditorSchemaValidationError,
  ElementApi,
  LocationApi,
  NodeApi,
  PathApi,
  PluginPublicationError,
  PointApi,
  RangeApi,
  SelectionApi,
  TextApi,
  applyRecordCrdtOp,
  authoredVeto,
  compareFractionalKeys,
  compareRecordStamp,
  composeLenses,
  createEditorView,
  createRecordCrdtState,
  createRecordStamp,
  defineCommand,
  defineEditorSchema,
  defineEffect,
  defineIndex,
  defineLens,
  definePluginCompartment,
  definePluginPoint,
  defineRecordLens,
  defineRecordSet,
  defineStateField,
  defineUpdateAnnotation,
  documentReplacement,
  editorCommands,
  editorReads,
  fractionalKeyBetween,
  fractionalKeysBetween,
  getEditorRuntimeOwner,
  isEditor,
  isEditorBranch,
  isValidFractionalKey,
  locateAt,
  materializeRecordCrdtState,
  mergeRecordCrdtState,
  nodeWriteVeto,
  property,
  schema,
  screenReaderAnnouncementEffect,
  setDebugValueScrubber,
  setEditorReadOnly,
  setEditorViewing,
  target,
  transfer,
  transferVeto,
  txLocate,
  txOnly,
  txSelection,
} from 'plitejs';

export type { Editor, EditorReference } from './lib/editor/Editor';
export type { EditorApplicationSchema } from './lib/editor/editorApplicationSchema';
export type {
  BasePluginInput,
  BlockInsertOptions,
  BlockUpsertOptions,
  NodeInsertOptions,
  PluginReadState,
  PluginState,
  PluginTransaction,
  PluginUpdate,
} from './lib/editor/pluginRuntimeTypes';
export { createEditor, type CreateEditorOptions } from './lib/editor/withPlite';
export * from './lib/libs/nanoid';
export type {
  BasePlugin,
  BasePlugin as Plugin,
  BasePluginConfiguration,
  BasePluginContext,
  BasePluginDefinitionInput as PluginDefinitionInput,
  BasePluginDefinitionInput,
  BasePluginExtendInput,
  BasePluginImplementationContext,
  BasePluginPortal as PluginPortal,
  BasePluginOn,
  BasePluginOverride,
  BasePluginPortal,
  ConfiguredBasePlugin,
  Decorate,
  DeclaredPluginShortcutInput,
  EditorShortcut,
  HtmlAttributes,
  HtmlContentToken,
  HtmlElementPatch,
  HtmlMappingDiagnosticInput,
  HtmlMatcher,
  HtmlMatchValue,
  HtmlNodeSpec,
  HtmlPrepareDiagnosticInput,
  HtmlWrapperSpec,
  InjectNodeProps,
  PartialBasePlugin,
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginFormatSchemaView,
  PluginShortcutInput,
  TransformOptions,
} from './lib/plugin/BasePlugin';
export type { HandlerReturnType } from './lib/plugin/HandlerReturnType';
export type * from './lib/plugin/DocxNodeMapping';
export type * from './lib/plugin/MarkdownNodeMapping';
export type * from './lib/plugin/PlainTextNodeMapping';
export type {
  ElementWith,
  PluginFormatNode,
  SchemaPropertyDescriptorMap,
  SchemaPropertySource,
  TextWith,
} from './lib/plugin/pluginNodeTypes';
export type {
  BaseInjectProps,
  BasePluginDefinition,
  BreakRules,
  DefinitionOf,
  DeleteRules,
  EditOnlyConfig,
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
  InferApi,
  InferConflicts,
  InferDependencies,
  InferEnabled,
  InferName,
  InferOwnApi,
  InferOwnRead,
  InferOwnUpdate,
  InferPluginStoreState,
  InferRead,
  InferSelectors,
  InferTargetPlugins,
  InferUpdate,
  MergeRules,
  NodeComponent,
  NormalizeRules,
  PluginSchemaElement,
  PluginBaseContext,
  PluginDependency,
  PluginReference,
  PluginSchema,
  PluginSchemaContext,
  PluginSchemaDeclaration,
  PluginSchemaMark,
  PluginSchemaReferences,
  PluginSelector,
  PluginSelectorArgs,
  PluginSelectorMethods,
  PluginSelectorReturn,
  PluginSelectors,
  PluginStore,
  RuleDecision,
  SelectionRules,
  StructuralRuleEditor,
  StructuralRuleState,
  StructuralRuleContext,
  WithAnyName,
} from './lib/plugin/PluginDefinition';
export { definePlugin } from './lib/plugin/definePlugin';
export * from './lib/plugins/HistoryPlugin';
export {
  TransferPlugin,
  type TransferDefinition,
} from './lib/plugins/TransferPlugin';
export * from './lib/plugins/affinity/index';
export * from './lib/plugins/debug/index';
export type {
  AutoScrollChangeKind,
  AutoScrollChangesMap,
  AutoScrollOptions,
  AutoScrollUpdate,
  DomApi,
  DomPluginState,
  DomPluginUpdate,
  AutoScrollApi,
  ScrollIntoViewTarget,
  ScrollMode,
} from './lib/plugins/dom/DOMPlugin';
export { HtmlPlugin } from './lib/plugins/html/HtmlPlugin';
export * from './lib/plugins/input-rules/index';
export * from './lib/plugins/paragraph/index';
export type {
  ElementContentRootSlot,
  Nullable,
  UnknownObject,
} from './lib/types/index';
export * from './lib/utils/index';
export * from './utils/index';
