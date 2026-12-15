import { type RefObject, useCallback, useEffect, useMemo, useRef } from 'react';

import {
  resolveWorkspaceDiscussionEmptyState,
  resolveWorkspaceDiscussionPanelHeader,
  resolveWorkspaceDiscussionRevealPatch,
  type WorkspaceDiscussionEmptyState,
  type WorkspaceDiscussionPanelHeader,
  type WorkspaceDiscussionStatusFilter,
} from '../discussion-panel';

/** Options configuring `useWorkspaceDiscussionPanel`. */
export type UseWorkspaceDiscussionPanelOptions = {
  activeId?: string;
  canComment: boolean;
  composerFocusNonce?: number;
  entriesCount: number;
  filteredCount: number;
  hasOpenSuggestions?: boolean;
  hasPending: boolean;
  includeSuggestionsInTitle?: boolean;
  normalizedQuery: string;
  onlyMine: boolean;
  openCount: number;
  pageComposerFocusRef?: RefObject<(() => void) | null>;
  setQuery: (query: string) => void;
  setShowComments: (show: boolean) => void;
  setStatusFilter: (status: WorkspaceDiscussionStatusFilter) => void;
  showComments: boolean;
  showPageComposer?: boolean;
  showSuggestions: boolean;
  statusFilter: WorkspaceDiscussionStatusFilter;
};

/** Headless scroll, focus, empty-state, and reveal controller returned by `useWorkspaceDiscussionPanel`. */
export type UseWorkspaceDiscussionPanelResult = {
  emptyState: WorkspaceDiscussionEmptyState | null;
  header: WorkspaceDiscussionPanelHeader;
  listRef: RefObject<HTMLDivElement | null>;
  revealNewComment: () => void;
  scrollThreadIntoView: (threadId: string) => void;
};

const escapeSelectorValue = (value: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');

/**
 * Headless React controller for a right-dock workspace discussion panel,
 * coordinating thread scroll-to-active, composer auto-scroll/focus, empty-state
 * projection, and post-create filter reveal.
 */
export const useWorkspaceDiscussionPanel = ({
  activeId,
  canComment,
  composerFocusNonce = 0,
  entriesCount,
  filteredCount,
  hasOpenSuggestions = false,
  hasPending,
  includeSuggestionsInTitle = false,
  normalizedQuery,
  onlyMine,
  openCount,
  pageComposerFocusRef,
  setQuery,
  setShowComments,
  setStatusFilter,
  showComments,
  showPageComposer = false,
  showSuggestions,
  statusFilter,
}: UseWorkspaceDiscussionPanelOptions): UseWorkspaceDiscussionPanelResult => {
  const listRef = useRef<HTMLDivElement | null>(null);

  const scrollThreadIntoView = useCallback((threadId: string) => {
    listRef.current
      ?.querySelector(
        `[data-comment-thread="${escapeSelectorValue(threadId)}"]`
      )
      ?.scrollIntoView({ block: 'nearest' });
  }, []);

  useEffect(() => {
    if (!hasPending) return;

    listRef.current?.scrollTo({ top: 0 });
  }, [hasPending]);

  useEffect(() => {
    if (!showPageComposer) return;

    listRef.current?.scrollTo({ top: 0 });
    pageComposerFocusRef?.current?.();
  }, [composerFocusNonce, pageComposerFocusRef, showPageComposer]);

  useEffect(() => {
    if (!activeId || hasPending || showPageComposer) return;

    scrollThreadIntoView(activeId);
  }, [activeId, hasPending, scrollThreadIntoView, showPageComposer]);

  const revealNewComment = useCallback(() => {
    const patch = resolveWorkspaceDiscussionRevealPatch({
      normalizedQuery,
      showComments,
      statusFilter,
    });

    if (patch.nextStatusFilter) setStatusFilter(patch.nextStatusFilter);
    if (patch.nextShowComments) setShowComments(true);
    if (patch.clearQuery) setQuery('');
  }, [
    normalizedQuery,
    setQuery,
    setShowComments,
    setStatusFilter,
    showComments,
    statusFilter,
  ]);

  const header = useMemo(
    () =>
      resolveWorkspaceDiscussionPanelHeader({
        hasOpenSuggestions,
        includeSuggestionsInTitle,
        openCount,
      }),
    [hasOpenSuggestions, includeSuggestionsInTitle, openCount]
  );

  const emptyState = useMemo(() => {
    if (filteredCount > 0 || hasPending || showPageComposer) return null;

    return resolveWorkspaceDiscussionEmptyState({
      canComment,
      hasEntries: entriesCount > 0,
      normalizedQuery,
      onlyMine,
      openCount,
      showComments,
      showSuggestions,
      statusFilter,
    });
  }, [
    canComment,
    entriesCount,
    filteredCount,
    hasPending,
    normalizedQuery,
    onlyMine,
    openCount,
    showComments,
    showPageComposer,
    showSuggestions,
    statusFilter,
  ]);

  return {
    emptyState,
    header,
    listRef,
    revealNewComment,
    scrollThreadIntoView,
  };
};
