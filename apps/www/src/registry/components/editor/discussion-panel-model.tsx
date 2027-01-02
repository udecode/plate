'use client';

import { cn } from 'cn';
import {
  type Anchor,
  type Editor,
  ends,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  type Point,
  point,
  type Span,
} from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  authoredChange,
  authoredChanges,
  authoredOutcome,
  authoredSetView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  type CommentAttachment,
  type CommentBodyValue,
  type CommentReceipt,
  type CommentThread,
  type PendingComment,
  commentsActiveIds,
  commentsAttachment,
  commentsBegin,
  commentsCancel,
  commentsCreate,
  commentsGetSnapshot,
  commentsGetThread,
  commentsPendingRange,
  commentsReopen,
  commentsSetActive,
  commentsStore,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThreads,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useCommentThread,
  usePendingComment,
} from 'platejs/comments/react';
import { scrollEditorIntoView } from 'platejs/dom';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  CommentComposer,
  type CommentThreadAction,
  CommentThreadCard,
  getPendingCommentDraft,
  isOwnCommentThread,
  changeCommentWithToast,
  matchesCommentQuery,
  setPendingCommentDraft,
} from '@/registry/components/editor/comment';
import {
  describeCommentError,
  describeCommentFailure,
} from '@/registry/components/editor/comment-composer';
import { resolvePendingChangeThreadGroupIds } from '@/registry/components/editor/discussion-shared';
import {
  claimPendingCommentFocus,
  releasePendingCommentFocus,
} from '@/registry/components/editor/discussion-store';
import { useUserDirectory } from '@/registry/components/editor/user-directory';
import { firstSuggestionGroupRange } from '@/registry/lib/suggestion-review';

const pointCompare = (a: Point, b: Point): number => {
  const ra = a.root ?? '';
  const rb = b.root ?? '';
  if (ra !== rb) return ra < rb ? -1 : 1;
  return a.pos - b.pos;
};

const rangeStart = (range: Span): Point => {
  const { from, root } = ends(range);
  return point(from, root);
};

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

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
      onClick: () =>
        void changeCommentWithToast('Could not reopen comment', () =>
          commentsReopen(editor, threadId)
        ),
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
      group: AuthoredChange;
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

const buildSuggestionSearchText = (
  editor: ReturnType<typeof useEditor>,
  groupId: string
): string => {
  if (!hasPlugin(editor, AuthoredPlugin)) return '';

  const change = authoredChange(editor, groupId);
  if (!change) return '';

  const chunks: string[] = [];
  if (typeof change.data?.reason === 'string' && change.data.reason) {
    chunks.push(change.data.reason);
  }
  for (const part of change.parts) {
    chunks.push(part.content.value.children.map(nodeText).join(' '));
  }
  return chunks.join(' ').toLowerCase();
};

const matchesSuggestionQuery = (
  entry: Extract<DiscussionPanelEntry, { kind: 'suggestion' }>,
  normalizedQuery: string,
  getUserName: (userId: string) => string
): boolean => {
  if (getUserName(entry.group.author).toLowerCase().includes(normalizedQuery)) {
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
    entry.group.author === userId ||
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
      left.group === right.group &&
      left.searchText === right.searchText &&
      left.threads.length === right.threads.length &&
      left.threads.every((thread, index) => thread === right.threads[index])
    );
  }
  return false;
};

function subscribeDiscussionPanel(
  editor: Editor,
  hasComments: boolean,
  hasAuthored: boolean,
  listener: () => void
): () => void {
  const stopThreads = hasComments
    ? commentsSubscribeThreads(editor, listener)
    : null;
  const stopSnapshot = hasComments
    ? commentsSubscribeSnapshot(editor, listener)
    : null;
  const stopAttachments = hasComments
    ? commentsSubscribeAttachments(editor, listener)
    : null;
  const stopEditor = hasAuthored ? editor.subscribe(listener) : null;

  return () => {
    stopThreads?.();
    stopSnapshot?.();
    stopAttachments?.();
    stopEditor?.();
  };
}

/** Subscribe to aggregated comment threads and authored suggestion groups ordered for a sidebar panel. */
export function useDiscussionPanelEntries(options?: {
  isPageComment?: (thread: CommentThread) => boolean;
}): readonly DiscussionPanelEntry[] {
  const editor = useEditor();
  const hasComments = hasPlugin(editor, CommentsPlugin);
  const hasAuthored =
    hasPlugin(editor, AuthoredPlugin) && hasPlugin(editor, AuthoredReactPlugin);
  const isPageCommentFn = options?.isPageComment;
  const cacheRef = React.useRef<readonly DiscussionPanelEntry[]>([]);

  const subscribe = React.useCallback(
    (listener: () => void) =>
      subscribeDiscussionPanel(editor, hasComments, hasAuthored, listener),
    [editor, hasAuthored, hasComments]
  );

  const readEntries = () => {
    if (!hasComments && !hasAuthored) {
      if (cacheRef.current.length > 0) cacheRef.current = [];
      return cacheRef.current;
    }

    const groups = hasAuthored ? authoredChanges(editor) : [];
    const activeGroupIds = new Set(groups.map((group) => group.id));
    const threadsByGroupId = new Map<string, CommentThread[]>();
    const keyed: Array<{
      createdAt: Date;
      entry: DiscussionPanelEntry;
      isPageComment: boolean;
      start: Point | null;
    }> = [];
    const authoredRead = {
      groupOf: (changeId: string) =>
        groups.find((group) => group.id === changeId) ?? null,
      outcome: (changeId: string) =>
        activeGroupIds.has(changeId)
          ? 'pending'
          : (authoredOutcome(editor, changeId) ?? 'unknown'),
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
      const createdAt = new Date(group.createdAt ?? 0);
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

const watchQueuedCommentCreate = (
  editor: Editor,
  submitEditor: Editor,
  mutationId: string,
  savedAnchor: Anchor | null,
  body: CommentBodyValue
) => {
  const store = commentsStore(submitEditor);
  let settled = false;
  let checking = false;
  let recheck = false;
  let unsubscribe = () => {};

  const stop = () => {
    settled = true;
    unsubscribe();
  };

  const handleReceipt = (receipt: CommentReceipt) => {
    if (settled || receipt.status === 'queued') return;
    stop();
    if (receipt.status !== 'rejected' && receipt.status !== 'conflict') return;
    const failure =
      receipt.status === 'conflict'
        ? ({ status: 'stale' } as const)
        : ({
            ...(receipt.code && { code: receipt.code }),
            status: 'rejected',
          } as const);
    toast.error('Could not save comment', {
      description: describeCommentFailure(failure),
    });
    if (!savedAnchor || commentsGetSnapshot(submitEditor).pending) return;
    const range = submitEditor.doc.locate(savedAnchor).pieces[0];
    if (!range || !commentsBegin(submitEditor, range)) return;
    const restored = commentsGetSnapshot(submitEditor).pending;
    if (restored) setPendingCommentDraft(editor, restored.id, body);
  };

  const check = async () => {
    if (settled) return;
    if (checking) {
      recheck = true;
      return;
    }
    checking = true;
    try {
      do {
        recheck = false;
        handleReceipt(await store.result(mutationId));
        if (settled) break;
      } while (recheck);
    } catch {
      stop();
    } finally {
      checking = false;
    }
  };

  unsubscribe = store.watch(() => {
    void check();
  });
  void check();
};

export function PendingCommentComposer({
  autoFocus = false,
  className,
  onCancel,
  onCreated,
  onInteractionChange,
  onSubmitFailed,
  onSubmitStart,
  pending,
  pendingRange: _pendingRange,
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
  pendingRange?: Span | null;
  placeholder?: string;
}) {
  const editor = useEditor();
  const submitEditor = editor;
  const hasComments = hasPlugin(submitEditor, CommentsPlugin);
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
        const pendingRange = commentsPendingRange(submitEditor);
        const savedAnchor = pendingRange
          ? submitEditor.doc.anchor(pendingRange)
          : null;
        const fail = (description: string | null) => {
          onSubmitFailed?.(token);
          // The draft went with its text, and the composer that shows a failure went with the draft.
          const isShown =
            commentsGetSnapshot(submitEditor).pending?.id === pending.id;
          if (description && !isShown) {
            toast.error('Could not save comment', { description });
          }
        };
        try {
          const result = await commentsCreate(submitEditor, body);

          if (result.status === 'applied') {
            setPendingCommentDraft(editor, pending.id, null);
            onCreated?.(result.value, token);
            watchQueuedCommentCreate(
              editor,
              submitEditor,
              result.value,
              savedAnchor,
              body
            );
          } else {
            fail(
              result.status === 'aborted'
                ? null
                : describeCommentFailure(result)
            );
          }

          return result;
        } catch (error) {
          fail(describeCommentError(error));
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
    (current) => hasPlugin(current, AuthoredPlugin),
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
  const editor = useEditor();

  return (
    <DiscussionPanelThreadCard
      {...props}
      onActivate={() => authoredSetView(editor, { activeId: null })}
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
    if (!hasPlugin(editor, CommentsPlugin)) return;

    const activeIds = commentsActiveIds(editor);
    if (activeIds.length !== 1 || activeIds[0] !== id) {
      commentsSetActive(editor, [id]);
    }
    const attachment = commentsAttachment(editor, id);
    if (attachment?.type === 'range' && attachment.status === 'attached') {
      void scrollEditorIntoView(editor, rangeStart(attachment.range));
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
