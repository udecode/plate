import type {
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  Descendant,
  Editor,
  EditorCommit,
  EditorJsonValue,
  EditorCoreUpdateTransaction,
  NamedRootKey,
  NodeEntry,
  NodeKey,
  NodeTextRangeView,
  Path,
  Point,
  Range,
  RootKey,
} from '../index';

/** Matching options for literal, whole-word, or regular-expression text search. */
export type SearchOptions = Readonly<{
  /** Match exact letter casing. Defaults to `false`. */
  caseSensitive?: boolean;
  /** Compile the query string as a JavaScript regular expression. Defaults to `false`. */
  regexp?: boolean;
  /** Require Unicode word boundaries around each match. Defaults to `false`. */
  wholeWord?: boolean;
}>;

/** Replacement options for case preservation and regex capture-group expansion. */
export type SearchReplaceOptions = Readonly<{
  /**
   * Expand `$&`, `$1` to `$99`, `$01` to `$09`, `$<name>`, and `$$` capture tokens
   * when replacing a regular-expression match. Defaults to `false`.
   */
  expandCaptures?: boolean;
  /**
   * Match the capitalization pattern of each replaced match (`ALL CAPS`,
   * `lowercase`, `Capitalized`, `Title Case`, or lower-leading mixed case) when
   * replacing static text. Locale-insensitive. Defaults to `false`.
   */
  preserveCase?: boolean;
}>;

/**
 * Opaque compiled search query safe to reuse concurrently across cursors and editors.
 * Internal regex and Annex-B fallback runners are cloned per scan so `lastIndex` never leaks.
 */
export type CompiledSearchQuery = Readonly<{
  caseSensitive: boolean;
  query: string;
  regexp: boolean;
  wholeWord: boolean;
}>;

/** Single text match yielded by `createSearchCursor`. */
export type SearchMatch = Readonly<{
  /** Persisted `id` of the top-level block containing the match, when present. */
  blockId?: string;
  /** Zero-based top-level block index within the searched root. */
  blockIndex: number;
  /** Positional regex capture groups (`$1..$N`), when `regexp: true`. */
  groups?: ReadonlyArray<string | undefined>;
  /** Named regex capture groups (`$<name>`), when `regexp: true` and named groups exist. */
  namedGroups?: Readonly<Record<string, string | undefined>>;
  /** Document range of the match (rootless for the main root, rooted for named roots). */
  range: Range;
  /** Named root key when the match belongs to a named content root. */
  root?: NamedRootKey;
  /** Exact matched text slice. */
  text: string;
}>;

/** Streaming cursor options for `createSearchCursor`. */
export type SearchCursorOptions = Readonly<{
  /** When searching an `Editor`, traverse every content root in reading order. Defaults to `false` (active root only). */
  allRoots?: boolean;
  /** Skip non-content text leaves (such as struck suggestion deletions). Defaults to `false`. */
  contentOnly?: boolean;
  /** Inclusive lower-bound point to start yielding matches. */
  from?: Point;
  /** Maximum total matches to yield before stopping. */
  limit?: number;
  /** Maximum matches allowed per contiguous text run before stopping that run. Defaults to `10_000`. */
  maxMatchesPerRun?: number;
  /** Explicit root to search (mutually exclusive with `allRoots: true`). */
  root?: RootKey;
  /** Optional schema used when searching raw `Descendant[]` arrays. */
  schema?: NodeTextRangeView['schema'];
  /** Optional abort signal checked between blocks. */
  signal?: AbortSignal;
  /** Inclusive upper-bound point to stop yielding matches. */
  to?: Point;
}>;

/** Primitive JSON literal shorthand for `ValueMatcher` (plain object literals must use `{ op: 'eq', value }`). */
export type PrimitiveValueMatcher = boolean | null | number | string;

/** Declarative property or mark predicate for structural `matchNodes` patterns. */
export type ValueMatcher =
  | PrimitiveValueMatcher
  | Readonly<{
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: EditorJsonValue;
    }>
  | Readonly<{ op: 'in'; values: readonly EditorJsonValue[] }>
  | Readonly<{ op: 'contains'; value: EditorJsonValue }>
  | Readonly<{ flags?: string; op: 'regex'; pattern: RegExp | string }>
  | Readonly<{ op: 'exists'; value?: boolean }>;

/** Text content constraint inside a structural `NodePattern`. */
export type TextPattern =
  | CompiledSearchQuery
  | RegExp
  | string
  | Readonly<{
      caseSensitive?: boolean;
      query: string;
      regexp?: boolean;
      wholeWord?: boolean;
    }>;

/** Declarative pure-TypeScript structural AST pattern for `matchNodes`. */
export type NodePattern = Readonly<{
  /** All subpatterns must match the current node. */
  allOf?: readonly NodePattern[];
  /** At least one ancestor element must match this pattern. */
  ancestor?: NodePattern;
  /** At least one subpattern must match the current node (first matching branch commits captures). */
  anyOf?: readonly NodePattern[];
  /** Optional capture label attached to this matched node in `NodePatternMatch.captures`. */
  capture?: string;
  /** At least one direct child must match this pattern (elements only). */
  hasChild?: NodePattern;
  /** At least one descendant must match this pattern (elements only). */
  hasDescendant?: NodePattern;
  /** Restrict node kind: `'element'`, `'text'`, or `'any'`. */
  kind?: 'any' | 'element' | 'text';
  /** Match mark properties on `Text` leaves (excludes `'text'`; elements never match `marks`). */
  marks?: Readonly<Record<string, ValueMatcher>>;
  /** Negated subpattern; captures bound inside `not` are never committed. */
  not?: NodePattern;
  /** Immediate parent element must match this pattern. */
  parent?: NodePattern;
  /** Match own properties (supporting safe dot-paths) on the node. */
  props?: Readonly<Record<string, ValueMatcher>>;
  /** Streaming text match within the node (uses `createSearchCursor`, never flat-string concatenation). */
  text?: TextPattern;
  /** Match element `type` (exact string or allowlist; elements only). */
  type?: string | readonly string[];
}>;

/** Single structural match yielded by `matchNodes`. */
export type NodePatternMatch = Readonly<{
  /** Persisted `id` of the enclosing top-level block, when present. */
  blockId?: string;
  /** Zero-based top-level block index within the searched root. */
  blockIndex: number;
  /** Named capture bindings collected strictly from successful pattern branches. */
  captures: Readonly<Record<string, readonly NodeEntry[]>>;
  /** Matched element or text leaf. */
  node: Descendant;
  /** Path of the matched node within its root. */
  path: Path;
  /** Document range covering the matched text or text-bearing element, or `null` for textless/empty elements. */
  range: Range | null;
  /** Named root key when the match belongs to a named content root. */
  root?: NamedRootKey;
  /** First streaming text match when `pattern.text` matched. */
  textMatch?: SearchMatch;
}>;

/** Options for structural AST traversal in `matchNodes`. */
export type MatchNodesOptions = Readonly<{
  /** When searching an `Editor`, traverse every content root in reading order. Defaults to `false`. */
  allRoots?: boolean;
  /** Maximum total matches to yield. */
  limit?: number;
  /** Maximum AST depth to descend (default `64`). */
  maxDepth?: number;
  /** Explicit root to search (mutually exclusive with `allRoots: true`). */
  root?: RootKey;
  /** Optional schema used when searching raw `Descendant[]` arrays. */
  schema?: NodeTextRangeView['schema'];
  /** Optional abort signal checked between nodes. */
  signal?: AbortSignal;
}>;

/** Indexed search match with a stable non-renumbering ID and document range. */
export type IndexedSearchMatch = Readonly<{
  /** Opaque stable identifier preserved across unrelated edits and block shifts. */
  id: string;
  /** Document range of the match (rootless for the main root, rooted for named roots). */
  range: Range;
}>;

/** Match and its zero-based global reading-order index returned by point lookup. */
export type SearchMatchLocation = Readonly<{
  /** Zero-based global reading-order index across all roots. */
  index: number;
  /** Matched entry at that index. */
  match: IndexedSearchMatch;
}>;

/** Single match returned by a headless `ForeignSearchSource`. */
export type ForeignSearchHit = Readonly<{
  from?: number;
  id: string;
  text: string;
  to?: number;
}>;

/** Headless foreign search participant registered explicitly on a `SearchController`. */
export type ForeignSearchSource = Readonly<{
  /** Stable host NodeKey anchoring this source in document reading order. */
  anchorNodeKey?: NodeKey;
  clearHighlights?: () => void;
  highlight?: (
    matches: readonly ForeignSearchHit[],
    activeMatchId: string | null
  ) => void;
  id: string;
  query: (query: string, options: SearchOptions) => readonly ForeignSearchHit[];
  replace?: (matchId: string, replacement: string) => boolean;
  reveal?: (matchId: string) => boolean | void;
  /** Subscribe to foreign mutations so the controller re-queries automatically. */
  subscribe?: (onInvalidate: () => void) => () => void;
}>;

/** Indexed match originating from a registered `ForeignSearchSource`. */
export type ForeignSearchMatch = Readonly<{
  anchorNodeKey?: NodeKey;
  from?: number;
  id: string;
  matchId: string;
  sourceId: string;
  text: string;
  to?: number;
}>;

/** Discriminated active search entry across document and foreign matches. */
export type SearchActiveEntry =
  | Readonly<{ kind: 'document'; match: IndexedSearchMatch }>
  | Readonly<{ kind: 'foreign'; match: ForeignSearchMatch }>;

/** Immutable snapshot of a `SearchController` suitable for `useSyncExternalStore`. */
export type SearchControllerSnapshot = Readonly<{
  activeEntry: SearchActiveEntry | null;
  activeForeignMatch: ForeignSearchMatch | null;
  activeIndex: number;
  activeMatch: IndexedSearchMatch | null;
  caseSensitive: boolean;
  count: number;
  error: Error | null;
  foreignCount: number;
  query: string;
  regexp: boolean;
  totalCount: number;
  version: number;
  wholeWord: boolean;
}>;

/** Options for `SearchController.replace` and `SearchController.replaceAll`. */
export type SearchControllerReplaceOptions = SearchReplaceOptions &
  Readonly<{
    authorId?: string;
    intent?: 'edit' | 'propose';
    view?: Editor;
  }>;

/** Configuration for `createSearchController`. */
export type SearchControllerOptions = Readonly<{
  /**
   * `'auto'` (default) subscribes to `editor.subscribeCommit` automatically.
   * `'manual'` lets a host plugin drive `onCommit` synchronously during its own `on.commit` hook.
   */
  commitMode?: 'auto' | 'manual';
}>;

/** Incremental multi-root search, navigation, and replacement controller bound to an `Editor`. */
export type SearchController = Readonly<{
  clear: () => void;
  destroy: () => void;
  foreignMatches: () => readonly ForeignSearchMatch[];
  handleCommit: (commit: EditorCommit) => void;
  matchAt: (point: Point) => SearchMatchLocation | null;
  matches: (
    options?: Readonly<{ root?: RootKey }>
  ) => readonly IndexedSearchMatch[];
  move: (delta: -1 | 1) => void;
  observeDecorations: (
    view: Editor,
    refresh: (input: DecorationRefresh) => void
  ) => () => void;
  readDecorations: (
    view: Editor,
    entry: NodeEntry,
    options?: Readonly<{
      attributes?: (
        match: IndexedSearchMatch,
        active: boolean
      ) => DecorationAttributes;
    }>
  ) => readonly Decoration[];
  registerForeignSource: (source: ForeignSearchSource) => () => void;
  replace: (
    replacement: string,
    options?: SearchControllerReplaceOptions
  ) => boolean;
  replaceAll: (
    replacement: string,
    options?: SearchControllerReplaceOptions
  ) => number;
  replaceAllInTx: (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    options?: SearchReplaceOptions
  ) => number;
  replaceForeignMatch: (id: string, replacement: string) => boolean;
  replaceInTx: (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    options?: SearchReplaceOptions
  ) => boolean;
  revealForeignMatch: (id: string) => boolean;
  search: (query: string, options?: SearchOptions) => void;
  select: (options?: Readonly<{ view?: Editor }>) => boolean;
  selectInTx: (view: Editor, tx: EditorCoreUpdateTransaction) => boolean;
  setActiveIndex: (index: number) => boolean;
  snapshot: () => SearchControllerSnapshot;
  subscribe: (
    listener: (snapshot: SearchControllerSnapshot) => void
  ) => () => void;
}>;

/** Reactive viewport observer enabling scroll-synchronized decoration refresh on virtualized editors. */
export type SearchViewportObserver = Readonly<{
  getMountedTopLevelNodeKeys: () => ReadonlySet<NodeKey>;
  subscribe: (listener: () => void) => () => void;
}>;

/** Structural reveal hook satisfied by `DOMCoverageSession`, `FoldController`, or a custom callback. */
export type SearchRevealTarget =
  | ((range: Range) => boolean)
  | Readonly<{ revealRange: (range: Range) => boolean }>;

/** Structural viewport target satisfied by `EditableViewportPlan` and `SparseHeightMapViewportController`. */
export type SearchViewportTarget = Readonly<{
  requestMount?: (index: number) => void;
  /** Unfold collapsed `DOMCoverage` or outline boundaries covering `range` before mounting/scrolling. */
  revealRange?: (range: Range) => boolean;
  root?: RootKey;
  scrollToIndex?: (index: number) => number;
  scrollToPath?: (
    path: Path,
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
}>;

/** Options for `revealSearchMatch`. */
export type RevealSearchMatchOptions = Readonly<{
  align?: 'auto' | 'center' | 'end' | 'start';
  /** Optional structural reveal target (`DOMCoverageSession`, `FoldController`, or callback). */
  reveal?: SearchRevealTarget;
}>;

/** Options for `createSearchDecorationSource`. */
export type SearchDecorationOptions = Readonly<{
  attributes?: (
    match: IndexedSearchMatch,
    active: boolean
  ) => DecorationAttributes;
  id?: string;
  viewport?: SearchViewportObserver;
}>;
