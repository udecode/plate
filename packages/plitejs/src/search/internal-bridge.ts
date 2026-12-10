export { createSearchCursor, iterateNodeTextMatches } from './cursor';
export { matchNodes } from './pattern';
export {
  checkReplaceableTextRange,
  compileSearchQuery,
  compileStickyCaptureRegExp,
  DEFAULT_MAX_MATCHES_PER_RUN,
  getCompiledQueryInternal,
  planTextMatchReplacement,
} from './query';
export type {
  CompiledSearchQuery,
  NodePattern,
  NodePatternMatch,
  SearchMatch,
  SearchOptions,
} from './types';
