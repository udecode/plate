export type {
  PluginFormatRegistry,
  PluginDataTransferFormatDeclaration,
} from './transfer-formats';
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
export * from './steps';
export * from './tree-api';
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
