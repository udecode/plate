'use client';

import {
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SettingsIcon,
} from 'lucide-react';
import { CommentsPlugin } from 'platejs/comments/react';
import { InkAIPlugin } from 'platejs/ink/ai';
import { InkPlugin } from 'platejs/ink/react';
import {
  createEditor,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import {
  AgentChat,
  type AgentChatInkRequest,
} from '@/registry/components/editor/agent-chat';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { InkKit } from '@/registry/components/editor/ink';
import {
  type InkSendHandler,
  registerInkSendHandler,
} from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { SettingsDialog } from '@/registry/components/editor/settings-dialog';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  clearSavedInkDemo,
  INITIAL_INK_DEMO_MESSAGES,
  parseSavedInkDemo,
  persistInkDemo,
  prepareInkDemoState,
  type SavedInkDemoState,
  setupInkDemoEditor,
  useInkDemoChat,
  useInkDemoReflow,
  USERS,
  useSavedInkDemo,
} from './values/ink-value';

const createInkDemoPlugins = (comments: SavedInkDemoState['comments']) => [
  ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
  ...DiscussionKit,
  CommentsPlugin.configure({ initialState: { initialComments: comments } }),
  ...InkKit,
  InkAIPlugin,
];

const buildInkDemoEditor = (state: SavedInkDemoState, userId: string) =>
  createEditor({
    initialValue: state.document,
    plugins: createInkDemoPlugins(state.comments),
    userId,
  });

function InkDemoSetup({
  onSeeded,
  onSend,
  seedInitial,
}: {
  onSeeded: () => void;
  onSend: InkSendHandler;
  seedInitial: boolean;
}) {
  const editor = useEditor();

  React.useEffect(
    () =>
      setupInkDemoEditor(editor, {
        onSeeded,
        seedInitial,
      }),
    [editor, onSeeded, seedInitial]
  );
  React.useEffect(
    () => registerInkSendHandler(editor, onSend),
    [editor, onSend]
  );

  return null;
}

function InkDemoHint({ hidden }: { hidden: boolean }) {
  const marking = useViewStore(InkPlugin, (s) => s.tool !== null);

  if (!marking || hidden) return null;

  return (
    <span className="pointer-events-none absolute top-3 left-1/2 z-30 max-w-[calc(100%-2rem)] -translate-x-1/2 truncate rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm">
      <span className="max-sm:hidden">
        Draw notes · Drag edge to reflow · Send for AI suggestions
      </span>
      <span className="sm:hidden">Draw notes · Tap Send for AI</span>
    </span>
  );
}

function InkDemoResizeHandle({
  handleProps,
}: {
  handleProps: ReturnType<typeof useInkDemoReflow>['handleProps'];
}) {
  const marking = useViewStore(InkPlugin, (s) => s.tool !== null);

  return (
    <div
      {...handleProps}
      className={
        marking
          ? 'group/handle absolute top-0 right-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] bottom-24 z-20 flex w-6 translate-x-1/2 cursor-ew-resize touch-none items-center justify-center data-[state=resizing]:select-none max-[539px]:hidden'
          : 'group/handle absolute inset-y-0 right-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] z-20 flex w-6 translate-x-1/2 cursor-ew-resize touch-none items-center justify-center data-[state=resizing]:select-none max-[539px]:hidden'
      }
    >
      <span
        aria-hidden="true"
        className={
          marking
            ? 'pointer-events-none absolute top-[calc(50%+3rem)] flex h-7 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background/95 shadow-xs transition-colors group-hover/handle:border-foreground/40 group-data-[state=resizing]/handle:border-foreground/50'
            : 'pointer-events-none absolute top-1/2 flex h-7 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background/95 shadow-xs transition-colors group-hover/handle:border-foreground/40 group-data-[state=resizing]/handle:border-foreground/50'
        }
      >
        <span className="h-3 w-0.5 rounded-full bg-muted-foreground/60" />
      </span>
    </div>
  );
}

export default function InkDemo() {
  const [resetKey, setResetKey] = React.useState(0);
  const saved = useSavedInkDemo();

  if (saved === undefined) return null;

  return (
    <InkDemoEditor
      initialState={parseSavedInkDemo(saved)}
      key={resetKey}
      onReset={() => {
        clearSavedInkDemo();
        setResetKey(resetKey + 1);
      }}
    />
  );
}

function InkDemoEditor({
  initialState,
  onReset,
}: {
  initialState: SavedInkDemoState;
  onReset: () => void;
}) {
  const { isDefaultDraft, state: safeState } = React.useMemo(
    () => prepareInkDemoState(initialState, buildInkDemoEditor, aiUser.id),
    [initialState]
  );
  const editor = useCreateEditor({
    initialValue: safeState.document,
    plugins: createInkDemoPlugins(safeState.comments),
    userId: 'alice',
  });
  const rootRef = React.useRef<HTMLDivElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const [interacted, setInteracted] = React.useState(false);
  const reflow = useInkDemoReflow({
    frameRef,
    rootRef,
    seededInitially: !isDefaultDraft,
  });
  const chat = useInkDemoChat<AgentChatInkRequest>(reflow.restore);

  const reflowLabel = reflow.playing ? 'Pause auto-reflow' : 'Play auto-reflow';
  const chatLabel = chat.open ? 'Close agent chat' : 'Open agent chat';

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (receipt.before.doc !== receipt.after.doc) persistInkDemo(editor);
      }),
    [editor]
  );

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="ink-demo"
      ref={rootRef}
    >
      <UserDirectoryProvider initialUsers={USERS}>
        <EditorRoot editor={editor}>
          <InkDemoSetup
            onSeeded={reflow.markSeeded}
            onSend={chat.send}
            seedInitial={isDefaultDraft}
          />
          <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b bg-background/95 px-2 sm:px-3">
            <div
              className="flex shrink-0 items-center"
              onPointerDownCapture={reflow.pause}
            >
              <ToolbarGroup>
                <DrawToolbarButton />
                <InkSwitchToolbarButton />
                <UndoToolbarButton
                  aria-label="Undo"
                  className="max-sm:hidden"
                />
                <RedoToolbarButton
                  aria-label="Redo"
                  className="max-sm:hidden"
                />
              </ToolbarGroup>
              <ToolbarGroup>
                <ModeToolbarButton />
                <span className="contents max-sm:hidden">
                  <CommentToolbarButton />
                </span>
                <AllCommentsButton />
                <SettingsDialog
                  trigger={
                    <ToolbarButton
                      aria-label="AI Settings"
                      tooltip="AI Settings"
                    >
                      <SettingsIcon />
                    </ToolbarButton>
                  }
                />
              </ToolbarGroup>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1.5">
              <ToolbarButton
                aria-label={reflowLabel}
                aria-pressed={reflow.playing}
                className="gap-1.5 px-2 text-xs font-medium max-[539px]:hidden"
                data-slot="ink-demo-reflow"
                data-state={reflow.playing ? 'playing' : 'paused'}
                onClick={reflow.toggle}
                tooltip={reflowLabel}
              >
                {reflow.playing ? <PauseIcon /> : <PlayIcon />}
                <span className="max-sm:hidden">
                  {reflow.playing ? 'Pause' : 'Reflow'}
                </span>
              </ToolbarButton>
              <ToolbarButton
                aria-expanded={chat.open}
                aria-label={chatLabel}
                className="gap-1.5 px-2 text-xs font-medium"
                data-slot="agent-chat-toggle"
                onClick={chat.toggle}
                pressed={chat.open}
                tooltip={chatLabel}
              >
                <PanelRightIcon />
                <span className="max-sm:hidden">Agent</span>
              </ToolbarButton>
              <ToolbarButton
                aria-label="Reset draft"
                onClick={onReset}
                tooltip="Reset draft"
              >
                <RotateCcwIcon />
              </ToolbarButton>
            </div>
          </FixedToolbar>
          <div
            className="@container relative flex min-h-0 flex-1"
            onKeyDownCapture={reflow.pause}
            onPointerDownCapture={(e) => {
              if ((e.target as Element).closest('[data-ink-layer]')) {
                reflow.pause();
                setInteracted(true);
              }
            }}
            style={
              { '--ink-col': `${reflow.columnWidth}px` } as React.CSSProperties
            }
          >
            <EditorFrame
              className="group/frame min-h-0 min-w-0 flex-1 max-[539px]:[&_[data-discussion-block-trigger]]:ms-0.5 max-[539px]:[&_[data-discussion-block-trigger]]:gap-0.5 max-[539px]:[&_[data-discussion-block-trigger]]:px-0.5! min-[540px]:[&_[data-discussion-block-trigger]]:translate-x-4 [&_[data-slot=discussion-block]]:flex [&_[data-slot=discussion-block]]:flex-row [&_div:has(>[data-discussion-block-trigger])]:relative [&_div:has(>[data-discussion-block-trigger])]:mb-0 [&_div:has(>[data-discussion-block-trigger])]:size-0"
              ref={frameRef}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] border-s border-dashed border-border/75 max-[539px]:hidden"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] border-s border-dashed border-border/75 transition-colors group-has-[[data-slot=ink-demo-resize-handle]:hover]/frame:border-foreground/45 group-has-[[data-slot=ink-demo-resize-handle][data-state=resizing]]/frame:border-foreground/55 max-[539px]:hidden"
              />
              <EditorContainer className="bg-transparent">
                <Editor
                  aria-label="Teatro Ristori dispatch draft"
                  className="w-full ps-7 pe-11 pt-14 pb-28 text-[17px] leading-[1.8] min-[540px]:px-[max(4.5rem,calc(50%-var(--ink-col)/2))] [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.65rem] [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-7 [&>div:nth-child(2)]:text-[13px] [&>div:nth-child(2)]:tracking-wide [&>div:nth-child(2)]:text-muted-foreground"
                  variant="none"
                />
              </EditorContainer>
              <InkDemoResizeHandle handleProps={reflow.handleProps} />
              <InkDemoHint hidden={interacted || chat.open} />
            </EditorFrame>
            {(chat.open || chat.pending.length > 0) && (
              <AgentChat
                access="suggest"
                className={
                  chat.open
                    ? 'w-80 shrink-0 border-s @max-[1024px]:absolute @max-[1024px]:inset-y-0 @max-[1024px]:end-0 @max-[1024px]:z-20 @max-[1024px]:shadow-lg'
                    : 'pointer-events-none invisible absolute inset-y-0 end-0 z-20 w-80 shrink-0 border-s'
                }
                initialMessages={INITIAL_INK_DEMO_MESSAGES}
                onClose={chat.close}
                onInkRequestHandled={chat.handled}
                pendingInkRequest={chat.pending[0] ?? null}
              />
            )}
          </div>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
