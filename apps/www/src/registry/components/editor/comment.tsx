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
  TrashIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditor,
  type DecorationAttributes,
  type Descendant,
  ElementApi,
  NodeApi,
  type Text,
  TextApi,
  type Value,
} from 'platejs';
import type { CommentMessage, CommentMutationResult } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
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
import { useUser } from './user-directory';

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
}) {
  return <CommentInput {...props} showAvatar />;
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
}) {
  const currentUser = useUser(useEditor().userId);
  const [initialValue] = React.useState(() =>
    fitCommentValue(initialBody ?? createCommentValue())
  );
  const commentEditor = useCreateEditor(
    {
      plugins: BasicMarksKit,
      initialValue,
    },
    []
  );
  const [canSubmit, setCanSubmit] = React.useState(
    Boolean(normalizeBody(initialValue))
  );
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const submitting = React.useRef(false);
  const cancel = () => {
    onInteractionChange?.(false);
    onCancel?.();
  };
  const submit = async () => {
    if (submitting.current) return;
    const nextBody = normalizeBody(commentEditor.read.value().children);
    if (!nextBody) return;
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
      setCanSubmit(false);
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange?.(applied ? false : canSubmit);
    }
  };

  return (
    <form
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
            const nextCanSubmit = Boolean(normalizeBody(value.children));
            setCanSubmit(nextCanSubmit);
            onInteractionChange?.(nextCanSubmit || saving);
          }}
        >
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
                {canSubmit && onCancel && (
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

const fitCommentValue = (body: Value): Value => {
  const { schema } = getCommentBodyEditor().read;
  const sanitizeLeaf = (leaf: Text): Text => {
    const next: Record<string, unknown> = { text: leaf.text };

    for (const [key, value] of Object.entries(leaf)) {
      if (key === 'text' || value === undefined) continue;
      if (
        schema.property({ key, placement: 'text', type: 'paragraph' }) !== null
      ) {
        next[key] = value;
      }
    }

    return next as Text;
  };
  const collectLeaves = (nodes: readonly Descendant[]): Text[] => {
    const leaves: Text[] = [];

    for (const node of nodes) {
      if (TextApi.isText(node)) {
        leaves.push(sanitizeLeaf(node));
      } else if (ElementApi.isElement(node)) {
        const inner = collectLeaves(node.children);

        if (inner.some((leaf) => leaf.text.length > 0)) {
          leaves.push(...inner);
        } else if (
          typeof (node as Record<string, unknown>).latex === 'string'
        ) {
          leaves.push({
            text: (node as Record<string, unknown>).latex as string,
          });
        } else if (
          typeof (node as Record<string, unknown>).value === 'string'
        ) {
          leaves.push({
            text: (node as Record<string, unknown>).value as string,
          });
        } else {
          leaves.push(...inner);
        }
      }
    }

    return leaves;
  };
  const isContainerBlock = (node: {
    children: readonly Descendant[];
    type: string;
  }) =>
    node.type !== 'paragraph' &&
    !node.children.some((child) => TextApi.isText(child)) &&
    node.children.some(
      (child) =>
        ElementApi.isElement(child) &&
        (child.type === 'paragraph' ||
          child.type === 'heading' ||
          child.type === 'blockquote' ||
          child.type === 'codeBlock' ||
          child.type === 'tableRow' ||
          child.type === 'tableCell' ||
          child.type === 'li' ||
          child.children.some((grandchild) => ElementApi.isElement(grandchild)))
    );
  const paragraphs: Array<{ children: Text[]; type: 'paragraph' }> = [];
  const collectBlocks = (nodes: readonly Descendant[]) => {
    let inlineRun: Text[] = [];
    const flushRun = () => {
      if (inlineRun.length === 0) return;
      paragraphs.push({ children: inlineRun, type: 'paragraph' });
      inlineRun = [];
    };

    for (const node of nodes) {
      if (TextApi.isText(node)) {
        inlineRun.push(sanitizeLeaf(node));
        continue;
      }
      if (!ElementApi.isElement(node)) continue;
      if (isContainerBlock(node)) {
        flushRun();
        collectBlocks(node.children);
        continue;
      }
      flushRun();
      const leaves = collectLeaves(node.children);
      paragraphs.push({
        children: leaves.length > 0 ? leaves : [{ text: '' }],
        type: 'paragraph',
      });
    }
    flushRun();
  };

  collectBlocks(body);

  const candidate = paragraphs.length > 0 ? paragraphs : createCommentValue();

  try {
    return schema.fitDocument({ children: candidate }).children;
  } catch {
    return createCommentValue(getCommentText(body));
  }
};

function CommentBody({ body }: { body: Value }) {
  const document = React.useMemo(
    () => ({ children: fitCommentValue(body) }),
    [body]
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
  const [interactions, setInteractions] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(() => () => interactionChangeRef.current?.(false), []);
  const setInteraction = React.useCallback(
    (key: string, blocked: boolean) => {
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
      onInteractionChange?.(next.size > 0);
    },
    [onInteractionChange]
  );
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
  const commentsPortal = useEditor().plugin(CommentsPlugin);
  const comments = commentsPortal.installed ? commentsPortal.api : null;
  const [menuOpen, setMenuOpen] = React.useState(false);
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

        {(mine || canResolve) && !editing && (
          <div
            className={cn(
              'editor-comment-actions pointer-events-none absolute top-0 end-0 flex gap-1 opacity-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
              menuOpen && 'pointer-events-auto opacity-100'
            )}
          >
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
                    <DropdownMenuItem disabled={saving} onClick={onEdit}>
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
          />
        ) : (
          <CommentBody body={message.body} />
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
