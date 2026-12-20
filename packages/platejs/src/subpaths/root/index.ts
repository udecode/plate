export { setEditorTargetRuntime } from '../../framework/override';
export * from '../../core';
export { StandardSurfacesPlugin } from '../../core/standard-surfaces';
export {
  type Editor as EditorRuntimeCarrier,
  type EditorCanTransaction as CanTransaction,
  type ElementNode as ReadElement,
} from '../../core';
export * from '../../lens/sensitivity';
export { HtmlPlugin } from '../../html';
export * from './base';
export * from '../../framework/fragment';
export { createEditor } from './base';
export {
  defineLens,
  defineRecordLens,
  type EditorLens,
  EditorLensError,
} from '../../lens';
export type { SchemaPropertyKey, SchemaTarget } from '../../compiler';
export type { DecorationSource as DecorationSourceObject } from '../../framework/editor-types';
export type { ListType as ListStyle } from './base';
export type { DocxInline as DocxImportInline } from '../../framework/editor-types';
export type {
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
} from '../../history';
export { isPersistedDocument } from '../../framework/document-envelope.internal';
export { ContentSlice as Slice } from '../../core';
export {
  type RootPluginCodecSpec,
  type RootPluginFormatMap,
  type RootPluginRuleEntry,
  type RootPluginSpecBase,
  type RootPluginSpecInput,
  type RootPluginHandle,
  definePlugin,
} from '../../framework/plugin-definition';
export {
  IS_APPLE,
  type Selection,
  type Value,
  type NodeKey,
  type EditorDocumentValue,
  type InitialValue,
  type ElementOf,
  type ElementWith,
  type Anchor,
  type RelativeAnchorOffset,
  type NodeTarget,
  type PluginReference,
  type EditorCommit,
  type EditorSchemaIdentity,
  type EditorSnapshot,
  type EditorTransactionSpecBuilder,
  type EditorValueFromPlugins,
  type ElementIn,
  type BasePlugin,
  type PluginCompartmentValue,
  type PropertyJsonDescriptor,
  type PropertySetDescriptor,
  type SchemaPropertyHandle,
  type SchemaElementTypes,
  type SchemaTextPropertyKeys,
  type SchemaText,
  type SchemaElementFor,
  type SchemaDescendant,
  type EditorSchemaHandle,
  type BasePluginInput,
  type PluginTransaction,
  type EditorUpdateTransaction,
  type EditorApplicationSchema,
  type NodeComponent,
  type EditorViewOptions,
  type NodeInsertOptions,
  type Decoration,
  type DecorationAttributes,
  type DecorationSource,
  type JsonEditorValue,
  type MarkDecoration,
  type BaseInputRule,
  type InsertDataInputRuleReadContext,
  type ListLevel,
  type ListLevels,
  type ScriptValue,
  type TextCapitalization,
  type PersistedDocument,
  type PlainTextDiagnostic,
  type PlainTextDocumentOptions,
  type PlainTextSerializeResult,
  type DocxInline,
  type DocxBlock,
  type DocxTableRow,
  type EditorStateField,
  type EditorStateRecordsApi,
  type EditorTransactionRecordsApi,
  type EditorBranchConflictKind,
  type EditorBranchConflictChoice,
  type EditorBranchConflict,
  type EditorBranch,
  type SnapshotInput,
  type SpeculativeLaneSnapshot,
  type SpeculativeLane,
} from '../../framework/editor-types';
export {
  defineEditorSchema,
  type PropertyFieldOptions,
  property,
  content,
  deny,
  schema,
} from '../../framework/schema';
export { definePluginCompartment } from '../../framework/compartment';
export { PLUGINS } from '../../framework/plugin-keys';
export {
  SingleBlockPlugin,
  SingleLinePlugin,
  TrailingBlockPlugin,
} from '../../framework/block-constraints';
export {
  BoldRules,
  ItalicRules,
  CodeRules,
  StrikethroughRules,
  HighlightRules,
  ScriptRules,
  MarkComboRules,
  HeadingRules,
  BlockquoteRules,
  HorizontalRuleRules,
  CodeBlockRules,
  LinkRules,
} from '../../framework/basic-input-rules';
export {
  isDefined,
  isUrl,
  getLinkHref,
  linkUrlValidation,
} from '../../framework/link-url';
export { serializePlainText } from '../../framework/plain-text';
export {
  canonicalDocumentDigest,
  defineStateField,
  defineIndex,
  type EditorEffectType,
  defineEffect,
  defineCommand,
  defineRecordSet,
  editorCommands,
  editorReads,
} from '../../framework/editor-state';
export {
  defineInputRule,
  createTextSubstitutionInputRule,
  matchDelimitedInline,
  type InsertTextInputRuleReadContext,
  matchBlockStart,
  inputRuleVeto,
  createMarkInputRule,
  createBlockFenceInputRule,
} from '../../framework/input-rules';
export {
  getEditorRuntimeOwner,
  createEditorView,
} from '../../framework/editor-view';
export {
  createBranch,
  openSpeculativeLane,
  createSpeculativeDecorationSource,
  getSpeculativeLanes,
  getSpeculativeLane,
  subscribeSpeculativeLanes,
  speculativePromotion,
} from '../../framework/editor-branch';
export {
  captureTextQuoteAnchor,
  type RelocatedTextQuoteAnchor,
  relocateTextQuoteAnchor,
  type DocumentChange,
  type SelectionBookmark,
  createSelectionBookmark,
  mapSelectionBookmark,
  resolveSelectionBookmark,
} from '../../framework/editor-anchors';
export {
  revealTarget,
  target,
  definePluginPoint,
  transferVeto,
  transferAccept,
  editorSlot,
  documentProjection,
  authoredVeto,
  authoredDirectProperties,
  documentAdmission,
  nonWritableContent,
  nonWritableRoot,
  locateAt,
  txLocate,
  txSelection,
  nodeWriteVeto,
  formatting,
} from '../../framework/plugin-points';
export {
  EditorError,
  setDebugValueScrubber,
  DebugPlugin,
} from '../../framework/debug';
export {
  AffinityPlugin,
  OverridePlugin,
} from '../../framework/command-plugins';

export * from '../context';
export * from '../../lens';
export * from '../../features/non-printing';

export { BaseFormatPainterPlugin } from './format-painter';
