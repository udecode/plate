/** Filter tab controlling which thread resolution states appear in a discussion panel. */
export type WorkspaceDiscussionStatusFilter = 'all' | 'open' | 'resolved';

/** Sort order applied to threads and suggestions in a discussion panel. */
export type WorkspaceDiscussionSortOrder = 'document' | 'newest' | 'oldest';

/** Standard status filter radio options for a right-dock discussion panel. */
export const WORKSPACE_DISCUSSION_STATUS_OPTIONS: ReadonlyArray<
  Readonly<{
    label: string;
    value: WorkspaceDiscussionStatusFilter;
  }>
> = [
  { label: 'Open', value: 'open' },
  { label: 'Resolved', value: 'resolved' },
  { label: 'All', value: 'all' },
];

/** Standard sort order radio options for a right-dock discussion panel. */
export const WORKSPACE_DISCUSSION_SORT_OPTIONS: ReadonlyArray<
  Readonly<{
    label: string;
    value: WorkspaceDiscussionSortOrder;
  }>
> = [
  { label: 'Document order', value: 'document' },
  { label: 'Newest', value: 'newest' },
  { label: 'Oldest', value: 'oldest' },
];

/** Semantic CTA identifier rendered inside a discussion panel empty state. */
export type WorkspaceDiscussionEmptyAction =
  | 'add-comment'
  | 'reset-filters'
  | 'show-all'
  | 'show-open';

/** Normalized empty-state copy, icon choice, and CTA for a right-dock discussion panel. */
export type WorkspaceDiscussionEmptyState = {
  action: WorkspaceDiscussionEmptyAction | null;
  actionLabel: string | null;
  description: string;
  icon: 'empty' | 'filter';
  title: string;
};

/** Filter and thread-count snapshot used to compute discussion panel empty states. */
export type WorkspaceDiscussionEmptyStateInput = {
  canComment: boolean;
  hasEntries: boolean;
  normalizedQuery: string;
  onlyMine: boolean;
  openCount: number;
  showComments: boolean;
  showSuggestions: boolean;
  statusFilter: WorkspaceDiscussionStatusFilter;
};

/** Filter state adjustments needed to reveal a newly created comment in the discussion panel. */
export type WorkspaceDiscussionRevealPatch = {
  clearQuery: boolean;
  nextShowComments: true | null;
  nextStatusFilter: 'open' | null;
};

/** Inputs used to resolve a discussion panel's heading text, ARIA label, and open badge count. */
export type WorkspaceDiscussionPanelHeaderInput = {
  hasOpenSuggestions?: boolean;
  includeSuggestionsInTitle?: boolean;
  openCount: number;
};

/** Resolved heading text, ARIA label, and badge count for a right-dock discussion panel. */
export type WorkspaceDiscussionPanelHeader = {
  ariaLabel: string;
  openCount: number;
  title: string;
};

/**
 * Resolves the title, description, icon kind, and primary CTA for a discussion
 * panel when no entries match the active filters or when the page has no threads.
 */
export const resolveWorkspaceDiscussionEmptyState = ({
  canComment,
  hasEntries,
  normalizedQuery,
  onlyMine,
  openCount,
  showComments,
  showSuggestions,
  statusFilter,
}: WorkspaceDiscussionEmptyStateInput): WorkspaceDiscussionEmptyState => {
  if (!hasEntries) {
    return {
      action: canComment ? 'add-comment' : null,
      actionLabel: canComment ? 'Add comment' : null,
      description: canComment
        ? 'Select text or add a comment on this page.'
        : 'Select text to start a comment.',
      icon: 'empty',
      title:
        statusFilter === 'resolved'
          ? 'No resolved comments'
          : 'No open comments',
    };
  }

  const otherDesc =
    openCount > 0
      ? 'There are open threads on this page.'
      : 'There are resolved threads on this page.';
  const action: WorkspaceDiscussionEmptyAction =
    normalizedQuery.length > 0 || onlyMine
      ? 'reset-filters'
      : openCount > 0
        ? 'show-open'
        : 'show-all';
  const actionLabel =
    action === 'reset-filters'
      ? 'Reset filters'
      : action === 'show-open'
        ? 'Show open'
        : 'Show all';

  if (normalizedQuery.length > 0) {
    return {
      action,
      actionLabel,
      description: 'Try a different search or reset filters.',
      icon: 'filter',
      title: 'No matching comments',
    };
  }

  if (onlyMine) {
    return {
      action,
      actionLabel,
      description:
        openCount > 0
          ? 'There are open threads from others on this page.'
          : 'There are resolved threads on this page.',
      icon: 'filter',
      title: 'No comments from you yet',
    };
  }

  if (!showComments && !showSuggestions) {
    return {
      action,
      actionLabel,
      description: otherDesc,
      icon: 'filter',
      title: 'Apply filters to see comments',
    };
  }

  if (statusFilter === 'resolved') {
    return {
      action,
      actionLabel,
      description: 'There are open threads on this page.',
      icon: 'filter',
      title: 'No resolved comments',
    };
  }

  if (statusFilter === 'open' && openCount === 0) {
    return {
      action,
      actionLabel,
      description: 'There are resolved threads on this page.',
      icon: 'filter',
      title: 'No open comments',
    };
  }

  return {
    action,
    actionLabel,
    description: otherDesc,
    icon: 'filter',
    title: 'No matching comments',
  };
};

/**
 * Computes which active discussion filters must relax so a newly submitted
 * comment is immediately visible in the panel list.
 */
export const resolveWorkspaceDiscussionRevealPatch = ({
  normalizedQuery,
  showComments,
  statusFilter,
}: {
  normalizedQuery: string;
  showComments: boolean;
  statusFilter: WorkspaceDiscussionStatusFilter;
}): WorkspaceDiscussionRevealPatch => ({
  clearQuery: normalizedQuery.length > 0,
  nextShowComments: showComments ? null : true,
  nextStatusFilter: statusFilter === 'resolved' ? 'open' : null,
});

/** Resolves the title, ARIA label, and open badge count for a discussion panel header. */
export const resolveWorkspaceDiscussionPanelHeader = ({
  hasOpenSuggestions = false,
  includeSuggestionsInTitle = false,
  openCount,
}: WorkspaceDiscussionPanelHeaderInput): WorkspaceDiscussionPanelHeader => {
  const showSuggestionsTitle = includeSuggestionsInTitle && hasOpenSuggestions;

  return {
    ariaLabel: showSuggestionsTitle ? 'Comments and suggestions' : 'Comments',
    openCount,
    title: showSuggestionsTitle ? 'Comments & suggestions' : 'Comments',
  };
};
