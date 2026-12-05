'use client';

import {
  CheckIcon,
  MessageSquareTextIcon,
  PenLineIcon,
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
  parseSavedInkDemo,
  playInkMarkup,
  readSavedInkDemo,
  resolveSavedInkDemo,
  type SavedInkDemoState,
  saveInkDemo,
  USERS,
} from '@/registry/examples/values/ink-value';

const subscribe = () => () => {};
const readNothing = () => undefined;
const isInkLayer = (event: React.PointerEvent) =>
  Boolean((event.target as Element).closest('[data-ink-layer]'));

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

const createInkDemoPlugins = (comments: SavedInkDemoState['comments']) => [
  ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
  ...DiscussionKit,
  CommentsPlugin.configure({
    initialState: { initialComments: comments },
  }),
  ...InkKit,
];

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
  const persist = React.useCallback(() => {
    const { api } = editor.plugin(CommentsPlugin);

    saveInkDemo({
      comments: { anchors: api.anchors(), threads: api.getThreads() },
      document: editor.read.value(),
    });
  }, [editor]);

  React.useEffect(() => {
    const { api } = editor.plugin(CommentsPlugin);
    const stops = [
      api.subscribeThreads(persist),
      api.subscribeAnchors(persist),
    ];

    return () => stops.forEach((stop) => stop());
  }, [editor, persist]);

  return (
    <div className="flex h-full flex-col bg-background" data-slot="ink-demo">
      <UserDirectoryProvider initialUsers={USERS}>
        <EditorRoot editor={editor} onValueChange={persist}>
          <InkDemoWorkspace onReset={onReset} />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

function InkDemoWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const marking = useViewStore(InkPlugin, (s) => s.tool !== null);
  const [drawn, setDrawn] = React.useState(false);
  const [markup, setMarkup] = React.useState<'done' | 'idle' | 'playing'>(
    'idle'
  );
  const [chatOpen, setChatOpen] = React.useState(false);
  const [pending, setPending] = React.useState<AgentChatInkRequest[]>([]);
  const nextIdRef = React.useRef(0);

  // Arm the pen on first paint so the first drag marks up the draft.
  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
  }, [editor]);

  React.useEffect(
    () =>
      registerInkSendHandler(editor, (request) => {
        const id = nextIdRef.current + 1;

        nextIdRef.current = id;

        setChatOpen(true);
        setPending((current) => [...current, { id, ...request }]);
      }),
    [editor]
  );

  const closeChat = () => {
    setChatOpen(false);
    setPending([]);
  };

  const markUpDraft = async () => {
    setDrawn(true);
    setMarkup('playing');
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
    await playInkMarkup(canvasRef.current);
    setMarkup('done');
  };

  return (
    <>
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
            className="h-7 rounded-full px-2.5 text-xs sm:px-3"
            data-slot="ink-demo-markup"
            disabled={markup !== 'idle'}
            onClick={markUpDraft}
            size="sm"
            variant={markup === 'done' ? 'secondary' : 'default'}
          >
            {markup === 'done' ? <CheckIcon /> : <PenLineIcon />}
            {markup === 'idle' && (
              <span>
                Mark up<span className="max-sm:hidden"> draft</span>
              </span>
            )}
            {markup === 'playing' && 'Marking…'}
            {markup === 'done' && 'Marked up'}
          </Button>
          <ToolbarButton
            aria-expanded={chatOpen}
            aria-label={chatOpen ? 'Close agent chat' : 'Open agent chat'}
            className="gap-1.5 px-2 text-xs font-medium"
            data-slot="agent-chat-toggle"
            onClick={() => (chatOpen ? closeChat() : setChatOpen(true))}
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
        className="relative flex min-h-0 flex-1"
        onPointerDownCapture={(event) => isInkLayer(event) && setDrawn(true)}
        ref={canvasRef}
      >
        <EditorFrame className="min-h-0 min-w-0 flex-1">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Teatro Rossini dispatch draft"
              className="mx-auto max-w-2xl px-6 pt-14 pb-28 text-[17px] leading-[1.8] sm:px-14 [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.65rem] [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-7 [&>div:nth-child(2)]:text-[13px] [&>div:nth-child(2)]:tracking-wide [&>div:nth-child(2)]:text-muted-foreground"
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
        {marking && !drawn && (
          <span className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm max-sm:hidden">
            Drag to mark up · Shift or pause to straighten · Esc to exit
          </span>
        )}
        {chatOpen && (
          <AgentChat
            access="suggest"
            className="w-80 shrink-0 border-s max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-20 max-md:shadow-lg"
            onClose={closeChat}
            onInkRequestHandled={(id) =>
              setPending((current) =>
                current.filter((request) => request.id !== id)
              )
            }
            pendingInkRequest={pending[0] ?? null}
          />
        )}
      </div>
    </>
  );
}
