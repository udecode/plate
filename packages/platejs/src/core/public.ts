export type {
  PluginDataTransferFormatDeclaration,
  PluginFormatRegistry,
} from './transfer-formats';
export {
  autoScrollEditorDrag,
  autoScrollUpdate,
  deselectEditor,
  findEventRange,
  getEditableElement,
  getEditorRootElement,
  hasEditorDrag,
  indicateEditorDrag,
  isEditorComposing,
  isEditorDragging,
  redrawEditorBlocks,
  resolveDOMNode,
  resolveDOMPoint,
  resolveDOMRange,
  resolveEditorDragTarget,
  resolveEventRange,
  resolveNode,
  resolvePoint,
  resolveRange,
  resolveRangeRect,
  resolveWindow,
  revealEditorTarget,
  scrollEditor,
  scrollEditorIntoView,
  selectEditorDOM,
  startEditorDrag,
  toDOMNode,
  toDOMRange,
  toEditorRange,
  toNode,
  toPath,
  visibleRect,
} from './api-dom';
export {
  blurEditor,
  focusEditor,
  isEditorFocused,
  isEditorViewing,
} from './dom-focus';
export {
  historyClear,
  historyNewBatch,
  historyRecord,
  historyRegister,
  historyRevert,
  historySkip,
  historyWithoutMerging,
  historyWithoutSaving,
} from './history-effects';
export * from './chunk-list';
export {
  type ClipboardDataReader,
  type ClipboardDataWriter,
  type ClipboardReadResult,
  cutClipboard,
  insertClipboardData,
  readClipboardSlice,
  writeClipboardSelection,
  writeClipboardSlice,
  type WriteClipboardSliceOptions,
} from './clipboard';
export type { ClipboardDiagnostic } from './transfer-slice';
export {
  type SurfaceTransferOps,
  type TransferActionResult,
  transferCopy,
  transferCut,
  transferMove,
} from './transfer';
export {
  assertSafeObjectKey,
  assertSafeValueGraph,
  cloneValue,
  createNullProtoRecord,
  getElementAt,
  getNodeAt,
  getPlainText,
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  getProjectedMaskSegments,
  getProjectedNodeOrigin,
  getTextAt,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  type ProjectedMaskSegment,
  recordProjectedCoalescedLeaves,
  recordProjectedMaskSegments,
  recordProjectedNodeOrigin,
  sameValue,
  UNSAFE_OBJECT_KEYS,
} from './clone';
export {
  type Command,
  type CommandOverrideContext,
  type CommandOverrideHandler,
  defineCommand,
  MAX_CMD_DEPTH,
  override,
} from './command';
export {
  AffinityPlugin,
  joinKeepsPrefixOccupant,
  OverridePlugin,
} from './command-plugins';
export * from './commands';
export { definePluginCompartment } from './compartment';
export {
  debugError,
  debugGetScrubber,
  debugInfo,
  debugLog,
  type DebugLogLevel,
  DebugPlugin,
  type DebugPluginState,
  debugWarn,
  EditorError,
  setDebugValueScrubber,
} from './debug';
export {
  createEditor,
  getCompiledEditorSchema,
  getEditorHistoryCoordinator,
  getEditorReadOnlyState,
  getEditorSelection,
  getEditorViewingState,
  isEditorDryRun,
  setEditorReadOnly,
  setEditorViewing,
  setEditorViewState,
  subscribeEditorViewState,
  withEditorReadOnlyGuard,
} from './editor';
export {
  bindHistoryCoordinator,
  type HistoryCoordinatorBinding,
} from './history-coordinator-binding';
export { decodePluginTransferFormats } from './transfer-formats';
export type * from './editor-types';
export * from './editor-anchors';
export type {
  SpeculativeLane,
  SpeculativeLaneAnchor,
  SpeculativeLaneSnapshot,
} from './public-types';
export {
  createBranch,
  createCoreBranch,
  createSpeculativeDecorationSource,
  getSpeculativeLane,
  getSpeculativeLanes,
  openSpeculativeLane,
  speculativePromotion,
  subscribeSpeculativeLanes,
} from './editor-branch';
export {
  defineFacet,
  type Facet,
  facet,
  type Plugin,
  type PluginNode,
  type Precedence,
  provide,
} from './facet';
export * from './facets';
export { schemaContribution } from './schema-dsl';
export {
  createBlockFenceInputRule,
  createMarkInputRule,
  createTextSubstitutionInputRule,
  defineInputRule,
  inputRuleVeto,
  type InsertTextInputRuleReadContext,
  matchBlockStart,
  matchDelimitedInline,
} from './input-rule-builders';
export {
  type CompiledPlugins,
  compilePlugins,
  definePlugin,
  isPlugin,
  type PluginHandle,
  type PluginSpec,
  setPlugins,
} from './plugin';
export {
  createStateStore,
  getPluginStore,
  getPluginViewStore,
  resetPluginStores,
} from './plugin-stores';
export * from './ports';
export {
  canCommand,
  canRedo,
  canUndo,
  canUpdate,
  chunksGet,
  hasHistory,
  hasPlugin,
  historyPending,
  historySnapshot,
  indexGet,
  isEditorProjected,
  lastCommitGet,
  persistedGet,
  pluginElementType,
  pluginOptions,
  pluginShortcuts,
  reconfigurePlugins,
  redo,
  settleInput,
  transferCheck,
  transferNodes,
  undo,
  uniqueHolder,
  updateResult,
} from './queries/editor';
export {
  blockAt,
  blockCount,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesAbove,
  nodesBlock,
  nodesBlocks,
  nodesById,
  nodesByType,
  nodesChildren,
  nodesEntries,
  nodesFind,
  nodesFirst,
  nodesGet,
  nodesIsContent,
  nodesIsEmpty,
  nodesIsInline,
  nodesIsVoid,
  nodesLast,
  nodesLeaf,
  nodesParent,
  nodesPath,
  nodesSome,
  nodesToArray,
  type QueryBlocksOptions,
  type QueryNodesOptions,
  rootGet,
  rootsGet,
  valueGet,
} from './queries/nodes';
export * from './queries/points';
export * from './queries/ranges';
export * from './queries/schema';
export {
  marksGet,
  selectionContains,
  selectionGridCells,
  selectionIntersects,
  selectionIsAcrossBlocks,
  selectionIsAtBlockEnd,
  selectionIsAtBlockStart,
  selectionIsCollapsed,
  selectionIsExpanded,
  selectionNodeEntries,
  selectionNodeMode,
  selectionRange,
  selectionRanges,
} from './queries/selection';
export { selectionGet, selectionIsValid } from './queries/selection-basic';
export * from './queries/slice';
export * from './queries/text';
export {
  type EditorState,
  type EditorView,
  type Reader,
  type ReadState,
  readStateOf,
} from './read-state';
export { createEditorState } from './reader';
export {
  applyTreePropertyDefaults,
  clampPathToVoid,
  type CompiledRootConstraint,
  type CompiledRootPrefixSlot,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  compileSchema,
  computeSchemaFingerprint,
  dropRefusedProperties,
  EditorSchemaValidationError,
  extractSlice,
  normalizeChildren,
  type NodeSchema,
  type SchemaIdentity,
  type SchemaIdentityConfig,
  type Slice,
} from './schema';
export { createView, getEditorRuntimeOwner, rootEditor } from './scope';
export {
  allocateElementId,
  type AnchorHandle,
  AnchorRegistry,
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  isDocumentSession,
  normalizeInitialValue,
  type RangeAnchorHandle,
  type StagedNodeTracker,
} from './session';
export * from './steps';
export {
  captureTextQuoteAnchorInNodes,
  ContentSlice,
  contentSliceFromJSON,
  type EditorDocumentRecords,
  type EditorJsonObject,
  type EditorJsonValue,
  elementMatches,
  isContentSlice,
  isElementList,
  isElementType,
  isNode,
  isNodeList,
  isPoint,
  isRange,
  isTextList,
  type Location,
  MAIN_ROOT_KEY,
  type NamedRootKey,
  nodeAncestor,
  nodeAncestors,
  nodeAt,
  nodeChild,
  nodeChildren,
  nodeCommon,
  nodeDescendant,
  nodeDescendants,
  nodeElements,
  type NodeEntry,
  nodeExtractProps,
  nodeFindTextRanges,
  nodeFirst,
  nodeFragment,
  nodeHas,
  nodeLast,
  nodeLeaf,
  nodeLevels,
  nodeMatches,
  nodeNodes,
  nodeParent,
  type NodeRoot,
  type NodeRootLike,
  type NodeSelection,
  nodeText,
  nodeTexts,
  pathAncestors,
  pathCommon,
  pathEndsAfter,
  pathEndsAt,
  pathEndsBefore,
  pathHasPrevious,
  pathIsAfter,
  pathIsBefore,
  pathIsChild,
  pathIsCommon,
  pathIsDescendant,
  pathIsParent,
  pathIsPath,
  pathIsSibling,
  pathLevels,
  pathNext,
  pathParent,
  pathPrevious,
  pathRelative,
  pointCompare,
  type PointEntry,
  pointEquals,
  pointIsAfter,
  pointIsBefore,
  type Range,
  rangeEdges,
  rangeEnd,
  rangeEquals,
  rangeIncludes,
  rangeIntersection,
  rangeIsBackward,
  rangeIsCollapsed,
  rangeIsExpanded,
  rangeIsForward,
  rangePoints,
  rangeStart,
  rangeSurrounds,
  relocateTextQuoteAnchorInNodes,
  type RootKey,
  type RootPoint,
  textEquals,
  textMatches,
  type TextQuoteAnchor,
  type TextQuoteRelocateOptions,
  type TextQuoteRelocation,
} from './tree';
export * from './tree-selection';
export type { Transaction, TxCore } from './tx-types';
export * from './types';
export {
  blocksDuplicate,
  blocksInsert,
  blocksReset,
  blocksSet,
} from './verbs/blocks';
export { breakExit, breakInsert } from './verbs/break';
export {
  textDelete,
  textDeleteBackward,
  textDeleteForward,
} from './verbs/delete';
export { nodesInsert } from './verbs/insert';
export {
  marksAdd,
  marksRemove,
  marksSet,
  marksSetStored,
  toggleMark,
} from './verbs/marks';
export {
  recordDelete,
  recordEntries,
  recordGet,
  recordHas,
  recordList,
  recordPatch,
  recordSet,
} from './verbs/records';
export { nodesMerge, nodesMove, nodesRemove } from './verbs/remove';
export {
  rootsCreate,
  rootsDelete,
  rootsFork,
  rootsReplace,
} from './verbs/roots';
export {
  selectionCollapse,
  selectionMove,
  selectionSet,
  selectionSetNodes,
} from './verbs/selection';
export {
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesUnset,
} from './verbs/set';
export { sliceDelete, sliceReplace } from './verbs/slice';
export { nodesSplit } from './verbs/split';
export { textInsert } from './verbs/text';
export { textDeleteAt, textInsertAt } from './verbs/text-at';
export { valueRepair, valueReplace } from './verbs/value';
export { nodesUnwrap, nodesWrap } from './verbs/wrap';
export {
  aliasViewCaret,
  claimViewCaret,
  getViewPlacementGeneration,
  hasPeerViews,
  holdsViewCaret,
  keepViewBookmark,
  registerMountedView,
  resolveParkedViewCaret,
  wasViewPlacedSince,
} from './view-carets';
