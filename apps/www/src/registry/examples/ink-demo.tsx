'use client';

import {
  MessageSquareTextIcon,
  PlayIcon,
  RotateCcwIcon,
  SettingsIcon,
} from 'lucide-react';
import { CommentsPlugin } from 'platejs/comments/react';
import { InkPlugin } from 'platejs/ink/react';
import {
  createEditor,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { SettingsDialog } from '@/registry/components/editor/settings-dialog';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  clearSavedInkDemo,
  EDITORIAL_PEN,
  INITIAL_INK_DEMO_STATE,
  parseSavedInkDemo,
  persistInkDemo,
  readSavedInkDemo,
  resolveSavedInkDemo,
  type SavedInkDemoState,
  scheduleInkDemoSeed,
  subscribeInkDemo,
  USERS,
  useInkDemoColumn,
} from '@/registry/examples/values/ink-value';

const subscribe = () => () => {};
const readNothing = () => undefined;
const createInkDemoPlugins = (comments: SavedInkDemoState['comments']) => [
  ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
  ...DiscussionKit,
  CommentsPlugin.configure({ initialState: { initialComments: comments } }),
  ...InkKit,
];

function InkDemoSetup({
  hidden,
  onSend,
  seedInitial,
}: {
  hidden: boolean;
  onSend: (request: Omit<AgentChatInkRequest, 'id'>) => void;
  seedInitial: boolean;
}) {
  const editor = useEditor();
  const marking = useViewStore(InkPlugin, (s) => s.tool !== null);

  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
  }, [editor]);
  React.useEffect(
    () => (seedInitial ? scheduleInkDemoSeed(editor) : undefined),
    [editor, seedInitial]
  );
  React.useEffect(
    () => registerInkSendHandler(editor, onSend),
    [editor, onSend]
  );

  if (!marking || hidden) return null;

  return (
    <span className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm max-sm:hidden">
      Drag to mark up · Drag dotted edge to reflow · Esc to exit
    </span>
  );
}

export default function InkDemo() {
  const [resetKey, setResetKey] = React.useState(0);
  const saved = React.useSyncExternalStore(
    subscribe,
    readSavedInkDemo,
    readNothing
  );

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
  const safeState = React.useMemo(
    () =>
      resolveSavedInkDemo(initialState, (state) =>
        createEditor({
          initialValue: state.document,
          plugins: createInkDemoPlugins(state.comments),
          userId: 'alice',
        })
      ),
    [initialState]
  );
  const editor = useCreateEditor({
    initialValue: safeState.document,
    plugins: createInkDemoPlugins(safeState.comments),
    userId: 'alice',
  });
  const nextIdRef = React.useRef(0);
  const [interacted, setInteracted] = React.useState(false);
  const [chatOpen, setChatOpen] = React.useState(false);
  const [pending, setPending] = React.useState<AgentChatInkRequest[]>([]);
  const {
    columnWidth,
    frameRef,
    handleProps,
    playReflow,
    reflowing,
    resizing,
  } = useInkDemoColumn(() => setInteracted(true));

  const handleSend = React.useCallback(
    (request: Omit<AgentChatInkRequest, 'id'>) => {
      nextIdRef.current += 1;
      setPending((items) => [...items, { id: nextIdRef.current, ...request }]);
    },
    []
  );

  React.useEffect(() => subscribeInkDemo(editor), [editor]);

  return (
    <div className="flex h-full flex-col bg-background" data-slot="ink-demo">
      <UserDirectoryProvider initialUsers={USERS}>
        <EditorRoot
          editor={editor}
          onValueChange={() => persistInkDemo(editor)}
        >
          <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b bg-background/95 px-2 sm:px-3">
            <ToolbarGroup>
              <DrawToolbarButton />
              <InkSwitchToolbarButton />
              <UndoToolbarButton aria-label="Undo" className="max-sm:hidden" />
              <RedoToolbarButton aria-label="Redo" className="max-sm:hidden" />
            </ToolbarGroup>
            <ToolbarGroup>
              <ModeToolbarButton />
              <span className="contents max-sm:hidden">
                <CommentToolbarButton />
              </span>
              <AllCommentsButton />
              <SettingsDialog
                trigger={
                  <ToolbarButton aria-label="AI Settings" tooltip="AI Settings">
                    <SettingsIcon />
                  </ToolbarButton>
                }
              />
            </ToolbarGroup>
            <div className="ms-auto flex shrink-0 items-center gap-1.5">
              <Button
                className="h-7 rounded-full px-2.5 text-xs max-[539px]:hidden sm:px-3"
                data-slot="ink-demo-reflow"
                disabled={reflowing}
                onClick={playReflow}
                size="sm"
              >
                <PlayIcon />
                {reflowing ? 'Reflowing…' : 'Reflow'}
              </Button>
              <ToolbarButton
                aria-expanded={chatOpen}
                aria-label={chatOpen ? 'Close agent chat' : 'Open agent chat'}
                className="gap-1.5 px-2 text-xs font-medium"
                data-slot="agent-chat-toggle"
                onClick={() => {
                  setChatOpen(!chatOpen);
                  if (chatOpen) setPending([]);
                }}
                tooltip={chatOpen ? 'Close agent chat' : 'Open agent chat'}
              >
                <MessageSquareTextIcon />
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
            onPointerDownCapture={(e) =>
              Boolean((e.target as Element).closest('[data-ink-layer]')) &&
              setInteracted(true)
            }
            style={{ '--ink-col': `${columnWidth}px` } as React.CSSProperties}
          >
            <EditorFrame className="min-h-0 min-w-0 flex-1" ref={frameRef}>
              <EditorContainer className="bg-background">
                <Editor
                  aria-label="Teatro Rossini dispatch draft"
                  className="w-full px-6 pt-14 pb-28 text-[17px] leading-[1.8] min-[540px]:px-[max(4.5rem,calc(50%-var(--ink-col)/2))] [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.65rem] [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-7 [&>div:nth-child(2)]:text-[13px] [&>div:nth-child(2)]:tracking-wide [&>div:nth-child(2)]:text-muted-foreground"
                  variant="none"
                />
              </EditorContainer>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] z-10 border-s border-dashed border-border/75 max-[539px]:hidden"
              />
              <div
                {...handleProps}
                className="group/handle absolute inset-y-0 right-[max(3.75rem,calc(50%-var(--ink-col)/2-12px))] z-20 flex w-6 translate-x-1/2 cursor-ew-resize touch-none items-center justify-center data-[state=resizing]:select-none max-[539px]:hidden"
                data-ink-passthrough="true"
                data-slot="ink-demo-resize-handle"
                data-state={resizing ? 'resizing' : 'idle'}
              >
                <div className="h-full border-s border-dashed border-border/75 transition-colors group-hover/handle:border-foreground/45 group-data-[state=resizing]/handle:border-foreground/55" />
                <span className="absolute top-1/2 h-9 w-1.5 -translate-y-1/2 rounded-full bg-border transition-colors group-hover/handle:bg-foreground/45 group-data-[state=resizing]/handle:bg-foreground/60" />
              </div>
            </EditorFrame>
            <InkDemoSetup
              hidden={interacted}
              onSend={handleSend}
              seedInitial={safeState === INITIAL_INK_DEMO_STATE}
            />
            {(chatOpen || pending.length > 0) && (
              <AgentChat
                access="suggest"
                className={
                  chatOpen
                    ? 'w-80 shrink-0 border-s @max-[1024px]:absolute @max-[1024px]:inset-y-0 @max-[1024px]:end-0 @max-[1024px]:z-20 @max-[1024px]:shadow-lg'
                    : 'pointer-events-none invisible absolute inset-y-0 end-0 z-20 w-80 shrink-0 border-s'
                }
                onClose={() => {
                  setChatOpen(false);
                  setPending([]);
                }}
                onInkRequestHandled={(id) => {
                  setChatOpen(true);
                  setPending((items) => items.filter((item) => item.id !== id));
                }}
                pendingInkRequest={pending[0] ?? null}
              />
            )}
          </div>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
