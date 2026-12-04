'use client';

import { cn } from 'cn';
import {
  differenceInDays,
  differenceInHours,
  differenceInMinutes,
  format,
} from 'date-fns';
import {
  ArrowUpIcon,
  CheckIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  TrashIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditor,
  type DecorationAttributes,
  NodeApi,
  type Value,
} from 'platejs';
import {
  type CommentData,
  type CommentMessage,
  type CommentMutationResult,
  fitCommentBody,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';

import { Editor, EditorContainer, EditorView } from './editor';
import { useUser, useUserDirectory } from './user-directory';

export const commentDecorationAttributes: DecorationAttributes = {
  className:
    'border-b-2 border-b-highlight/40 bg-highlight/15 transition-colors hover:border-b-highlight/70 hover:bg-highlight/25 data-comment-active:border-b-highlight! data-comment-active:bg-highlight/30! [&_[data-comment-id]]:border-b-highlight/80 [&_[data-comment-id]]:bg-highlight/25',
};

export const CommentKit = [
  CommentsPlugin.configure({
    decorate: { attributes: commentDecorationAttributes },
  }),
];

export const createCommentValue = (text = ''): Value => [
  { children: [{ text }], type: 'paragraph' },
];

const cloneCommentValue = (body: Value): Value => structuredClone(body);
const getCommentText = (body: Value) =>
  body.map((node) => NodeApi.string(node)).join('\n');
const normalizeBody = (body: Value) =>
  getCommentText(body).trim() ? cloneCommentValue(body) : null;

const EMPTY_COMMENT_IDS = Object.freeze([]) as readonly string[];

export const useActiveCommentIds = () => {
  const portal = useEditor().plugin(CommentsPlugin);
  const comments = portal.installed ? portal.api : null;
  const subscribe = React.useCallback(
    (listener: () => void) => comments?.subscribeActive(listener) ?? (() => {}),
    [comments]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => comments?.activeIds() ?? EMPTY_COMMENT_IDS,
    () => comments?.activeIds() ?? EMPTY_COMMENT_IDS
  );
};

export const usePendingComment = () => {
  const portal = useEditor().plugin(CommentsPlugin);
  const comments = portal.installed ? portal.api : null;
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeSnapshot(listener) ?? (() => {}),
    [comments]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => comments?.getSnapshot().pending ?? null,
    () => comments?.getSnapshot().pending ?? null
  );
};

export const useCommentThread = (id: string) => {
  const portal = useEditor().plugin(CommentsPlugin);
  const comments = portal.installed ? portal.api : null;
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeThread(id, listener) ?? (() => {}),
    [comments, id]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => comments?.getThread(id),
    () => comments?.getThread(id)
  );
};

export const useVisibleCommentThreadIds = () => {
  const portal = useEditor().plugin(CommentsPlugin);
  const comments = portal.installed ? portal.api : null;
  const subscribe = React.useCallback(
    (listener: () => void) =>
      comments?.subscribeSnapshot(listener) ?? (() => {}),
    [comments]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => comments?.getSnapshot().visibleThreadIds ?? EMPTY_COMMENT_IDS,
    () => comments?.getSnapshot().visibleThreadIds ?? EMPTY_COMMENT_IDS
  );
};

export function CommentComposer(props: {
  ariaLabel: string;
  onSubmit: (body: Value) => Promise<CommentMutationResult<string | undefined>>;
  placeholder: string;
  autoFocus?: boolean;
  cancelLabel?: string;
  initialBody?: Value;
  onCancel?: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  showCancelWhenEmpty?: boolean;
}) {
  return <CommentInput {...props} showAvatar />;
}

function CommentFocusRestorer({
  formRef,
  restoreTick,
}: {
  formRef: React.RefObject<HTMLFormElement | null>;
  restoreTick: number;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const handledTickRef = React.useRef(0);

  React.useEffect(() => {
    if (readOnly || restoreTick === handledTickRef.current) return;
    handledTickRef.current = restoreTick;
    const active = document.activeElement;
    const form = formRef.current;

    if (
      !active ||
      active === document.body ||
      active === document.documentElement ||
      !active.isConnected ||
      (form && form.contains(active))
    ) {
      editor.api.dom.focus();
    }
  }, [editor, formRef, readOnly, restoreTick]);

  return null;
}

function CommentInput({
  ariaLabel,
  autoFocus = false,
  cancelLabel = 'Cancel comment',
  initialBody,
  onCancel,
  onInteractionChange,
  onSubmit,
  placeholder,
  showAvatar,
  showCancelWhenEmpty = false,
  skipUnchangedSubmit = false,
}: {
  ariaLabel: string;
  onSubmit: (body: Value) => Promise<CommentMutationResult<string | undefined>>;
  placeholder: string;
  showAvatar: boolean;
  autoFocus?: boolean;
  cancelLabel?: string;
  initialBody?: Value;
  onCancel?: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  showCancelWhenEmpty?: boolean;
  skipUnchangedSubmit?: boolean;
}) {
  const hostEditor = useEditor();
  const currentUser = useUser(hostEditor.userId);
  const commentEditor = useCreateEditor(
    {
      plugins: BasicMarksKit,
      initialValue: ({ editor: target }) =>
        fitCommentBody(initialBody ?? createCommentValue(), {
          from: hostEditor,
          to: target,
        }),
    },
    []
  );
  const [canSubmit, setCanSubmit] = React.useState(() =>
    Boolean(normalizeBody(commentEditor.read.value().children))
  );
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const submitting = React.useRef(false);
  const dirtyRef = React.useRef(false);
  const formRef = React.useRef<HTMLFormElement>(null);
  const [focusRestoreTick, setFocusRestoreTick] = React.useState(0);

  const cancel = () => {
    onInteractionChange?.(false);
    onCancel?.();
  };
  const submit = async () => {
    if (submitting.current) return;
    if (skipUnchangedSubmit && !dirtyRef.current) {
      cancel();
      return;
    }
    const nextBody = normalizeBody(commentEditor.read.value().children);
    if (!nextBody) return;
    const form = formRef.current;
    const shouldRestoreFocus = Boolean(
      form && document.activeElement && form.contains(document.activeElement)
    );
    submitting.current = true;
    setSaving(true);
    setFailed(false);
    onInteractionChange?.(true);
    let applied = false;
    try {
      const saved = await onSubmit(nextBody);
      if (saved.status !== 'applied') {
        setFailed(true);
        return;
      }
      commentEditor.update({ history: 'skip' }).value.replace({
        children: createCommentValue(),
        selection: null,
      });
      applied = true;
      dirtyRef.current = false;
      setCanSubmit(false);
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setSaving(false);
      if (shouldRestoreFocus) {
        setFocusRestoreTick((tick) => tick + 1);
      }
      onInteractionChange?.(
        applied
          ? false
          : Boolean(normalizeBody(commentEditor.read.value().children))
      );
    }
  };

  return (
    <form
      ref={formRef}
      aria-busy={saving}
      className="flex w-full"
      data-editor-keep-selection-visible
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {showAvatar && (
        <div className="me-1 mt-2 shrink-0">
          <Avatar className="size-5">
            <AvatarImage alt={currentUser?.name} src={currentUser?.avatarUrl} />
            <AvatarFallback>{currentUser?.name?.[0] ?? '?'}</AvatarFallback>
          </Avatar>
        </div>
      )}

      <div className="relative flex grow flex-col gap-2">
        <EditorRoot
          editor={commentEditor}
          readOnly={saving}
          onValueChange={({ value }) => {
            dirtyRef.current = true;
            const nextCanSubmit = Boolean(normalizeBody(value.children));
            setCanSubmit(nextCanSubmit);
            onInteractionChange?.(nextCanSubmit || saving);
          }}
        >
          <CommentFocusRestorer
            formRef={formRef}
            restoreTick={focusRestoreTick}
          />
          <EditorContainer variant="comment">
            <Editor
              aria-label={ariaLabel}
              autoComplete="off"
              autoFocus={autoFocus}
              enterKeyHint="send"
              className="min-h-[25px] min-w-0 grow basis-0 pt-0.5"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && onCancel && !submitting.current) {
                  event.preventDefault();
                  cancel();
                  return true;
                }
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  // oxlint-disable-next-line typescript/no-deprecated -- Safari sends the Enter that confirms an input method candidate after compositionend, with only key code 229 to tell it apart.
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  void submit();
                  return true;
                }
                return undefined;
              }}
              placeholder={placeholder}
              variant="comment"
            />

            {!showAvatar && onCancel && (
              <div className="flex shrink-0 items-center gap-1 self-end">
                <Button
                  aria-label="Cancel comment"
                  className="size-6"
                  data-ink-passthrough=""
                  disabled={saving}
                  onClick={cancel}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted">
                    <XIcon className="size-3 stroke-[3px] text-muted-foreground" />
                  </span>
                </Button>
                <Button
                  aria-label="Send comment"
                  className="size-6"
                  data-ink-passthrough=""
                  disabled={!canSubmit || saving}
                  size="icon"
                  type="submit"
                  variant="ghost"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary">
                    <CheckIcon className="size-3 stroke-[3px] text-primary-foreground" />
                  </span>
                </Button>
              </div>
            )}

            {showAvatar && (
              <div className="flex shrink-0 items-center gap-1 self-end">
                {(canSubmit || showCancelWhenEmpty) && onCancel && (
                  <Button
                    aria-label={cancelLabel}
                    data-ink-passthrough=""
                    disabled={saving}
                    onClick={cancel}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    Cancel
                  </Button>
                )}
                <Button
                  aria-label="Send comment"
                  className="size-6 shrink-0"
                  data-ink-passthrough=""
                  disabled={!canSubmit || saving}
                  size="icon"
                  type="submit"
                  variant="ghost"
                >
                  <span className="flex size-6 items-center justify-center rounded-full">
                    <ArrowUpIcon />
                  </span>
                </Button>
              </div>
            )}
          </EditorContainer>
        </EditorRoot>
        {failed && (
          <p className="text-xs text-destructive" role="alert">
            Could not save comment. Try again.
          </p>
        )}
      </div>
    </form>
  );
}

let sharedCommentBodyEditor: ReturnType<typeof createEditor> | null = null;
const getCommentBodyEditor = () => {
  sharedCommentBodyEditor ??= createEditor({ plugins: BaseBasicMarksKit });
  return sharedCommentBodyEditor;
};

function CommentBody({ body }: { body: Value }) {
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
      className="min-h-0 w-auto grow px-1 py-1.5 text-sm"
      document={document}
      editor={getCommentBodyEditor()}
      variant="comment"
    />
  );
}

export function CommentThreadCard({
  id,
  onInteractionChange,
  showReply = true,
}: {
  id: string;
  onInteractionChange?: (blocked: boolean) => void;
  showReply?: boolean;
}) {
  const editor = useEditor();
  const commentsPortal = editor.plugin(CommentsPlugin);
  const comments = commentsPortal.installed ? commentsPortal.api : null;
  const thread = useCommentThread(id);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [replyVersion, setReplyVersion] = React.useState(0);
  const interactionsRef = React.useRef<ReadonlySet<string>>(new Set());
  const unmountedRef = React.useRef(false);
  const [interactions, setInteractions] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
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
  if (!comments || !thread) return null;

  const activeEditingId =
    editingId !== null &&
    thread.messages.some((message) => message.id === editingId)
      ? editingId
      : null;

  return (
    <article className="relative" data-comment-thread={id}>
      {thread.messages.map((message, index) => (
        <CommentMessageRow
          canResolve={index === 0}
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
          showExcerpt={thread.target.type === 'range' && index === 0}
          threadLength={thread.messages.length}
        />
      ))}

      {showReply && (!thread.resolution || interactions.has('reply')) && (
        <CommentComposer
          ariaLabel="Reply to thread"
          autoFocus={replyVersion > 0}
          cancelLabel="Cancel reply"
          key={replyVersion}
          onCancel={() => {
            setReplyInteraction(false);
            setReplyVersion((version) => version + 1);
          }}
          onInteractionChange={setReplyInteraction}
          onSubmit={(body) => comments.reply(id, body)}
          placeholder="Reply..."
        />
      )}
    </article>
  );
}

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
  question?: string;
  resolved: boolean;
  showExcerpt: boolean;
  threadLength: number;
}) {
  const editor = useEditor();
  const commentsPortal = editor.plugin(CommentsPlugin);
  const comments = commentsPortal.installed ? commentsPortal.api : null;
  const userDirectory = useUserDirectory();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [reactionMenuOpen, setReactionMenuOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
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
  if (!comments) return null;
  const mutate = async (operation: 'resolve' | 'reopen' | 'remove') => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailed(false);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const result = await (operation === 'remove'
        ? comments.removeMessage(id, message.id)
        : comments[operation](id));
      if (result.status !== 'applied') {
        setFailed(true);
        return;
      }
      if (operation === 'remove') onEditingChange(null);
    } catch {
      setFailed(true);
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
    setFailed(false);
    setReactionMenuOpen(false);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const liveMessage = comments
        .getThread(id)
        ?.messages.find((entry) => entry.id === message.id);
      const latestData = liveMessage ? liveMessage.data : message.data;
      const nextData = buildNextReactionData(latestData, emoji, currentUserId);
      const result = await comments.setData(id, nextData, {
        messageId: message.id,
      });
      if (result.status !== 'applied') {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange(`${message.id}:action`, false);
    }
  };

  return (
    <div
      aria-busy={saving}
      className="focus-within:[&>div>.editor-comment-actions]:pointer-events-auto focus-within:[&>div>.editor-comment-actions]:opacity-100 hover:[&>div>.editor-comment-actions]:pointer-events-auto hover:[&>div>.editor-comment-actions]:opacity-100"
      data-comment-message={message.id}
    >
      <div className="relative flex items-center">
        <Avatar className="size-5">
          <AvatarImage alt={user?.name} src={user?.avatarUrl} />
          <AvatarFallback>{user?.name?.[0] ?? '?'}</AvatarFallback>
        </Avatar>
        <h4 className="mx-2 text-sm leading-none font-semibold">
          {user?.name ?? 'Unknown'}
        </h4>
        <div className="text-xs leading-none text-muted-foreground/80">
          <span className="me-1">
            {formatCommentDate(message.editedAt ?? message.createdAt)}
          </span>
          {message.editedAt && <span>(edited)</span>}
          {resolved && index === 0 && <span className="ms-1">Resolved</span>}
        </div>
        {kind && (
          <span
            className={cn(
              'ms-2 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium',
              COMMENT_KIND_STYLES[kind]
            )}
            data-comment-kind={kind}
            data-slot="comment-kind"
          >
            {COMMENT_KIND_LABELS[kind]}
          </span>
        )}

        {!editing && (
          <div
            className={cn(
              'editor-comment-actions pointer-events-none absolute top-0 end-0 flex gap-1 opacity-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
              (menuOpen || reactionMenuOpen) &&
                'pointer-events-auto opacity-100'
            )}
          >
            <DropdownMenu
              modal={false}
              open={reactionMenuOpen}
              onOpenChange={setReactionMenuOpen}
            >
              <DropdownMenuTrigger>
                <Button
                  aria-label="Add reaction"
                  className="h-6 p-1 text-muted-foreground"
                  data-ink-passthrough=""
                  disabled={saving}
                  type="button"
                  variant="ghost"
                >
                  <SmilePlusIcon className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-0 p-1">
                <div className="flex items-center gap-0.5" role="group">
                  {DEFAULT_COMMENT_REACTIONS.map((emoji) => {
                    const reacted = reactions.some(
                      (entry) =>
                        entry.emoji === emoji &&
                        entry.userIds.includes(currentUserId)
                    );

                    return (
                      <Button
                        aria-label={`React with ${emoji}`}
                        aria-pressed={reacted}
                        className={cn(
                          'size-7 p-0 text-sm',
                          reacted && 'bg-accent'
                        )}
                        data-ink-passthrough=""
                        disabled={saving}
                        key={emoji}
                        onClick={() => void toggleReaction(emoji)}
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        {emoji}
                      </Button>
                    );
                  })}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            {canResolve && (
              <Button
                aria-label={resolved ? 'Reopen thread' : 'Resolve thread'}
                className="h-6 p-1 text-muted-foreground"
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
                    className="h-6 p-1 text-muted-foreground"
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
          </div>
        )}
      </div>

      {showExcerpt && (
        <div
          className="text-subtle-foreground relative mt-1 flex ps-[32px] text-sm"
          data-comment-excerpt=""
        >
          {threadLength > 1 && (
            <div className="absolute start-3 top-[5px] h-full w-0.5 shrink-0 bg-muted" />
          )}
          <div className="my-px w-0.5 shrink-0 bg-highlight" />
          {excerpt && <div className="ms-2">{excerpt}</div>}
        </div>
      )}

      {question && (
        <p
          className="relative mt-1 ps-[30px] text-xs text-muted-foreground italic"
          data-slot="comment-question"
        >
          {question}
        </p>
      )}

      <div className="relative my-1 ps-[26px]">
        {!isLast && (
          <div className="absolute start-3 top-0 h-full w-0.5 shrink-0 bg-muted" />
        )}
        {editing ? (
          <CommentInput
            ariaLabel="Edit comment"
            autoFocus
            initialBody={message.body}
            onCancel={() => onEditingChange(null)}
            onSubmit={async (body) => {
              const saved = await comments.edit(id, message.id, body);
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
            {reactions.length > 0 && (
              <div
                className="mt-1.5 mb-1 flex flex-wrap gap-1"
                data-slot="comment-reactions"
              >
                {reactions.map(({ emoji, userIds }) => {
                  const reacted = userIds.includes(currentUserId);
                  const names = userIds.map(
                    (uid) => userDirectory.getUser(uid)?.name ?? uid
                  );

                  return (
                    <button
                      aria-label={`Toggle ${emoji} reaction (${userIds.length})`}
                      aria-pressed={reacted}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none transition-colors hover:bg-accent',
                        reacted
                          ? 'border-primary/40 bg-primary/10 text-foreground'
                          : 'border-border bg-muted/40 text-muted-foreground'
                      )}
                      data-ink-passthrough=""
                      disabled={saving}
                      key={emoji}
                      onClick={() => void toggleReaction(emoji)}
                      title={names.join(', ')}
                      type="button"
                    >
                      <span>{emoji}</span>
                      <span className="tabular-nums">{userIds.length}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
        {failed && (
          <p className="text-xs text-destructive" role="alert">
            Could not save comment. Try again.
          </p>
        )}
      </div>
    </div>
  );
}

type CommentKind = 'answer' | 'note' | 'question';

const DEFAULT_COMMENT_REACTIONS = ['👍', '❤️', '👀', '🎉', '😂', '🚀'] as const;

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
  const now = new Date();
  const diffMinutes = differenceInMinutes(now, date);
  const diffHours = differenceInHours(now, date);
  const diffDays = differenceInDays(now, date);

  if (diffMinutes < 0) return format(date, 'MM/dd/yyyy');
  if (diffMinutes < 60) return `${diffMinutes}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 2) return `${diffDays}d`;

  return format(date, 'MM/dd/yyyy');
};
