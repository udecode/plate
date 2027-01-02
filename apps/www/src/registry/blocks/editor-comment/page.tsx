'use client';

import * as React from 'react';

import {
  CommentEditor,
  type CommentSubmitPayload,
} from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import {
  CommentThread,
  type CommentThreadMessage,
} from '@/registry/components/editor/comment-thread';
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

const ME = { author: 'Maya Lin', initials: 'ML', role: 'Frontend lead' };

const INITIAL_MESSAGES: readonly CommentThreadMessage[] = [
  {
    ...ME,
    attachments: [],
    id: 'c-1',
    mine: true,
    reactions: [{ count: 1, emoji: '👀', mine: false }],
    text: 'Shipped the rate-limit middleware fix. Ready for a quick pass before we cut the release tag.',
    timestamp: '12m ago',
  },
  {
    attachments: [
      {
        name: 'latency-profile.json',
        size: '18 KB',
        url: `data:application/json,${encodeURIComponent(
          JSON.stringify({ p50: '7ms', p99: '19ms', route: '/api/sync' })
        )}`,
      },
    ],
    author: 'Devon Brooks',
    id: 'c-2',
    initials: 'DB',
    reactions: [{ count: 2, emoji: '🔥', mine: true }],
    role: 'API & infra',
    text: 'p99 dropped from 84ms to 19ms on the staging replay. Attached the trace snapshot.',
    timestamp: '6m ago',
  },
  {
    attachments: [],
    author: 'Devon Brooks',
    id: 'c-3',
    initials: 'DB',
    reactions: [],
    role: 'API & infra',
    text: 'Bursts past 120 requests a minute still get a 429, which matches the spec.',
    timestamp: '5m ago',
  },
  {
    attachments: [],
    author: 'Priya Patel',
    id: 'c-4',
    initials: 'PP',
    reactions: [{ count: 1, emoji: '✅', mine: false }],
    role: 'Design systems',
    text: 'Retry banner copy reads well on mobile too. @Maya tag it once CI is green.',
    timestamp: '1m ago',
  },
];

export default function Page() {
  const [messages, setMessages] =
    React.useState<readonly CommentThreadMessage[]>(INITIAL_MESSAGES);
  const [resolved, setResolved] = React.useState(false);
  const nextId = React.useRef(INITIAL_MESSAGES.length);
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
    <div className="flex min-h-dvh w-full items-center justify-center bg-muted/40 p-3 sm:p-6 dark:bg-muted/15">
      <CommentThread
        className="max-h-[min(44rem,calc(100dvh-1.5rem))] w-full max-w-2xl shadow-xs sm:max-h-[min(44rem,calc(100dvh-3rem))]"
        composer={
          <CommentEditor
            placeholder="Reply... (@ to mention, : for emoji)"
            submitLabel="Reply"
            onSubmit={handleSubmit}
          />
        }
        mentionHandle="@Maya"
        messages={messages}
        participants={['Maya Lin', 'Devon Brooks', 'Priya Patel']}
        resolved={resolved}
        title="Release rate-limit fix"
        onMessagesChange={setMessages}
        onResolvedChange={setResolved}
      />
    </div>
  );
}
