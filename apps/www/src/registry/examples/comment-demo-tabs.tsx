'use client';

import { createEditor, type InitialValue, type Value } from 'platejs';
import {
  BaseCommentsPlugin,
  type CommentAnchors,
  type CommentsPluginState,
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import {
  CommentComposer,
  CommentKit,
  createCommentValue,
} from '@/registry/components/editor/comment';
import { commentDecorationAttributes } from '@/registry/components/editor/comment-static';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { BaseLinkKit } from '@/registry/components/editor/link-static';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  commentUsers,
  commentValue,
  createCommentSnapshot,
} from '@/registry/examples/values/comment-value';

const overlapText =
  'Edit these overlapping comments, then undo and redo your changes.';

const overlapValue: Value = [
  { type: 'paragraph', children: [{ text: overlapText }] },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Click “overlapping” to open both threads. Delete the first paragraph’s text and use its comment button to find the conversations again.',
      },
    ],
  },
];

const overlapThreads: CommentThread[] = [
  {
    id: 'wording',
    userId: 'alice',
    createdAt: '2026-09-10T10:00:00.000Z',
    resolution: null,
    excerpt: 'these overlapping',
    target: { type: 'range' },
    messages: [
      {
        id: 'wording-message',
        userId: 'alice',
        createdAt: '2026-09-10T10:00:00.000Z',
        body: createCommentValue('Let’s keep this wording concise.'),
      },
    ],
  },
  {
    id: 'context',
    userId: 'bob',
    createdAt: '2026-09-10T10:01:00.000Z',
    resolution: null,
    excerpt: 'overlapping comments',
    target: { type: 'range' },
    messages: [
      {
        id: 'context-message',
        userId: 'bob',
        createdAt: '2026-09-10T10:01:00.000Z',
        body: createCommentValue(
          'This thread shares the word “overlapping” with Alice’s.'
        ),
      },
    ],
  },
];

const overlapFixture = createEditor({
  initialValue: overlapValue,
});
const firstOverlapAnchor = encodeCommentAnchor(overlapFixture, {
  anchor: { path: [0, 0], offset: 5 },
  focus: { path: [0, 0], offset: 22 },
});
const secondOverlapAnchor = encodeCommentAnchor(overlapFixture, {
  anchor: { path: [0, 0], offset: 11 },
  focus: { path: [0, 0], offset: 31 },
});
if (!firstOverlapAnchor || !secondOverlapAnchor) {
  throw new Error('Failed to encode overlap demo anchors');
}

const overlapInitialComments: SavedComments = {
  threads: overlapThreads,
  anchors: {
    [overlapThreads[0].id]: firstOverlapAnchor,
    [overlapThreads[1].id]: secondOverlapAnchor,
  },
};

export function CommentOverlapTab() {
  const editor = useCreateEditor({
    plugins: [
      ...BasicBlocksKit,
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: {
          initialComments: overlapInitialComments,
        },
      }),
    ],
    initialValue: overlapFixture.read.value(),
    userId: 'alice',
  });

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor}>
        <EditorContainer className="h-[360px]">
          <Toolbar className="border-b px-3 py-1">
            <UndoToolbarButton aria-label="Undo" />
            <RedoToolbarButton aria-label="Redo" />
            <CommentToolbarButton />
            <AllCommentsButton />
          </Toolbar>
          <Editor
            aria-label="Overlapping comments document"
            className="h-auto min-h-[280px] ps-[clamp(24px,8%,48px)] pe-13 pb-16"
            variant="demo"
          />
        </EditorContainer>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

type Revision = {
  commentAnchors: CommentAnchors;
  document: InitialValue;
};

const persistenceInitial = createCommentSnapshot();

export function CommentPersistenceTab() {
  const [saved, setSaved] = React.useState<Revision | null>(null);
  const [loaded, setLoaded] = React.useState<Revision>({
    commentAnchors: persistenceInitial.comments.anchors,
    document: persistenceInitial.document,
  });
  const [preview, setPreview] = React.useState<{
    comments: SavedComments;
    document: InitialValue;
  } | null>(null);
  const [failNext, setFailNext] = React.useState(true);
  const [status, setStatus] = React.useState(
    'Snapshots stay in memory in this example.'
  );
  const [persistence] = React.useState(() => {
    let rejectNextAction = true;
    const threadTable = new Map<string, CommentThread>(
      persistenceInitial.comments.threads.map((thread) => [thread.id, thread])
    );
    const mutate: CommentsPluginState['mutate'] = (request) => {
      if (
        (request.operation === 'reply' || request.operation === 'reopen') &&
        rejectNextAction
      ) {
        rejectNextAction = false;
        setFailNext(false);
        return { status: 'reject', code: 'simulated-failure' };
      }
      const id = request.proposed?.id ?? request.previous?.id;
      if (request.proposed) {
        threadTable.set(request.proposed.id, request.proposed);
      } else if (id) threadTable.delete(id);
      return { status: 'commit', thread: request.proposed };
    };
    return {
      mutate,
      threads: () => [...threadTable.values()],
      simulateFailure: () => {
        rejectNextAction = true;
        setFailNext(true);
      },
    };
  });
  const editor = useCreateEditor(
    {
      plugins: [
        ...BasicBlocksKit,
        ...LinkKit,
        ...DiscussionKit,
        CommentsPlugin.configure({
          initialState: {
            initialComments: {
              anchors: loaded.commentAnchors,
              threads: persistence.threads(),
            },
            mutate: persistence.mutate,
          },
        }),
      ],
      initialValue: loaded.document,
      userId: 'alice',
    },
    [loaded]
  );

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor} key={editor.id}>
        <div className="flex w-full flex-col gap-4 p-4 sm:p-6">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setSaved(
                  structuredClone({
                    commentAnchors: editor.plugin(CommentsPlugin).api.anchors(),
                    document: editor.read.value(),
                  })
                );
                setStatus(
                  'Saved the document and its comment anchors in memory.'
                );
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
                setPreview(null);
                setStatus(
                  'Reloaded the saved snapshot in a fresh editor with an empty undo history.'
                );
              }}
              size="sm"
              variant="outline"
            >
              Reload snapshot
            </Button>
            <Button
              disabled={!saved}
              onClick={() => {
                if (!saved) return;
                setPreview(
                  structuredClone({
                    comments: {
                      anchors: saved.commentAnchors,
                      threads: persistence.threads(),
                    },
                    document: saved.document,
                  })
                );
              }}
              size="sm"
              variant="outline"
            >
              Preview saved version with current comments
            </Button>
          </div>
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {status}
          </p>
          <EditorContainer className="h-[280px] rounded-md border">
            <Toolbar className="border-b px-3 py-1">
              <CommentToolbarButton />
              <AllCommentsButton />
            </Toolbar>
            <Editor
              aria-label="Saved comments document"
              className="h-auto min-h-[240px] ps-[clamp(24px,8%,48px)] pe-13 pb-12"
              variant="demo"
            />
          </EditorContainer>
          <div className="flex flex-col gap-3 rounded-md border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">
                Try a failed reply or reopen
              </p>
              <Button
                disabled={failNext}
                onClick={persistence.simulateFailure}
                size="sm"
                variant="outline"
              >
                Simulate next failure
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              Reply to Charlie’s thread.{' '}
              {failNext
                ? 'The next reply or reopen will fail. Try again afterward; your reply draft is preserved.'
                : 'The next reply or reopen will succeed.'}
            </p>
            <SimulatedFailureReply onSaved={setStatus} />
          </div>
          {preview && <HistoricalComments snapshot={preview} />}
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

function SimulatedFailureReply({
  onSaved,
}: {
  onSaved: (status: string) => void;
}) {
  const editor = useEditor();

  return (
    <CommentComposer
      ariaLabel="Reply with simulated failure"
      onSubmit={async (body) => {
        const result = await editor
          .plugin(CommentsPlugin)
          .api.reply('discussion1', body);
        if (result.status === 'applied') {
          editor.plugin(CommentsPlugin).api.setActive(['discussion1']);
          onSaved('Reply saved to the thread table; reload keeps it.');
        }
        return result;
      }}
      placeholder="Write a reply, then try sending it twice..."
    />
  );
}

function HistoricalComments({
  snapshot,
}: {
  snapshot: { comments: SavedComments; document: InitialValue };
}) {
  const editor = useCreateEditor(
    {
      plugins: [
        ...BasicBlocksKit,
        ...LinkKit,
        ...CommentKit,
        CommentsPlugin.configure({
          initialState: { initialComments: snapshot.comments },
        }),
      ],
      initialValue: snapshot.document,
    },
    [snapshot]
  );

  return (
    <section className="flex flex-col gap-3 rounded-md border p-4">
      <h3 className="text-sm font-medium">
        Saved version with current comments
      </h3>
      <p className="text-sm text-muted-foreground">
        Conversations stay current. Comments without a target in this version
        are unavailable.
      </p>
      <EditorRoot editor={editor} readOnly>
        <EditorContainer>
          <Toolbar className="border-b px-3 py-1">
            <AllCommentsButton />
          </Toolbar>
          <Editor
            aria-label="Historical comments document"
            readOnly
            variant="demo"
          />
        </EditorContainer>
      </EditorRoot>
    </section>
  );
}

const reviewSnapshot = createCommentSnapshot(commentValue.slice(0, 2));

export function CommentReviewTab() {
  const editor = useCreateEditor({
    plugins: [
      ...BasicBlocksKit,
      ...LinkKit,
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: {
          initialComments: reviewSnapshot.comments,
        },
      }),
    ],
    initialValue: reviewSnapshot.document,
    userId: 'alice',
  });
  const staticEditor = useCreateEditor({
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseLinkKit,
      BaseCommentsPlugin.configure({
        initialState: { initialComments: reviewSnapshot.comments },
        decorate: { attributes: commentDecorationAttributes },
      }),
    ],
    initialValue: reviewSnapshot.document,
  });

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <div className="flex w-full flex-col gap-6 p-4 sm:p-6">
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Read-only document</h3>
          <p className="text-sm text-muted-foreground">
            Open highlights to read and reply, or select text and click Comment
            to start a thread. The document itself cannot be edited.
          </p>
          <EditorRoot editor={editor} readOnly>
            <EditorContainer className="h-auto rounded-md border">
              <Toolbar className="border-b px-3 py-1">
                <CommentToolbarButton />
                <AllCommentsButton />
              </Toolbar>
              <Editor
                aria-label="Read-only comments document"
                className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pb-6"
                readOnly
                variant="demo"
              />
            </EditorContainer>
          </EditorRoot>
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Static snapshot</h3>
          <p className="text-sm text-muted-foreground">
            The same initial document and ranges, rendered without editing or
            thread controls.
          </p>
          <div className="rounded-md border px-8 py-4">
            <EditorStatic
              aria-label="Static comments document"
              editor={staticEditor}
            />
          </div>
        </section>
      </div>
    </UserDirectoryProvider>
  );
}
