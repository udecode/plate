'use client';

import type { InitialValue } from 'platejs';
import { nodesInsert, nodesSet, persistedGet } from 'platejs';
import {
  authoredView,
  authoredPropose,
  authoredSetView,
} from 'platejs/authored';
import { useAuthoredGroups } from 'platejs/authored/react';
import type { SavedComments } from 'platejs/comments';
import { commentsAnchors, commentsGetThreads } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoldPlugin,
  createEditor,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { AllCommentsButton } from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TableKit } from '@/registry/components/editor/table';
import { TableToolbarButton } from '@/registry/components/editor/table-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { createSuggestionDocument } from './values/suggestion-document';

const formatUsers = {
  alice: { id: 'alice', name: 'Alice' },
};

const tableUsers = {
  alice: { id: 'alice', name: 'Alice' },
  bob: { id: 'bob', name: 'Bob' },
};

export function SuggestionFormatTab() {
  const [editor] = React.useState(() => {
    const current = createEditor({
      plugins: [
        ...BasicBlocksKit,
        ...BasicMarksKit,
        ...SuggestionKit,
        ...DiscussionKit,
      ],
      userId: 'alice',
      initialValue: [
        {
          type: 'paragraph',
          children: [{ text: 'Make this sentence stand out.' }],
        },
        {
          type: 'paragraph',
          children: [
            {
              text: 'Select some text and try Bold, or press Enter to add a paragraph.',
            },
          ],
        },
      ],
    });

    // Fixed IDs render the same on the server and the client.
    current.update((tx) => {
      tx.history.skip();
      authoredPropose(tx, { changeId: 'bold-sentence' });
      nodesSet(tx, { bold: true }, { at: [0, 0] });
    });
    current.update((tx) => {
      tx.history.skip();
      authoredPropose(tx, { changeId: 'added-paragraph' });
      nodesInsert(
        tx,
        {
          type: 'paragraph',
          children: [{ text: 'A proposed paragraph adds the missing detail.' }],
        },
        { at: [1] }
      );
    });
    return current;
  });

  return (
    <UserDirectoryProvider initialUsers={formatUsers}>
      <EditorRoot editor={editor} authored={{ intent: 'propose' }}>
        <EditorContainer className="h-[360px]">
          <Toolbar className="border-b px-3 py-1">
            <UndoToolbarButton aria-label="Undo formatting decision" />
            <RedoToolbarButton aria-label="Redo formatting decision" />
            <MarkToolbarButton aria-label="Bold" plugin={BoldPlugin}>
              B
            </MarkToolbarButton>
            <AllCommentsButton />
            <div className="ml-auto">
              <ModeToolbarButton />
            </div>
          </Toolbar>
          <Editor
            aria-label="Formatting suggestions document"
            className="h-auto min-h-[280px] ps-[clamp(24px,8%,48px)] pe-13 pb-16"
            variant="demo"
          />
        </EditorContainer>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export function SuggestionTableTab() {
  const [editor] = React.useState(() => {
    const current = createEditor({
      plugins: [
        ...BasicBlocksKit,
        ...BasicMarksKit,
        ...TableKit,
        ...SuggestionKit,
        ...DiscussionKit,
      ],
      userId: 'alice',
      initialValue: [
        {
          type: 'paragraph',
          children: [
            {
              text: 'Review the proposed row, or place the caret in a cell and use the table menu to suggest another row or column.',
            },
          ],
        },
        {
          type: 'table',
          children: [
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  header: true,
                  children: [
                    { type: 'paragraph', children: [{ text: 'Area' }] },
                  ],
                },
                {
                  type: 'tableCell',
                  header: true,
                  children: [
                    { type: 'paragraph', children: [{ text: 'Owner' }] },
                  ],
                },
              ],
            },
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  children: [
                    { type: 'paragraph', children: [{ text: 'Copy' }] },
                  ],
                },
                {
                  type: 'tableCell',
                  children: [
                    { type: 'paragraph', children: [{ text: 'Alice' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    // Fixed IDs render the same on the server and the client.
    current.update((tx) => {
      tx.history.skip();
      authoredPropose(tx, { changeId: 'added-table-row' });
      nodesInsert(
        tx,
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [{ type: 'paragraph', children: [{ text: 'Review' }] }],
            },
            {
              type: 'tableCell',
              children: [{ type: 'paragraph', children: [{ text: 'Bob' }] }],
            },
          ],
        },
        { at: [1, 2] }
      );
    });
    return current;
  });

  return (
    <UserDirectoryProvider initialUsers={tableUsers}>
      <EditorRoot editor={editor} authored={{ intent: 'propose' }}>
        <EditorContainer className="h-[400px]">
          <Toolbar className="border-b px-3 py-1">
            <UndoToolbarButton aria-label="Undo table suggestion decision" />
            <RedoToolbarButton aria-label="Redo table suggestion decision" />
            <TableToolbarButton />
            <AllCommentsButton />
            <div className="ml-auto">
              <ModeToolbarButton />
            </div>
          </Toolbar>
          <Editor
            aria-label="Table suggestions document"
            className="h-auto min-h-[260px] ps-[clamp(24px,8%,48px)] pe-13 pb-16"
            variant="demo"
          />
        </EditorContainer>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export function SuggestionViewTab() {
  const [initialValue] = React.useState(createSuggestionDocument);
  const editor = useCreateEditor({
    plugins: [...BasicBlocksKit, ...SuggestionKit],
    initialValue,
    userId: 'alice',
  });

  return (
    <EditorRoot editor={editor} readOnly>
      <SuggestionViewContent />
    </EditorRoot>
  );
}

function SuggestionViewContent() {
  const editor = useEditor();
  const pending = useAuthoredGroups().length;
  const projection = useEditorSelector(
    (current) => {
      const view = authoredView(current);

      return view.preview ?? 'markup';
    },
    { dependsOn: 'authored' }
  );

  return (
    <div className="p-4 sm:p-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
        <div className="flex h-11 items-center justify-between gap-3 border-b bg-muted/30 px-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400"
            />
            <span className="truncate font-medium text-foreground">
              {pending === 0
                ? 'No pending edits'
                : `${pending} pending ${pending === 1 ? 'edit' : 'edits'}`}
            </span>
          </div>
          <ToggleGroup
            aria-label="Document projection"
            className="rounded-md bg-muted p-0.5"
            onValueChange={(value) => {
              if (value === 'accepted' || value === 'proposed') {
                authoredSetView(editor, { preview: value });
              } else if (value === 'markup') {
                authoredSetView(editor, { intent: 'edit' });
              }
            }}
            size="sm"
            type="single"
            value={projection}
          >
            {(['accepted', 'proposed', 'markup'] as const).map((value) => (
              <ToggleGroupItem
                className="h-7 rounded-[5px] px-2.5 text-xs text-muted-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                key={value}
                value={value}
              >
                {value === 'accepted'
                  ? 'Accepted'
                  : value === 'proposed'
                    ? 'Proposed'
                    : 'Markup'}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <EditorContainer className="min-h-[320px] flex-1">
          <Editor
            aria-label="Suggestion projection document"
            className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pt-6 pb-10"
            readOnly
            variant="demo"
          />
        </EditorContainer>
      </div>
    </div>
  );
}

type SuggestionSnapshot = {
  document: InitialValue;
  comments: SavedComments | null;
};

export function SuggestionPersistenceTab() {
  const [saved, setSaved] = React.useState<SuggestionSnapshot | null>(null);
  const [loaded, setLoaded] = React.useState<SuggestionSnapshot>(() => ({
    document: createSuggestionDocument(),
    comments: null,
  }));
  const [status, setStatus] = React.useState(
    'Snapshots stay in memory in this example.'
  );
  const editor = useCreateEditor(
    {
      plugins: [
        ...BasicBlocksKit,
        ...SuggestionKit,
        ...DiscussionKit,
        CommentsPlugin.configure({
          initialState: {
            initialComments: loaded.comments,
          },
        }),
      ],
      initialValue: loaded.document,
      userId: 'alice',
    },
    [loaded]
  );

  return (
    <div className="flex w-full flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            setSaved(
              structuredClone({
                document: persistedGet(editor),
                comments: {
                  anchors: commentsAnchors(editor),
                  threads: commentsGetThreads(editor),
                },
              })
            );
            setStatus('Saved proposals and discussion threads in memory.');
          }}
          size="sm"
          variant="outline"
        >
          Save snapshot
        </Button>
        <Button
          disabled={!saved}
          onClick={() => {
            if (!saved) return;
            setLoaded(structuredClone(saved));
            setStatus(
              'Reloaded the saved proposals and threads with a fresh undo history. Unsaved changes were discarded.'
            );
          }}
          size="sm"
          variant="outline"
        >
          Reload snapshot
        </Button>
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {status}
      </p>
      <UserDirectoryProvider initialUsers={formatUsers}>
        <EditorRoot
          editor={editor}
          key={editor.id}
          authored={{ intent: 'propose' }}
        >
          <EditorContainer className="h-[280px] rounded-md border">
            <Toolbar className="border-b px-3 py-1">
              <UndoToolbarButton aria-label="Undo saved document change" />
              <RedoToolbarButton aria-label="Redo saved document change" />
              <AllCommentsButton />
              <div className="ml-auto">
                <ModeToolbarButton />
              </div>
            </Toolbar>
            <Editor
              aria-label="Saved suggestions document"
              className="h-auto min-h-[200px] ps-[clamp(24px,8%,48px)] pe-13 pb-12"
              variant="demo"
            />
          </EditorContainer>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
