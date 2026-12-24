'use client';

import { CheckIcon, RotateCcwIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { CommentSubmitPayload } from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import {
  CommentThread,
  type CommentThreadMessage,
} from '@/registry/components/editor/comment-thread';
import type { MentionContextSource } from '@/registry/components/editor/mention';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import {
  HOME_COMMENT_THREAD,
  HOME_MSA,
  HOME_MSA_EXCERPT,
} from './home-content';
import {
  CANVAS,
  ClauseExcerpt,
  EditorSkeleton,
  LEGAL_SERIF,
  type Redline,
  REDLINE_STATUS,
} from './home-starter-shared';

const LazyCommentEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-comment/components/editor/comment-editor').then(
      (mod) => mod.CommentEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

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
      { description: 'App', label: 'Agent', ref: 'ai' },
    ],
    label: 'People',
  },
];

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
          <p
            className={cn(
              'border-s-2 px-3 py-2 text-[13px] leading-5',
              status === 'accepted'
                ? 'border-emerald-500/60 dark:border-emerald-400/50'
                : status === 'dismissed'
                  ? 'border-border text-muted-foreground'
                  : 'border-amber-500/60 dark:border-amber-400/50'
            )}
          >
            <span
              className={cn(
                status === 'dismissed'
                  ? 'text-foreground'
                  : 'text-red-700 line-through decoration-red-600/70 dark:text-red-400'
              )}
            >
              {HOME_MSA.cap.before}
            </span>
            {status === 'dismissed' ? ' → ' : ' '}
            <span
              className={cn(
                status === 'pending' &&
                  'text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400',
                status === 'accepted' &&
                  'font-medium text-emerald-700 dark:text-emerald-400',
                status === 'dismissed' && 'line-through'
              )}
            >
              12 months of fees
            </span>
            <span className="text-muted-foreground">
              , per{' '}
              <span className="font-mono text-xs">playbooks/liability.md</span>
            </span>
          </p>
          <div className="flex items-center gap-1.5 border-t bg-muted/30 px-2 py-1.5">
            {status === 'pending' ? (
              <>
                <Button
                  className="h-7 shrink-0 gap-1"
                  size="sm"
                  onClick={() => onChange('accepted')}
                >
                  <CheckIcon className="size-3.5" />
                  Accept
                </Button>
                <Button
                  className="h-7 shrink-0"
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
                <span className="min-w-0 flex-1 truncate ps-1 text-xs text-muted-foreground">
                  {status === 'accepted' ? (
                    <>
                      <span className="max-sm:hidden">Maya Chen applied </span>
                      <span className="sm:hidden">Applied </span>
                      the redline to §8.2
                    </>
                  ) : (
                    <>
                      <span className="max-sm:hidden">Maya Chen kept </span>
                      <span className="sm:hidden">Kept </span>
                      the original cap
                    </>
                  )}
                </span>
                <Button
                  className="ms-auto h-7 shrink-0 gap-1"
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
        parts: payload.parts,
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
