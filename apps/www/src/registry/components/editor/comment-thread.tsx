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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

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

export type CommentThreadMessage = Readonly<{
  attachments: readonly CommentThreadAttachment[];
  author: string;
  edited?: boolean;
  id: string;
  initials: string;
  mine?: boolean;
  reactions: readonly CommentThreadReaction[];
  role?: string;
  text: string;
  timestamp: string;
}>;

export type CommentThreadProps = Omit<
  React.ComponentProps<'section'>,
  'children' | 'title'
> & {
  /** Rows rendered after the messages, such as an agent suggestion `<li>`. */
  afterMessages?: React.ReactNode;
  /** Avatar background classes keyed by author name. */
  avatarTones?: Readonly<Record<string, string>>;
  /** Reply box rendered below the messages, such as `<CommentEditor>`. */
  composer?: React.ReactNode;
  /** Highlights messages that mention the viewer, such as `'@Maya'`. */
  mentionHandle?: string;
  messages: readonly CommentThreadMessage[];
  participants?: readonly string[];
  resolved?: boolean;
  title: string;
  onMessagesChange: (messages: readonly CommentThreadMessage[]) => void;
  onResolvedChange?: (resolved: boolean) => void;
};

const QUICK_REACTIONS = ['👍', '✅', '👀', '🔥'] as const;
const MORE_REACTIONS = ['👍', '❤️', '👀', '🎉', '😂', '🚀', '✅', '🔥'];

const AVATAR_PALETTE = [
  'bg-violet-600',
  'bg-sky-700',
  'bg-emerald-600',
  'bg-rose-600',
  'bg-amber-600',
  'bg-indigo-600',
];

const ACTION =
  'flex size-7 cursor-pointer items-center justify-center rounded-md text-sm leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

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

/** Keeps the list on its latest message until the user scrolls up. */
function useBottomPin(count: number) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLOListElement>(null);
  const pinRef = React.useRef<(force: boolean) => void>(() => {});
  const countRef = React.useRef(count);
  const [hasTopOverflow, setHasTopOverflow] = React.useState(false);

  React.useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;

    if (!scroller || !content) return undefined;

    let pinned = true;
    let lastScrollTop = 0;

    const syncTopOverflow = () => {
      setHasTopOverflow(scroller.scrollTop > 2);
    };

    const pin = (force: boolean) => {
      if (force) pinned = true;
      if (pinned) {
        scroller.scrollTop = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
      }
      syncTopOverflow();
    };

    const onScroll = () => {
      const atBottom =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 12;

      if (atBottom) {
        pinned = true;
      } else if (scroller.scrollTop < lastScrollTop) {
        pinned = false;
      }

      lastScrollTop = scroller.scrollTop;
      syncTopOverflow();
    };

    // The composer may mount lazily and grow; both boxes can move the bottom.
    const resize = new ResizeObserver(() => pin(false));
    resize.observe(scroller);
    resize.observe(content);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    pinRef.current = pin;
    pin(true);

    return () => {
      resize.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, []);

  React.useEffect(() => {
    if (count > countRef.current) pinRef.current(true);
    countRef.current = count;
  }, [count]);

  return { contentRef, hasTopOverflow, scrollerRef };
}

function MessageText({ text }: { text: string }) {
  return text.split(/(@[A-Z][a-z]+)/).map((part, index) =>
    index % 2 === 1 ? (
      <span
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Split parts of one immutable string.
        key={index}
        className="rounded-[4px] bg-sky-500/15 px-0.5 font-medium text-sky-700 dark:text-sky-300"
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
        'absolute top-1 right-2 z-10 flex items-center gap-px rounded-lg border bg-background p-0.5 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-none [@media(hover:none)]:group-focus-within/msg:pointer-events-auto',
        pickerOpen && 'pointer-events-auto opacity-100'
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
        <PopoverTrigger asChild>
          <button aria-label="Add reaction" className={ACTION} type="button">
            <SmilePlusIcon className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="flex w-auto flex-wrap gap-px p-1"
          sideOffset={6}
        >
          {MORE_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              aria-label={`React with ${emoji}`}
              className={ACTION}
              type="button"
              onClick={() => {
                onReact(emoji);
                setPickerOpen(false);
              }}
            >
              {emoji}
            </button>
          ))}
        </PopoverContent>
      </Popover>
      {mine && (
        <>
          <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
          <button
            aria-label="Edit message"
            className={ACTION}
            type="button"
            onClick={onEdit}
          >
            <PencilIcon className="size-3.5" />
          </button>
          <button
            aria-label="Delete message"
            className={cn(ACTION, 'hover:text-destructive')}
            type="button"
            onClick={onDelete}
          >
            <TrashIcon className="size-3.5" />
          </button>
        </>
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
  if (reactions.length === 0) return null;

  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-1"
      data-slot="comment-thread-reactions"
    >
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          aria-label={`${reaction.emoji} ${reaction.count}`}
          aria-pressed={reaction.mine}
          className={cn(
            'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs leading-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            reaction.mine
              ? 'border-sky-500/50 bg-sky-500/10 text-sky-800 dark:border-sky-400/50 dark:bg-sky-400/15 dark:text-sky-200'
              : 'border-transparent bg-muted text-muted-foreground hover:border-border hover:bg-background'
          )}
          type="button"
          onClick={() => onReact(reaction.emoji)}
        >
          <span className="text-[13px]">{reaction.emoji}</span>
          <span className="font-medium tabular-nums">{reaction.count}</span>
        </button>
      ))}
    </div>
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
    <div className="mt-1 overflow-hidden rounded-lg border bg-background focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/20">
      <textarea
        ref={ref}
        aria-label="Edit message"
        className="block [field-sizing:content] max-h-32 min-h-9 w-full resize-none bg-transparent px-2.5 py-2 text-base outline-none sm:text-sm"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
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
  message: CommentThreadMessage;
  onDelete: () => void;
  onEdit: (editing: boolean) => void;
  onReact: (emoji: string) => void;
  onSave: (text: string) => void;
}) {
  return (
    <li
      className={cn(
        'group/msg relative flex gap-2.5 rounded-lg px-2 transition-colors outline-none hover:bg-muted/50 focus-within:bg-muted/50',
        grouped ? 'py-0.5' : 'pt-1.5 pb-1',
        mentioned &&
          'bg-amber-400/10 before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-amber-500 hover:bg-amber-400/15 dark:bg-amber-400/[0.07]'
      )}
      data-mentioned={mentioned ? 'true' : undefined}
      data-mine={message.mine ? 'true' : undefined}
      data-slot="comment-thread-message"
      // A tap focuses the row so touch devices can reach its actions.
      tabIndex={-1}
    >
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
          message.text && (
            <p className="leading-5 break-words whitespace-pre-wrap text-foreground">
              <MessageText text={message.text} />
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
  afterMessages,
  avatarTones,
  className,
  composer,
  mentionHandle,
  messages,
  participants,
  resolved = false,
  title,
  onMessagesChange,
  onResolvedChange,
  ...props
}: CommentThreadProps) {
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const { contentRef, hasTopOverflow, scrollerRef } = useBottomPin(
    messages.length
  );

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
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2.5 sm:px-4">
        <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
        <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
          {messages.length} {messages.length === 1 ? 'reply' : 'replies'}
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
            className="h-7 shrink-0 gap-1 px-2 text-xs"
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
          'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 pt-3 pb-2',
          hasTopOverflow &&
            '[mask-image:linear-gradient(to_bottom,transparent,black_1.25rem)] pt-4'
        )}
        data-scrolled-top={hasTopOverflow ? 'true' : undefined}
        data-slot="comment-thread-messages"
      >
        <ol ref={contentRef} className="mt-auto flex flex-col gap-1">
          {messages.map((message, index) => (
            <MessageRow
              key={message.id}
              avatarClassName={avatarTone(message.author, avatarTones)}
              editing={editingId === message.id}
              grouped={messages[index - 1]?.author === message.author}
              mentioned={
                mentionHandle ? message.text.includes(mentionHandle) : false
              }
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
                  text,
                }));
                setEditingId(null);
              }}
            />
          ))}
          {afterMessages}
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
