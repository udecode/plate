'use client';

import dynamic from 'next/dynamic';
import * as React from 'react';

import { cn } from '@/lib/utils';
import type { CommentSubmitPayload } from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import {
  CommentThread,
  type CommentThreadMessage,
} from '@/registry/components/editor/comment-thread';
import type { MentionContextSource } from '@/registry/components/editor/mention';
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import {
  ClauseTabCue,
  MsaDocument,
  RedlineMessage,
} from './home-comment-panels';
import { HOME_COMMENT_THREAD } from './home-content';
import { CANVAS, EditorSkeleton, type Redline } from './home-starter-shared';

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
        'inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-2 rounded-md px-2 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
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
          <ClauseTabCue redline={redline} resolved={resolved} />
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
        participants={['Maya Chen', 'Devon Brooks']}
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
