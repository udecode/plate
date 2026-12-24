'use client';

import { cn } from 'cn';
import {
  createEditorView,
  type Descendant,
  type Point,
  type Range,
  nodeText,
  pointCompare,
  rangeStart,
  scrollEditorIntoView,
} from 'platejs';
import {
  type AuthoredChangeGroup,
  AuthoredPlugin,
  authoredGroupDetails,
  authoredGroupOf,
  authoredGroups,
  authoredOutcome,
  authoredSubscribeChanges,
} from 'platejs/authored';
import { AuthoredReactPlugin, useActiveAuthored } from 'platejs/authored/react';
import {
  type CommentAttachment,
  type CommentThread,
  type PendingComment,
  commentsActiveIds,
  commentsAttachment,
  commentsCancel,
  commentsCreate,
  commentsGetSnapshot,
  commentsGetThread,
  commentsReopen,
  commentsSetActive,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThreads,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useCommentThread,
  usePendingComment,
} from 'platejs/comments/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  CommentComposer,
  type CommentThreadAction,
  CommentThreadCard,
  getPendingCommentDraft,
  isOwnCommentThread,
  matchesCommentQuery,
  setPendingCommentDraft,
} from '@/registry/components/editor/comment';
import { resolvePendingChangeThreadGroupIds } from '@/registry/components/editor/discussion-shared';
import {
  claimPendingCommentFocus,
  releasePendingCommentFocus,
} from '@/registry/components/editor/discussion-store';
import { useUserDirectory } from '@/registry/components/editor/user-directory';
import { firstSuggestionGroupRange } from '@/registry/lib/suggestion-review';

type RuntimeEditor = ReturnType<typeof useEditor>;

/** Offers a one-click undo after a thread is resolved. */
export const announceCommentThreadAction = (
  editor: RuntimeEditor,
  action: CommentThreadAction,
  threadId: string
) => {
  if (action !== 'resolve') return;

  toast('Comment resolved', {
    action: {
      label: 'Undo',
      onClick: () => {
        void commentsReopen(editor, threadId, { history: 'skip' });
      },
    },
  });
};

/** Where a discussion item starts in the document, or `null` when detached. */
export type DiscussionOrderKey = Readonly<{
  createdAt: Date;
  start: Point | null;
}>;

/**
 * Orders discussion items top to bottom by document position, oldest first
 * at the same position, with detached items after every anchored one.
 */
export const compareDiscussionOrder = (
  left: DiscussionOrderKey,
  right: DiscussionOrderKey
) => {
  if (left.start && right.start) {
    const order = pointCompare(left.start, right.start);

    if (order !== 0) return order;
  } else if (left.start || right.start) {
    return left.start ? -1 : 1;
  }

  return left.createdAt.getTime() - right.createdAt.getTime();
};

/** The document point a comment thread's live attachment starts at. */
export const commentAttachmentStart = (
  attachment: CommentAttachment | null | undefined
): Point | null => {
  if (attachment?.type === 'range') {
    return attachment.status === 'attached'
      ? rangeStart(attachment.range)
      : null;
  }

  const range = attachment?.locations[0]?.range ?? attachment?.ranges[0];

  return range ? rangeStart(range) : null;
};

export type DiscussionStatusFilter = 'all' | 'open' | 'resolved';

export type DiscussionSortOrder = 'document' | 'newest' | 'oldest';

export type DiscussionPanelEntry =
  | Readonly<{
      createdAt: number;
      id: string;
      isPageComment: boolean;
      isSuggestion: boolean;
      kind: 'comment';
      resolved: boolean;
      thread: CommentThread;
    }>
  | Readonly<{
      createdAt: number;
      group: AuthoredChangeGroup;
      id: string;
      isPageComment: false;
      isSuggestion: true;
      kind: 'suggestion';
      resolved: false;
      searchText: string;
      threadIds: readonly string[];
      threads: readonly CommentThread[];
    }>;

const firstSuggestionStart = (
  editor: ReturnType<typeof useEditor>,
  groupId: string
): Point | null => {
  const range = firstSuggestionGroupRange(editor, groupId);

  return range ? rangeStart(range) : null;
};

const contentNodesText = (
  slice: Readonly<{ content: readonly Descendant[] }> | null | undefined
): string => (slice?.content ?? []).map((node) => nodeText(node)).join(' ');

const buildSuggestionSearchText = (
  editor: ReturnType<typeof useEditor>,
  groupId: string
): string => {
  const authored = editor.plugin(AuthoredPlugin);
  if (!authored.installed) return '';

  const details = authoredGroupDetails(editor, groupId, { limit: 16 });
  if (!details) return '';

  const chunks: string[] = [];
  for (const change of details.changes) {
    if (typeof change.data?.reason === 'string' && change.data.reason) {
      chunks.push(change.data.reason);
    }
  }
  for (const part of details.parts) {
    if (part.kind === 'content') {
      if ('after' in part) chunks.push(contentNodesText(part.after));
      if ('before' in part) chunks.push(contentNodesText(part.before));
    } else if (part.kind === 'move') {
      chunks.push(contentNodesText(part.content));
    }
  }
  return chunks.join(' ').toLowerCase();
};

const matchesSuggestionQuery = (
  entry: Extract<DiscussionPanelEntry, { kind: 'suggestion' }>,
  normalizedQuery: string,
  getUserName: (userId: string) => string
): boolean => {
  if (
    getUserName(entry.group.authorId).toLowerCase().includes(normalizedQuery)
  ) {
    return true;
  }
  if (
    entry.threads.some((thread) =>
      matchesCommentQuery(thread, normalizedQuery, getUserName)
    )
  ) {
    return true;
  }
  return entry.searchText.includes(normalizedQuery);
};

const isOwnPanelEntry = (
  entry: DiscussionPanelEntry,
  userId: string | undefined
) => {
  if (entry.kind === 'comment') {
    return isOwnCommentThread(entry.thread, userId);
  }
  if (!userId) return false;

  return (
    entry.group.authorId === userId ||
    entry.threads.some((thread) => isOwnCommentThread(thread, userId))
  );
};

const sameEntry = (
  left: DiscussionPanelEntry,
  right: DiscussionPanelEntry
): boolean => {
  if (left.kind !== right.kind || left.id !== right.id) return false;
  if (left.kind === 'comment' && right.kind === 'comment') {
    return (
      left.thread === right.thread &&
      left.resolved === right.resolved &&
      left.isPageComment === right.isPageComment
    );
  }
  if (left.kind === 'suggestion' && right.kind === 'suggestion') {
    return (
      left.group.revision === right.group.revision &&
      left.group.createdAt === right.group.createdAt &&
      left.group.authorId === right.group.authorId &&
      left.searchText === right.searchText &&
      left.threads.length === right.threads.length &&
      left.threads.every((thread, index) => thread === right.threads[index])
    );
  }
  return false;
};

/** Subscribe to aggregated comment threads and authored suggestion groups ordered for a sidebar panel. */
export function useDiscussionPanelEntries(options?: {
  isPageComment?: (thread: CommentThread) => boolean;
}): readonly DiscussionPanelEntry[] {
  const editor = useEditor();
  const hasComments = editor.plugin(CommentsPlugin).installed;
  const hasAuthored =
    editor.plugin(AuthoredPlugin).installed &&
    editor.plugin(AuthoredReactPlugin).installed;
  const isPageCommentFn = options?.isPageComment;
  const cacheRef = React.useRef<readonly DiscussionPanelEntry[]>([]);

  const subscribe = React.useCallback(
    (listener: () => void) => {
      const stops: Array<() => void> = [];

      if (hasComments) {
        stops.push(
          commentsSubscribeThreads(editor, listener),
          commentsSubscribeSnapshot(editor, listener),
          commentsSubscribeAttachments(editor, listener)
        );
      }
      if (hasAuthored) {
        stops.push(authoredSubscribeChanges(editor, listener));
      }

      return () => {
        for (const stop of stops) stop();
      };
    },
    [editor, hasAuthored, hasComments]
  );

  const readEntries = () => {
    if (!hasComments && !hasAuthored) {
      if (cacheRef.current.length > 0) cacheRef.current = [];
      return cacheRef.current;
    }

    const groups = hasAuthored ? authoredGroups(editor) : [];
    const activeGroupIds = new Set(groups.map((group) => group.id));
    const threadsByGroupId = new Map<string, CommentThread[]>();
    const keyed: Array<{
      createdAt: Date;
      entry: DiscussionPanelEntry;
      isPageComment: boolean;
      start: Point | null;
    }> = [];
    const authoredRead = {
      groupOf: (changeId: string) => authoredGroupOf(editor, changeId),
      outcome: (changeId: string, incarnation?: number | string) =>
        authoredOutcome(editor, changeId, incarnation),
    };

    for (const id of hasComments ? commentsGetSnapshot(editor).threadIds : []) {
      const thread = commentsGetThread(editor, id);
      if (!thread) continue;

      const createdAt = new Date(thread.createdAt);

      if (
        hasAuthored &&
        thread.resolution === null &&
        thread.target.type === 'change'
      ) {
        const attachment = commentsAttachment(editor, id);
        const matchedGroupIds = resolvePendingChangeThreadGroupIds(
          { target: thread.target },
          attachment,
          authoredRead
        ).filter((groupId) => activeGroupIds.has(groupId));

        if (matchedGroupIds.length > 0) {
          for (const groupId of matchedGroupIds) {
            let bucket = threadsByGroupId.get(groupId);
            if (!bucket) {
              bucket = [];
              threadsByGroupId.set(groupId, bucket);
            }
            bucket.push(thread);
          }
          continue;
        }
      }

      const isPageComment = isPageCommentFn ? isPageCommentFn(thread) : false;
      keyed.push({
        createdAt,
        entry: {
          createdAt: createdAt.getTime(),
          id,
          isPageComment,
          isSuggestion: thread.target.type === 'change',
          kind: 'comment',
          resolved: thread.resolution !== null,
          thread,
        },
        isPageComment,
        start: hasComments
          ? commentAttachmentStart(commentsAttachment(editor, id))
          : null,
      });
    }

    for (const group of groups) {
      const createdAt = new Date(group.createdAt);
      const groupThreads = threadsByGroupId.get(group.id) ?? [];

      keyed.push({
        createdAt,
        entry: {
          createdAt: createdAt.getTime(),
          group,
          id: group.id,
          isPageComment: false,
          isSuggestion: true,
          kind: 'suggestion',
          resolved: false,
          searchText: buildSuggestionSearchText(editor, group.id),
          threadIds: groupThreads.map((thread) => thread.id),
          threads: groupThreads,
        },
        isPageComment: false,
        start: firstSuggestionStart(editor, group.id),
      });
    }

    const next = [...keyed]
      .sort((left, right) => {
        if (left.isPageComment !== right.isPageComment) {
          return left.isPageComment ? -1 : 1;
        }

        return compareDiscussionOrder(left, right);
      })
      .map(({ entry }) => entry);

    const previous = cacheRef.current;

    if (
      next.length === previous.length &&
      next.every((entry, index) => sameEntry(entry, previous[index]))
    ) {
      return previous;
    }

    cacheRef.current = next;

    return next;
  };

  return React.useSyncExternalStore(subscribe, readEntries, readEntries);
}

/** Shared status, author, type, search, and sort state for a discussion sidebar panel. */
export function useDiscussionPanelFilter(
  entries: readonly DiscussionPanelEntry[]
) {
  const editor = useEditor();
  const userDirectory = useUserDirectory();
  const [statusFilter, setStatusFilter] =
    React.useState<DiscussionStatusFilter>('open');
  const [showComments, setShowComments] = React.useState(true);
  const [showSuggestions, setShowSuggestions] = React.useState(true);
  const [onlyMine, setOnlyMine] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [sortOrder, setSortOrder] =
    React.useState<DiscussionSortOrder>('document');

  const normalizedQuery = query.trim().toLowerCase();
  const getUserName = (userId: string) =>
    userDirectory.getUser(userId)?.name ?? userId;

  const isFiltered =
    statusFilter !== 'open' ||
    !showComments ||
    !showSuggestions ||
    onlyMine ||
    normalizedQuery.length > 0;

  const openCount = entries.filter((entry) => !entry.resolved).length;
  const baseMatchingEntries = entries.filter((entry) => {
    if (statusFilter === 'open' && entry.resolved) return false;
    if (statusFilter === 'resolved' && !entry.resolved) return false;
    if (entry.isSuggestion && !showSuggestions) return false;
    if (!entry.isSuggestion && !showComments) return false;
    if (normalizedQuery.length > 0) {
      const matches =
        entry.kind === 'comment'
          ? matchesCommentQuery(entry.thread, normalizedQuery, getUserName)
          : matchesSuggestionQuery(entry, normalizedQuery, getUserName);

      if (!matches) return false;
    }

    return true;
  });

  const mineCount = baseMatchingEntries.filter((entry) =>
    isOwnPanelEntry(entry, editor.userId)
  ).length;
  const matchingEntries = onlyMine
    ? baseMatchingEntries.filter((entry) =>
        isOwnPanelEntry(entry, editor.userId)
      )
    : baseMatchingEntries;
  const filteredEntries =
    sortOrder === 'document'
      ? matchingEntries
      : [...matchingEntries].sort((left, right) =>
          sortOrder === 'newest'
            ? right.createdAt - left.createdAt
            : left.createdAt - right.createdAt
        );

  const resetFilters = () => {
    setQuery('');
    setOnlyMine(false);
    setStatusFilter(openCount > 0 ? 'open' : 'all');
    setShowComments(true);
    setShowSuggestions(true);
  };

  return {
    filteredEntries,
    isFiltered,
    mineCount,
    normalizedQuery,
    onlyMine,
    openCount,
    query,
    resetFilters,
    setOnlyMine,
    setQuery,
    setShowComments,
    setShowSuggestions,
    setSortOrder,
    setStatusFilter,
    showComments,
    showSuggestions,
    sortOrder,
    statusFilter,
  };
}

export function PendingCommentComposer({
  autoFocus = false,
  className,
  onCancel,
  onCreated,
  onInteractionChange,
  onSubmitFailed,
  onSubmitStart,
  pending,
  pendingRange,
  placeholder = 'Write a comment...',
}: {
  autoFocus?: boolean;
  className?: string;
  onCancel?: () => void;
  onCreated?: (threadId: string, token: number) => void;
  onInteractionChange?: (blocked: boolean) => void;
  onSubmitFailed?: (token: number) => void;
  onSubmitStart?: () => number;
  pending: PendingComment;
  pendingRange?: Range | null;
  placeholder?: string;
}) {
  const editor = useEditor();
  const viewRoot = useEditorSelector((current) => current.state.root, {
    dependsOn: 'readOnly',
  });
  const pendingRoot = pendingRange ? rangeStart(pendingRange).root : undefined;
  const submitEditor = React.useMemo(
    () =>
      !pendingRange || pendingRoot === viewRoot
        ? editor
        : createEditorView(editor, { root: pendingRoot }),
    [editor, pendingRange, pendingRoot, viewRoot]
  );
  const hasComments = submitEditor.plugin(CommentsPlugin).installed;
  const takeBufferedInput = React.useCallback(
    () => claimPendingCommentFocus(editor, pending.id),
    [editor, pending.id]
  );

  React.useEffect(
    () => () => {
      releasePendingCommentFocus(editor, pending.id);
    },
    [editor, pending.id]
  );

  return (
    <CommentComposer
      ariaLabel="New comment"
      autoFocus={autoFocus}
      className={className}
      initialBody={getPendingCommentDraft(editor, pending.id)}
      key={pending.id}
      takeBufferedInput={takeBufferedInput}
      onCancel={() => {
        setPendingCommentDraft(editor, pending.id, null);
        onSubmitFailed?.(-1);
        if (hasComments) commentsCancel(submitEditor);
        onCancel?.();
      }}
      onDraftChange={(draft) =>
        setPendingCommentDraft(editor, pending.id, draft)
      }
      onInteractionChange={onInteractionChange}
      onSubmit={async (body) => {
        if (!hasComments) {
          return { reason: 'no-pending-comment', status: 'invalid' };
        }

        const token = onSubmitStart?.() ?? 0;
        try {
          const result = await commentsCreate(submitEditor, body);

          if (result.status === 'applied') {
            setPendingCommentDraft(editor, pending.id, null);
            onCreated?.(result.value, token);
          } else {
            onSubmitFailed?.(token);
          }

          return result;
        } catch (error) {
          onSubmitFailed?.(token);
          throw error;
        }
      }}
      placeholder={placeholder}
      variant="inline"
    />
  );
}

export function DiscussionPanelPendingComposer({
  onCreated,
}: {
  onCreated?: () => void;
}) {
  const pending = usePendingComment();

  if (!pending) return null;

  return (
    <div
      className="border-b border-border/60 bg-accent/25 px-4 py-3.5"
      data-comments-panel-pending=""
    >
      {pending.excerpt && (
        <div
          className="text-subtle-foreground mb-2 flex text-sm"
          data-comment-excerpt=""
        >
          <div className="my-px w-[3px] shrink-0 rounded-full bg-highlight/75 dark:bg-highlight/60" />
          <div className="ms-2 line-clamp-3 min-w-0">{pending.excerpt}</div>
        </div>
      )}
      <PendingCommentComposer
        autoFocus
        onCreated={() => onCreated?.()}
        pending={pending}
      />
    </div>
  );
}

export function DiscussionPanelThread(props: {
  className?: string;
  id: string;
  isActive: boolean;
  isPageComment?: boolean;
}) {
  const suggestionsInstalled = useEditorSelector(
    (current) => current.plugin(AuthoredReactPlugin).installed,
    { dependsOn: 'configuration' }
  );

  return suggestionsInstalled ? (
    <SuggestionAwareDiscussionPanelThread {...props} />
  ) : (
    <DiscussionPanelThreadCard {...props} />
  );
}

function SuggestionAwareDiscussionPanelThread(
  props: React.ComponentProps<typeof DiscussionPanelThread>
) {
  const { setActiveId } = useActiveAuthored();

  return (
    <DiscussionPanelThreadCard
      {...props}
      onActivate={() => setActiveId(null)}
    />
  );
}

function DiscussionPanelThreadCard({
  className,
  id,
  isActive,
  isPageComment = false,
  onActivate,
}: React.ComponentProps<typeof DiscussionPanelThread> & {
  onActivate?: () => void;
}) {
  const editor = useEditor();
  const thread = useCommentThread(id);

  if (!thread) return null;

  const isResolved = thread.resolution !== null;
  const handleActivate = () => {
    onActivate?.();
    const comments = editor.plugin(CommentsPlugin);
    if (!comments.installed) return;

    const activeIds = commentsActiveIds(editor);
    if (activeIds.length !== 1 || activeIds[0] !== id) {
      commentsSetActive(editor, [id]);
    }
    const attachment = commentsAttachment(editor, id);
    if (attachment?.type === 'range' && attachment.status === 'attached') {
      scrollEditorIntoView(editor, attachment.range, {
        block: 'nearest',
        scrollMargin: 72,
        scrollMode: 'if-needed',
      });
    }
  };

  return (
    <div className={cn('px-2 py-1.5', className)}>
      <div
        className={cn(
          'rounded-lg px-2.5 py-2.5 transition-colors hover:bg-accent/40',
          isActive &&
            'bg-accent/55 ring-1 ring-foreground/25 ring-inset hover:bg-accent/55 dark:ring-foreground/30',
          isResolved && 'opacity-75 hover:opacity-100',
          isPageComment && '[&_[data-comment-excerpt]]:hidden'
        )}
        data-active={isActive ? 'true' : undefined}
        data-page-comment={isPageComment ? '' : undefined}
        onFocusCapture={handleActivate}
        onPointerDownCapture={handleActivate}
      >
        {isPageComment && (
          <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
            Page comment
          </div>
        )}
        <CommentThreadCard
          id={id}
          onThreadAction={(action, threadId) =>
            announceCommentThreadAction(editor, action, threadId)
          }
        />
      </div>
    </div>
  );
}
