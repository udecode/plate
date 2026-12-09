'use client';

import { FileTextIcon } from 'lucide-react';
import * as React from 'react';

import {
  CommentEditor,
  type CommentSubmitPayload,
} from '@/registry/blocks/editor-comment/components/editor/comment-editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

type PostedComment = Readonly<{
  attachments: readonly string[];
  author: string;
  id: string;
  initials: string;
  text: string;
  timestamp: string;
}>;

const INITIAL_COMMENTS: readonly PostedComment[] = [
  {
    attachments: [],
    author: 'Maya Lin',
    id: 'c-1',
    initials: 'ML',
    text: 'Shipped the rate-limit middleware fix. Ready for a quick pass before we cut the release tag.',
    timestamp: '12m ago',
  },
  {
    attachments: ['latency-profile.json'],
    author: 'Devon Brooks',
    id: 'c-2',
    initials: 'DB',
    text: 'p99 dropped from 84ms to 19ms on the staging replay. Attached the trace snapshot.',
    timestamp: '4m ago',
  },
];

export default function Page() {
  const [comments, setComments] =
    React.useState<readonly PostedComment[]>(INITIAL_COMMENTS);

  const handleSubmit = (payload: CommentSubmitPayload) => {
    setComments((current) => [
      ...current,
      {
        attachments: payload.attachments.map((file) => file.name),
        author: 'You',
        id: `c-${Date.now()}`,
        initials: 'YO',
        text: payload.text,
        timestamp: 'Just now',
      },
    ]);
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-4 p-4 sm:p-6 md:p-10">
      <ol className="flex flex-col gap-3">
        {comments.map((comment) => (
          <li
            key={comment.id}
            className="flex items-start gap-3 rounded-xl border bg-card p-3.5 text-sm shadow-2xs"
          >
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
              {comment.initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium text-card-foreground">
                  {comment.author}
                </span>
                <span className="text-xs text-muted-foreground">
                  {comment.timestamp}
                </span>
              </div>
              {comment.text ? (
                <p className="mt-1 whitespace-pre-wrap text-foreground/90">
                  {comment.text}
                </p>
              ) : null}
              {comment.attachments.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {comment.attachments.map((name, index) => (
                    <span
                      // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Posted comment attachment lists are immutable.
                      key={`${name}-${index}`}
                      className="inline-flex max-w-52 items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      <FileTextIcon className="size-3 shrink-0" />
                      <MiddleTruncate>{name}</MiddleTruncate>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>

      <CommentEditor onSubmit={handleSubmit} />
    </div>
  );
}
