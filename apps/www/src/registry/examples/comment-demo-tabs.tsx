'use client';

import { cn } from 'cn';
import {
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
} from 'lucide-react';
import type { InitialValue } from 'platejs';
import type {
  CommentAnchors,
  CommentsPluginState,
  SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { PointerPlugin } from 'platejs/dnd';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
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
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  commentUsers,
  createCommentSnapshot,
  createMemoryCommentStore,
} from './values/comment-value';

export const DEMO_COLUMN =
  'px-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]';
const DIVIDER = (
  <div aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
);

export const commentDocumentKits = [
  PointerPlugin,
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...LinkKit,
];

export const formatCommentCounts = (
  attached: number,
  unanchored: number,
  resolved: number,
  version?: number
) =>
  [
    `${attached} open`,
    ...(unanchored > 0
      ? [
          version
            ? `${unanchored} not in v${version}`
            : `${unanchored} unanchored`,
        ]
      : []),
    ...(resolved > 0 ? [`${resolved} resolved`] : []),
  ].join(' · ');

export function useCommentDemoEditor(
  initialValue: InitialValue,
  initialComments: SavedComments,
  options?: {
    deps?: React.DependencyList;
    mutate?: CommentsPluginState['mutate'];
  }
) {
  return useCreateEditor(
    {
      initialValue,
      plugins: [
        ...commentDocumentKits,
        ...DiscussionKit,
        CommentsPlugin.configure({
          initialState: {
            initialComments,
            ...(options?.mutate ? { mutate: options.mutate } : {}),
          },
        }),
      ],
      userId: 'alice',
    },
    options?.deps
  );
}

function CommentCountsTrigger({
  compactMobile,
  version,
}: {
  compactMobile?: boolean;
  version?: number;
}) {
  const comments = useEditor().plugin(CommentsPlugin).api;
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const a = comments.subscribeSnapshot(onChange);
      const b = comments.subscribeAttachments(onChange);
      return () => {
        a();
        b();
      };
    },
    [comments]
  );
  const readSummary = React.useCallback(() => {
    const { threadIds, visibleThreadIds } = comments.getSnapshot();
    const attached = visibleThreadIds.filter((id) => {
      const att = comments.attachment(id);
      return att?.type === 'range' && att.status === 'attached';
    }).length;
    return `${attached} open\0${formatCommentCounts(
      attached,
      visibleThreadIds.length - attached,
      threadIds.length - visibleThreadIds.length,
      version
    )}`;
  }, [comments, version]);
  const [shortCount, fullCounts] = React.useSyncExternalStore(
    subscribe,
    readSummary,
    readSummary
  ).split('\0');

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

export function CommentDemoShell({
  'aria-label': ariaLabel,
  banner,
  commentDisabled,
  compactMobileCounts,
  countsShortText,
  countsText,
  countsVersion,
  editorSlot,
  readOnly,
  showHistory = !readOnly,
  toolbar,
  toolbarEnd,
}: {
  'aria-label': string;
  banner?: React.ReactNode;
  commentDisabled?: boolean;
  compactMobileCounts?: boolean;
  countsShortText?: string;
  countsText?: string;
  countsVersion?: number;
  editorSlot?: React.ReactNode;
  readOnly?: boolean;
  showHistory?: boolean;
  toolbar?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
}) {
  const CommentButton = commentDisabled ? ToolbarButton : CommentToolbarButton;

  return (
    <EditorFrame className="min-h-[560px] in-data-[block-preview]:min-h-0">
      <EditorContainer>
        <Toolbar className="flex-wrap gap-1 border-b px-3 py-1">
          <CommentButton
            aria-label={commentDisabled ? 'Comment' : undefined}
            className="h-7 gap-1.5 px-2 text-xs"
            disabled={commentDisabled}
          >
            <MessageSquareTextIcon className="size-3.5" />
            <span className="hidden sm:inline">Comment</span>
          </CommentButton>
          {DIVIDER}
          {showHistory && (
            <>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
              {toolbar && DIVIDER}
            </>
          )}
          {toolbar}
          <div className="ms-auto flex items-center gap-2">
            {toolbarEnd}
            {countsText ? (
              <span
                aria-disabled="true"
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/50 bg-muted/40 px-2 text-xs font-medium text-muted-foreground tabular-nums"
              >
                <MessagesSquareIcon className="size-3.5" />
                {compactMobileCounts && countsShortText ? (
                  <>
                    <span className="sm:hidden">{countsShortText}</span>
                    <span className="hidden sm:inline">{countsText}</span>
                  </>
                ) : (
                  <span>{countsText}</span>
                )}
              </span>
            ) : (
              <CommentCountsTrigger
                compactMobile={compactMobileCounts}
                version={countsVersion}
              />
            )}
          </div>
        </Toolbar>
        {banner}
        {editorSlot ?? (
          <Editor
            aria-label={ariaLabel}
            className="h-auto pb-16"
            readOnly={readOnly}
            variant="demo"
          />
        )}
      </EditorContainer>
    </EditorFrame>
  );
}

type Revision = {
  commentAnchors: CommentAnchors;
  document: InitialValue;
  version: number;
};
type SnapshotPreview = {
  comments: SavedComments;
  document: InitialValue;
  version: number;
};

const persistenceInitial = createCommentSnapshot();

function SavedVersionPreview({
  onExit,
  snapshot,
  toolbar,
  toolbarEnd,
}: {
  onExit: () => void;
  snapshot: SnapshotPreview;
  toolbar: React.ReactNode;
  toolbarEnd: React.ReactNode;
}) {
  const editor = useCommentDemoEditor(snapshot.document, snapshot.comments, {
    deps: [snapshot],
  });
  return (
    <EditorRoot editor={editor} readOnly>
      <CommentDemoShell
        aria-label="Saved version document"
        banner={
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
              size="sm"
              variant="ghost"
              onClick={onExit}
            >
              Back to editor
            </Button>
          </div>
        }
        compactMobileCounts
        countsVersion={snapshot.version}
        readOnly
        showHistory
        toolbar={toolbar}
        toolbarEnd={toolbarEnd}
      />
    </EditorRoot>
  );
}

export function CommentPersistenceTab() {
  const [saved, setSaved] = React.useState<Revision>(() => ({
    commentAnchors: persistenceInitial.comments.anchors,
    document: persistenceInitial.document,
    version: 1,
  }));
  const [loaded, setLoaded] = React.useState<SnapshotPreview>(() => ({
    comments: persistenceInitial.comments,
    document: persistenceInitial.document,
    version: 1,
  }));
  const [preview, setPreview] = React.useState<SnapshotPreview | null>(null);
  const [status, setStatus] = React.useState<{
    kind: 'dirty' | 'reloaded' | 'saved';
    version: number;
  }>({ kind: 'saved', version: 1 });
  const [store] = React.useState(() =>
    createMemoryCommentStore(persistenceInitial.comments.threads)
  );
  const editor = useCommentDemoEditor(loaded.document, loaded.comments, {
    deps: [loaded],
    mutate: store.mutate,
  });

  const markDirty = React.useCallback(
    () => setStatus({ kind: 'dirty', version: saved.version }),
    [saved.version]
  );

  React.useEffect(
    () => editor.plugin(CommentsPlugin).api.subscribeAnchors(markDirty),
    [editor, markDirty]
  );

  const actions = [
    {
      disabled: preview !== null,
      label: 'Save snapshot',
      onSelect: () => {
        const version = saved.version + 1;
        setSaved(
          structuredClone({
            commentAnchors: editor.plugin(CommentsPlugin).api.anchors(),
            document: editor.read.value(),
            version,
          })
        );
        setPreview(null);
        setStatus({ kind: 'saved', version });
      },
    },
    {
      label: 'Reload',
      onSelect: () => {
        setLoaded(
          structuredClone({
            comments: {
              anchors: saved.commentAnchors,
              threads: store.threads(),
            },
            document: saved.document,
            version: saved.version,
          })
        );
        setPreview(null);
        setStatus({ kind: 'reloaded', version: saved.version });
      },
    },
    {
      active: preview !== null,
      label: 'Preview saved',
      mobileLabel: preview ? 'Back to editor' : 'Preview saved',
      onSelect: () =>
        setPreview(
          preview
            ? null
            : structuredClone({
                comments: {
                  anchors: saved.commentAnchors,
                  threads: store.threads(),
                },
                document: saved.document,
                version: saved.version,
              })
        ),
    },
  ];

  const statusLabel =
    status.kind === 'dirty'
      ? `Unsaved edits · v${status.version}`
      : `${status.kind === 'saved' ? 'Saved' : 'Reloaded'} · v${status.version}`;
  const persistenceStatus = (
    <span
      aria-live="polite"
      className={cn(
        'inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums',
        status.kind !== 'dirty'
          ? 'bg-muted text-muted-foreground'
          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
      )}
    >
      <span className="sm:hidden">
        {status.kind === 'dirty' ? `Unsaved · v${status.version}` : statusLabel}
      </span>
      <span className="hidden sm:inline">{statusLabel}</span>
    </span>
  );
  const persistenceToolbar = (
    <>
      <div className="hidden items-center gap-0.5 sm:flex">
        {actions.map((a) => (
          <Button
            key={a.label}
            aria-pressed={a.active}
            className="h-7 px-2.5 text-xs"
            disabled={a.disabled}
            size="sm"
            variant={a.active ? 'secondary' : 'ghost'}
            onClick={a.onSelect}
          >
            {a.label}
          </Button>
        ))}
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
            {actions.map((a) => (
              <DropdownMenuItem
                key={a.label}
                disabled={a.disabled}
                onSelect={a.onSelect}
              >
                {a.mobileLabel ?? a.label}
              </DropdownMenuItem>
            ))}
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
            snapshot={preview}
            toolbar={persistenceToolbar}
            toolbarEnd={persistenceStatus}
            onExit={() => setPreview(null)}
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
