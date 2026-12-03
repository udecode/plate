'use client';

import { createEditorView } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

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

const demoUsers = {
  alice: { id: 'alice', name: 'Alice' },
  bob: { id: 'bob', name: 'Bob' },
};

export default function SuggestionDemo() {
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
      tx.authored.propose({ changeId: 'added-word' });
      tx.text.insert('collaboratively ', {
        at: { offset: 7, path: [0, 0] },
      });
    });
    createEditorView(current, { authorId: 'bob' }).update((tx) => {
      tx.history.skip();
      tx.authored.propose({
        changeId: 'removed-phrase',
        data: { reason: 'Tighten the sentence by removing redundant wording.' },
      });
      tx.text.delete({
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
        <SuggestionDemoContent />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

function SuggestionDemoContent() {
  return (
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
  );
}
