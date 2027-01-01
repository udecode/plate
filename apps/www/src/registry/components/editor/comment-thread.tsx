'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  MessageSquareIcon,
  PencilIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  TableIcon,
  TrashIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  CommentReactionPickerOptions,
  CommentReactionPills,
  DEFAULT_COMMENT_REACTIONS,
} from '@/registry/components/editor/comment-reactions';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';
import { useBottomPin } from '@/registry/hooks/use-bottom-pin';

export type CommentThreadReaction = Readonly<{
  count: number;
  emoji: string;
  mine: boolean;
}>;

export type CommentThreadAttachment = Readonly<{
  name: string;
  size: string;
  url?: string;
}>;

export type CommentThreadPart =
  | Readonly<{ label: string; ref?: string; type: 'mention' }>
  | Readonly<{ text: string; type: 'text' }>;

export type CommentThreadMessage = Readonly<{
  attachments: readonly CommentThreadAttachment[];
  author: string;
  edited?: boolean;
  id: string;
  initials: string;
  mine?: boolean;
  parts?: readonly CommentThreadPart[];
  reactions: readonly CommentThreadReaction[];
  role?: string;
  text: string;
  timestamp: string;
}>;

export type CommentThreadProps = Omit<
  React.ComponentProps<'section'>,
  'children' | 'title'
> & {
  /** Avatar background classes keyed by author name. */
  avatarTones?: Readonly<Record<string, string>>;
  /** Reply box rendered below the messages, such as `<CommentEditor>`. */
  composer?: React.ReactNode;
  /** Highlights messages that mention the viewer, such as `'@Maya'`. */
  mentionHandle?: string;
  messages: readonly CommentThreadMessage[];
  participants?: readonly string[];
  /** Custom `<li>` renderer for special timeline entries (return nullish for default). */
  renderMessage?: (message: CommentThreadMessage) => React.ReactNode;
  resolved?: boolean;
  title: string;
  onMessagesChange: (messages: readonly CommentThreadMessage[]) => void;
  onResolvedChange?: (resolved: boolean) => void;
};

const QUICK_REACTIONS = ['👍', '✅', '👀', '🔥'] as const;
const MORE_REACTIONS = [...DEFAULT_COMMENT_REACTIONS, '✅', '🔥'] as const;

const AVATAR_PALETTE = [
  'bg-violet-600',
  'bg-sky-700',
  'bg-emerald-600',
  'bg-rose-600',
  'bg-amber-600',
  'bg-indigo-600',
];

// Touch-sized by default; compact only where a wide row meets a hovering fine
// pointer (`sm:[@media(hover:hover)_and_(pointer:fine)]:`), which is also the
// one context where the actions float instead of sitting in flow.
const ACTION =
  'flex size-9 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md text-base leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:[@media(hover:hover)_and_(pointer:fine)]:size-7 sm:[@media(hover:hover)_and_(pointer:fine)]:text-sm';

export function toggleCommentReaction(
  reactions: readonly CommentThreadReaction[],
  emoji: string
): readonly CommentThreadReaction[] {
  const current = reactions.find((reaction) => reaction.emoji === emoji);

  if (!current) return [...reactions, { count: 1, emoji, mine: true }];

  const count = current.count + (current.mine ? -1 : 1);

  if (count === 0) {
    return reactions.filter((reaction) => reaction.emoji !== emoji);
  }

  return reactions.map((reaction) =>
    reaction.emoji === emoji ? { count, emoji, mine: !current.mine } : reaction
  );
}

function avatarTone(
  name: string,
  tones: Readonly<Record<string, string>> | undefined
) {
  if (tones?.[name]) return tones[name];

  let hash = 0;
  for (const char of name) hash = (hash + char.charCodeAt(0)) % 997;

  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MENTION_PILL_CLASS =
  'rounded-[4px] bg-sky-500/15 px-0.5 font-medium text-sky-700 dark:text-sky-300';

function MessageText({
  mentionPattern,
  parts,
  text,
}: {
  mentionPattern: RegExp;
  parts?: readonly CommentThreadPart[];
  text: string;
}) {
  if (parts && parts.length > 0) {
    return parts.map((part, index) =>
      part.type === 'mention' ? (
        <span
          key={index}
          className={MENTION_PILL_CLASS}
          data-mention-ref={part.ref}
          data-slot="comment-thread-mention"
        >
          @{part.label}
        </span>
      ) : (
        <React.Fragment key={index}>{part.text}</React.Fragment>
      )
    );
  }

  return text.split(mentionPattern).map((part, index) =>
    index % 2 === 1 ? (
      <span
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Split parts of one immutable string.
        key={index}
        className={MENTION_PILL_CLASS}
        data-slot="comment-thread-mention"
      >
        {part}
      </span>
    ) : (
      part
    )
  );
}

function MessageActions({
  mine,
  onDelete,
  onEdit,
  onReact,
}: {
  mine: boolean;
  onDelete: () => void;
  onEdit: () => void;
  onReact: (emoji: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = React.useState(false);

  return (
    <div
      aria-label="Message actions"
      className={cn(
        'mt-1 max-w-full flex-wrap items-center gap-0.5 rounded-lg border bg-background p-0.5 shadow-xs sm:[@media(hover:hover)_and_(pointer:fine)]:absolute sm:[@media(hover:hover)_and_(pointer:fine)]:-top-3.5 sm:[@media(hover:hover)_and_(pointer:fine)]:right-2 sm:[@media(hover:hover)_and_(pointer:fine)]:z-10 sm:[@media(hover:hover)_and_(pointer:fine)]:mt-0 sm:[@media(hover:hover)_and_(pointer:fine)]:w-auto sm:[@media(hover:hover)_and_(pointer:fine)]:flex-nowrap sm:[@media(hover:hover)_and_(pointer:fine)]:shadow-sm sm:[@media(hover:hover)_and_(pointer:fine)]:transition-opacity sm:[@media(hover:hover)_and_(pointer:fine)]:duration-150 motion-reduce:transition-none',
        mine ? 'w-full' : 'w-fit',
        pickerOpen
          ? 'flex'
          : 'hidden group-focus-within/msg:flex sm:[@media(hover:hover)_and_(pointer:fine)]:pointer-events-none sm:[@media(hover:hover)_and_(pointer:fine)]:flex sm:[@media(hover:hover)_and_(pointer:fine)]:opacity-0 sm:[@media(hover:hover)_and_(pointer:fine)]:group-focus-within/msg:pointer-events-auto sm:[@media(hover:hover)_and_(pointer:fine)]:group-focus-within/msg:opacity-100 sm:[@media(hover:hover)_and_(pointer:fine)]:group-hover/msg:pointer-events-auto sm:[@media(hover:hover)_and_(pointer:fine)]:group-hover/msg:opacity-100'
      )}
      data-slot="comment-thread-actions"
      role="toolbar"
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          aria-label={`React with ${emoji}`}
          className={ACTION}
          type="button"
          onClick={() => onReact(emoji)}
        >
          {emoji}
        </button>
      ))}
      <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
        <PopoverTrigger
          aria-label="Add reaction"
          className={ACTION}
          type="button"
        >
          <SmilePlusIcon className="size-4" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-auto max-w-[calc(100vw-1.5rem)] p-1"
          sideOffset={6}
        >
          <CommentReactionPickerOptions
            className="grid grid-cols-4 sm:flex sm:flex-wrap"
            emojis={MORE_REACTIONS}
            itemClassName={ACTION}
            onSelect={(emoji) => {
              onReact(emoji);
              setPickerOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
      {mine && (
        <span className="ms-auto flex items-center gap-0.5">
          <span
            aria-hidden
            className="mx-0.5 hidden h-4 w-px bg-border sm:[@media(hover:hover)_and_(pointer:fine)]:block"
          />
          <button
            aria-label="Edit message"
            className={ACTION}
            type="button"
            onClick={onEdit}
          >
            <PencilIcon className="size-4 sm:[@media(hover:hover)_and_(pointer:fine)]:size-3.5" />
          </button>
          <button
            aria-label="Delete message"
            className={cn(ACTION, 'hover:text-destructive')}
            type="button"
            onClick={onDelete}
          >
            <TrashIcon className="size-4 sm:[@media(hover:hover)_and_(pointer:fine)]:size-3.5" />
          </button>
        </span>
      )}
    </div>
  );
}

function ReactionPills({
  reactions,
  onReact,
}: {
  reactions: readonly CommentThreadReaction[];
  onReact: (emoji: string) => void;
}) {
  return (
    <CommentReactionPills
      activeClassName="border-sky-500/50 bg-sky-500/10 text-sky-800 dark:border-sky-400/50 dark:bg-sky-400/15 dark:text-sky-200"
      className="mt-1"
      dataSlot="comment-thread-reactions"
      getAriaLabel={(reaction) => `${reaction.emoji} ${reaction.count}`}
      inactiveClassName="border-transparent bg-muted text-muted-foreground hover:border-border hover:bg-background"
      onToggle={onReact}
      pillClassName="h-6 px-2 [&>span:first-child]:text-[13px] [&>span:last-child]:font-medium"
      reactions={reactions}
    />
  );
}

function AttachmentChip({
  attachment,
}: {
  attachment: CommentThreadAttachment;
}) {
  const sheet = /\.(csv|xlsx?)$/i.test(attachment.name);
  const content = (
    <>
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-md text-white',
          sheet ? 'bg-emerald-600' : 'bg-zinc-600'
        )}
      >
        {sheet ? (
          <TableIcon className="size-4" />
        ) : (
          <FileTextIcon className="size-4" />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="min-w-0 text-xs font-medium text-foreground">
          <MiddleTruncate>{attachment.name}</MiddleTruncate>
        </span>
        <span className="text-xs text-muted-foreground">
          {attachment.size} · {sheet ? 'Spreadsheet' : 'File'}
        </span>
      </span>
      {attachment.url && (
        <DownloadIcon className="ms-1 size-3.5 shrink-0 text-muted-foreground" />
      )}
    </>
  );
  const chip =
    'mt-1.5 flex w-fit max-w-64 min-w-0 items-center gap-2 rounded-lg border bg-background py-1 ps-1 pe-3';

  return attachment.url ? (
    <a
      className={cn(chip, 'transition-colors hover:bg-muted/50')}
      data-slot="comment-thread-attachment"
      download={attachment.name}
      href={attachment.url}
    >
      {content}
    </a>
  ) : (
    <span className={chip} data-slot="comment-thread-attachment">
      {content}
    </span>
  );
}

type ComposingTextareaKey = Readonly<{
  isComposing?: boolean;
  key?: string;
  keyCode?: number;
}>;

const isComposingTextareaKey = (
  event: ComposingTextareaKey & Readonly<{ nativeEvent?: ComposingTextareaKey }>
): boolean =>
  Boolean(
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229 ||
    event.key === 'Process' ||
    event.nativeEvent?.key === 'Process'
  );

function EditComposer({
  initial,
  onCancel,
  onSave,
}: {
  initial: string;
  onCancel: () => void;
  onSave: (text: string) => void;
}) {
  const [value, setValue] = React.useState(initial);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const composingRef = React.useRef(false);

  React.useEffect(() => {
    const textarea = ref.current;

    if (!textarea) return;

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  const save = () => {
    const text = value.trim();

    if (text) onSave(text);
  };

  return (
    <div className="mt-1 overflow-hidden rounded-lg border bg-background transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      <textarea
        ref={ref}
        aria-label="Edit message"
        className="block [field-sizing:content] max-h-32 min-h-9 w-full resize-none bg-transparent px-2.5 py-2 text-base outline-none sm:text-sm"
        value={value}
        onBlur={() => {
          composingRef.current = false;
        }}
        onChange={(event) => setValue(event.target.value)}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onKeyDown={(event) => {
          if (isComposingTextareaKey(event) || composingRef.current) {
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.nativeEvent.stopPropagation();
            }
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            save();
          }
        }}
      />
      <div className="flex items-center gap-1.5 border-t bg-muted/30 px-2 py-1.5">
        <span className="me-auto truncate text-xs text-muted-foreground">
          <span className="max-sm:hidden">Esc to cancel · </span>Enter to save
        </span>
        <Button className="h-7" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          className="h-7"
          disabled={!value.trim()}
          size="sm"
          onClick={save}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

function MessageRow({
  avatarClassName,
  editing,
  grouped,
  mentioned,
  mentionPattern,
  message,
  onDelete,
  onEdit,
  onReact,
  onSave,
}: {
  avatarClassName: string;
  editing: boolean;
  grouped: boolean;
  mentioned: boolean;
  mentionPattern: RegExp;
  message: CommentThreadMessage;
  onDelete: () => void;
  onEdit: (editing: boolean) => void;
  onReact: (emoji: string) => void;
  onSave: (text: string) => void;
}) {
  return (
    <li
      className={cn(
        'group/msg relative flex flex-col rounded-lg px-2 transition-colors outline-none hover:bg-muted/50 focus-within:bg-muted/50 motion-reduce:transition-none',
        grouped ? 'py-0.5' : 'pt-1.5 pb-1',
        mentioned &&
          'bg-amber-400/10 before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-amber-500 hover:bg-amber-400/15 focus-within:bg-amber-400/15 dark:bg-amber-400/[0.07]'
      )}
      data-mentioned={mentioned ? 'true' : undefined}
      data-mine={message.mine ? 'true' : undefined}
      data-slot="comment-thread-message"
      // A tap focuses the row so touch devices can reach its actions.
      tabIndex={-1}
    >
      <div className="flex gap-2.5">
        {grouped ? (
          <span aria-hidden className="w-8 shrink-0" />
        ) : (
          <span
            className={cn(
              'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white',
              avatarClassName
            )}
          >
            {message.initials}
          </span>
        )}
        <div className="min-w-0 flex-1 text-sm">
          {!grouped && (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 font-semibold text-foreground">
                {message.author}
              </span>
              {message.role && (
                <span className="truncate rounded-[4px] bg-muted px-1 py-px text-xs leading-4 font-medium text-muted-foreground">
                  {message.role}
                </span>
              )}
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {message.timestamp}
              </span>
            </div>
          )}
          {editing ? (
            <EditComposer
              initial={message.text}
              onCancel={() => onEdit(false)}
              onSave={onSave}
            />
          ) : (
            (message.parts?.length || message.text) && (
              <p className="leading-5 break-words whitespace-pre-wrap text-foreground">
                <MessageText
                  mentionPattern={mentionPattern}
                  parts={message.parts}
                  text={message.text}
                />
                {message.edited && (
                  <span className="ms-1 text-xs text-muted-foreground">
                    (edited)
                  </span>
                )}
              </p>
            )
          )}
          {message.attachments.map((attachment) => (
            <AttachmentChip
              key={attachment.url ?? attachment.name}
              attachment={attachment}
            />
          ))}
          <ReactionPills reactions={message.reactions} onReact={onReact} />
        </div>
      </div>
      {!editing && (
        <MessageActions
          mine={Boolean(message.mine)}
          onDelete={onDelete}
          onEdit={() => onEdit(true)}
          onReact={onReact}
        />
      )}
    </li>
  );
}

export function CommentThread({
  avatarTones,
  className,
  composer,
  mentionHandle,
  messages,
  participants,
  renderMessage,
  resolved = false,
  title,
  onMessagesChange,
  onResolvedChange,
  ...props
}: CommentThreadProps) {
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const mentionPattern = React.useMemo(() => {
    const names = [...new Set(participants)]
      .filter((name) => name.trim().length > 0)
      .sort((a, b) => b.length - a.length)
      .map((name) => `@${escapeRegExp(name)}`);

    return new RegExp(`(${[...names, '@[A-Z][a-z]+'].join('|')})`);
  }, [participants]);
  const { contentRef, hasTopOverflow, scrollerRef } = useBottomPin({
    pinTrigger: messages.length,
  });

  React.useEffect(() => {
    const content = contentRef.current;

    if (!content) return undefined;

    let rafId = 0;

    const onFocusIn = (event: FocusEvent) => {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              '[data-slot="comment-thread-message"]'
            )
          : null;

      if (!row || !content.contains(row)) return;

      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        if (row.isConnected && row.contains(document.activeElement)) {
          row.scrollIntoView({ block: 'nearest' });
        }
      });
    };

    content.addEventListener('focusin', onFocusIn);

    return () => {
      window.cancelAnimationFrame(rafId);
      content.removeEventListener('focusin', onFocusIn);
    };
  }, [contentRef]);

  const updateMessage = (
    id: string,
    update: (message: CommentThreadMessage) => CommentThreadMessage
  ) =>
    onMessagesChange(
      messages.map((message) => (message.id === id ? update(message) : message))
    );

  return (
    <section
      className={cn(
        'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background',
        className
      )}
      data-slot="comment-thread"
      {...props}
    >
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
        <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
        <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
          {messages.length} {messages.length === 1 ? 'comment' : 'comments'}
        </span>
        {participants && participants.length > 0 && (
          <span aria-hidden className="ms-auto hidden -space-x-1 sm:flex">
            {participants.map((name) => (
              <span
                key={name}
                className={cn(
                  'flex size-6 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 ring-background',
                  avatarTone(name, avatarTones)
                )}
                title={name}
              >
                {name[0]}
              </span>
            ))}
          </span>
        )}
        <span
          className={cn(
            'ms-auto shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
            participants?.length && 'sm:ms-1',
            onResolvedChange && !resolved && 'hidden sm:inline-flex',
            resolved
              ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
              : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
          )}
          data-slot="comment-thread-status"
        >
          {resolved ? 'Resolved' : 'Open'}
        </span>
        {onResolvedChange && (
          <Button
            aria-pressed={resolved}
            className={cn(
              'h-7 shrink-0 gap-1 px-2 text-xs',
              !resolved && 'ms-auto sm:ms-0'
            )}
            size="sm"
            variant="outline"
            onClick={() => onResolvedChange(!resolved)}
          >
            {resolved ? (
              <RotateCcwIcon className="size-3.5" />
            ) : (
              <CheckIcon className="size-3.5" />
            )}
            {resolved ? 'Reopen' : 'Resolve'}
          </Button>
        )}
      </header>
      <div
        ref={scrollerRef}
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 pt-4 pb-2',
          hasTopOverflow &&
            '[mask-image:linear-gradient(to_bottom,transparent,black_1.25rem)] pt-5'
        )}
        data-scrolled-top={hasTopOverflow ? 'true' : undefined}
        data-slot="comment-thread-messages"
      >
        <ol ref={contentRef} className="mt-auto flex flex-col gap-1">
          {messages.map((message, index) => {
            const custom = renderMessage?.(message);

            if (custom !== null && custom !== undefined) {
              return <React.Fragment key={message.id}>{custom}</React.Fragment>;
            }

            return (
              <MessageRow
                key={message.id}
                avatarClassName={avatarTone(message.author, avatarTones)}
                editing={editingId === message.id}
                grouped={messages[index - 1]?.author === message.author}
                mentioned={
                  mentionHandle
                    ? Boolean(
                        message.parts?.some(
                          (part) =>
                            part.type === 'mention' &&
                            (`@${part.label}` === mentionHandle ||
                              `@${part.label}`.startsWith(`${mentionHandle} `))
                        )
                      ) || message.text.includes(mentionHandle)
                    : false
                }
                mentionPattern={mentionPattern}
                message={message}
                onDelete={() =>
                  onMessagesChange(
                    messages.filter((entry) => entry.id !== message.id)
                  )
                }
                onEdit={(editing) => setEditingId(editing ? message.id : null)}
                onReact={(emoji) =>
                  updateMessage(message.id, (current) => ({
                    ...current,
                    reactions: toggleCommentReaction(current.reactions, emoji),
                  }))
                }
                onSave={(text) => {
                  updateMessage(message.id, (current) => ({
                    ...current,
                    edited: current.edited || text !== current.text,
                    parts: undefined,
                    text,
                  }));
                  setEditingId(null);
                }}
              />
            );
          })}
        </ol>
      </div>
      {composer && (
        <div className="shrink-0 border-t bg-muted/20 p-2.5 sm:p-3">
          {composer}
        </div>
      )}
    </section>
  );
}
