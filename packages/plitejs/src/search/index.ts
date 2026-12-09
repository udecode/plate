export { createSearchController } from './controller';
export { createSearchCursor } from './cursor';
export { createSearchDecorationSource, revealSearchMatch } from './decorations';
export { matchNodes } from './pattern';
export {
  applyPreserveCase,
  compileSearchQuery,
  expandSearchReplacement,
} from './query';
export type {
  CompiledSearchQuery,
  IndexedSearchMatch,
  MatchNodesOptions,
  NodePattern,
  NodePatternMatch,
  PrimitiveValueMatcher,
  RevealSearchMatchOptions,
  SearchController,
  SearchControllerOptions,
  SearchControllerReplaceOptions,
  SearchControllerSnapshot,
  SearchCursorOptions,
  SearchDecorationOptions,
  SearchMatch,
  SearchMatchLocation,
  SearchOptions,
  SearchReplaceOptions,
  SearchRevealTarget,
  SearchViewportObserver,
  SearchViewportTarget,
  TextPattern,
  ValueMatcher,
} from './types';
