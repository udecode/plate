'use client';

import { cn } from 'cn';
import {
  MessageSquareTextIcon,
  MessagesSquareIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import {
  createView,
  getEditorRuntimeOwner,
  type NamedRootKey,
  type NodeKey,
  type Range,
  rangeStart,
  selectionRoot,
  focusEditor,
  getEditableElement,
  resolveDOMNode,
  scrollEditorIntoView,
  selectionGet,
  selectionSet,
  hasPlugin,
  pluginShortcuts,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredView,
  authoredViewBlocks,
} from 'platejs/authored';
import type { CommentThread } from 'platejs/comments';
import {
  commentsAttachment,
  commentsBegin,
  commentsGetSnapshot,
  commentsGetThread,
  commentsSetActive,
  commentsSubscribeAttachments,
  commentsSubscribeThreads,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useCommentThread,
  usePendingComment,
} from 'platejs/comments/react';
import {
  type Editor,
  Plate,
  useEditor,
  useEditorSelector,
  useRootEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  CommentThreadCard,
  isOwnCommentThread,
  matchesCommentQuery,
} from '@/registry/components/editor/comment';
import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

const PAGE_SIZE = 20;
type CommentFilter = 'all' | 'mine' | 'open' | 'resolved';
type CommentTarget =
  | Readonly<{
      blockKey: NodeKey;
      range: Range | null;
      status: 'attached';
      type: 'preview-block';
    }>
  | Readonly<{ range: Range; status: 'attached'; type: 'change' | 'range' }>
  | Readonly<{
      status: 'accepted' | 'contested' | 'deleted' | 'rejected' | 'unavailable';
    }>;

const TARGET_LABELS: Record<CommentTarget['status'], string> = {
  accepted: 'Suggestion accepted',
  attached: 'Attached to document',
  contested: 'Suggestion accepted and rejected',
  deleted: 'Suggestion deleted',
  rejected: 'Suggestion rejected',
  unavailable: 'Target unavailable in this view',
};

const isPreviewing = (editor: Editor) =>
  hasPlugin(editor, AuthoredPlugin) &&
  authoredView(editor).preview !== undefined;

const readCommentTarget = (
  editor: Editor,
  id: string,
  previewing = isPreviewing(editor)
): CommentTarget => {
  const attachment = commentsAttachment(editor, id);
  if (attachment?.type === 'range') {
    return attachment.status === 'attached'
      ? { range: attachment.range, status: 'attached', type: 'range' }
      : { status: 'unavailable' };
  }
  if (attachment?.type === 'change') {
    if (attachment.status === 'pending') {
      if (previewing) {
        if (hasPlugin(editor, AuthoredPlugin)) {
          const blocks = authoredViewBlocks(
            editor,
            attachment.activeChangeId
              ? { changeId: attachment.activeChangeId }
              : attachment.groupId
                ? { groupId: attachment.groupId }
                : { changeId: attachment.id }
          );
          const block = blocks.find((item) => item.ranges.length > 0);

          if (block) {
            return {
              blockKey: block.key,
              range: block.ranges[0] ?? null,
              status: 'attached',
              type: 'preview-block',
            };
          }
        }

        return { status: 'unavailable' };
      }
      const range = attachment.ranges[0];
      return range
        ? { range, status: 'attached', type: 'change' }
        : { status: 'unavailable' };
    }
    return { status: attachment.status };
  }
  return { status: 'unavailable' };
};

const readStoredRange = (editor: Editor, id: string, target: CommentTarget) => {
  if (target.status !== 'attached') return undefined;
  if (target.type === 'preview-block') return undefined;
  if (target.type === 'change') return target.range;
  let owner: Editor;
  try {
    owner = getEditorRuntimeOwner(editor);
  } catch {
    return target.range;
  }
  const storedView = isPreviewing(owner)
    ? createView(owner, {
        authored: { intent: 'edit' },
        readOnly: true,
      })
    : owner;
  const attachment = commentsAttachment(storedView, id);
  return attachment?.type === 'range' && attachment.status === 'attached'
    ? attachment.range
    : undefined;
};

/** Starts a comment on the selection; renders the comment icon when given no children. */
export function CommentToolbarButton({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const hasSelection = useEditorSelector(
    (innerEditor) => selectionGet(innerEditor) !== null,
    { dependsOn: 'selection' }
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  const shortcutProps = useShortcutProps(
    { tooltip: 'Comment' },
    hasPlugin(editor, CommentsPlugin)
      ? pluginShortcuts(editor, CommentsPlugin).comment?.keys
      : undefined
  );

  if (!hasPlugin(editor, CommentsPlugin)) return null;

  return (
    <ToolbarButton
      tooltip="Comment"
      {...shortcutProps}
      className={className}
      disabled={!hasSelection || (syncReadOnly && !guard)}
      onClick={() => {
        if (guard && !guard('comment')) return;
        if (!syncReadOnly) commentsBegin(editor);
      }}
      data-editor-prevent-overlay
    >
      {children ?? <MessageSquareTextIcon />}
    </ToolbarButton>
  );
}

/** Opens the all-comments dialog; renders the comments icon when given no children. */
export function AllCommentsButton({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
} = {}) {
  const current = useEditor();
  const readsPage = useEditorSelector(
    (viewed) => viewed.state.root === undefined,
    { dependsOn: 'readOnly' }
  );
  // A nested root's view, such as a board note's, reads the page's threads as
  // unavailable, so the dialog reads every thread through the page in the
  // same presentation.
  const editor = React.useMemo(
    () => (readsPage ? current : createView(current, { readOnly: true })),
    [current, readsPage]
  );
  if (!hasPlugin(editor, CommentsPlugin)) return null;

  return (
    <AllCommentsButtonImpl className={className} editor={editor}>
      {children}
    </AllCommentsButtonImpl>
  );
}

function AllCommentsButtonImpl({
  children,
  className,
  editor,
}: {
  children?: React.ReactNode;
  className?: string;
  editor: Editor;
}) {
  const pending = usePendingComment();
  const [open, setOpen] = React.useState(false);
  const [blocked, setBlocked] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [revealing, setRevealing] = React.useState<Readonly<{
    range: Range;
    root: NamedRootKey | undefined;
  }> | null>(null);
  const handleRevealed = React.useCallback(() => {
    setRevealing(null);
  }, []);
  const navigate = React.useCallback(
    (id: string) => {
      const target = readCommentTarget(editor, id);
      if (target.status !== 'attached') {
        setMessage(TARGET_LABELS[target.status]);
        return;
      }
      setMessage(null);
      setOpen(false);
      requestAnimationFrame(() => {
        const current = readCommentTarget(editor, id);
        if (current.status === 'attached' && current.type === 'preview-block') {
          resolveDOMNode(editor, current.blockKey)?.scrollIntoView({
            block: 'center',
          });
          commentsSetActive(editor, [id]);
          return;
        }
        const range = readStoredRange(editor, id, current);
        if (!range) {
          setMessage(
            TARGET_LABELS[
              current.status === 'attached' ? 'unavailable' : current.status
            ]
          );
          setOpen(true);
          return;
        }
        let model: Editor;
        try {
          model = getEditorRuntimeOwner(editor);
        } catch {
          return;
        }
        if (!model.state.readOnly) {
          model.update((tx) => {
            selectionSet(tx, range);
          });
        }
        const root = selectionRoot(range) ?? rangeStart(range).root;
        setRevealing({
          range,
          root: root && root !== 'main' ? root : undefined,
        });
      });
    },
    [editor]
  );
  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && blocked) return;
    setMessage(null);
    setOpen(nextOpen);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger asChild>
          <ToolbarButton
            aria-label="All comments"
            className={className}
            disabled={Boolean(pending)}
            data-editor-prevent-overlay
            tooltip={
              pending ? 'Finish or cancel your new comment' : 'All comments'
            }
          >
            {children ?? <MessagesSquareIcon />}
          </ToolbarButton>
        </DialogTrigger>
        {open && (
          <Plate editor={editor}>
            <AllCommentsDialog
              editor={editor}
              message={message}
              onBlockedChange={setBlocked}
              onNavigate={navigate}
            />
          </Plate>
        )}
      </Dialog>
      {revealing && (
        <RevealSelection
          key={revealing.root ?? '__main__'}
          onRevealed={handleRevealed}
          range={revealing.range}
          root={revealing.root}
        />
      )}
    </>
  );
}

function RevealSelection({
  onRevealed,
  range,
  root,
}: {
  onRevealed: () => void;
  range: Range;
  root: NamedRootKey | undefined;
}) {
  const editor = useRootEditor(root);

  React.useEffect(() => {
    const focusAndSelect = () => {
      if (root) {
        const editable = getEditableElement(editor);
        const selector = `[data-editor-root="${CSS.escape(root)}"]`;
        const rootEl =
          (editable?.matches(selector) ? editable : null) ??
          editable?.querySelector<HTMLElement>(selector) ??
          editable?.ownerDocument.querySelector<HTMLElement>(selector);

        if (rootEl) rootEl.focus();
        else focusEditor(editor);
      } else {
        focusEditor(editor);
      }

      if (!editor.state.readOnly) {
        editor.update((tx) => {
          selectionSet(tx, range);
        });
      }
      scrollEditorIntoView(editor, range);
    };

    focusAndSelect();
    const timer = globalThis.setTimeout(() => {
      focusAndSelect();
      onRevealed();
    }, 0);

    return () => globalThis.clearTimeout(timer);
  }, [editor, onRevealed, range, root]);

  return null;
}

function AllCommentsDialog({
  editor,
  message,
  onBlockedChange,
  onNavigate,
}: {
  editor: Editor;
  message: string | null;
  onBlockedChange: (blocked: boolean) => void;
  onNavigate: (id: string) => void;
}) {
  const userDirectory = useUserDirectory();
  const [filter, setFilter] = React.useState<CommentFilter>('all');
  const [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(0);
  const blockedIdsRef = React.useRef<ReadonlySet<string>>(new Set());
  const [blockedIds, setBlockedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const threadsRef = React.useRef<readonly CommentThread[]>([]);
  const readThreads = React.useCallback(() => {
    const next: CommentThread[] = [];
    const { threadIds } = commentsGetSnapshot(editor);
    for (let index = threadIds.length - 1; index >= 0; index -= 1) {
      const thread = commentsGetThread(editor, threadIds[index]);
      if (thread) next.push(thread);
    }
    const { current } = threadsRef;
    if (
      next.length === current.length &&
      next.every((thread, index) => thread === current[index])
    ) {
      return current;
    }
    threadsRef.current = next;
    return next;
  }, [editor]);
  const subscribeThreads = React.useCallback(
    (listener: () => void) => commentsSubscribeThreads(editor, listener),
    [editor]
  );
  const threads = React.useSyncExternalStore(
    subscribeThreads,
    readThreads,
    readThreads
  );
  const normalizedQuery = query.trim().toLowerCase();
  const { counts, eligibleIds } = React.useMemo(() => {
    const nextCounts: Record<CommentFilter, number> = {
      all: 0,
      mine: 0,
      open: 0,
      resolved: 0,
    };
    const nextEligible: string[] = [];

    const getUserName = (userId: string) =>
      userDirectory.getUser(userId)?.name ?? userId;

    for (const thread of threads) {
      const isMine = isOwnCommentThread(thread, editor.userId);
      const isOpen = thread.resolution === null;

      if (!matchesCommentQuery(thread, normalizedQuery, getUserName)) {
        continue;
      }

      nextCounts.all += 1;
      if (isOpen) nextCounts.open += 1;
      else nextCounts.resolved += 1;
      if (isMine) nextCounts.mine += 1;

      if (filter === 'open' && !isOpen) continue;
      if (filter === 'resolved' && isOpen) continue;
      if (filter === 'mine' && !isMine) continue;

      nextEligible.push(thread.id);
    }

    return { counts: nextCounts, eligibleIds: nextEligible };
  }, [editor.userId, filter, normalizedQuery, threads, userDirectory]);
  const pageCount = Math.max(1, Math.ceil(eligibleIds.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageIds = eligibleIds.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE
  );
  const [heldIds, setHeldIds] = React.useState<readonly string[]>([]);
  const blocked = blockedIds.size > 0;
  const displayedIds = blocked ? heldIds : pageIds;

  const setRowBlocked = (id: string, next: boolean) => {
    const { current } = blockedIdsRef;
    const value = new Set(current);
    if (next) value.add(id);
    else value.delete(id);
    if (
      value.size === current.size &&
      [...value].every((entry) => current.has(entry))
    ) {
      return;
    }
    if (current.size === 0 && value.size > 0) setHeldIds(pageIds);
    blockedIdsRef.current = value;
    setBlockedIds(value);
    onBlockedChange(value.size > 0);
  };
  const empty =
    normalizedQuery.length > 0
      ? 'No matching comments'
      : filter === 'open'
        ? 'No open comments'
        : filter === 'resolved'
          ? 'No resolved comments'
          : filter === 'mine'
            ? 'No comments from you yet'
            : 'No comments yet';

  return (
    <DialogContent
      className="max-h-[min(760px,calc(100dvh-2rem))] gap-0 overflow-hidden p-0 sm:max-w-xl"
      data-all-comments=""
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !blocked) return;
        event.preventDefault();
        if (event.target instanceof Element) {
          const cancelButton = event.target
            .closest('[data-slot="comment-composer"]')
            ?.querySelector<HTMLButtonElement>(
              'button[aria-label="Cancel comment"], button[aria-label="Cancel edit"]'
            );
          cancelButton?.click();
        }
      }}
    >
      <DialogHeader className="border-b p-5 pe-12">
        <DialogTitle>All comments</DialogTitle>
        <DialogDescription>
          Search and manage conversations in this document.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-2.5 border-b px-5 py-3">
        <div className="relative flex items-center">
          <SearchIcon className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground" />
          <input
            aria-label="Search comments"
            className="h-10 w-full rounded-md border bg-transparent ps-8 pe-7 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:text-sm pointer-coarse:h-10 pointer-coarse:text-base"
            disabled={blocked}
            inputMode="search"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            placeholder="Search comments..."
            role="searchbox"
            type="text"
            value={query}
          />
          {query && (
            <button
              aria-label="Clear comment search"
              className="absolute end-2 rounded-xs p-0.5 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              disabled={blocked}
              onClick={() => {
                setQuery('');
                setPage(0);
              }}
              type="button"
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1" role="group">
          {(['all', 'open', 'resolved', 'mine'] as const).map((value) => (
            <Button
              aria-pressed={filter === value}
              className={cn(
                'capitalize',
                filter === value
                  ? 'text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              disabled={blocked}
              key={value}
              onClick={() => {
                setFilter(value);
                setPage(0);
              }}
              size="sm"
              variant={filter === value ? 'secondary' : 'ghost'}
            >
              {value}
              <span
                aria-hidden="true"
                className={cn(
                  'ms-1 text-xs tabular-nums',
                  filter === value
                    ? 'text-foreground/70 dark:text-muted-foreground'
                    : 'text-muted-foreground'
                )}
              >
                {counts[value]}
              </span>
            </Button>
          ))}
        </div>
      </div>

      {message && (
        <p
          className="border-b px-5 py-3 text-sm text-muted-foreground"
          role="status"
        >
          {message}
        </p>
      )}

      <div className="flex min-h-32 flex-col gap-4 overflow-y-auto p-5">
        {displayedIds.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {empty}
          </p>
        ) : (
          displayedIds.map((id) => (
            <AllCommentsRow
              blocked={blocked}
              editor={editor}
              id={id}
              key={id}
              onInteractionChange={setRowBlocked}
              onNavigate={() => onNavigate(id)}
            />
          ))
        )}
      </div>

      <div className="flex items-center justify-between border-t px-5 py-3">
        <span className="text-xs text-muted-foreground">
          {eligibleIds.length === 0
            ? '0 comments'
            : `Page ${currentPage + 1} of ${pageCount}`}
        </span>
        <div className="flex gap-2">
          <Button
            disabled={blocked || currentPage === 0}
            onClick={() => setPage((value) => Math.max(0, value - 1))}
            size="sm"
            variant="outline"
          >
            Previous
          </Button>
          <Button
            disabled={blocked || currentPage + 1 >= pageCount}
            onClick={() =>
              setPage((value) => Math.min(pageCount - 1, value + 1))
            }
            size="sm"
            variant="outline"
          >
            Next
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

function AllCommentsRow({
  blocked,
  editor,
  id,
  onInteractionChange,
  onNavigate,
}: {
  blocked: boolean;
  editor: Editor;
  id: string;
  onInteractionChange: (id: string, blocked: boolean) => void;
  onNavigate: () => void;
}) {
  const thread = useCommentThread(id);
  const isChangeTarget = thread?.target.type === 'change';
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const stopAttachments = commentsSubscribeAttachments(editor, listener);
      if (!isChangeTarget) return stopAttachments;
      const stopCommit = editor.subscribeCommit(listener);
      return () => {
        stopAttachments();
        stopCommit();
      };
    },
    [editor, isChangeTarget]
  );
  const previewing = useEditorSelector(editor, isPreviewing, {
    dependsOn: 'authored',
  });
  const getSnapshot = React.useCallback(
    () => readCommentTarget(editor, id, previewing).status,
    [editor, id, previewing]
  );
  const targetStatus = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );

  if (!thread) return null;

  return (
    <section
      className={cn(
        'rounded-lg border p-4',
        blocked && 'has-[[aria-busy=true]]:ring-1'
      )}
      data-all-comments-row={id}
      data-target={targetStatus}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{thread.resolution ? 'Resolved' : 'Open'}</span>
          {targetStatus !== 'attached' && (
            <>
              <span aria-hidden="true">·</span>
              <span>{TARGET_LABELS[targetStatus]}</span>
            </>
          )}
        </div>
        <Button
          disabled={blocked || targetStatus !== 'attached'}
          onClick={onNavigate}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.preventDefault()}
          size="sm"
          variant="outline"
        >
          Show in document
        </Button>
      </div>
      <CommentThreadCard
        id={id}
        onInteractionChange={(next) => onInteractionChange(id, next)}
      />
    </section>
  );
}
