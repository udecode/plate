import { type KeyboardEvent, useState } from 'react';

import {
  buildWorkspaceSearchQueryParams,
  hasActiveWorkspaceSearchFilters,
  resolveWorkspaceCommandKeyAction,
  resolveWorkspaceCommandSearchState,
  type WorkspaceCommandActionLike,
  type WorkspaceCommandSearchState,
  type WorkspaceSearchFilters,
  type WorkspaceSearchHitLike,
  type WorkspaceSearchQueryParams,
} from '../search-controller';

/** Options configuring headless `useWorkspaceCommandSearch`. */
export type UseWorkspaceCommandSearchOptions<
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
> = Readonly<{
  actions?: readonly TAction[];
  /**
   * Controls whether the first item is highlighted automatically on open.
   * Pass `true` on desktop viewports with a preview pane and `false` on mobile/touch
   * viewports to prevent a stale initial row highlight before user interaction.
   */
  allowImplicitInitialSelection?: boolean;
  apple?: boolean;
  askAiContextLimit?: number;
  askAiValue?: string;
  currentPageId?: string;
  docItemValueFn?: (id: string) => string;
  filters: WorkspaceSearchFilters;
  hits: readonly THit[];
  includeSortInActiveFilters?: boolean;
  initialShowPreview?: boolean;
  isFetching: boolean;
  isOpen: boolean;
  limit?: number;
  onAskAi?: () => void;
  onOpenHitInNewTab?: (hitId: string) => void;
  query: string;
  rawQuery?: string;
}>;

/** Headless controller state and handlers returned by `useWorkspaceCommandSearch`. */
export type WorkspaceCommandSearchController<
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
> = WorkspaceCommandSearchState<TAction, THit> &
  Readonly<{
    autoHighlight: boolean;
    clearSelection: () => void;
    handleKeyDownCapture: (
      event: KeyboardEvent,
      inputEl: HTMLInputElement | null
    ) => void;
    hasActiveFilters: boolean;
    queryParams: WorkspaceSearchQueryParams;
    selectedId: string;
    setSelectedId: (value: string) => void;
    setShowPreview: (next: boolean | ((prev: boolean) => boolean)) => void;
    showPreview: boolean;
    togglePreview: () => void;
  }>;

/**
 * Headless React controller for workspace `Cmd+K` command and search palettes:
 * manages filter query params, action ranking, selection reset on open/close,
 * mobile-safe initial highlight gating, preview state, and `Tab`/`Mod+Enter` shortcuts.
 */
export const useWorkspaceCommandSearch = <
  TAction extends WorkspaceCommandActionLike,
  THit extends WorkspaceSearchHitLike,
>({
  actions = [],
  allowImplicitInitialSelection = true,
  apple = false,
  askAiContextLimit,
  askAiValue,
  currentPageId,
  docItemValueFn,
  filters,
  hits,
  includeSortInActiveFilters = false,
  initialShowPreview = true,
  isFetching,
  isOpen,
  limit,
  onAskAi,
  onOpenHitInNewTab,
  query,
  rawQuery = query,
}: UseWorkspaceCommandSearchOptions<
  TAction,
  THit
>): WorkspaceCommandSearchController<TAction, THit> => {
  const [selectedId, setSelectedId] = useState('');
  const [showPreview, setShowPreview] = useState(initialShowPreview);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    setSelectedId('');
  }

  const queryParams = buildWorkspaceSearchQueryParams({
    currentPageId,
    filters,
    limit,
    query,
  });

  const hasActiveFilters = hasActiveWorkspaceSearchFilters(filters, {
    activeScopeId: queryParams.activeScopeId,
    includeSort: includeSortInActiveFilters,
  });

  const state = resolveWorkspaceCommandSearchState({
    actions,
    allowImplicitInitialSelection,
    askAiContextLimit,
    askAiValue,
    docItemValueFn,
    hasActiveFilters,
    hits,
    isFetching,
    query,
    rawQuery,
    selectedId,
    sort: filters.sort,
  });

  const handleKeyDownCapture = (
    event: KeyboardEvent,
    inputEl: HTMLInputElement | null
  ) => {
    const intent = resolveWorkspaceCommandKeyAction(
      {
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        isComposing: event.nativeEvent.isComposing,
        key: event.key,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      },
      {
        activeHitId: state.activeHit?.id,
        apple,
        isInputTarget: inputEl !== null && event.target === inputEl,
      }
    );

    if (!intent) return;

    // native-override: Tab switches from the search input into Ask AI and Mod+Enter opens the active search hit in a new tab.
    event.preventDefault();
    event.stopPropagation();

    if (intent.type === 'ask-ai') {
      onAskAi?.();
    } else {
      onOpenHitInNewTab?.(intent.hitId);
    }
  };

  return {
    ...state,
    autoHighlight: allowImplicitInitialSelection,
    clearSelection: () => setSelectedId(''),
    handleKeyDownCapture,
    hasActiveFilters,
    queryParams,
    selectedId,
    setSelectedId: (value) => setSelectedId(value),
    setShowPreview,
    showPreview,
    togglePreview: () => setShowPreview((value) => !value),
  };
};
