'use client';

import { cn } from 'cn';
import {
  MessageSquareTextIcon,
  MessagesSquareIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import {
  type AnnotationEntry,
  contributionFacet,
  ends,
  getPluginStore,
  hasPlugin,
  type NodeKey,
  pluginShortcuts,
  select,
  selectionOf,
  type Span,
  textOf,
  type ViewScope,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredRanges,
  authoredSetView,
  authoredView,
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
  getCommentBodyText,
} from 'platejs/comments';
import {
  CommentsPlugin,
  useCommentThread,
  usePendingComment,
} from 'platejs/comments/react';
import {
  focusEditor,
  getEditableElement,
  isReviewAccessibilityMode,
  listAnnotations,
  type Mounted,
  mountedOf,
  mountsOf,
  resolveDOMNode,
  scrollEditorIntoView,
  setReviewAccessibilityMode,
} from 'platejs/dom';
import {
  type Editor,
  Plate,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  CommentThreadCard,
  isOwnCommentThread,
  matchesCommentQuery,
} from '@/registry/components/editor/comment';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/registry/components/editor/dialog';
import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

const PAGE_SIZE = 20;
const ANNOTATION_LIST_CHANNELS = [
  'comment',
  'comment-2',
  'comment-hover',
  'comment-active',
  'review',
  'lint-info',
  'lint-warning',
  'lint-error',
] as const;

type CommentFilter = 'all' | 'annotations' | 'mine' | 'open' | 'resolved';
type AnnotationListItem = Readonly<{
  channel: string;
  detail: string;
  key: string;
  kind: 'comment' | 'diagnostic' | 'suggestion';
  label: string;
  range: Span;
  text: string;
}>;
type CommentTarget =
  | Readonly<{
      blockKey: NodeKey;
      range: Span | null;
      status: 'attached';
      type: 'preview-block';
    }>
  | Readonly<{ range: Span; status: 'attached'; type: 'change' | 'range' }>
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

const isPreviewing = (editor: Editor) => {
  if (!hasPlugin(editor, AuthoredPlugin)) return false;
  const view = authoredView(editor);
  return view.mode === 'accepted' || view.mode === 'original';
};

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
        return { status: 'unavailable' };
      }
      const range = attachment.ranges[0];
      return range
        ? { range, status: 'attached', type: 'change' }
        : { status: 'unavailable' };
    }
    return {
      status:
        attachment.status === 'withdrawn' ? 'unavailable' : attachment.status,
    };
  }
  return { status: 'unavailable' };
};

const readStoredRange = (editor: Editor, id: string, target: CommentTarget) => {
  if (target.status !== 'attached') return undefined;
  if (target.type === 'preview-block') return undefined;
  if (target.type === 'change') return target.range;
  const attachment = commentsAttachment(editor, id);
  return attachment?.type === 'range' && attachment.status === 'attached'
    ? attachment.range
    : target.range;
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
    (innerEditor) => selectionOf(innerEditor) !== null,
    { dependsOn: 'selection' }
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  const shortcutProps = useShortcutProps(
    { tooltip: 'Comment' },
    hasPlugin(editor, CommentsPlugin)
      ? pluginShortcuts(editor, CommentsPlugin).find(
          (shortcut) => shortcut.name === 'comment'
        )?.keys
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
  const editor = useEditor();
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
    range: Span;
    root: string | undefined;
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
        if (!editor.readOnly) {
          editor.update((tx) => {
            select(tx, range);
          });
        }
        const { root } = ends(range);
        setRevealing({
          range,
          root: root && root !== 'main' ? root : undefined,
        });
      });
    },
    [editor]
  );
  const navigateAnnotation = React.useCallback(
    (item: AnnotationListItem) => {
      setMessage(null);
      setOpen(false);
      requestAnimationFrame(() => {
        if (!editor.readOnly) {
          editor.update((tx) => {
            select(tx, item.range);
          });
        }
        if (item.kind === 'comment') {
          commentsSetActive(editor, [item.key]);
          if (hasPlugin(editor, AuthoredPlugin)) {
            authoredSetView(editor, { activeId: null });
          }
        } else if (item.kind === 'suggestion') {
          commentsSetActive(editor, []);
          if (hasPlugin(editor, AuthoredPlugin)) {
            authoredSetView(editor, { activeId: item.key });
          }
        } else {
          commentsSetActive(editor, []);
          if (hasPlugin(editor, AuthoredPlugin)) {
            authoredSetView(editor, { activeId: null });
          }
        }
        const { root } = ends(item.range);
        setRevealing({
          range: item.range,
          root: root && root !== 'main' ? root : undefined,
        });
      });
    },
    [editor]
  );
  const [returningFocus, setReturningFocus] = React.useState(false);
  React.useEffect(() => {
    if (!returningFocus || open) return undefined;
    focusEditor(editor);
    const timer = globalThis.setTimeout(() => {
      focusEditor(editor);
      setReturningFocus(false);
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [editor, open, returningFocus]);
  const handleEscapeClose = React.useCallback(() => {
    setMessage(null);
    setReturningFocus(true);
    setOpen(false);
  }, []);
  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && blocked) return;
    setMessage(null);
    setOpen(nextOpen);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger
          render={
            <ToolbarButton
              aria-label="All comments"
              className={className}
              disabled={Boolean(pending)}
              data-editor-prevent-overlay
              tooltip={
                pending ? 'Finish or cancel your new comment' : 'All comments'
              }
            />
          }
        >
          {children ?? <MessagesSquareIcon />}
        </DialogTrigger>
        {open && (
          <Plate editor={editor}>
            <AllCommentsDialog
              editor={editor}
              message={message}
              onBlockedChange={setBlocked}
              onEscapeClose={handleEscapeClose}
              onNavigate={navigate}
              onNavigateAnnotation={navigateAnnotation}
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

const revealRangeInMount = (
  editor: Editor,
  mounted: Mounted | null,
  range: Span
): void => {
  let revealed = false;
  for (const { id, value } of editor.plugins.getFacet(contributionFacet)) {
    if (id === 'dom.revealTarget' && typeof value === 'function') {
      const changed = (
        value as (
          targetEditor: Editor,
          targetRange: Span,
          targetView?: ViewScope
        ) => unknown
      )(editor, range, mounted?.scope);
      if (changed) revealed = true;
    }
  }
  if (revealed) mounted?.view.decorate();
};

function RevealSelection({
  onRevealed,
  range,
  root,
}: {
  onRevealed: () => void;
  range: Span;
  root: string | undefined;
}) {
  const editor = useEditor();

  React.useEffect(() => {
    const focusAndSelect = () => {
      const targetMount = mountedOf(editor, root ? { root } : undefined);
      revealRangeInMount(editor, targetMount, range);

      if (targetMount) {
        targetMount.view.focus();
      } else if (root) {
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

      if (!editor.readOnly) {
        editor.update((tx) => {
          select(tx, range);
        });
      }
      if (targetMount) void targetMount.view.reveal(range.anchor);
      else void scrollEditorIntoView(editor, range.anchor);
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

const describeAnnotationListItem = (
  editor: Editor,
  entry: AnnotationEntry,
  getUserName: (id: string) => string
): AnnotationListItem => {
  if (entry.channel.startsWith('comment')) {
    const thread = commentsGetThread(editor, entry.key);
    const author = thread ? getUserName(thread.userId) : '';
    const first = thread?.messages[0];
    const body = first ? getCommentBodyText(first.body).trim() : '';
    return {
      channel: entry.channel,
      detail: body || entry.text,
      key: entry.key,
      kind: 'comment',
      label: author ? `Comment by ${author}` : 'Comment',
      range: entry.range,
      text: entry.text,
    };
  }
  if (entry.channel === 'review') {
    return {
      channel: entry.channel,
      detail: entry.text,
      key: entry.key,
      kind: 'suggestion',
      label: 'Suggestion',
      range: entry.range,
      text: entry.text,
    };
  }
  const label =
    entry.channel === 'lint-error'
      ? 'Lint error'
      : entry.channel === 'lint-warning'
        ? 'Lint warning'
        : 'Lint note';
  return {
    channel: entry.channel,
    detail: entry.text,
    key: entry.key,
    kind: 'diagnostic',
    label,
    range: entry.range,
    text: entry.text,
  };
};

const readAnnotationsInOrder = (
  editor: Editor,
  getUserName: (id: string) => string
): readonly AnnotationListItem[] => {
  const items: AnnotationListItem[] = [];
  const seen = new Set<string>();
  const seenSuggestions = new Set<string>();
  const mountsByRoot = new Map<string, Mounted>();

  for (const mounted of mountsOf(editor)) {
    const rootKey = mounted.root ?? 'main';
    if (!mountsByRoot.has(rootKey)) {
      mountsByRoot.set(rootKey, mounted);
    }
  }

  for (const [rootKey, mounted] of mountsByRoot) {
    for (const entry of listAnnotations(mounted, ANNOTATION_LIST_CHANNELS)) {
      const id = `${rootKey}:${entry.source}:${entry.key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (entry.channel === 'review') {
        seenSuggestions.add(`${rootKey}:${entry.key}`);
      }
      items.push(describeAnnotationListItem(editor, entry, getUserName));
    }
  }

  if (hasPlugin(editor, AuthoredPlugin)) {
    for (const change of authoredChanges(editor)) {
      if (change.state !== 'pending') continue;
      const ranges = authoredRanges(editor, change.id);
      const earliestByRoot = new Map<string, Span>();
      for (const range of ranges) {
        const rootKey = ends(range).root ?? 'main';
        const prev = earliestByRoot.get(rootKey);
        if (!prev || ends(range).from < ends(prev).from) {
          earliestByRoot.set(rootKey, range);
        }
      }
      for (const [rootKey, range] of earliestByRoot) {
        const suggestionKey = `${rootKey}:${change.id}`;
        if (seenSuggestions.has(suggestionKey)) continue;
        seenSuggestions.add(suggestionKey);
        const author = getUserName(change.author);
        const excerpt = textOf(editor, range).trim();
        items.push({
          channel: 'review',
          detail: excerpt,
          key: change.id,
          kind: 'suggestion',
          label: author ? `Suggestion by ${author}` : 'Suggestion',
          range,
          text: excerpt,
        });
      }
    }
  }

  items.sort((a, b) => {
    const ae = ends(a.range);
    const be = ends(b.range);
    const ar = ae.root ?? '';
    const br = be.root ?? '';
    return ar.localeCompare(br) || ae.from - be.from || ae.to - be.to;
  });

  return items;
};

const subscribeAnnotationChanges = (
  editor: Editor,
  bump: () => void
): (() => void) => {
  const viewStops = new Map<Mounted, () => void>();
  const syncViews = () => {
    const live = mountsOf(editor);
    for (const [m, stop] of viewStops) {
      if (!live.has(m)) {
        stop();
        viewStops.delete(m);
      }
    }
    for (const m of live) {
      if (!viewStops.has(m)) {
        viewStops.set(m, m.view.subscribe(bump));
      }
    }
  };
  const onUpdate = () => {
    syncViews();
    bump();
  };
  const stops: Array<() => void> = [
    editor.subscribe(onUpdate),
    editor.onConfigure(onUpdate),
    commentsSubscribeAttachments(editor, bump),
    commentsSubscribeThreads(editor, bump),
  ];
  if (hasPlugin(editor, AuthoredPlugin)) {
    stops.push(getPluginStore(editor, AuthoredPlugin.key).subscribe(bump));
  }
  syncViews();
  return () => {
    for (const stop of stops) stop();
    for (const stop of viewStops.values()) stop();
    viewStops.clear();
  };
};

function AllCommentsDialog({
  editor,
  message,
  onBlockedChange,
  onEscapeClose,
  onNavigate,
  onNavigateAnnotation,
}: {
  editor: Editor;
  message: string | null;
  onBlockedChange: (blocked: boolean) => void;
  onEscapeClose: () => void;
  onNavigate: (id: string) => void;
  onNavigateAnnotation: (item: AnnotationListItem) => void;
}) {
  const userDirectory = useUserDirectory();
  const [filter, setFilter] = React.useState<CommentFilter>('all');
  const [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(0);
  const reviewA11yLabelId = React.useId();
  const [reviewA11yMode, setReviewA11yMode] = React.useState(() =>
    [...mountsOf(editor)].some((m) => isReviewAccessibilityMode(m))
  );
  const [annotationVersion, setAnnotationVersion] = React.useState(0);
  const blockedIdsRef = React.useRef<ReadonlySet<string>>(new Set());
  const [blockedIds, setBlockedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const threadsRef = React.useRef<readonly CommentThread[]>([]);
  React.useEffect(
    () =>
      subscribeAnnotationChanges(editor, () =>
        setAnnotationVersion((v) => v + 1)
      ),
    [editor]
  );
  const toggleReviewA11yMode = () => {
    const next = !reviewA11yMode;
    for (const mounted of mountsOf(editor)) {
      setReviewAccessibilityMode(mounted, next);
    }
    setReviewA11yMode(next);
  };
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
  const annotations = React.useMemo(() => {
    void annotationVersion;
    const getUserName = (userId: string) =>
      userDirectory.getUser(userId)?.name ?? userId;
    const all = readAnnotationsInOrder(editor, getUserName);
    if (normalizedQuery.length === 0) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.detail.toLowerCase().includes(normalizedQuery) ||
        item.text.toLowerCase().includes(normalizedQuery)
    );
  }, [annotationVersion, editor, normalizedQuery, userDirectory]);
  const { counts, eligibleIds } = React.useMemo(() => {
    const nextCounts: Record<CommentFilter, number> = {
      all: 0,
      annotations: annotations.length,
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
      if (filter === 'annotations') continue;

      nextEligible.push(thread.id);
    }

    return { counts: nextCounts, eligibleIds: nextEligible };
  }, [
    annotations.length,
    editor.userId,
    filter,
    normalizedQuery,
    threads,
    userDirectory,
  ]);
  const isAnnotationsView = filter === 'annotations';
  const totalItems = isAnnotationsView
    ? annotations.length
    : eligibleIds.length;
  const pageCount = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageIds = eligibleIds.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE
  );
  const pageAnnotations = annotations.slice(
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
      ? isAnnotationsView
        ? 'No matching annotations'
        : 'No matching comments'
      : isAnnotationsView
        ? 'No annotations in this document'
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
        if (event.key !== 'Escape') return;
        if (blocked) {
          event.preventDefault();
          if (event.target instanceof Element) {
            const cancelButton = event.target
              .closest('[data-slot="comment-composer"]')
              ?.querySelector<HTMLButtonElement>(
                'button[aria-label="Cancel comment"], button[aria-label="Cancel edit"]'
              );
            cancelButton?.click();
          }
          return;
        }
        event.preventDefault();
        onEscapeClose();
      }}
    >
      <DialogHeader className="border-b p-5 pe-12">
        <DialogTitle>All comments</DialogTitle>
        <DialogDescription>
          Search and manage conversations and annotations in this document.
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1" role="group">
            {(['all', 'open', 'resolved', 'mine', 'annotations'] as const).map(
              (value) => (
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
              )
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span id={reviewA11yLabelId}>Review accessibility mode</span>
            <button
              aria-checked={reviewA11yMode}
              aria-labelledby={reviewA11yLabelId}
              className={cn(
                'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                reviewA11yMode ? 'bg-primary' : 'bg-input'
              )}
              data-review-accessibility-switch=""
              disabled={blocked}
              onClick={toggleReviewA11yMode}
              role="switch"
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none block size-4 rounded-full bg-background shadow-xs transition-transform',
                  reviewA11yMode ? 'translate-x-4' : 'translate-x-0.5'
                )}
              />
            </button>
          </div>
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
        {isAnnotationsView ? (
          pageAnnotations.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {empty}
            </p>
          ) : (
            <ul
              aria-label="Document annotations"
              className="flex flex-col gap-2"
              data-annotations-list=""
            >
              {pageAnnotations.map((item) => (
                <li
                  key={`${ends(item.range).root ?? 'main'}:${item.channel}:${item.key}`}
                >
                  <button
                    className="flex w-full flex-col gap-1 rounded-lg border p-3 text-start transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    data-annotation-channel={item.channel}
                    data-annotation-item={item.key}
                    onClick={() => onNavigateAnnotation(item)}
                    type="button"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {item.label}
                      </span>
                      <span className="capitalize">{item.kind}</span>
                    </div>
                    {item.detail && (
                      <p className="line-clamp-2 text-sm text-muted-foreground">
                        {item.detail}
                      </p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : displayedIds.length === 0 ? (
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
          {totalItems === 0
            ? isAnnotationsView
              ? '0 annotations'
              : '0 comments'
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

const subscribeChangeTarget = (editor: Editor, listener: () => void) => {
  const stopCommit = editor.subscribe(listener);
  const stopAuthored = hasPlugin(editor, AuthoredPlugin)
    ? getPluginStore(editor, AuthoredPlugin.key).subscribe(listener)
    : null;
  return () => {
    stopCommit();
    stopAuthored?.();
  };
};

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
      const stopTarget = subscribeChangeTarget(editor, listener);
      return () => {
        stopAttachments();
        stopTarget();
      };
    },
    [editor, isChangeTarget]
  );
  const previewing = React.useSyncExternalStore(
    subscribe,
    () => isPreviewing(editor),
    () => isPreviewing(editor)
  );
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
