export type {
  PluginFormatRegistry,
  PluginDataTransferFormatDeclaration,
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
export * from './api-html';
export {
  type ClipboardDataReader,
  type ClipboardDataWriter,
  type ClipboardReadResult,
  type WriteClipboardSliceOptions,
  cutClipboard,
  insertClipboardData,
  readClipboardSlice,
  transferCopy,
  transferCut,
  transferMove,
  writeClipboardSelection,
  writeClipboardSlice,
} from './clipboard';
export * from './chunk-list';
export {
  UNSAFE_OBJECT_KEYS,
  isSafeObjectKey,
  assertSafeObjectKey,
  createNullProtoRecord,
  cloneValue,
  sameValue,
  pathEquals,
  pathCompare,
  pathIsAncestor,
  pathStartsWith,
  getNodeAt,
  getElementAt,
  getTextAt,
  assertSafeValueGraph,
  recordProjectedNodeOrigin,
  getProjectedNodeOrigin,
  recordProjectedCoalescedLeaves,
  getProjectedCoalescedLeaves,
  type ProjectedMaskSegment,
  recordProjectedMaskSegments,
  getProjectedMaskLayers,
  getProjectedMaskSegments,
  getPlainText,
} from './clone';
export * from './editor';
export * from '../html/core-html';
export * from '../html/html-parse';
export { sanitizeHtmlFragment } from '../html/static-html';
export * from './plugins';
export { defineSurface, defineTxExtension } from './surfaces';
export type { TxCore } from './tx';
export * from './ports';
export {
  type CompiledRootConstraint,
  type CompiledRootPrefixSlot,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  type NodeSchema,
  type SchemaIdentity,
  type SchemaIdentityConfig,
  type Slice,
  EditorSchemaValidationError,
  applyTreePropertyDefaults,
  clampPathToVoid,
  compileSchema,
  computeSchemaFingerprint,
  extractSlice,
  normalizeChildren,
} from './schema';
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
export {
  type Command,
  type CommandOverrideContext,
  type CommandOverrideHandler,
  defineCommand,
  MAX_CMD_DEPTH,
  override,
} from './command';
export * from './commands';
export {
  type CompiledExtensions,
  compileExtensions,
  defineExtension,
  type ExtensionHandle,
  type ExtensionSpec,
  isExtension,
  setExtensions,
} from './extension';
export {
  defineFacet,
  type Extension,
  type ExtensionNode,
  type Facet,
  facet,
  type Precedence,
  provide,
} from './facet';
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
export {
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
  reconfigurePlugins,
  redo,
  settleInput,
  subscribeTypedText,
  transferCheck,
  transferNodes,
  undo,
  uniqueHolder,
} from './queries/editor';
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
  type EditorState,
  type EditorView,
  type Reader,
  type ReadState,
  readStateOf,
} from './read-state';
export { createEditorState } from './reader';
export * from './steps';
export {
  elementMatches,
  isElementList,
  isElementType,
  isNode,
  isNodeList,
  isPoint,
  isRange,
  isTextList,
  nodeAncestor,
  nodeAncestors,
  nodeAt,
  nodeChild,
  nodeChildren,
  nodeCommon,
  nodeDescendant,
  nodeDescendants,
  nodeElements,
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
  pointEquals,
  pointIsAfter,
  pointIsBefore,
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
  textEquals,
  textMatches,
} from './tree';
export * from './tree-api';
export * from './tree-selection';
export * from './types';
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
