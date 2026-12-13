const DAY_MS = 24 * 60 * 60 * 1000;
const WORD_START_RE = /[\s\-_/]/;

/** Command item value reserved for the fallback Workspace AI entry. */
export const WORKSPACE_ASK_AI_VALUE = 'ask:ai';

/** Relative date filter window for workspace search queries. */
export type WorkspaceSearchDateRange = 'any' | 'month' | 'today' | 'week';

/** Sort order supported by workspace search palettes. */
export type WorkspaceSearchSort = 'relevance' | 'updated_asc' | 'updated_desc';

/** Document type filter supported by workspace search palettes. */
export type WorkspaceSearchTypeFilter = 'all' | 'database' | 'page';

/** Filter state shared across workspace command/search palettes. */
export type WorkspaceSearchFilters = Readonly<{
  dateRange: WorkspaceSearchDateRange;
  favoritesOnly: boolean;
  scopeToCurrent: boolean;
  sort: WorkspaceSearchSort;
  titleOnly: boolean;
  type: WorkspaceSearchTypeFilter;
}>;

/** Default unfiltered state for workspace command/search palettes. */
export const DEFAULT_WORKSPACE_SEARCH_FILTERS: WorkspaceSearchFilters =
  Object.freeze({
    dateRange: 'any',
    favoritesOnly: false,
    scopeToCurrent: false,
    sort: 'relevance',
    titleOnly: false,
    type: 'all',
  });

/** Minimal action descriptor scored and matched by workspace command palettes. */
export type WorkspaceCommandActionLike = Readonly<{
  id: string;
  keywords: readonly string[];
  label: string;
}>;

/** Minimal search hit descriptor resolved by workspace search palettes. */
export type WorkspaceSearchHitLike = Readonly<{
  id: string;
}>;

/** Normalized query parameters derived from `WorkspaceSearchFilters` and the active query. */
export type WorkspaceSearchQueryParams = Readonly<{
  activeScopeId: string | undefined;
  favoritesOnly: boolean;
  inDocumentId: string | undefined;
  limit: number;
  query: string | undefined;
  sort: WorkspaceSearchSort;
  titleOnly: boolean;
  type: Exclude<WorkspaceSearchTypeFilter, 'all'> | undefined;
  updatedAfter: number | undefined;
}>;

/** Discriminated preview target derived from the active command/search selection. */
export type WorkspaceSearchPreviewState<
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
> =
  | Readonly<{ action: TAction; kind: 'action' }>
  | Readonly<{ contextHits: readonly THit[]; kind: 'ask-ai'; query: string }>
  | Readonly<{ hit: THit; kind: 'hit' }>
  | Readonly<{ kind: 'empty' }>;

/** Keyboard command intent recognized inside a workspace search palette. */
export type WorkspaceCommandKeyAction =
  | Readonly<{ hitId: string; type: 'open-new-tab' }>
  | Readonly<{ type: 'ask-ai' }>
  | null;

/** Minimal keyboard event surface evaluated by `resolveWorkspaceCommandKeyAction`. */
export type WorkspaceCommandKeyEventLike = Readonly<{
  altKey: boolean;
  ctrlKey: boolean;
  isComposing?: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
}>;

/** Input to `resolveWorkspaceCommandSearchState`. */
export type ResolveWorkspaceCommandSearchStateInput<
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
> = Readonly<{
  actions?: readonly TAction[];
  /**
   * When `true` (typically desktop viewports with a visible preview pane and keyboard focus),
   * defaults the active selection to the first visible action or hit while `selectedId` is empty.
   * When `false` (touch / mobile viewports), leaves `activeValue` empty until the user interacts.
   */
  allowImplicitInitialSelection?: boolean;
  askAiContextLimit?: number;
  askAiValue?: string;
  docItemValueFn?: (id: string) => string;
  hasActiveFilters: boolean;
  hits: readonly THit[];
  isFetching: boolean;
  query: string;
  rawQuery?: string;
  selectedId: string;
  sort: WorkspaceSearchSort;
}>;

/** Resolved selection, filtered actions, grouping flag, and preview state for a search palette. */
export type WorkspaceCommandSearchState<
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
> = Readonly<{
  activeAction: TAction | undefined;
  activeHit: THit | undefined;
  activeValue: string;
  askQuery: string;
  contextHits: readonly THit[];
  filteredActions: readonly TAction[];
  hasQuery: boolean;
  preview: WorkspaceSearchPreviewState<TAction, THit>;
  query: string;
  selectedAction: TAction | undefined;
  selectedHit: THit | undefined;
  shouldGroupByRecency: boolean;
  showAskFallback: boolean;
}>;

/** Namespaces a command action identifier so actions and document hits share one listbox safely. */
export const workspaceActionItemValue = (id: string): string => `action:${id}`;

/** Namespaces a document identifier so document hits and command actions never collide. */
export const workspaceDocItemValue = (id: string): string =>
  `doc:${id.toLowerCase()}`;

const normalizeQuery = (value: string) => value.trim().toLowerCase();

const isWordStartMatch = (text: string, needle: string): boolean => {
  let index = text.indexOf(needle);

  while (index !== -1) {
    if (index === 0 || WORD_START_RE.test(text[index - 1] ?? '')) return true;
    index = text.indexOf(needle, index + 1);
  }

  return false;
};

const tokenMatchesAction = (
  action: WorkspaceCommandActionLike,
  token: string
): boolean =>
  action.label.toLowerCase().includes(token) ||
  action.keywords.some((keyword) => keyword.toLowerCase().includes(token));

/**
 * Scores a workspace command action against `query`.
 * Lower scores rank higher; `null` means the action does not match.
 */
export const scoreWorkspaceCommandAction = (
  action: WorkspaceCommandActionLike,
  query: string
): number | null => {
  const needle = normalizeQuery(query);
  if (!needle) return 0;

  const label = action.label.toLowerCase();
  const keywords = action.keywords.map((keyword) => keyword.toLowerCase());

  if (label.startsWith(needle)) return 0;
  if (isWordStartMatch(label, needle)) return 1;
  if (label.includes(needle)) return 2;
  if (keywords.some((keyword) => keyword.startsWith(needle))) return 3;
  if (keywords.some((keyword) => keyword.includes(needle))) return 4;

  const tokens = needle.split(/\s+/);
  if (
    tokens.length > 1 &&
    tokens.every((token) => tokenMatchesAction(action, token))
  ) {
    return 5;
  }

  return null;
};

/**
 * Filters and ranks command actions against `query`, keeping label prefix and
 * word-start matches ahead of substring and keyword matches while preserving
 * declaration order on ties.
 */
export const filterWorkspaceCommandActions = <
  T extends WorkspaceCommandActionLike,
>(
  actions: readonly T[],
  query: string
): T[] =>
  actions
    .map((action, index) => ({
      action,
      index,
      score: scoreWorkspaceCommandAction(action, query),
    }))
    .filter(
      (entry): entry is { action: T; index: number; score: number } =>
        entry.score !== null
    )
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.action);

/** Returns `true` when any search filter chip is active. */
export const hasActiveWorkspaceSearchFilters = (
  filters: Partial<WorkspaceSearchFilters>,
  options?: Readonly<{
    activeScopeId?: string;
    includeSort?: boolean;
  }>
): boolean =>
  Boolean(
    filters.titleOnly ||
    options?.activeScopeId ||
    filters.favoritesOnly ||
    (filters.dateRange !== undefined && filters.dateRange !== 'any') ||
    (filters.type !== undefined && filters.type !== 'all') ||
    (options?.includeSort &&
      filters.sort !== undefined &&
      filters.sort !== 'relevance')
  );

/** Returns `true` when hits should be bucketed by recency rather than rendered as a flat list. */
export const shouldGroupWorkspaceSearchHits = (
  sort: WorkspaceSearchSort,
  hasQuery: boolean
): boolean => !(sort === 'updated_asc' || (hasQuery && sort === 'relevance'));

const computeUpdatedAfter = (
  range: WorkspaceSearchDateRange,
  now: Date
): number | undefined => {
  if (range === 'any') return undefined;

  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();

  if (range === 'today') return startOfToday;
  if (range === 'week') return startOfToday - 7 * DAY_MS;

  return startOfToday - 30 * DAY_MS;
};

/** Builds normalized transport-ready query parameters from palette filter state. */
export const buildWorkspaceSearchQueryParams = ({
  currentPageId,
  filters,
  limit = 30,
  now = new Date(),
  query,
}: Readonly<{
  currentPageId?: string;
  filters: WorkspaceSearchFilters;
  limit?: number;
  now?: Date;
  query: string;
}>): WorkspaceSearchQueryParams => {
  const activeScopeId =
    filters.scopeToCurrent && currentPageId ? currentPageId : undefined;
  const trimmed = query.trim();

  return {
    activeScopeId,
    favoritesOnly: filters.favoritesOnly,
    inDocumentId: activeScopeId,
    limit,
    query: trimmed || undefined,
    sort: filters.sort,
    titleOnly: filters.titleOnly,
    type: filters.type === 'all' ? undefined : filters.type,
    updatedAfter: computeUpdatedAfter(filters.dateRange, now),
  };
};

/**
 * Resolves filtered command actions, active row selection, recency grouping,
 * and preview-pane state from current palette inputs.
 */
export const resolveWorkspaceCommandSearchState = <
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
>({
  actions = [],
  allowImplicitInitialSelection = true,
  askAiContextLimit = 3,
  askAiValue = WORKSPACE_ASK_AI_VALUE,
  docItemValueFn = workspaceDocItemValue,
  hasActiveFilters,
  hits,
  isFetching,
  query: debouncedQuery,
  rawQuery = debouncedQuery,
  selectedId,
  sort,
}: ResolveWorkspaceCommandSearchStateInput<
  TAction,
  THit
>): WorkspaceCommandSearchState<TAction, THit> => {
  const query = debouncedQuery.trim();
  const hasQuery = query.length > 0;
  const askQuery = rawQuery.trim();

  // Filter chips narrow pages only, so command actions step aside while any filter is active.
  const filteredActions = hasActiveFilters
    ? []
    : filterWorkspaceCommandActions(actions, rawQuery);
  const showAskFallback =
    !isFetching && hits.length === 0 && filteredActions.length === 0;
  const contextHits = hits.slice(0, askAiContextLimit);

  const selectedAction = filteredActions.find(
    (action) => workspaceActionItemValue(action.id) === selectedId
  );
  const selectedHit = hits.find((hit) => docItemValueFn(hit.id) === selectedId);

  const activeAction = allowImplicitInitialSelection
    ? (selectedAction ?? (selectedHit ? undefined : filteredActions[0]))
    : selectedAction;
  const activeHit = activeAction
    ? undefined
    : allowImplicitInitialSelection
      ? (selectedHit ?? hits[0])
      : selectedHit;

  const activeValue = activeAction
    ? workspaceActionItemValue(activeAction.id)
    : activeHit
      ? docItemValueFn(activeHit.id)
      : allowImplicitInitialSelection && showAskFallback
        ? askAiValue
        : '';

  const preview: WorkspaceSearchPreviewState<TAction, THit> = activeAction
    ? { action: activeAction, kind: 'action' }
    : activeHit
      ? { hit: activeHit, kind: 'hit' }
      : {
          contextHits: askQuery ? contextHits : [],
          kind: 'ask-ai',
          query: askQuery,
        };

  return {
    activeAction,
    activeHit,
    activeValue,
    askQuery,
    contextHits,
    filteredActions,
    hasQuery,
    preview,
    query,
    selectedAction,
    selectedHit,
    shouldGroupByRecency: shouldGroupWorkspaceSearchHits(sort, hasQuery),
    showAskFallback,
  };
};

/**
 * Classifies command-palette capture keystrokes (`Tab` from the search input to invoke AI,
 * `Cmd+Enter`/`Ctrl+Enter` to open the active hit in a new tab).
 */
export const resolveWorkspaceCommandKeyAction = (
  event: WorkspaceCommandKeyEventLike,
  options: Readonly<{
    activeHitId?: string;
    apple: boolean;
    isInputTarget: boolean;
  }>
): WorkspaceCommandKeyAction => {
  if (event.isComposing) return null;

  if (
    event.key === 'Tab' &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    options.isInputTarget
  ) {
    return { type: 'ask-ai' };
  }

  if (event.key !== 'Enter') return null;

  const mod = options.apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

  if (!mod || event.altKey || event.shiftKey || !options.activeHitId) {
    return null;
  }

  return { hitId: options.activeHitId, type: 'open-new-tab' };
};
