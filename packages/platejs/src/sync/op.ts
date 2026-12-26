/**
 * Unified 7-op ID-addressed document operation kernel (Wave 0C).
 *
 * Single operation algebra (`text`, `attrs`, `insert`, `remove`, `move`, `split`,
 * `join`) with lazy implicit `(baseRev, ordinal)` IDs for untouched base nodes,
 * CodeMirror-style `TextChange` sections with Peritext marks & 1-unit inline
 * atoms, sparse column-ID tables, and deterministic Eg-walker causal DAG replay.
 */

export {
  apply,
  applyOp,
  applyOps,
  compose,
  invert,
  mapPoint,
} from './op-apply';
export {
  canonicalOpDoc,
  isSparseTableRectangular,
  type OpEventSpan,
  projectSparseTable,
  replayOpDag,
} from './op-dag';
export {
  createOpDoc,
  findNode,
  isInside,
  prevGap,
  resolveChildId,
  resolveIdAtPath,
} from './op-doc';
export {
  applyTextChange,
  composeTextChanges,
  contentLength,
  isValidContentOffset,
  makeMarkChange,
  makeTextChange,
  normalizeInline,
} from './op-text-core';
export { transform, transformOpLists, transformSingleOp } from './op-transform';
export {
  asNodeId,
  type ChangeSet,
  type Gap,
  type Inline,
  type MarkOp,
  type NodeId,
  type Op,
  OP_RULE_NAMES,
  type OpContainerNode,
  type OpDoc,
  type OpNode,
  type OpTextNode,
  ROOT_NODE_ID,
  runWithDisabledOpRule,
  type TextChange,
  trackOpRuleHits,
} from './op-types';
