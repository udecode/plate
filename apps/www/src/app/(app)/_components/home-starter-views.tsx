'use client';

import {
  CheckIcon,
  DownloadIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  MessageSquareIcon,
  PencilIcon,
  QuoteIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  TrashIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import type { Value } from 'platejs';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { CommentSubmitPayload } from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import type { MentionContextSource } from '@/registry/components/editor/mention';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import type {
  PromptCommand,
  PromptContextSource,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import {
  HOME_BASIC_VALUE,
  HOME_COMMENT_THREAD,
  HOME_MARKDOWN_DOC,
  HOME_MSA,
  HOME_MSA_EXCERPT,
  HOME_PROMPT,
  HOME_PROMPT_DIFF,
  HOME_PROMPT_DRAFT,
  HOME_PROMPT_MESSAGES,
  type HomeReaction,
  type HomeThreadMessage,
} from './home-content';

function EditorSkeleton() {
  return (
    <div
      aria-hidden
      className="size-full min-h-40 animate-pulse bg-muted/40 motion-reduce:animate-none"
    />
  );
}

const LazyMarkdownEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-markdown/components/editor/markdown-editor').then(
      (mod) => mod.MarkdownEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyPromptComposer = dynamic(
  () =>
    import('@/registry/blocks/editor-prompt/components/editor/prompt-composer').then(
      (mod) => mod.PromptComposer
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyCommentEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-comment/components/editor/comment-editor').then(
      (mod) => mod.CommentEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const LazyBasicEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-basic/components/editor/rich-text-editor').then(
      (mod) => mod.RichTextEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

const CANVAS = 'bg-muted/40 dark:bg-muted/15';

const LEGAL_SERIF =
  'font-[Iowan_Old_Style,Palatino_Linotype,Palatino,Georgia,serif]';

function PanelLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </p>
  );
}

function ClauseExcerpt({
  highlight,
  redline = 'pending',
}: {
  highlight?: boolean;
  redline?: Redline;
}) {
  const highlighted =
    highlight && 'rounded-sm bg-amber-300/40 dark:bg-amber-400/20';

  return (
    <p className={cn('text-[13px] leading-6 text-pretty', LEGAL_SERIF)}>
      <strong className="font-semibold">8.2 Liability cap.</strong> Each
      party&apos;s aggregate liability will not exceed{' '}
      {redline === 'pending' ? (
        <>
          <span className="text-red-700 line-through decoration-red-600/70 dark:text-red-400">
            {HOME_MSA.cap.before}
          </span>{' '}
          <span
            className={cn(
              'text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400',
              highlighted
            )}
          >
            {HOME_MSA.cap.after}
          </span>
        </>
      ) : (
        <span className={cn(highlighted)}>
          {redline === 'accepted' ? HOME_MSA.cap.after : HOME_MSA.cap.before}
        </span>
      )}
      .
    </p>
  );
}

const PROMPT_CONTRACT_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'files',
    items: [
      {
        description: 'Master Services Agreement redline v4',
        label: 'msa-v4.docx',
        ref: 'file:msa-v4.docx',
      },
      {
        description: 'Data Processing Addendum & breach notice',
        label: 'dpa-exhibit-c.pdf',
        ref: 'file:dpa-exhibit-c.pdf',
      },
      {
        description: 'SOC 2 Type II IR-4 breach control',
        label: 'soc2-type2-2026.pdf',
        ref: 'file:soc2-type2-2026.pdf',
      },
    ],
    label: 'Contracts',
  },
  {
    id: 'playbooks',
    items: [
      {
        description: 'Fallback liability & super-cap rules',
        label: 'playbooks/liability.md',
        ref: 'doc:playbooks/liability.md',
      },
    ],
    label: 'Playbooks',
  },
];

const PROMPT_CONTRACT_COMMANDS: readonly PromptCommand[] = [
  {
    description: 'Draft a tracked redline against fallback playbook terms',
    label: 'redline',
    name: 'redline',
    onRun: ({ insertText }) =>
      insertText('Draft a tracked redline against fallback terms for: '),
  },
  {
    description: 'List material deviations from the standard playbook',
    label: 'deviations',
    name: 'deviations',
    onRun: ({ insertText }) =>
      insertText('Summarize every material deviation from playbook in: '),
  },
  {
    description: 'Check breach notice timing against SOC 2 controls',
    label: 'breach-check',
    name: 'breach-check',
    onRun: ({ insertText }) =>
      insertText('Check breach notice windows against SOC 2 IR-4 in: '),
  },
];

const PROMPT_CONTRACT_SKILLS: readonly PromptSkill[] = [
  {
    description: 'Verify clauses against SOC 2 and DPA controls',
    label: 'compliance',
    name: 'compliance',
  },
  {
    description: 'Propose balanced fallback language for General Counsel',
    label: 'redline',
    name: 'redline',
  },
  {
    description: 'Summarize deal risks for CFO sign-off',
    label: 'deal-desk',
    name: 'deal-desk',
  },
];

function observePromptPin(chat: HTMLElement) {
  let pinned = true;
  let lastScrollTop = 0;
  let resize: ResizeObserver | null = null;
  let observed: HTMLElement | null = null;

  const onScroll = () => {
    if (!observed) return;

    const atBottom =
      observed.scrollHeight - observed.scrollTop - observed.clientHeight < 12;

    if (atBottom) {
      pinned = true;
    } else if (observed.scrollTop < lastScrollTop) {
      pinned = false;
    }

    lastScrollTop = observed.scrollTop;
  };

  const pin = () => {
    if (!observed || !pinned) return;

    observed.scrollTop = observed.scrollHeight;
    lastScrollTop = observed.scrollTop;
  };

  const attach = () => {
    const messages = chat.querySelector<HTMLElement>(
      '[data-slot="prompt-messages"]'
    );

    if (!messages) return false;

    observed = messages;
    messages.addEventListener('scroll', onScroll, { passive: true });
    resize = new ResizeObserver(pin);
    resize.observe(messages);
    pin();

    return true;
  };

  const observer = attach()
    ? null
    : new MutationObserver(() => {
        if (attach()) observer?.disconnect();
      });

  observer?.observe(chat, { childList: true, subtree: true });

  return () => {
    observer?.disconnect();
    resize?.disconnect();
    observed?.removeEventListener('scroll', onScroll);
  };
}

export function HomePromptView() {
  const [files] = React.useState(() => [
    new File([HOME_PROMPT_DIFF], HOME_PROMPT.attachment, {
      type: 'application/json',
    }),
  ]);
  const chatRef = React.useRef<HTMLDivElement>(null);

  // The composer loads lazily and grows as its draft hydrates; keep the
  // conversation pinned to its latest reply until the user scrolls up.
  React.useEffect(() => {
    const chat = chatRef.current;

    if (!chat) return undefined;

    return observePromptPin(chat);
  }, []);

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'grid grid-rows-[minmax(0,1fr)] overflow-hidden lg:h-[max(30rem,calc(100dvh-var(--header-height)-16.875rem-var(--home-stage-footer,0px)))] lg:grid-cols-[minmax(0,1fr)_21rem]',
        CANVAS
      )}
    >
      <div
        ref={chatRef}
        className="flex min-h-0 min-w-0 flex-col justify-end overflow-hidden px-3 py-3 sm:px-8 sm:py-5"
      >
        <LazyPromptComposer
          className="flex min-h-0 max-w-[44rem] flex-1 flex-col justify-end [&_[data-slot=prompt-messages]]:min-h-0 [&_[data-slot=prompt-messages]]:overflow-y-auto [&_[data-slot=prompt-messages]]:overscroll-contain [&_[data-slot=prompt-messages]]:[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem)] [&_[data-slot=prompt-messages]]:pt-3 [&_[data-slot=prompt-messages]]:pb-1"
          commands={PROMPT_CONTRACT_COMMANDS}
          initialFiles={files}
          initialMessages={HOME_PROMPT_MESSAGES}
          initialValue={HOME_PROMPT_DRAFT}
          skills={PROMPT_CONTRACT_SKILLS}
          sources={PROMPT_CONTRACT_SOURCES}
          suggestions={HOME_PROMPT.suggestions}
        />
      </div>
      <aside
        aria-label="Prompt context"
        className="hidden min-h-0 min-w-0 flex-col gap-2.5 overflow-y-auto border-l bg-background p-3.5 lg:flex"
      >
        <PanelLabel>In context</PanelLabel>
        <section className="rounded-lg border">
          <header className="flex items-center gap-2 border-b px-3 py-1.5 text-xs font-medium">
            <FileTextIcon className="size-3.5 text-muted-foreground" />@
            {HOME_PROMPT.file.label}
            <span className="ml-auto font-normal text-muted-foreground">
              Section 8.2
            </span>
          </header>
          <div className="px-3 py-2">
            <ClauseExcerpt />
          </div>
        </section>
        <section className="rounded-lg border">
          <header className="flex items-center gap-2 border-b px-3 py-1.5 text-xs font-medium">
            <QuoteIcon className="size-3.5 text-muted-foreground" />
            Cited reply
          </header>
          <p className="border-l-2 border-foreground/30 px-3 py-2 text-[13px] leading-5 text-muted-foreground">
            {HOME_PROMPT.citeText}
          </p>
        </section>
        <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border">
          <header className="flex items-center gap-2 border-b px-3 py-1.5 font-mono text-xs font-medium">
            {HOME_PROMPT.attachment}
          </header>
          <pre className="min-h-0 overflow-auto bg-muted/40 px-3 py-2 font-mono text-xs leading-[1.55] text-foreground/90">
            {HOME_PROMPT_DIFF}
          </pre>
        </section>
        <p className="text-xs leading-5 text-pretty text-muted-foreground">
          <span className="font-mono text-foreground">
            ${HOME_PROMPT.skill}
          </span>{' '}
          runs your own review skill. Type @ for files, / for commands, or paste
          a long log to attach it.
        </p>
      </aside>
    </div>
  );
}

export function HomeMarkdownView() {
  const [markdown, setMarkdown] = React.useState(HOME_MARKDOWN_DOC);

  return (
    <LazyMarkdownEditor
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'rounded-none border-0 [mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)] shadow-none [&_[data-editor=true]]:px-[max(1.5rem,calc(50%-24rem))] [&_[data-editor=true]]:pt-5 [&_[data-editor=true]>:first-child]:mt-0 [&_textarea]:px-[max(1.5rem,calc(50%-24rem))]'
      )}
      value={markdown}
      onChange={setMarkdown}
    />
  );
}

type Redline = 'accepted' | 'dismissed' | 'pending';

type ThreadAttachment = HomeThreadMessage['attachments'][number] &
  Readonly<{ url?: string }>;

type ThreadMessage = Omit<HomeThreadMessage, 'attachments'> &
  Readonly<{ attachments: readonly ThreadAttachment[]; kind: 'message' }>;

type ThreadItem = Readonly<{ id: string; kind: 'redline' }> | ThreadMessage;

const ME = { author: 'Maya Chen', initials: 'MC', role: 'General Counsel' };

const AVATAR_TONE: Readonly<Record<string, string>> = {
  'Ana Ruiz': 'bg-emerald-600',
  'Devon Brooks': 'bg-sky-700',
  'Maya Chen': 'bg-violet-600',
};

const QUICK_REACTIONS = ['👍', '✅', '👀', '🔥'] as const;
const MORE_REACTIONS = ['👍', '❤️', '👀', '🎉', '😂', '🚀', '✅', '🔥'];

const THREAD_MENTIONS: readonly MentionContextSource[] = [
  {
    id: 'people',
    items: [
      { description: 'Deal Desk', label: 'Devon Brooks', ref: 'devon' },
      { description: 'CFO', label: 'Ana Ruiz', ref: 'ana' },
      { description: 'Agent', label: 'Agent', ref: 'ai' },
    ],
    label: 'People',
  },
];

const INITIAL_THREAD: readonly ThreadItem[] = [
  ...HOME_COMMENT_THREAD.map((message): ThreadMessage => ({
    ...message,
    kind: 'message',
  })),
  { id: 'ai-redline', kind: 'redline' },
];

const ACTION =
  'flex size-7 cursor-pointer items-center justify-center rounded-md text-sm leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

const toggleReaction = (
  reactions: readonly HomeReaction[],
  emoji: string
): readonly HomeReaction[] => {
  const current = reactions.find((reaction) => reaction.emoji === emoji);

  if (!current) return [...reactions, { count: 1, emoji, mine: true }];

  const count = current.count + (current.mine ? -1 : 1);

  if (count === 0) {
    return reactions.filter((reaction) => reaction.emoji !== emoji);
  }

  return reactions.map((reaction) =>
    reaction.emoji === emoji ? { count, emoji, mine: !current.mine } : reaction
  );
};

const formatSize = (bytes: number) =>
  `${Math.max(1, Math.round(bytes / 1024))} KB`;

function MessageText({ text }: { text: string }) {
  return text.split(/(@[A-Z][a-z]+)/).map((part, index) =>
    index % 2 === 1 ? (
      <span
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Split parts of one immutable string.
        key={index}
        className="rounded-[4px] bg-sky-500/15 px-0.5 font-medium text-sky-700 dark:text-sky-300"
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
        'absolute top-1 right-2 z-10 flex items-center gap-px rounded-lg border bg-background p-0.5 opacity-0 shadow-sm transition-opacity duration-100 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-none [@media(hover:none)]:group-focus-within/msg:pointer-events-auto',
        pickerOpen && 'pointer-events-auto opacity-100'
      )}
      data-slot="home-comment-actions"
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
          className="flex w-auto gap-px p-1"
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
  reactions: readonly HomeReaction[];
  onReact: (emoji: string) => void;
}) {
  if (reactions.length === 0) return null;

  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-1"
      data-slot="home-comment-reactions"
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

function AttachmentChip({ attachment }: { attachment: ThreadAttachment }) {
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
          <FileSpreadsheetIcon className="size-4" />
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
    'mt-1.5 flex w-fit max-w-64 items-center gap-2 rounded-lg border bg-background py-1 ps-1 pe-3';

  return attachment.url ? (
    <a
      className={cn(chip, 'transition-colors hover:bg-muted/50')}
      download={attachment.name}
      href={attachment.url}
    >
      {content}
    </a>
  ) : (
    <span className={chip}>{content}</span>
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
        className="block [field-sizing:content] max-h-32 min-h-9 w-full resize-none bg-transparent px-2.5 py-2 text-sm outline-none"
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
        <span className="me-auto text-xs text-muted-foreground">
          Esc to cancel · Enter to save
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
  editing,
  grouped,
  message,
  onDelete,
  onEdit,
  onReact,
  onSave,
}: {
  editing: boolean;
  grouped: boolean;
  message: ThreadMessage;
  onDelete: () => void;
  onEdit: (editing: boolean) => void;
  onReact: (emoji: string) => void;
  onSave: (text: string) => void;
}) {
  const mentionsMe = message.text.includes('@Maya');

  return (
    <li
      className={cn(
        'group/msg relative flex gap-2.5 rounded-lg px-2 transition-colors hover:bg-muted/50 focus-within:bg-muted/50',
        grouped ? 'py-0.5' : 'pt-1.5 pb-1',
        mentionsMe &&
          'bg-amber-400/10 before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-amber-500 hover:bg-amber-400/15 dark:bg-amber-400/[0.07]'
      )}
      data-mine={message.mine ? 'true' : undefined}
      data-slot="home-comment-message"
    >
      {grouped ? (
        <span aria-hidden className="w-8 shrink-0" />
      ) : (
        <span
          className={cn(
            'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white',
            AVATAR_TONE[message.author] ?? 'bg-zinc-700'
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
            <span className="truncate rounded-[4px] bg-muted px-1 py-px text-xs leading-4 font-medium text-muted-foreground">
              {message.role}
            </span>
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
            <p className="leading-5 whitespace-pre-wrap text-foreground">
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

const REDLINE_STATUS: Readonly<
  Record<Redline, Readonly<{ className: string; label: string }>>
> = {
  accepted: {
    className:
      'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
    label: 'Accepted',
  },
  dismissed: {
    className: 'bg-muted text-muted-foreground',
    label: 'Dismissed',
  },
  pending: {
    className:
      'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
    label: 'Needs review',
  },
};

function RedlineMessage({
  status,
  onChange,
}: {
  status: Redline;
  onChange: (status: Redline) => void;
}) {
  const badge = REDLINE_STATUS[status];

  return (
    <li
      className="relative flex gap-2.5 rounded-lg px-2 pt-1.5 pb-1"
      data-slot="home-comment-redline"
      data-status={status}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center text-foreground"
      >
        <PlateAiIcon
          blink
          className="size-6"
          state={
            status === 'accepted'
              ? 'done'
              : status === 'dismissed'
                ? 'idle'
                : 'confirm'
          }
        />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 font-semibold text-foreground">Agent</span>
          <span className="rounded-[4px] bg-muted px-1 py-px text-xs leading-4 font-medium text-muted-foreground">
            App
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            Just now
          </span>
          <span
            className={cn(
              'ml-auto shrink-0 rounded-full px-2 py-px text-xs leading-4 font-medium',
              badge.className
            )}
            data-slot="home-comment-redline-status"
          >
            {badge.label}
          </span>
        </div>
        <div className="mt-1 overflow-hidden rounded-lg border bg-background">
          <p className="border-s-2 border-amber-500/60 px-3 py-2 text-[13px] leading-5 dark:border-amber-400/50">
            <span
              className={cn(
                status !== 'dismissed' &&
                  'text-red-700 line-through decoration-red-600/70 dark:text-red-400'
              )}
            >
              {HOME_MSA.cap.before}
            </span>{' '}
            {status !== 'dismissed' && (
              <span
                className={cn(
                  status === 'pending' &&
                    'text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400',
                  status === 'accepted' &&
                    'font-medium text-emerald-700 dark:text-emerald-400'
                )}
              >
                12 months of fees
              </span>
            )}
            <span className="text-muted-foreground">
              , per{' '}
              <span className="font-mono text-xs">playbooks/liability.md</span>
            </span>
          </p>
          <div className="flex flex-wrap items-center gap-1.5 border-t bg-muted/30 px-2 py-1.5">
            {status === 'pending' ? (
              <>
                <Button
                  className="h-7 gap-1"
                  size="sm"
                  onClick={() => onChange('accepted')}
                >
                  <CheckIcon className="size-3.5" />
                  Accept
                </Button>
                <Button
                  className="h-7"
                  size="sm"
                  variant="ghost"
                  onClick={() => onChange('dismissed')}
                >
                  Dismiss
                </Button>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                  <span className="max-sm:hidden">Applies to </span>§8.2
                </span>
              </>
            ) : (
              <>
                <span className="truncate ps-1 text-xs text-muted-foreground">
                  {status === 'accepted'
                    ? 'Maya Chen applied the redline to §8.2'
                    : 'Maya Chen kept the original cap'}
                </span>
                <Button
                  className="ms-auto h-7 gap-1"
                  size="sm"
                  variant="ghost"
                  onClick={() => onChange('pending')}
                >
                  <RotateCcwIcon className="size-3.5" />
                  Undo
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

const CLAUSE = cn('text-[13px] leading-6 text-pretty', LEGAL_SERIF);

function MsaDocument({
  redline,
  resolved,
}: {
  redline: Redline;
  resolved: boolean;
}) {
  const pending = redline === 'pending';

  return (
    <section className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-xl border bg-background">
      <header className="flex items-center justify-between gap-3 border-b px-5 py-3">
        <div className="min-w-0">
          <p className={cn('truncate text-[15px] font-semibold', LEGAL_SERIF)}>
            {HOME_MSA.title}
          </p>
          <p className="text-xs text-pretty text-muted-foreground">
            {HOME_MSA.parties}
          </p>
        </div>
        <span className="shrink-0 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs text-muted-foreground">
          v4 · redline
        </span>
      </header>
      <div className="max-h-52 min-h-0 flex-1 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)] px-5 pt-4 pb-8 lg:max-h-none">
        {HOME_MSA_EXCERPT.map((section, sectionIndex) => (
          <div key={section.heading} className="flex flex-col gap-2.5 pb-5">
            <p className="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              {section.heading}
            </p>
            {section.clauses.map(([label, clause]) => (
              <p key={label} className={CLAUSE}>
                <strong className="font-semibold">{label}</strong> {clause}
              </p>
            ))}
            {sectionIndex === 0 && (
              <>
                <ClauseExcerpt highlight={!resolved} redline={redline} />
                <p className={CLAUSE}>
                  <strong className="font-semibold">
                    8.3 Excluded claims.
                  </strong>{' '}
                  The cap does not apply to breach of Section 9, which is
                  subject to a super-cap of two times (2x) that amount.
                </p>
              </>
            )}
          </div>
        ))}
      </div>
      <footer className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground sm:px-5">
        <span className="inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
          <span
            className={cn(
              'size-1.5 rounded-full',
              pending || !resolved ? 'bg-amber-500' : 'bg-emerald-500'
            )}
          />
          {pending || !resolved ? 'In review' : 'Ready to sign'}
        </span>
        <span aria-hidden="true" className="shrink-0">
          ·
        </span>
        <span className="min-w-0 truncate">
          {pending ? '1 tracked change' : 'No tracked changes'} ·{' '}
          {resolved ? 'Thread resolved' : '1 open thread'}
        </span>
        <span className="ms-auto hidden shrink-0 whitespace-nowrap tabular-nums sm:inline">
          Effective Jan 15, 2027
        </span>
      </footer>
    </section>
  );
}

export function HomeCommentView() {
  const [items, setItems] =
    React.useState<readonly ThreadItem[]>(INITIAL_THREAD);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [redline, setRedline] = React.useState<Redline>('pending');
  const [resolved, setResolved] = React.useState(false);
  const listRef = React.useRef<HTMLOListElement>(null);

  // A thread reads from its latest reply, like any chat.
  React.useEffect(() => {
    const list = listRef.current;

    if (list) list.scrollTop = list.scrollHeight;
  }, [items.length]);

  const updateMessage = (
    id: string,
    update: (message: ThreadMessage) => ThreadMessage
  ) =>
    setItems((current) =>
      current.map((item) =>
        item.kind === 'message' && item.id === id ? update(item) : item
      )
    );

  const handleSubmit = (payload: CommentSubmitPayload) => {
    setItems((current) => [
      ...current,
      {
        ...ME,
        attachments: payload.attachments.map((file) => ({
          name: file.name,
          size: formatSize(file.size),
          url: URL.createObjectURL(file),
        })),
        id: `c-${Date.now()}`,
        kind: 'message',
        mine: true,
        reactions: [],
        text: payload.text,
        timestamp: 'Just now',
      },
    ]);
  };

  const replies = items.filter((item) => item.kind === 'message').length;

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'flex flex-col gap-4 overflow-y-auto overscroll-contain p-3 sm:p-6 lg:grid lg:h-[max(30rem,calc(100dvh-var(--header-height)-16.875rem))] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-6 lg:overflow-hidden lg:p-8',
        CANVAS
      )}
    >
      <MsaDocument redline={redline} resolved={resolved} />

      <section
        className="flex min-h-[28rem] min-w-0 shrink-0 flex-col overflow-hidden rounded-xl border bg-background lg:min-h-0"
        data-slot="home-comment-thread"
      >
        <header className="flex items-center gap-2 border-b px-4 py-2.5">
          <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold">
            8.2 Liability cap
          </span>
          <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
            {replies} {replies === 1 ? 'reply' : 'replies'}
          </span>
          <span aria-hidden className="ms-auto hidden -space-x-1 sm:flex">
            {['Maya Chen', 'Devon Brooks', 'Ana Ruiz'].map((name) => (
              <span
                key={name}
                className={cn(
                  'flex size-6 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 ring-background',
                  AVATAR_TONE[name]
                )}
              >
                {name[0]}
              </span>
            ))}
          </span>
          <span
            className={cn(
              'ms-auto shrink-0 rounded-full px-2 py-0.5 text-xs font-medium sm:ms-1',
              resolved
                ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
            )}
            data-slot="home-comment-thread-status"
          >
            {resolved ? 'Resolved' : 'Open'}
          </span>
          <Button
            aria-pressed={resolved}
            className="h-7 gap-1 px-2 text-xs"
            size="sm"
            variant="outline"
            onClick={() => setResolved((current) => !current)}
          >
            {resolved ? (
              <RotateCcwIcon className="size-3.5" />
            ) : (
              <CheckIcon className="size-3.5" />
            )}
            {resolved ? 'Reopen' : 'Resolve'}
          </Button>
        </header>
        <ol
          ref={listRef}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto [mask-image:linear-gradient(to_bottom,transparent,black_1rem)] px-2 pt-2.5 pb-2"
        >
          <li aria-hidden className="mt-auto" />
          {items.map((item, index) => {
            if (item.kind === 'redline') {
              return (
                <RedlineMessage
                  key={item.id}
                  status={redline}
                  onChange={setRedline}
                />
              );
            }

            const previous = items[index - 1];

            return (
              <MessageRow
                key={item.id}
                editing={editingId === item.id}
                grouped={
                  previous?.kind === 'message' &&
                  previous.author === item.author
                }
                message={item}
                onDelete={() =>
                  setItems((current) =>
                    current.filter((entry) => entry.id !== item.id)
                  )
                }
                onEdit={(editing) => setEditingId(editing ? item.id : null)}
                onReact={(emoji) =>
                  updateMessage(item.id, (message) => ({
                    ...message,
                    reactions: toggleReaction(message.reactions, emoji),
                  }))
                }
                onSave={(text) => {
                  updateMessage(item.id, (message) => ({
                    ...message,
                    edited: message.edited || text !== message.text,
                    text,
                  }));
                  setEditingId(null);
                }}
              />
            );
          })}
        </ol>
        <div className="shrink-0 border-t bg-muted/20 p-3">
          <LazyCommentEditor
            className="[&_[aria-label=Comment]]:min-h-11"
            mentionSources={THREAD_MENTIONS}
            placeholder="Reply… (@ mention, : emoji)"
            submitLabel="Reply"
            onSubmit={handleSubmit}
          />
        </div>
      </section>
    </div>
  );
}
const INTAKE_FIELDS = [
  ['Client', 'Halcyon Bank, N.A.'],
  ['Matter type', 'Commercial contract'],
  ['Lead counsel', 'Maya Chen'],
  ['Effective date', 'Jan 15, 2027'],
] as const;

function BasicViewTab({
  active,
  children,
  controls,
  onSelect,
}: {
  active: boolean;
  children: React.ReactNode;
  controls: string;
  onSelect: () => void;
}) {
  return (
    <button
      aria-controls={controls}
      aria-selected={active}
      className={cn(
        'h-8 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
        active
          ? 'bg-background text-foreground shadow-xs'
          : 'text-muted-foreground hover:text-foreground'
      )}
      role="tab"
      type="button"
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

export function HomeBasicView() {
  const [value, setValue] = React.useState<Value>(HOME_BASIC_VALUE);
  const [tab, setTab] = React.useState<'form' | 'json'>('form');
  const formId = React.useId();
  const jsonId = React.useId();

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'grid grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden p-3 sm:gap-4 sm:p-6 lg:h-[max(30rem,calc(100dvh-var(--header-height)-16.875rem))] lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-6 lg:p-8',
        CANVAS
      )}
    >
      <div
        aria-label="Basic editor view"
        className="flex gap-1 rounded-lg border border-border/80 bg-muted/90 p-1 lg:hidden"
        role="tablist"
      >
        <BasicViewTab
          active={tab === 'form'}
          controls={formId}
          onSelect={() => setTab('form')}
        >
          Form
        </BasicViewTab>
        <BasicViewTab
          active={tab === 'json'}
          controls={jsonId}
          onSelect={() => setTab('json')}
        >
          JSON
        </BasicViewTab>
      </div>

      <section
        className={cn(
          'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background',
          tab === 'json' && 'hidden lg:flex'
        )}
        id={formId}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5">
          <PanelLabel>New matter</PanelLabel>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_92%,transparent_100%)] p-3.5 pb-6 sm:gap-3 sm:p-4 lg:overflow-hidden lg:[mask-image:none]">
          <dl className="grid shrink-0 grid-cols-[minmax(0,0.96fr)_minmax(0,1.04fr)] gap-2 text-[13px] sm:grid-cols-2 sm:gap-2.5 sm:text-sm xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_minmax(0,0.9fr)_minmax(0,1fr)]">
            {INTAKE_FIELDS.map(([label, fieldValue]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 truncate rounded-md border bg-muted/30 px-2 py-1.5 sm:px-2.5">
                  {fieldValue}
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex shrink-0 flex-col gap-1.5 lg:min-h-0 lg:flex-1 lg:shrink">
            <span className="text-xs text-muted-foreground">Summary</span>
            <LazyBasicEditor
              className="min-h-[260px] flex-1 shadow-none lg:min-h-0 [&_[data-editor=true]]:pb-5 [&_[data-slot=editor-container]]:min-h-[200px] lg:[&_[data-slot=editor-container]]:min-h-0 lg:[&_[data-slot=editor-container]]:[mask-image:linear-gradient(to_bottom,black_94%,transparent_100%)]"
              initialValue={HOME_BASIC_VALUE}
              onValueChange={setValue}
            />
          </div>
        </div>
      </section>

      <section
        className={cn(
          'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background',
          tab === 'form' && 'hidden lg:flex'
        )}
        id={jsonId}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5">
          <PanelLabel>Stored value</PanelLabel>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {value.length} blocks
            <span className="hidden lg:inline"> · JSON</span>
          </span>
        </header>
        <div className="relative flex min-h-0 flex-1">
          <pre
            className="min-h-0 flex-1 overflow-auto [mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)] py-3 ps-4 pe-6 font-mono text-xs leading-[1.65] whitespace-pre text-foreground/90"
            data-slot="home-basic-json"
          >
            {JSON.stringify(value, null, 2)}
          </pre>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 end-0 w-7 bg-gradient-to-l from-background to-transparent"
          />
        </div>
      </section>
    </div>
  );
}
