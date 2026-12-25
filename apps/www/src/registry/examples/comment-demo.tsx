'use client';

import { cn } from 'cn';
import { createEditor, provide, decorationFacet } from 'platejs';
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
      initialState: { initialComments: basicSnapshot.comments },
    }),
    provide(decorationFacet, {
      decorate: { attributes: commentDecorationAttributes },
      pluginKey: BaseCommentsPlugin.key,
    }),
  ],
});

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
          compactMobileCounts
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
          hideCommentButton={view === 'static'}
          hideCounts={view === 'static'}
          readOnly
          toolbarEnd={
            <span
              className={cn(
                'shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground',
                view === 'static' ? 'inline-flex' : 'hidden sm:inline-flex'
              )}
            >
              {view === 'comment-only' ? 'Text locked' : 'Read-only HTML'}
            </span>
          }
          toolbarStart={
            <div
              aria-label="Review view"
              className="flex h-7 items-center gap-0.5 rounded-md border bg-muted/40 p-0.5"
              role="group"
            >
              <Button
                aria-pressed={view === 'comment-only'}
                className={cn(
                  'h-full px-2 text-xs',
                  view === 'comment-only'
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                size="sm"
                type="button"
                variant={view === 'comment-only' ? 'secondary' : 'ghost'}
                onClick={() => setView('comment-only')}
              >
                Comment-only
              </Button>
              <Button
                aria-label="Static snapshot"
                aria-pressed={view === 'static'}
                className={cn(
                  'h-full px-2 text-xs',
                  view === 'static'
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                size="sm"
                type="button"
                variant={view === 'static' ? 'secondary' : 'ghost'}
                onClick={() => setView('static')}
              >
                <span>
                  Static<span className="hidden sm:inline"> snapshot</span>
                </span>
              </Button>
            </div>
          }
        />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default function CommentDemo({
  defaultTab = 'basic',
  hideTabs = false,
}: {
  defaultTab?: CommentDemoTab;
  hideTabs?: boolean;
}) {
  const [activeTab, setActiveTab] = React.useState<CommentDemoTab>(defaultTab);

  return (
    <div className="flex w-full flex-col" data-slot="comment-demo">
      {!hideTabs && (
        <div
          aria-label="Comment demo views"
          className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-2.5 py-1.5"
          role="tablist"
        >
          {TABS.map((tab) => (
            <Button
              key={tab.id}
              aria-selected={activeTab === tab.id}
              className={cn(
                'h-7 px-2.5 text-xs',
                activeTab === tab.id
                  ? 'text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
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
      )}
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
