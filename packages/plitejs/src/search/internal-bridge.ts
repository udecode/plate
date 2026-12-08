export {
  isRangeContentAndNonVoid,
  isValidRangeInChildren,
} from './controller-helpers';
export { iterateNodeTextMatches } from './cursor';
export {
  applyPreserveCase,
  compileSearchQuery,
  DEFAULT_MAX_MATCHES_PER_RUN,
  expandCaptureTemplate,
  getCompiledQueryInternal,
  isWholeWordMatch,
  resolveRangeRunMatch,
  toStickyRegExp,
} from './query';
export { createSearchCursor } from './cursor';
export { matchNodes } from './pattern';
export type {
  CompiledSearchQuery,
  NodePattern,
  NodePatternMatch,
  SearchMatch,
  SearchOptions,
} from './types';
