'use client';

import { cn } from 'cn';
import {
  differenceInDays,
  differenceInHours,
  differenceInMinutes,
  format,
} from 'date-fns';
import {
  CheckIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  TrashIcon,
} from 'lucide-react';
import {
  createEditor,
  hasPlugin,
  linkGetAttributes,
  LinkPlugin,
  type NodeJSON,
} from 'platejs';
import {
  type CommentData,
  type CommentMessage,
  type CommentThread,
  commentsEdit,
  commentsGetThread,
  commentsRemoveMessage,
  commentsRemoveThread,
  commentsReopen,
  commentsReply,
  commentsResolve,
  commentsSetData,
  fitCommentBody,
} from 'platejs/comments';
import { CommentsPlugin, useCommentThread } from 'platejs/comments/react';
import { focusEditor } from 'platejs/dom';
import { nodeView, useEditor } from 'platejs/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';
import {
  CommentReactionPickerOptions,
  CommentReactionPills,
} from '@/registry/components/editor/comment-reactions';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { LINK_CLASS_NAME } from '@/registry/components/editor/link-shell';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  CommentComposer,
  CommentError,
  CommentInput,
  CommentLinkElement,
  createCommentValue,
  describeCommentError,
  describeCommentFailure,
  getCommentText,
  getPendingCommentDraft,
  getReplyDraft,
  isFocusLostOrOnAncestor,
  setPendingCommentDraft,
  setReplyDraft,
  useHasReplyDraft,
} from './comment-composer';
import { EditorView } from './editor';
import {
  getAuthorAvatarStyle,
  getUserInitials,
  isAIAuthorId,
  useUser,
  useUserDirectory,
} from './user-directory';

export {
  CommentComposer,
  createCommentValue,
  getPendingCommentDraft,
  isFocusLostOrOnAncestor,
  setPendingCommentDraft,
};

export const commentDecorationAttributes: Readonly<{ className: string }> = {
  className:
    'border-b-2 border-b-amber-700 bg-highlight/20 transition-colors hover:bg-highlight/30 data-comment-active:border-b-amber-800! data-comment-active:bg-highlight/35! dark:border-b-amber-400/80 dark:bg-highlight/15 dark:hover:bg-highlight/25 dark:data-comment-active:border-b-amber-300! dark:data-comment-active:bg-highlight/30! [&_[data-comment-id]]:border-b-amber-800 [&_[data-comment-id]]:bg-highlight/30',
};

export const CommentKit = [
  CommentsPlugin.configure({
    decorate: { attributes: commentDecorationAttributes },
  }),
];

function CommentBodyLinkStatic({
  attributes,
  children,
  editor,
  element,
}: {
  attributes?: Record<string, unknown>;
  children?: React.ReactNode;
  editor: ReturnType<typeof createEditor>;
  element: Record<string, unknown>;
}) {
  const attrs = linkGetAttributes(editor, element);
  return (
    <a {...attributes} {...attrs} className={LINK_CLASS_NAME}>
      {children}
    </a>
  );
}

const CommentBodyPlugins = [
  ...BaseBasicMarksKit,
  LinkPlugin.configure({ component: CommentBodyLinkStatic }),
  nodeView({
    component: CommentLinkElement,
    type: LinkPlugin.key,
  }),
];

/** Whether the user authored, requested, or replied in a comment thread. */
export const isOwnCommentThread = (
  thread: CommentThread,
  userId: string | undefined
): boolean =>
  Boolean(userId) &&
  (thread.userId === userId ||
    thread.data?.requestedBy === userId ||
    thread.messages.some((entry) => entry.userId === userId));

/** Whether a thread matches a normalized lowercase search query across excerpt, authors, and message text. */
export const matchesCommentQuery = (
  thread: CommentThread,
  normalizedQuery: string,
  getUserName: (userId: string) => string
): boolean => {
  if (normalizedQuery.length === 0) return true;
  if (thread.excerpt.toLowerCase().includes(normalizedQuery)) return true;
  if (getUserName(thread.userId).toLowerCase().includes(normalizedQuery)) {
    return true;
  }

  return thread.messages.some((entry) => {
    if (getUserName(entry.userId).toLowerCase().includes(normalizedQuery)) {
      return true;
    }

    return getCommentText(entry.body).toLowerCase().includes(normalizedQuery);
  });
};

let sharedCommentBodyEditor: ReturnType<typeof createEditor> | null = null;
const getCommentBodyEditor = () => {
  sharedCommentBodyEditor ??= createEditor({ plugins: CommentBodyPlugins });
  return sharedCommentBodyEditor;
};

function CommentBody({ body }: { body: readonly NodeJSON[] }) {
  const hostEditor = useEditor();
  const document = React.useMemo(
    () => ({
      children: fitCommentBody(body, {
        from: hostEditor,
        to: getCommentBodyEditor(),
      }),
    }),
    [body, hostEditor]
  );

  return (
    <EditorView
      className="min-h-0 w-auto grow px-0 py-0 text-sm"
      document={document}
      editor={getCommentBodyEditor()}
      variant="comment"
    />
  );
}

export type CommentThreadAction = 'remove' | 'reopen' | 'resolve';

export type CommentThreadActionHandler = (
  action: CommentThreadAction,
  threadId: string
) => void;

export function CommentThreadCard({
  autoFocusReply = false,
  id,
  onInteractionChange,
  onThreadAction,
  showReply = true,
  showResolve = true,
}: {
  autoFocusReply?: boolean;
  id: string;
  onInteractionChange?: (blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
  showReply?: boolean;
  showResolve?: boolean;
}) {
  const editor = useEditor();
  const hasComments = hasPlugin(editor, CommentsPlugin);
  const thread = useCommentThread(id);
  const articleRef = React.useRef<HTMLElement>(null);
  const replyFocusRef = React.useRef<(() => void) | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [replyVersion, setReplyVersion] = React.useState(0);
  const hasReplyDraft = useHasReplyDraft(editor, id);
  const interactionsRef = React.useRef<ReadonlySet<string>>(new Set());
  const unmountedRef = React.useRef(false);
  const [interactions, setInteractions] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const interactionChangeRef = React.useRef(onInteractionChange);
  const handledAutoFocusRef = React.useRef(false);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(() => {
    if (!autoFocusReply) {
      handledAutoFocusRef.current = false;
      return;
    }
    if (handledAutoFocusRef.current || !hasComments || !thread) return;

    handledAutoFocusRef.current = true;
    const article = articleRef.current;
    const doc = article?.ownerDocument ?? document;
    const active = doc.activeElement;
    if (isFocusLostOrOnAncestor(article, active)) {
      if (replyFocusRef.current) {
        replyFocusRef.current();
      } else {
        const target = article?.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );

        if (target) {
          target.focus({ preventScroll: true });
        } else {
          focusEditor(editor);
        }
      }
    }
  }, [autoFocusReply, editor, hasComments, thread]);
  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      interactionsRef.current = new Set();
      interactionChangeRef.current?.(false);
    };
  }, []);
  const setInteraction = React.useCallback((key: string, blocked: boolean) => {
    if (unmountedRef.current) return;
    const { current } = interactionsRef;
    const next = new Set(current);
    if (blocked) next.add(key);
    else next.delete(key);
    if (
      next.size === current.size &&
      [...next].every((entry) => current.has(entry))
    ) {
      return;
    }
    interactionsRef.current = next;
    setInteractions(next);
    interactionChangeRef.current?.(next.size > 0);
  }, []);
  const setReplyInteraction = React.useCallback(
    (blocked: boolean) => setInteraction('reply', blocked),
    [setInteraction]
  );
  if (!hasComments || !thread) return null;

  const activeEditingId =
    editingId !== null &&
    thread.messages.some((message) => message.id === editingId)
      ? editingId
      : null;

  return (
    <article className="relative" data-comment-thread={id} ref={articleRef}>
      {thread.messages.map((message, index) => (
        <CommentMessageRow
          canResolve={showResolve && index === 0}
          interactionBlocked={interactions.size > 0}
          editing={activeEditingId === message.id}
          excerpt={thread.excerpt}
          id={id}
          index={index}
          isLast={index === thread.messages.length - 1}
          key={message.id}
          kind={index === 0 ? commentKindOf(thread.data?.kind) : undefined}
          message={message}
          onEdit={() => {
            if (activeEditingId && activeEditingId !== message.id) {
              setInteraction(`${activeEditingId}:edit`, false);
            }
            setInteraction(`${message.id}:edit`, true);
            setEditingId(message.id);
          }}
          onEditingChange={(next) => {
            if (next === null) {
              setInteraction(`${message.id}:edit`, false);
            }
            setEditingId(next);
          }}
          onInteractionChange={setInteraction}
          onThreadAction={onThreadAction}
          mine={
            message.userId === editor.userId ||
            (message.userId === thread.userId &&
              thread.data?.requestedBy === editor.userId)
          }
          question={
            index === 0 && typeof thread.data?.question === 'string'
              ? thread.data.question.trim() || undefined
              : undefined
          }
          resolved={thread.resolution !== null}
          showExcerpt={
            thread.target.type === 'range' &&
            index === 0 &&
            Boolean(thread.excerpt)
          }
          threadLength={thread.messages.length}
        />
      ))}

      {showReply && (!thread.resolution || interactions.has('reply')) && (
        <div className="mt-2 border-t border-border/60 pt-2">
          <CommentComposer
            ariaLabel="Reply to thread"
            autoFocus={replyVersion > 0}
            focusRef={replyFocusRef}
            initialBody={getReplyDraft(editor, id)}
            key={`${id}:${replyVersion}`}
            onCancel={
              hasReplyDraft || interactions.has('reply')
                ? () => {
                    setReplyDraft(editor, id, null);
                    setReplyInteraction(false);
                    setReplyVersion((version) => version + 1);
                  }
                : undefined
            }
            onDraftChange={(draft) => {
              setReplyDraft(editor, id, draft);
            }}
            onInteractionChange={setReplyInteraction}
            onSubmit={async (body) => {
              const result = await commentsReply(editor, id, body);
              if (result.status === 'applied') {
                setReplyDraft(editor, id, null);
              }
              return result;
            }}
            placeholder="Write a reply..."
            variant="inline"
          />
        </div>
      )}
    </article>
  );
}

/**
 * Single-line card header shared by comment messages and suggestion cards so
 * author truncation, baseline alignment, inline metadata, and right-edge action
 * slots stay uniform on narrow margin and popover cards.
 */
export function CommentCardHeader({
  actions,
  actionsClassName,
  as = 'div',
  authorAs = 'h4',
  authorName,
  avatar,
  meta,
  timestamp,
}: {
  authorName: string;
  avatar: React.ReactNode;
  timestamp: string;
  actions?: React.ReactNode;
  actionsClassName?: string;
  as?: 'div' | 'header';
  authorAs?: 'h4' | 'span';
  meta?: React.ReactNode;
}) {
  const Root = as;
  const Author = authorAs;

  return (
    <Root
      className="flex min-h-6 items-center gap-1.5"
      data-slot="discussion-card-header"
    >
      {avatar}
      <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
        <Author
          className="min-w-0 truncate text-sm leading-5 font-semibold"
          title={authorName}
        >
          {authorName}
        </Author>
        <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
          {timestamp}
        </span>
        {meta}
      </div>
      {actions ? (
        <div
          className={cn('ms-auto flex shrink-0 items-center', actionsClassName)}
        >
          {actions}
        </div>
      ) : null}
    </Root>
  );
}

const COMMENT_ACTION_BUTTON_CLASS =
  'size-10 touch-manipulation p-1 text-muted-foreground hover:text-foreground md:size-6 pointer-coarse:size-10';

function CommentMessageRow({
  canResolve,
  editing,
  excerpt,
  id,
  index,
  isLast,
  kind,
  message,
  mine,
  onEdit,
  onEditingChange,
  onInteractionChange,
  onThreadAction,
  interactionBlocked,
  question,
  resolved,
  showExcerpt,
  threadLength,
}: {
  canResolve: boolean;
  editing: boolean;
  interactionBlocked: boolean;
  excerpt: string;
  id: string;
  index: number;
  isLast: boolean;
  kind?: CommentKind;
  message: CommentMessage;
  mine: boolean;
  onEdit: () => void;
  onEditingChange: React.Dispatch<React.SetStateAction<string | null>>;
  onInteractionChange: (key: string, blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
  question?: string;
  resolved: boolean;
  showExcerpt: boolean;
  threadLength: number;
}) {
  const editor = useEditor();
  const hasComments = hasPlugin(editor, CommentsPlugin);
  const userDirectory = useUserDirectory();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [reactionMenuOpen, setReactionMenuOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const submitting = React.useRef(false);
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(
    () => () => {
      interactionChangeRef.current(`${message.id}:edit`, false);
      interactionChangeRef.current(`${message.id}:action`, false);
    },
    [message.id]
  );
  const user = useUser(message.userId);
  const currentUserId = editor.userId || 'local';
  const reactions = React.useMemo(
    () => readMessageReactions(message.data),
    [message.data]
  );
  const reactionItems = React.useMemo(
    () =>
      reactions.map(({ emoji, userIds }) => ({
        count: userIds.length,
        emoji,
        mine: userIds.includes(currentUserId),
        title: userIds
          .map((uid) => userDirectory.getUser(uid)?.name ?? uid)
          .join(', '),
      })),
    [currentUserId, reactions, userDirectory]
  );
  if (!hasComments) return null;
  const mutate = async (operation: CommentThreadAction) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const result = await (operation === 'remove'
        ? commentsRemoveMessage(editor, id, message.id)
        : operation === 'resolve'
          ? commentsResolve(editor, id)
          : operation === 'reopen'
            ? commentsReopen(editor, id)
            : commentsRemoveThread(editor, id));
      if (result.status !== 'applied') {
        setFailure(describeCommentFailure(result));
        return;
      }
      if (operation === 'remove') onEditingChange(null);
      onThreadAction?.(operation, id);
    } catch (error) {
      setFailure(describeCommentError(error));
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange(`${message.id}:action`, false);
    }
  };
  const toggleReaction = async (emoji: string) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    setReactionMenuOpen(false);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const liveMessage = commentsGetThread(editor, id)?.messages.find(
        (entry) => entry.id === message.id
      );
      const latestData = liveMessage ? liveMessage.data : message.data;
      const nextData = buildNextReactionData(latestData, emoji, currentUserId);
      const result = await commentsSetData(editor, id, nextData, {
        messageId: message.id,
      });
      if (result.status !== 'applied') {
        setFailure(describeCommentFailure(result));
      }
    } catch (error) {
      setFailure(describeCommentError(error));
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange(`${message.id}:action`, false);
    }
  };

  return (
    <div
      aria-busy={saving}
      className={cn(index > 0 && 'mt-2.5')}
      data-comment-message={message.id}
    >
      <CommentCardHeader
        actions={
          !editing ? (
            <>
              <DropdownMenu
                modal={false}
                open={reactionMenuOpen}
                onOpenChange={setReactionMenuOpen}
              >
                <DropdownMenuTrigger>
                  <Button
                    aria-label="Add reaction"
                    className={COMMENT_ACTION_BUTTON_CLASS}
                    data-ink-passthrough=""
                    disabled={saving}
                    type="button"
                    variant="ghost"
                  >
                    <SmilePlusIcon className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-0 p-1">
                  <CommentReactionPickerOptions
                    disabled={saving}
                    inkPassthrough
                    isSelected={(emoji) =>
                      reactions.some(
                        (entry) =>
                          entry.emoji === emoji &&
                          entry.userIds.includes(currentUserId)
                      )
                    }
                    onSelect={(emoji) => void toggleReaction(emoji)}
                  />
                </DropdownMenuContent>
              </DropdownMenu>

              {canResolve && (
                <Button
                  aria-label={resolved ? 'Reopen thread' : 'Resolve thread'}
                  className={COMMENT_ACTION_BUTTON_CLASS}
                  data-ink-passthrough=""
                  disabled={saving}
                  onClick={() => void mutate(resolved ? 'reopen' : 'resolve')}
                  type="button"
                  variant="ghost"
                >
                  {resolved ? (
                    <RotateCcwIcon className="size-4" />
                  ) : (
                    <CheckIcon className="size-4" />
                  )}
                </Button>
              )}

              {mine && (
                <DropdownMenu
                  modal={false}
                  open={menuOpen}
                  onOpenChange={setMenuOpen}
                >
                  <DropdownMenuTrigger>
                    <Button
                      aria-label="More comment actions"
                      className={COMMENT_ACTION_BUTTON_CLASS}
                      data-ink-passthrough=""
                      disabled={saving}
                      type="button"
                      variant="ghost"
                    >
                      <MoreHorizontalIcon className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-48">
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        disabled={saving || interactionBlocked}
                        onClick={onEdit}
                      >
                        <PencilIcon className="size-4" />
                        Edit comment
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={saving || interactionBlocked}
                        onClick={() => void mutate('remove')}
                      >
                        <TrashIcon className="size-4" />
                        Delete comment
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          ) : null
        }
        actionsClassName="editor-comment-actions -my-1.5 -me-1.5 gap-0.5 md:my-0 md:-me-1.5 md:gap-0 pointer-coarse:-my-1.5 pointer-coarse:-me-1.5 pointer-coarse:gap-0.5"
        authorName={user?.name ?? 'Unknown'}
        avatar={
          isAIAuthorId(message.userId) && !user?.avatarUrl ? (
            <PlateAiIcon
              blink
              className="size-5 shrink-0 text-foreground"
              state="idle"
            />
          ) : (
            <Avatar className="size-5 shrink-0">
              <AvatarImage alt={user?.name} src={user?.avatarUrl} />
              <AvatarFallback
                className="text-xs font-medium"
                style={getAuthorAvatarStyle(message.userId, editor.userId)}
              >
                {getUserInitials(user?.name).slice(0, 1)}
              </AvatarFallback>
            </Avatar>
          )
        }
        meta={
          <>
            {message.editedAt && (
              <span className="shrink-0 text-xs leading-4 text-muted-foreground">
                (edited)
              </span>
            )}
            {resolved && index === 0 && (
              <span className="shrink-0 text-xs leading-4 text-muted-foreground">
                Resolved
              </span>
            )}
            {kind && (
              <span
                className={cn(
                  'shrink-0 self-center rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium',
                  COMMENT_KIND_STYLES[kind]
                )}
                data-comment-kind={kind}
                data-slot="comment-kind"
              >
                {COMMENT_KIND_LABELS[kind]}
              </span>
            )}
            {saving && (
              <span
                aria-label="Saving"
                className="inline-flex shrink-0 self-center"
                role="status"
              >
                <Loader2Icon className="size-3 animate-spin text-muted-foreground" />
              </span>
            )}
          </>
        }
        timestamp={formatCommentDate(message.editedAt ?? message.createdAt)}
      />

      {showExcerpt && (
        <div
          className="text-subtle-foreground relative mt-1 flex ps-7 text-sm"
          data-comment-excerpt=""
        >
          {threadLength > 1 && (
            <div className="absolute start-[9px] top-[5px] h-full w-0.5 shrink-0 bg-muted" />
          )}
          <div className="my-px w-[3px] shrink-0 rounded-full bg-amber-700 dark:bg-amber-400/80" />
          {excerpt && (
            <div className="ms-2 line-clamp-3 min-w-0">{excerpt}</div>
          )}
        </div>
      )}

      {question && (
        <p
          className="relative mt-1 ps-7 text-xs text-muted-foreground italic"
          data-slot="comment-question"
        >
          {question}
        </p>
      )}

      <div
        className={cn('relative mb-1 ps-7', showExcerpt ? 'mt-1.5' : 'mt-1')}
      >
        {!isLast && (
          <div className="absolute start-[9px] top-0 h-full w-0.5 shrink-0 bg-muted" />
        )}
        {editing ? (
          <CommentInput
            ariaLabel="Edit comment"
            autoFocus
            initialBody={message.body}
            onCancel={() => onEditingChange(null)}
            onSubmit={async (body) => {
              const saved = await commentsEdit(editor, id, message.id, body);
              if (saved.status === 'applied') onEditingChange(null);
              return saved;
            }}
            placeholder="Edit comment"
            showAvatar={false}
            skipUnchangedSubmit
          />
        ) : (
          <>
            <CommentBody body={message.body} />
            <CommentReactionPills
              className="mt-1.5 mb-1"
              disabled={saving}
              inkPassthrough
              onToggle={(emoji) => void toggleReaction(emoji)}
              reactions={reactionItems}
            />
          </>
        )}
        {failure && <CommentError message={failure} />}
      </div>
    </div>
  );
}

type CommentKind = 'answer' | 'note' | 'question';

type MessageReaction = Readonly<{
  emoji: string;
  userIds: readonly string[];
}>;

const isSafeRecordKey = (key: string): boolean =>
  key.length > 0 &&
  key !== '__proto__' &&
  key !== 'constructor' &&
  key !== 'prototype';

const readMessageReactions = (
  data: CommentMessage['data']
): readonly MessageReaction[] => {
  const raw =
    data && typeof data === 'object' && !Array.isArray(data)
      ? data.reactions
      : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];

  const entries: MessageReaction[] = [];
  for (const [emoji, value] of Object.entries(raw)) {
    if (!isSafeRecordKey(emoji) || !Array.isArray(value)) continue;
    const seen = new Set<string>();
    const userIds: string[] = [];
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        userIds.push(item);
      }
    }
    if (userIds.length > 0) {
      entries.push({ emoji, userIds });
    }
  }
  return entries;
};

const buildNextReactionData = (
  data: CommentMessage['data'],
  emoji: string,
  userId: string
): CommentData | null => {
  const nextReactionsMap = new Map<string, string[]>();
  for (const entry of readMessageReactions(data)) {
    nextReactionsMap.set(entry.emoji, [...entry.userIds]);
  }

  if (isSafeRecordKey(emoji)) {
    const current = nextReactionsMap.get(emoji) ?? [];
    const nextUsers = current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId];

    if (nextUsers.length > 0) {
      nextReactionsMap.set(emoji, nextUsers);
    } else {
      nextReactionsMap.delete(emoji);
    }
  }

  const nextData: Record<string, CommentData[string]> = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data)) {
      if (key === 'reactions' || !isSafeRecordKey(key)) continue;
      Object.defineProperty(nextData, key, {
        configurable: true,
        enumerable: true,
        value,
        writable: true,
      });
    }
  }
  if (nextReactionsMap.size > 0) {
    const reactionsRecord: Record<string, string[]> = {};
    for (const [key, users] of nextReactionsMap) {
      Object.defineProperty(reactionsRecord, key, {
        configurable: true,
        enumerable: true,
        value: users,
        writable: true,
      });
    }
    nextData.reactions = reactionsRecord;
  }

  return Object.keys(nextData).length > 0 ? nextData : null;
};

const COMMENT_KIND_LABELS: Record<CommentKind, string> = {
  answer: 'Answer',
  note: 'Note',
  question: 'Question',
};

const COMMENT_KIND_STYLES: Record<CommentKind, string> = {
  answer:
    'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
  note: 'bg-muted text-muted-foreground',
  question:
    'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
};

const commentKindOf = (kind: unknown): CommentKind | undefined =>
  kind === 'answer' || kind === 'note' || kind === 'question'
    ? kind
    : undefined;

export const formatCommentDate = (date: Date | string) => {
  const target = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const diffMinutes = differenceInMinutes(now, target);
  const diffHours = differenceInHours(now, target);
  const diffDays = differenceInDays(now, target);
  const shortDate =
    target.getFullYear() === now.getFullYear()
      ? format(target, 'MMM d')
      : format(target, 'MMM d, yyyy');

  if (diffMinutes < 0) return shortDate;
  if (diffMinutes === 0) return 'now';
  if (diffMinutes < 60) return `${diffMinutes}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 2) return `${diffDays}d`;

  return shortDate;
};
