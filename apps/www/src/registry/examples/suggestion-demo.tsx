'use client';

import { createEditorView, textDelete, textInsert } from 'platejs';
import { authoredPropose } from 'platejs/authored';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { AllCommentsButton } from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  SuggestionFormatTab,
  SuggestionPersistenceTab,
  SuggestionTableTab,
  SuggestionViewTab,
} from './suggestion-demo-tabs';

type SuggestionDemoTab = 'basic' | 'format' | 'table' | 'view' | 'persistence';

const TABS: ReadonlyArray<{ id: SuggestionDemoTab; label: string }> = [
  { id: 'basic', label: 'Basic' },
  { id: 'format', label: 'Formatting' },
  { id: 'table', label: 'Tables' },
  { id: 'view', label: 'View Modes' },
  { id: 'persistence', label: 'Persistence' },
];

const demoUsers = {
  alice: { id: 'alice', name: 'Alice' },
  bob: { id: 'bob', name: 'Bob' },
};

function SuggestionBasicTab() {
  const [editor] = React.useState(() => {
    const current = createEditor({
      plugins: [...BasicBlocksKit, ...SuggestionKit, ...DiscussionKit],
      userId: 'alice',
      initialValue: [
        {
          type: 'paragraph',
          children: [{ text: 'Review and refine this sentence.' }],
        },
        {
          type: 'paragraph',
          children: [
            { text: 'Keep this redundant phrase out of the final draft.' },
          ],
        },
        {
          type: 'paragraph',
          children: [{ text: 'Try typing your own suggestion here.' }],
        },
      ],
    });

    // Fixed IDs render the same on the server and the client.
    current.update((tx) => {
      tx.history.skip();
      authoredPropose(tx, { changeId: 'added-word' });
      textInsert(tx, 'collaboratively ', {
        at: { offset: 7, path: [0, 0] },
      });
    });
    createEditorView(current, { authorId: 'bob' }).update((tx) => {
      tx.history.skip();
      authoredPropose(tx, {
        changeId: 'removed-phrase',
        data: { reason: 'Tighten the sentence by removing redundant wording.' },
      });
      textDelete(tx, {
        at: {
          anchor: { offset: 10, path: [1, 0] },
          focus: { offset: 27, path: [1, 0] },
        },
      });
    });
    return current;
  });

  return (
    <UserDirectoryProvider initialUsers={demoUsers}>
      <EditorRoot editor={editor} authored={{ intent: 'propose' }}>
        <EditorContainer className="h-[360px]">
          <Toolbar className="border-b px-3 py-1">
            <UndoToolbarButton aria-label="Undo" />
            <RedoToolbarButton aria-label="Redo" />
            <AllCommentsButton />
            <div className="ml-auto">
              <ModeToolbarButton />
            </div>
          </Toolbar>
          <SuggestionReviewBar />
          <Editor
            aria-label="Suggestions document"
            className="h-auto min-h-[240px] ps-[clamp(24px,8%,48px)] pe-13 pb-16"
            variant="demo"
          />
        </EditorContainer>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default function SuggestionDemo({
  defaultTab = 'basic',
}: {
  defaultTab?: SuggestionDemoTab;
}) {
  const [activeTab, setActiveTab] =
    React.useState<SuggestionDemoTab>(defaultTab);

  return (
    <div className="flex w-full flex-col" data-slot="suggestion-demo">
      <div
        aria-label="Suggestion demo views"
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
      {activeTab === 'basic' && <SuggestionBasicTab />}
      {activeTab === 'format' && <SuggestionFormatTab />}
      {activeTab === 'table' && <SuggestionTableTab />}
      {activeTab === 'view' && <SuggestionViewTab />}
      {activeTab === 'persistence' && <SuggestionPersistenceTab />}
    </div>
  );
}
