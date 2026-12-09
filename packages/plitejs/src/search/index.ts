export { createSearchController } from './controller';
export { createSearchCursor } from './cursor';
export { createSearchDecorationSource, revealSearchMatch } from './decorations';
export { createNestedEditorSearchSource } from './foreign-sources';
export { matchNodes } from './pattern';
export {
  applyPreserveCase,
  compileSearchQuery,
  expandSearchReplacement,
} from './query';
export type {
  CompiledSearchQuery,
  ForeignSearchHit,
  ForeignSearchMatch,
  ForeignSearchSource,
  IndexedSearchMatch,
  MatchNodesOptions,
  NodePattern,
  NodePatternMatch,
  PrimitiveValueMatcher,
  RevealSearchMatchOptions,
  SearchActiveEntry,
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
