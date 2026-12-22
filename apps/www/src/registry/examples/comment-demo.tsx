'use client';

import { cn } from 'cn';
import { createEditor } from 'platejs';
import { BaseCommentsPlugin, type SavedComments } from 'platejs/comments';
import { EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { commentDecorationAttributes } from '@/registry/components/editor/comment-static';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  CommentDemoShell,
  CommentPersistenceTab,
  DEMO_COLUMN,
  formatCommentCounts,
  useCommentDemoEditor,
} from './comment-demo-tabs';
import {
  commentStaticKits,
  commentUsers,
  createCommentSnapshot,
  createOverlapCommentSnapshot,
} from './values/comment-value';

type CommentDemoTab = 'basic' | 'overlap' | 'persistence' | 'review';

const TABS: ReadonlyArray<{ id: CommentDemoTab; label: string }> = [
  { id: 'basic', label: 'Basic' },
  { id: 'overlap', label: 'Overlapping' },
  { id: 'persistence', label: 'Persistence' },
  { id: 'review', label: 'Review' },
];

const basicSnapshot = createCommentSnapshot();
const overlapSnapshot = createOverlapCommentSnapshot();

const reviewStaticEditor = createEditor({
  initialValue: basicSnapshot.document,
  plugins: [
    ...commentStaticKits,
    BaseCommentsPlugin.configure({
      decorate: { attributes: commentDecorationAttributes },
      initialState: { initialComments: basicSnapshot.comments },
    }),
  ],
});
const reviewOpen = basicSnapshot.comments.threads.filter(
  (t) => t.resolution === null
).length;
const reviewStaticCounts = formatCommentCounts(
  reviewOpen,
  0,
  basicSnapshot.comments.threads.length - reviewOpen
);

function CommentDocTab({
  ariaLabel,
  snapshot,
}: {
  ariaLabel: string;
  snapshot: {
    comments: SavedComments;
    document: typeof basicSnapshot.document;
  };
}) {
  const editor = useCommentDemoEditor(snapshot.document, snapshot.comments);

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor}>
        <CommentDemoShell aria-label={ariaLabel} />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

function CommentReviewTab() {
  const [view, setView] = React.useState<'comment-only' | 'static'>(
    'comment-only'
  );
  const editor = useCommentDemoEditor(
    basicSnapshot.document,
    basicSnapshot.comments
  );

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor} readOnly>
        <CommentDemoShell
          aria-label="Read-only comments document"
          banner={
            view === 'static' ? (
              <div
                className={cn(
                  DEMO_COLUMN,
                  'border-b bg-muted/30 py-2 text-xs text-muted-foreground'
                )}
              >
                Static HTML snapshot: highlights are read-only with no
                interactive thread controls.
              </div>
            ) : undefined
          }
          commentDisabled={view === 'static'}
          compactMobileCounts
          countsShortText={view === 'static' ? `${reviewOpen} open` : undefined}
          countsText={view === 'static' ? reviewStaticCounts : undefined}
          editorSlot={
            view === 'static' ? (
              <EditorStatic
                aria-label="Static comments document"
                className={cn(
                  'h-auto pb-16 [&>blockquote+h3]:mt-[calc(1em+0.25rem)]',
                  DEMO_COLUMN
                )}
                editor={reviewStaticEditor}
                variant="demo"
              />
            ) : undefined
          }
          readOnly
          toolbar={
            <div
              aria-label="Review view"
              className="flex h-7 items-center gap-0.5 rounded-md border bg-muted/40 p-0.5"
              role="group"
            >
              {(
                [
                  ['comment-only', 'Comment-only'],
                  ['static', 'Static snapshot'],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  aria-pressed={view === id}
                  className="h-full px-2 text-xs"
                  size="sm"
                  type="button"
                  variant={view === id ? 'secondary' : 'ghost'}
                  onClick={() => setView(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
          }
          toolbarEnd={
            <span className="hidden shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground sm:inline-flex">
              {view === 'comment-only' ? 'Text locked' : 'Static HTML'}
            </span>
          }
        />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default function CommentDemo({
  defaultTab = 'basic',
}: {
  defaultTab?: CommentDemoTab;
}) {
  const [activeTab, setActiveTab] = React.useState<CommentDemoTab>(defaultTab);

  return (
    <div className="flex w-full flex-col" data-slot="comment-demo">
      <div
        aria-label="Comment demo views"
        className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-2.5 py-1.5"
        role="tablist"
      >
        {TABS.map((tab) => (
          <Button
            key={tab.id}
            aria-selected={activeTab === tab.id}
            className="h-7 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={activeTab === tab.id ? 'secondary' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        ))}
      </div>
      {activeTab === 'basic' && (
        <CommentDocTab ariaLabel="Comments document" snapshot={basicSnapshot} />
      )}
      {activeTab === 'overlap' && (
        <CommentDocTab
          ariaLabel="Webhook delivery document"
          snapshot={overlapSnapshot}
        />
      )}
      {activeTab === 'persistence' && <CommentPersistenceTab />}
      {activeTab === 'review' && <CommentReviewTab />}
    </div>
  );
}
