'use client';

import { CheckIcon, RotateCcwIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { NodeApi, type Value } from 'platejs';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { CommentSubmitPayload } from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import type { PromptContextItem } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';
import {
  CommentThread,
  type CommentThreadMessage,
} from '@/registry/components/editor/comment-thread';
import type { MentionContextSource } from '@/registry/components/editor/mention';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import type {
  PromptCommand,
  PromptContextSource,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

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
  HOME_PROMPT_REDLINE,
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

function RedlineDiff() {
  return (
    <div className="flex flex-col gap-1.5" data-slot="home-prompt-redline">
      <div className="overflow-hidden rounded-md border text-[13px] leading-5">
        <p className="flex gap-2 bg-red-500/[0.06] px-2 py-1 text-red-700 dark:bg-red-400/10 dark:text-red-400">
          <span aria-hidden className="select-none">
            −
          </span>
          <del>{HOME_PROMPT_REDLINE.from}</del>
        </p>
        <p className="flex gap-2 border-t bg-emerald-500/[0.07] px-2 py-1 font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">
          <span aria-hidden className="select-none">
            +
          </span>
          <ins className="no-underline">{HOME_PROMPT_REDLINE.to}</ins>
        </p>
      </div>
      <p className="text-xs leading-4 text-muted-foreground">
        From{' '}
        <span className="font-mono text-foreground">
          {HOME_PROMPT_REDLINE.author}
        </span>
      </p>
    </div>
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

const PROMPT_CONTRACT_CONTEXT: readonly PromptContextItem[] = [
  {
    badge: 'Section 8.2',
    content: <ClauseExcerpt />,
    icon: 'file',
    id: 'msa',
    title: `@${HOME_PROMPT.file.label}`,
  },
  {
    content: HOME_PROMPT.citeText,
    icon: 'quote',
    id: 'cite',
    title: 'Cited reply',
  },
  {
    badge: `§${HOME_PROMPT_REDLINE.clause} · Replace`,
    content: <RedlineDiff />,
    icon: 'file',
    id: 'diff',
    mono: true,
    title: HOME_PROMPT.attachment,
  },
];

const PROMPT_CONTRACT_FOOTER = (
  <p className="text-xs leading-5 text-pretty text-muted-foreground">
    <span className="font-mono text-foreground">${HOME_PROMPT.skill}</span> runs
    your own review skill. Type @ for files, / for commands, or paste a long log
    to attach it.
  </p>
);

/** Fits both exchanges above the composer without cropping the first one. */
const TALL_STAGE_QUERY = '(min-width: 640px) and (min-height: 880px)';

export function HomePromptView() {
  const [files] = React.useState(() => [
    new File([HOME_PROMPT_DIFF], HOME_PROMPT.attachment, {
      type: 'application/json',
    }),
  ]);
  const [messages] = React.useState(() =>
    window.matchMedia(TALL_STAGE_QUERY).matches
      ? HOME_PROMPT_MESSAGES
      : HOME_PROMPT_MESSAGES.slice(-2)
  );

  return (
    <div
      className={cn(HOME_STAGE_BODY_HEIGHT, 'overflow-hidden bg-background')}
    >
      <LazyPromptComposer
        // The bubble's 85% cap needs a full-width row, or every message wraps.
        className="[&_[data-slot=prompt-messages]>li]:self-stretch"
        commands={PROMPT_CONTRACT_COMMANDS}
        contextFooter={PROMPT_CONTRACT_FOOTER}
        contextItems={PROMPT_CONTRACT_CONTEXT}
        initialFiles={files}
        initialMessages={messages}
        initialValue={HOME_PROMPT_DRAFT}
        skills={PROMPT_CONTRACT_SKILLS}
        sources={PROMPT_CONTRACT_SOURCES}
        suggestions={HOME_PROMPT.suggestions}
      />
    </div>
  );
}

export function HomeMarkdownView() {
  const [markdown, setMarkdown] = React.useState(HOME_MARKDOWN_DOC);

  return (
    <LazyMarkdownEditor
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'min-h-0 rounded-none border-0 shadow-none'
      )}
      value={markdown}
      onChange={setMarkdown}
    />
  );
}

type Redline = 'accepted' | 'dismissed' | 'pending';

const ME = { author: 'Maya Chen', initials: 'MC', role: 'General Counsel' };

const AVATAR_TONE: Readonly<Record<string, string>> = {
  'Ana Ruiz': 'bg-emerald-600',
  'Devon Brooks': 'bg-sky-700',
  'Maya Chen': 'bg-violet-600',
};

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
  className,
  id,
  redline,
  resolved,
}: {
  className?: string;
  id?: string;
  redline: Redline;
  resolved: boolean;
}) {
  const pending = redline === 'pending';

  return (
    <section
      className={cn(
        'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background',
        className
      )}
      id={id}
    >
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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)] px-5 pt-4 pb-8">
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

const AGENT_REDLINE_MESSAGE: CommentThreadMessage = {
  attachments: [],
  author: 'Agent',
  id: 'agent-redline',
  initials: 'AI',
  reactions: [],
  role: 'App',
  text: '',
  timestamp: 'Just now',
};

export function HomeCommentView() {
  const [messages, setMessages] = React.useState<
    readonly CommentThreadMessage[]
  >(() => [...HOME_COMMENT_THREAD, AGENT_REDLINE_MESSAGE]);
  const [redline, setRedline] = React.useState<Redline>('pending');
  const [resolved, setResolved] = React.useState(false);
  const [tab, setTab] = React.useState<'clause' | 'thread'>('thread');
  const nextId = React.useRef(HOME_COMMENT_THREAD.length);
  const clauseId = React.useId();
  const threadId = React.useId();
  const { toDownloadableAttachments } = useFileAttachments();

  const handleSubmit = (payload: CommentSubmitPayload) => {
    nextId.current += 1;

    setMessages((current) => [
      ...current,
      {
        ...ME,
        attachments: toDownloadableAttachments(payload.attachments),
        id: `c-${nextId.current}`,
        mine: true,
        reactions: [],
        text: payload.text,
        timestamp: 'Just now',
      },
    ]);
  };

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'grid grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden p-3 sm:gap-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-6 lg:p-8',
        CANVAS
      )}
    >
      <div
        aria-label="Comment view"
        className="flex gap-1 rounded-lg border border-border/80 bg-muted/90 p-1 lg:hidden"
        role="tablist"
      >
        <ViewTab
          active={tab === 'thread'}
          controls={threadId}
          onSelect={() => setTab('thread')}
        >
          Thread
        </ViewTab>
        <ViewTab
          active={tab === 'clause'}
          controls={clauseId}
          onSelect={() => setTab('clause')}
        >
          Clause
        </ViewTab>
      </div>

      <MsaDocument
        className={cn(tab === 'thread' && 'hidden lg:flex')}
        id={clauseId}
        redline={redline}
        resolved={resolved}
      />

      <CommentThread
        avatarTones={AVATAR_TONE}
        className={cn(tab === 'clause' && 'hidden lg:flex')}
        composer={
          <LazyCommentEditor
            className="[&_[aria-label=Comment]]:min-h-11"
            mentionSources={THREAD_MENTIONS}
            mobilePlaceholder="Reply..."
            placeholder="Reply... (@ to mention, : for emoji)"
            submitLabel="Reply"
            onSubmit={handleSubmit}
          />
        }
        id={threadId}
        mentionHandle="@Maya"
        messages={messages}
        participants={['Maya Chen', 'Devon Brooks', 'Ana Ruiz']}
        renderMessage={(message) =>
          message.id === AGENT_REDLINE_MESSAGE.id ? (
            <RedlineMessage status={redline} onChange={setRedline} />
          ) : null
        }
        resolved={resolved}
        title="8.2 Liability cap"
        onMessagesChange={setMessages}
        onResolvedChange={setResolved}
      />
    </div>
  );
}

type IntakeFields = Readonly<{
  client: string;
  effectiveDate: string;
  leadCounsel: string;
  matterType: string;
}>;

const INITIAL_INTAKE_FIELDS: IntakeFields = {
  client: 'Halcyon Bank, N.A.',
  effectiveDate: 'Jan 15, 2027',
  leadCounsel: 'Maya Chen',
  matterType: 'Commercial contract',
};

const INTAKE_FIELD_META: ReadonlyArray<
  Readonly<{
    key: keyof IntakeFields;
    label: string;
  }>
> = [
  { key: 'client', label: 'Client' },
  { key: 'matterType', label: 'Matter type' },
  { key: 'leadCounsel', label: 'Lead counsel' },
  { key: 'effectiveDate', label: 'Effective date' },
];

function ViewTab({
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

type BasicView = 'form' | 'json' | 'record';

const BASIC_VIEW_LABEL: Readonly<Record<BasicView, string>> = {
  form: 'Form',
  json: 'JSON',
  record: 'Preview',
};

function BasicViewToggle({
  className,
  onChange,
  value,
  views,
}: {
  onChange: (view: BasicView) => void;
  value: BasicView;
  views: readonly BasicView[];
  className?: string;
}) {
  return (
    <div
      aria-label="Matter view"
      className={cn(
        'absolute end-1.5 top-0 z-10 flex h-10 items-center',
        className
      )}
      role="group"
    >
      <div className="flex gap-0.5 rounded-lg bg-muted p-0.5">
        {views.map((view) => (
          <button
            key={view}
            aria-pressed={value === view}
            className={cn(
              'h-6 cursor-pointer rounded-md px-2 text-xs font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:h-8 pointer-coarse:px-2.5',
              value === view
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            type="button"
            onClick={() => onChange(view)}
          >
            {BASIC_VIEW_LABEL[view]}
          </button>
        ))}
      </div>
    </div>
  );
}

function RecordList({
  items,
  label,
  ordered,
}: {
  items: readonly string[];
  label: string;
  ordered?: boolean;
}) {
  if (items.length === 0) return null;

  const List = ordered ? 'ol' : 'ul';

  return (
    <div className="border-t pt-2.5">
      <p className="flex items-center justify-between text-xs text-muted-foreground">
        {label}
        <span className="tabular-nums">{items.length}</span>
      </p>
      <List className="mt-1 flex flex-col gap-0.5 text-[13px] leading-5">
        {items.map((item, index) => (
          <li key={`${index}-${item}`} className="flex gap-2 text-pretty">
            <span
              aria-hidden
              className="w-3 shrink-0 text-muted-foreground tabular-nums"
            >
              {ordered ? `${index + 1}.` : '•'}
            </span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{item}</span>
          </li>
        ))}
      </List>
    </div>
  );
}

/** The matter an app would file, read from the form and stored blocks. */
function MatterRecord({
  fields,
  value,
}: {
  fields: IntakeFields;
  value: Value;
}) {
  const blocks = value.flatMap((block) => {
    const text = NodeApi.string(block).trim();

    return text ? [{ listType: block.listType, text, type: block.type }] : [];
  });
  const title = blocks.find((block) => block.type === 'heading');
  const summary = blocks.find(
    (block) => block.type === 'paragraph' && !block.listType
  );
  const itemsOf = (listType: string) =>
    blocks
      .filter((block) => block.listType === listType)
      .map((block) => block.text);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-4 py-3"
      data-slot="home-basic-record"
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            MSA-2027-0142
          </span>
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-px text-xs leading-4 font-medium',
              REDLINE_STATUS.pending.className
            )}
          >
            In review
          </span>
        </div>
        <p className="mt-1.5 text-[15px] leading-5 font-semibold tracking-tight text-pretty [overflow-wrap:anywhere]">
          {title?.text ?? 'Untitled matter'}
        </p>
        {summary && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-pretty [overflow-wrap:anywhere] text-muted-foreground">
            {summary.text}
          </p>
        )}
      </div>
      <dl
        className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-2.5 text-xs"
        data-slot="home-basic-record-meta"
      >
        {INTAKE_FIELD_META.map(({ key, label }) => (
          <div key={key} className="min-w-0">
            <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
            <dd className="leading-4 font-medium text-pretty [overflow-wrap:anywhere] text-foreground">
              {fields[key].trim() || '—'}
            </dd>
          </div>
        ))}
      </dl>
      <RecordList items={itemsOf('bulleted')} label="Key changes" />
      <RecordList items={itemsOf('numbered')} label="Next steps" ordered />
    </div>
  );
}

const BASIC_CARD =
  'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background';

export function HomeBasicView() {
  const [fields, setFields] = React.useState<IntakeFields>(
    INITIAL_INTAKE_FIELDS
  );
  const [value, setValue] = React.useState<Value>(HOME_BASIC_VALUE);
  const [view, setView] = React.useState<BasicView>('form');
  const fieldIdPrefix = React.useId();

  const recordPayload = {
    client: fields.client,
    matterType: fields.matterType,
    leadCounsel: fields.leadCounsel,
    effectiveDate: fields.effectiveDate,
    summary: value,
  };

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'overflow-hidden p-3 sm:p-4 lg:p-6',
        CANVAS
      )}
    >
      <div className="relative grid size-full grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className={cn(BASIC_CARD, view !== 'form' && 'max-lg:hidden')}>
          <header className="flex h-10 shrink-0 items-center border-b px-3.5 sm:px-4">
            <PanelLabel>New matter</PanelLabel>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_92%,transparent_100%)] p-3 pb-6 sm:p-4 lg:overflow-hidden lg:[mask-image:none]">
            <div className="grid shrink-0 grid-cols-[minmax(0,0.97fr)_minmax(0,1.03fr)] gap-1.5 sm:grid-cols-2 sm:gap-2.5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_minmax(0,0.9fr)_minmax(0,1fr)]">
              {INTAKE_FIELD_META.map(({ key, label }) => {
                const inputId = `${fieldIdPrefix}-${key}`;

                return (
                  <div key={key} className="min-w-0">
                    <label
                      className="block text-xs text-muted-foreground"
                      htmlFor={inputId}
                    >
                      {label}
                    </label>
                    <input
                      className="mt-1 w-full min-w-0 rounded-md border border-input bg-background px-1.5 py-1 text-base leading-5 tracking-[-0.03em] text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 sm:px-2.5 sm:py-1.5 sm:text-sm sm:tracking-normal"
                      id={inputId}
                      type="text"
                      value={fields[key]}
                      onChange={(event) => {
                        const nextValue = event.target.value;

                        setFields((current) => ({
                          ...current,
                          [key]: nextValue,
                        }));
                      }}
                    />
                  </div>
                );
              })}
            </div>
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

        {/* Both toggles sit in the visible card's header corner. Below lg one
            card shows at a time, so the toggle also reaches the form. */}
        <BasicViewToggle
          className="lg:hidden"
          value={view}
          views={['form', 'record', 'json']}
          onChange={setView}
        />
        <BasicViewToggle
          className="max-lg:hidden"
          value={view === 'json' ? 'json' : 'record'}
          views={['record', 'json']}
          onChange={setView}
        />

        <section className={cn(BASIC_CARD, view === 'form' && 'max-lg:hidden')}>
          <header className="flex h-10 shrink-0 items-center border-b px-3.5 sm:px-4">
            <PanelLabel>Matter record</PanelLabel>
          </header>
          {view === 'json' ? (
            <pre
              className="min-h-0 flex-1 overflow-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)] px-4 py-3 font-mono text-xs leading-[1.65] whitespace-pre text-foreground/90"
              data-slot="home-basic-json"
            >
              {JSON.stringify(recordPayload, null, 2)}
            </pre>
          ) : (
            <MatterRecord fields={fields} value={value} />
          )}
          <footer className="flex shrink-0 items-center gap-1.5 border-t bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
            <span
              aria-hidden
              className="size-1.5 rounded-full bg-emerald-500"
            />
            Updates as you type
            <span className="ms-auto shrink-0 tabular-nums">
              {value.length} blocks
            </span>
          </footer>
        </section>
      </div>
    </div>
  );
}
