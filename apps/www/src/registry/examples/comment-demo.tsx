'use client';

import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  CommentDemoShell,
  CommentOverlapTab,
  CommentPersistenceTab,
  CommentReviewTab,
  commentDocumentKits,
} from './comment-demo-tabs';
import { commentUsers, createCommentSnapshot } from './values/comment-value';

type CommentDemoTab = 'basic' | 'overlap' | 'persistence' | 'review';

const TABS: ReadonlyArray<{ id: CommentDemoTab; label: string }> = [
  { id: 'basic', label: 'Basic' },
  { id: 'overlap', label: 'Overlapping' },
  { id: 'persistence', label: 'Persistence' },
  { id: 'review', label: 'Review' },
];

const snapshot = createCommentSnapshot();

function CommentBasicTab() {
  const editor = useCreateEditor({
    plugins: [
      ...commentDocumentKits,
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: {
          initialComments: snapshot.comments,
        },
      }),
    ],
    initialValue: snapshot.document,
    userId: 'alice',
  });

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor}>
        <CommentDemoShell aria-label="Comments document" />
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
      {activeTab === 'basic' && <CommentBasicTab />}
      {activeTab === 'overlap' && <CommentOverlapTab />}
      {activeTab === 'persistence' && <CommentPersistenceTab />}
      {activeTab === 'review' && <CommentReviewTab />}
    </div>
  );
}
