'use client';

import { cn } from 'cn';
import {
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
} from 'lucide-react';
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
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { createCommentValue } from '@/registry/components/editor/comment';
import { commentDecorationAttributes } from '@/registry/components/editor/comment-static';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { BaseLinkKit } from '@/registry/components/editor/link-static';
import { ListKit } from '@/registry/components/editor/list';
import { BaseListKit } from '@/registry/components/editor/list-static';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  commentUsers,
  createBaselineCommentRevision,
  createCommentSnapshot,
} from './values/comment-value';

// Matches Editor variant="demo" so static and nested content share its column.
const DEMO_COLUMN =
  'px-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]';

export const commentDocumentKits = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...LinkKit,
];

function CommentCountsTrigger({
  compactMobile,
  version,
}: {
  compactMobile?: boolean;
  version?: number;
} = {}) {
  const comments = useEditor().plugin(CommentsPlugin).api;
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const stopSnapshot = comments.subscribeSnapshot(listener);
      const stopAttachments = comments.subscribeAttachments(listener);
      return () => {
        stopSnapshot();
        stopAttachments();
      };
    },
    [comments]
  );
  const getCounts = React.useCallback(() => {
    const { threadIds, visibleThreadIds } = comments.getSnapshot();
    const resolved = threadIds.length - visibleThreadIds.length;
    let attachedOpen = 0;
    let unanchoredOpen = 0;
    for (const id of visibleThreadIds) {
      const attachment = comments.attachment(id);
      if (attachment?.type === 'range' && attachment.status === 'attached') {
        attachedOpen += 1;
      } else {
        unanchoredOpen += 1;
      }
    }
    const parts = [`${attachedOpen} open`];
    if (unanchoredOpen > 0) {
      parts.push(
        version
          ? `${unanchoredOpen} not in v${version}`
          : `${unanchoredOpen} unanchored`
      );
    }
    if (resolved > 0) parts.push(`${resolved} resolved`);
    return `${attachedOpen} open|${parts.join(' · ')}`;
  }, [comments, version]);
  const raw = React.useSyncExternalStore(subscribe, getCounts, getCounts);
  const sep = raw.indexOf('|');
  const shortCount = raw.slice(0, sep);
  const fullCounts = raw.slice(sep + 1);

  return (
    <AllCommentsButton className="h-7 shrink-0 gap-1.5 rounded-md border border-border/70 bg-background px-2 text-xs font-medium text-foreground shadow-2xs hover:bg-accent">
      <MessagesSquareIcon className="size-3.5 text-muted-foreground" />
      {compactMobile ? (
        <>
          <span className="tabular-nums sm:hidden">{shortCount}</span>
          <span className="hidden tabular-nums sm:inline">{fullCounts}</span>
        </>
      ) : (
        <span className="tabular-nums">{fullCounts}</span>
      )}
    </AllCommentsButton>
  );
}

function CommentActionButton({ disabled }: { disabled?: boolean } = {}) {
  if (disabled) {
    return (
      <ToolbarButton
        aria-label="Comment"
        className="h-7 gap-1.5 px-2 text-xs"
        disabled
      >
        <MessageSquareTextIcon className="size-3.5" />
        <span className="hidden sm:inline">Comment</span>
      </ToolbarButton>
    );
  }

  return (
    <CommentToolbarButton className="h-7 gap-1.5 px-2 text-xs">
      <MessageSquareTextIcon className="size-3.5" />
      <span className="hidden sm:inline">Comment</span>
    </CommentToolbarButton>
  );
}

export function CommentDemoShell({
  'aria-label': ariaLabel,
  children,
  compactMobileCounts,
  readOnly,
  toolbar,
  toolbarEnd,
}: {
  'aria-label': string;
  children?: React.ReactNode;
  compactMobileCounts?: boolean;
  readOnly?: boolean;
  toolbar?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
}) {
  return (
    <EditorFrame className="min-h-[560px] in-data-[block-preview]:min-h-0">
      <EditorContainer>
        <Toolbar className="flex-wrap gap-1 border-b px-3 py-1">
          <CommentActionButton />
          <ToolbarDivider />
          {!readOnly && (
            <>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
              {toolbar && <ToolbarDivider />}
            </>
          )}
          {toolbar}
          <div className="ms-auto flex items-center gap-2">
            {toolbarEnd}
            <CommentCountsTrigger compactMobile={compactMobileCounts} />
          </div>
        </Toolbar>
        <Editor
          aria-label={ariaLabel}
          className="h-auto pb-16"
          readOnly={readOnly}
          variant="demo"
        />
        {children}
      </EditorContainer>
    </EditorFrame>
  );
}

function ToolbarDivider() {
  return <div aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />;
}

const overlapParagraph =
  'Failed deliveries retry with exponential backoff for up to 24 hours, then move to the dead-letter queue for manual replay.';
const signatureParagraph =
  'Every request carries an HMAC-SHA256 signature header with a 5-minute replay tolerance so receivers can reject stale payloads.';
const rawBodyTail =
  ' against the signing secret and timestamp before parsing JSON.';
const deadLetterNote =
  'Enterprise workspaces can request a 72-hour dead-letter retention window through Support.';

const overlapValue: Value = [
  { type: 'heading', level: 2, children: [{ text: 'Webhook delivery' }] },
  { type: 'paragraph', children: [{ text: overlapParagraph }] },
  {
    type: 'heading',
    level: 3,
    children: [{ text: 'Verification and replay' }],
  },
  { type: 'paragraph', children: [{ text: signatureParagraph }] },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      { text: 'Include ' },
      { text: 'X-Plate-Signature', code: true },
      { text: ' and ' },
      { text: 'X-Plate-Timestamp', code: true },
      { text: ' headers on every attempt with a stable event ID.' },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      { text: 'Verify ' },
      { text: 'raw request bodies', bold: true },
      { text: rawBodyTail },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      { text: 'Delivery logs stay searchable for 30 days in the dashboard.' },
    ],
  },
  {
    type: 'blockquote',
    children: [{ type: 'paragraph', children: [{ text: deadLetterNote }] }],
  },
];

const overlapThreads: CommentThread[] = [
  {
    id: 'backoff',
    userId: 'alice',
    createdAt: '2026-09-10T10:00:00.000Z',
    resolution: null,
    excerpt: 'exponential backoff for up to 24 hours',
    target: { type: 'range' },
    messages: [
      {
        id: 'backoff-message',
        userId: 'alice',
        createdAt: '2026-09-10T10:00:00.000Z',
        body: createCommentValue(
          'Can we state the longest interval? Customers ask whether it caps at one hour.'
        ),
      },
    ],
  },
  {
    id: 'dead-letter',
    userId: 'bob',
    createdAt: '2026-09-10T10:01:00.000Z',
    resolution: null,
    excerpt: 'up to 24 hours, then move to the dead-letter queue',
    target: { type: 'range' },
    messages: [
      {
        id: 'dead-letter-message',
        userId: 'bob',
        createdAt: '2026-09-10T10:01:00.000Z',
        body: createCommentValue(
          'Enterprise asked for 72 hours before anything reaches the dead-letter queue.'
        ),
      },
    ],
  },
  {
    id: 'sig-algo',
    userId: 'charlie',
    createdAt: '2026-09-10T10:04:00.000Z',
    resolution: null,
    excerpt: 'HMAC-SHA256 signature header with a 5-minute replay tolerance',
    target: { type: 'range' },
    messages: [
      {
        id: 'sig-algo-message',
        userId: 'charlie',
        createdAt: '2026-09-10T10:04:00.000Z',
        body: createCommentValue(
          'Link to the SDK verifier helper here so teams do not roll constant-time comparisons by hand.'
        ),
      },
    ],
  },
  {
    id: 'sig-header',
    userId: 'alice',
    createdAt: '2026-09-10T10:06:00.000Z',
    resolution: null,
    excerpt: 'signature header with a 5-minute replay',
    target: { type: 'range' },
    messages: [
      {
        id: 'sig-header-message',
        userId: 'alice',
        createdAt: '2026-09-10T10:06:00.000Z',
        body: createCommentValue(
          'Clarify that signing secrets rotate with a 24-hour dual-key overlap window.'
        ),
      },
    ],
  },
  {
    id: 'replay-window',
    userId: 'bob',
    createdAt: '2026-09-10T10:08:00.000Z',
    resolution: null,
    excerpt: '5-minute replay tolerance',
    target: { type: 'range' },
    messages: [
      {
        id: 'replay-window-message',
        userId: 'bob',
        createdAt: '2026-09-10T10:08:00.000Z',
        body: createCommentValue(
          'Five minutes matches Stripe; keep this configurable in the Node SDK.'
        ),
      },
    ],
  },
  {
    id: 'raw-body-sig',
    userId: 'charlie',
    createdAt: '2026-09-10T10:12:00.000Z',
    resolution: null,
    excerpt: 'raw request bodies against the signing secret',
    target: { type: 'range' },
    messages: [
      {
        id: 'raw-body-sig-message',
        userId: 'charlie',
        createdAt: '2026-09-10T10:12:00.000Z',
        body: createCommentValue(
          'Next.js App Router needs req.text() here; worth calling out in the guide.'
        ),
      },
    ],
  },
  {
    id: 'timestamp-skew',
    userId: 'alice',
    createdAt: '2026-09-10T10:14:00.000Z',
    resolution: null,
    excerpt: 'signing secret and timestamp before parsing JSON',
    target: { type: 'range' },
    messages: [
      {
        id: 'timestamp-skew-message',
        userId: 'alice',
        createdAt: '2026-09-10T10:14:00.000Z',
        body: createCommentValue(
          'Specify Unix seconds (UTC) so receivers do not parse milliseconds by mistake.'
        ),
      },
    ],
  },
];

const overlapFixture = createEditor({
  plugins: [
    ...BaseBasicBlocksKit,
    ...BaseBasicMarksKit,
    ...BaseListKit,
    ...BaseLinkKit,
  ],
  initialValue: overlapValue,
});

const sliceRange = (path: number[], text: string, quote: string) => {
  const offset = text.indexOf(quote);
  if (offset === -1) throw new Error(`Missing overlap quote: ${quote}`);
  return {
    anchor: { path, offset },
    focus: { path, offset: offset + quote.length },
  };
};

const overlapRanges = {
  backoff: sliceRange(
    [1, 0],
    overlapParagraph,
    'exponential backoff for up to 24 hours'
  ),
  'dead-letter': sliceRange(
    [1, 0],
    overlapParagraph,
    'up to 24 hours, then move to the dead-letter queue'
  ),
  'sig-algo': sliceRange(
    [3, 0],
    signatureParagraph,
    'HMAC-SHA256 signature header with a 5-minute replay tolerance'
  ),
  'sig-header': sliceRange(
    [3, 0],
    signatureParagraph,
    'signature header with a 5-minute replay'
  ),
  'replay-window': sliceRange(
    [3, 0],
    signatureParagraph,
    '5-minute replay tolerance'
  ),
  'raw-body-sig': {
    anchor: { path: [5, 1], offset: 0 },
    focus: {
      path: [5, 2],
      offset: ' against the signing secret'.length,
    },
  },
  'timestamp-skew': sliceRange(
    [5, 2],
    rawBodyTail,
    'signing secret and timestamp before parsing JSON'
  ),
};

const overlapAnchors = Object.fromEntries(
  Object.entries(overlapRanges).map(([id, range]) => {
    const anchor = encodeCommentAnchor(overlapFixture, range);
    if (!anchor) {
      throw new Error(`Failed to encode overlap anchor: ${id}`);
    }
    return [id, anchor];
  })
);

const overlapInitialComments: SavedComments = {
  threads: overlapThreads,
  anchors: overlapAnchors,
};

export function CommentOverlapTab() {
  const editor = useCreateEditor({
    plugins: [
      ...commentDocumentKits,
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
        <CommentDemoShell aria-label="Webhook delivery document" />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

type Revision = {
  commentAnchors: CommentAnchors;
  document: InitialValue;
  version: number;
};

const persistenceInitial = createCommentSnapshot();
const persistenceBaseline = createBaselineCommentRevision();

export function CommentPersistenceTab() {
  const [saved, setSaved] = React.useState<Revision>(() => ({
    commentAnchors: persistenceBaseline.commentAnchors,
    document: persistenceBaseline.document,
    version: 1,
  }));
  const [loaded, setLoaded] = React.useState<Revision>(() => ({
    commentAnchors: persistenceInitial.comments.anchors,
    document: persistenceInitial.document,
    version: 1,
  }));
  const [preview, setPreview] = React.useState<{
    comments: SavedComments;
    document: InitialValue;
    version: number;
  } | null>(null);
  const [isDirty, setIsDirty] = React.useState(true);
  const [status, setStatus] = React.useState<{
    fresh: boolean;
    label: string;
    short: string;
  }>({ fresh: false, label: 'Unsaved edits · v1', short: 'Unsaved · v1' });
  const [threadTable] = React.useState(() => {
    const threads = new Map<string, CommentThread>(
      persistenceInitial.comments.threads.map((thread) => [thread.id, thread])
    );
    const mutate: CommentsPluginState['mutate'] = (request) => {
      const id = request.proposed?.id ?? request.previous?.id;
      if (request.proposed) {
        threads.set(request.proposed.id, request.proposed);
      } else if (id) threads.delete(id);
      return { status: 'commit', thread: request.proposed };
    };
    return { mutate, threads: () => [...threads.values()] };
  });
  const editor = useCreateEditor(
    {
      plugins: [
        ...commentDocumentKits,
        ...DiscussionKit,
        CommentsPlugin.configure({
          initialState: {
            initialComments: {
              anchors: loaded.commentAnchors,
              threads: threadTable.threads(),
            },
            mutate: threadTable.mutate,
          },
        }),
      ],
      initialValue: loaded.document,
      userId: 'alice',
    },
    [loaded]
  );

  const markDirty = React.useCallback(() => {
    setIsDirty(true);
    setStatus({
      fresh: false,
      label: `Unsaved edits · v${saved.version}`,
      short: `Unsaved · v${saved.version}`,
    });
  }, [saved.version]);

  React.useEffect(
    () => editor.plugin(CommentsPlugin).api.subscribeAnchors(markDirty),
    [editor, markDirty]
  );

  const togglePreview = () => {
    setPreview(
      preview
        ? null
        : structuredClone({
            comments: {
              anchors: saved.commentAnchors,
              threads: threadTable.threads(),
            },
            document: saved.document,
            version: saved.version,
          })
    );
  };

  const handleSave = () => {
    const nextVersion = saved.version + 1;
    setSaved(
      structuredClone({
        commentAnchors: editor.plugin(CommentsPlugin).api.anchors(),
        document: editor.read.value(),
        version: nextVersion,
      })
    );
    setIsDirty(false);
    setPreview(null);
    setStatus({
      fresh: true,
      label: `Saved v${nextVersion}`,
      short: `Saved v${nextVersion}`,
    });
  };

  const handleReload = () => {
    setLoaded(structuredClone(saved));
    setIsDirty(false);
    setPreview(null);
    setStatus({
      fresh: true,
      label: `Reloaded v${saved.version}`,
      short: `Reloaded v${saved.version}`,
    });
  };

  const persistenceStatus = (
    <span
      aria-live="polite"
      className={cn(
        'inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums',
        status.fresh
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
      )}
    >
      <span className="sm:hidden">{status.short}</span>
      <span className="hidden sm:inline">{status.label}</span>
    </span>
  );

  const persistenceToolbar = (
    <>
      <div className="hidden items-center gap-0.5 sm:flex">
        <Button
          className="h-7 px-2.5 text-xs"
          disabled={preview !== null || !isDirty}
          onClick={handleSave}
          size="sm"
          variant="ghost"
        >
          Save snapshot
        </Button>
        <Button
          className="h-7 px-2.5 text-xs"
          onClick={handleReload}
          size="sm"
          variant="ghost"
        >
          Reload
        </Button>
        <Button
          aria-pressed={preview !== null}
          className="h-7 px-2.5 text-xs"
          onClick={togglePreview}
          size="sm"
          variant={preview ? 'secondary' : 'ghost'}
        >
          Preview saved
        </Button>
      </div>
      <div className="sm:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button
              aria-label="Snapshot actions"
              className="h-7 w-7 p-0"
              size="sm"
              type="button"
              variant="ghost"
            >
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              disabled={preview !== null || !isDirty}
              onSelect={handleSave}
            >
              Save snapshot
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={handleReload}>Reload</DropdownMenuItem>
            <DropdownMenuItem onSelect={togglePreview}>
              {preview ? 'Back to editor' : 'Preview saved'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor} key={editor.id} onValueChange={markDirty}>
        {preview ? (
          <SavedVersionPreview
            onExit={() => setPreview(null)}
            snapshot={preview}
            toolbar={persistenceToolbar}
            toolbarEnd={persistenceStatus}
          />
        ) : (
          <CommentDemoShell
            aria-label="Saved comments document"
            compactMobileCounts
            toolbar={persistenceToolbar}
            toolbarEnd={persistenceStatus}
          />
        )}
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

function SavedVersionPreview({
  onExit,
  snapshot,
  toolbar,
  toolbarEnd,
}: {
  onExit: () => void;
  snapshot: {
    comments: SavedComments;
    document: InitialValue;
    version: number;
  };
  toolbar: React.ReactNode;
  toolbarEnd?: React.ReactNode;
}) {
  const editor = useCreateEditor(
    {
      plugins: [
        ...commentDocumentKits,
        ...DiscussionKit,
        CommentsPlugin.configure({
          initialState: { initialComments: snapshot.comments },
        }),
      ],
      initialValue: snapshot.document,
      userId: 'alice',
    },
    [snapshot]
  );

  return (
    <EditorRoot editor={editor} readOnly>
      <EditorFrame className="min-h-[560px] in-data-[block-preview]:min-h-0">
        <EditorContainer>
          <Toolbar className="flex-wrap gap-1 border-b px-3 py-1">
            <CommentActionButton />
            <ToolbarDivider />
            <UndoToolbarButton aria-label="Undo" />
            <RedoToolbarButton aria-label="Redo" />
            <ToolbarDivider />
            {toolbar}
            <div className="ms-auto flex items-center gap-2">
              {toolbarEnd}
              <CommentCountsTrigger compactMobile version={snapshot.version} />
            </div>
          </Toolbar>
          <div
            className={cn(
              DEMO_COLUMN,
              'flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 py-2'
            )}
          >
            <span className="text-xs text-muted-foreground">
              Viewing saved snapshot v{snapshot.version} with current comments
            </span>
            <Button
              className="h-6 px-2 text-xs"
              onClick={onExit}
              size="sm"
              variant="ghost"
            >
              Back to editor
            </Button>
          </div>
          <Editor
            aria-label="Saved version document"
            className="h-auto pb-16"
            readOnly
            variant="demo"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

const reviewSnapshot = createCommentSnapshot();

export function CommentReviewTab() {
  const [view, setView] = React.useState<'comment-only' | 'static'>(
    'comment-only'
  );
  const editor = useCreateEditor({
    plugins: [
      ...commentDocumentKits,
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
      ...BaseBasicMarksKit,
      ...BaseListKit,
      ...BaseLinkKit,
      BaseCommentsPlugin.configure({
        initialState: { initialComments: reviewSnapshot.comments },
        decorate: { attributes: commentDecorationAttributes },
      }),
    ],
    initialValue: reviewSnapshot.document,
  });

  const staticOpenCount = reviewSnapshot.comments.threads.filter(
    (thread) => thread.resolution === null
  ).length;
  const staticResolvedCount =
    reviewSnapshot.comments.threads.length - staticOpenCount;
  const staticCounts =
    staticResolvedCount > 0
      ? `${staticOpenCount} open · ${staticResolvedCount} resolved`
      : `${staticOpenCount} open`;

  return (
    <UserDirectoryProvider initialUsers={commentUsers}>
      <EditorRoot editor={editor} readOnly>
        <EditorFrame className="min-h-[560px] in-data-[block-preview]:min-h-0">
          <EditorContainer>
            <Toolbar className="flex-wrap gap-1 border-b px-3 py-1">
              <CommentActionButton disabled={view === 'static'} />
              <ToolbarDivider />
              <div
                aria-label="Review view"
                className="flex h-7 items-center gap-0.5 rounded-md border bg-muted/40 p-0.5"
                role="group"
              >
                <Button
                  aria-pressed={view === 'comment-only'}
                  className="h-full px-2 text-xs"
                  onClick={() => setView('comment-only')}
                  size="sm"
                  type="button"
                  variant={view === 'comment-only' ? 'secondary' : 'ghost'}
                >
                  Comment-only
                </Button>
                <Button
                  aria-pressed={view === 'static'}
                  className="h-full px-2 text-xs"
                  onClick={() => setView('static')}
                  size="sm"
                  type="button"
                  variant={view === 'static' ? 'secondary' : 'ghost'}
                >
                  Static snapshot
                </Button>
              </div>
              <div className="ms-auto flex items-center gap-2">
                <span className="hidden shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground sm:inline-flex">
                  {view === 'comment-only' ? 'Text locked' : 'Static HTML'}
                </span>
                {view === 'comment-only' ? (
                  <CommentCountsTrigger />
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/50 bg-muted/40 px-2 text-xs font-medium text-muted-foreground tabular-nums"
                  >
                    <MessagesSquareIcon className="size-3.5" />
                    <span>{staticCounts}</span>
                  </span>
                )}
              </div>
            </Toolbar>
            {view === 'comment-only' ? (
              <Editor
                aria-label="Read-only comments document"
                className="h-auto pb-16"
                readOnly
                variant="demo"
              />
            ) : (
              <EditorStatic
                aria-label="Static comments document"
                className={cn(
                  'h-auto pb-16 [&>blockquote+h3]:mt-[calc(1em+0.25rem)]',
                  DEMO_COLUMN
                )}
                editor={staticEditor}
                variant="demo"
              />
            )}
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
