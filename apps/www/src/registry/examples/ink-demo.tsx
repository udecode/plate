'use client';

import {
  MessageSquareTextIcon,
  RotateCcwIcon,
  SettingsIcon,
} from 'lucide-react';
import type { InitialValue, Value } from 'platejs';
import type { SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { InkPlugin } from 'platejs/ink/react';
import {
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
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const VALUE_KEY = 'ink-demo-value';

const USERS = { alice: { id: 'alice', name: 'Alice' }, [aiUser.id]: aiUser };

type SavedInkDemoState = { comments: SavedComments; document: InitialValue };
type EditorProps = { initialState: SavedInkDemoState; onReset: () => void };

const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const INITIAL_STATE: SavedInkDemoState = {
  comments: { anchors: {}, threads: [] },
  document: [
    { ...para('A house that borrows the sky'), level: 2, type: 'heading' },
    para('Feature · Lantern House, Kyoto · Mei Tanaka · Draft 3'),
    para(
      'On a lot barely wider than a parking space, Studio Okabe stacked three rooms around one light well. Cedar screens filter the afternoon so evenly that the owners never bought a lamp for the ground floor.'
    ),
    {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          label: 'Dana Ortiz',
          ref: 'dana',
          type: 'mention',
        },
        {
          text: ' wants the opener tightened before layout locks on Friday. We still owe the architects a caption for the stair shot, and the second sentence reads like their press release.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      type: 'image',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=600&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '50%',
    },
    para(
      'Photo desk: this crop loses the handrail shadow, which is the whole point of the frame. Pull the wider take from the 4 PM set, or run it full-bleed and cut a line from the opener.'
    ),
  ] as Value,
};

const parseSavedInkDemo = (raw: string | null): SavedInkDemoState => {
  try {
    const saved = JSON.parse(raw ?? '{}') as Partial<SavedInkDemoState> | null;
    const { comments, document } = saved ?? {};

    return document && Array.isArray(comments?.threads) && comments.anchors
      ? { comments, document }
      : INITIAL_STATE;
  } catch {
    return INITIAL_STATE;
  }
};

const subscribe = () => () => {};
const readSaved = () => localStorage.getItem(VALUE_KEY);
const readNothing = () => undefined;
const isInkLayer = (event: React.PointerEvent) =>
  Boolean((event.target as Element).closest('[data-ink-layer]'));

export default function InkDemo() {
  const [resetKey, setResetKey] = React.useState(0);
  const saved = React.useSyncExternalStore(subscribe, readSaved, readNothing);

  if (saved === undefined) return null;

  return (
    <InkDemoEditor
      initialState={parseSavedInkDemo(saved)}
      key={resetKey}
      onReset={() => {
        localStorage.removeItem(VALUE_KEY);
        setResetKey(resetKey + 1);
      }}
    />
  );
}

function InkDemoEditor({ initialState, onReset }: EditorProps) {
  const editor = useCreateEditor({
    initialValue: initialState.document,
    plugins: [
      ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: { initialComments: initialState.comments },
      }),
      ...InkKit,
    ],
    userId: 'alice',
  });
  const persist = React.useCallback(() => {
    const { api } = editor.plugin(CommentsPlugin);

    localStorage.setItem(
      VALUE_KEY,
      JSON.stringify({
        comments: { anchors: api.anchors(), threads: api.getThreads() },
        document: editor.read.value(),
      })
    );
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
  const marking = useViewStore(InkPlugin, (s) => s.tool !== null);
  const [drawn, setDrawn] = React.useState(false);

  // Arm a vermilion editorial pen on first paint so the first drag marks up.
  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool({
      brush: { color: '#d55e00', opacity: 1, size: 2.5 },
      type: 'draw',
    });
  }, [editor]);

  const [chatOpen, setChatOpen] = React.useState(false);
  const [pending, setPending] = React.useState<AgentChatInkRequest[]>([]);
  const nextIdRef = React.useRef(0);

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

  return (
    <>
      <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <DrawToolbarButton />
          <InkSwitchToolbarButton />
          <UndoToolbarButton aria-label="Undo" />
          <RedoToolbarButton aria-label="Redo" />
        </ToolbarGroup>
        <ToolbarGroup>
          <ModeToolbarButton />
          <CommentToolbarButton />
          <AllCommentsButton />
          <SettingsDialog
            trigger={
              <ToolbarButton aria-label="AI Settings" tooltip="AI Settings">
                <SettingsIcon />
              </ToolbarButton>
            }
          />
        </ToolbarGroup>
        <ToolbarButton
          aria-label="Reset draft"
          className="ms-auto"
          onClick={onReset}
          tooltip="Reset draft"
        >
          <RotateCcwIcon />
        </ToolbarButton>
      </FixedToolbar>
      <div
        className="relative flex min-h-0 flex-1"
        onPointerDownCapture={(event) => isInkLayer(event) && setDrawn(true)}
      >
        <EditorFrame className="min-h-0 min-w-0 flex-1">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Lantern House feature draft"
              className="mx-auto max-w-2xl px-8 pt-16 pb-28 text-[17px] leading-[1.8] sm:px-16 [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:text-sm [&>div:nth-child(2)]:text-muted-foreground"
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
        {marking && !drawn && (
          <span className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full border bg-background/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground shadow-xs backdrop-blur-sm max-sm:hidden">
            Drag to mark up · Shift or pause to straighten · Esc to exit
          </span>
        )}
        {chatOpen ? (
          <AgentChat
            access="suggest"
            className="w-80 shrink-0 border-s max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-20 max-md:shadow-lg"
            onClose={() => {
              setChatOpen(false);
              setPending([]);
            }}
            onInkRequestHandled={(id) =>
              setPending((current) =>
                current.filter((request) => request.id !== id)
              )
            }
            pendingInkRequest={pending[0] ?? null}
          />
        ) : (
          <Button
            aria-label="Open agent chat"
            className="absolute end-4 top-3 z-30 bg-background shadow-sm"
            data-slot="agent-chat-toggle"
            onClick={() => setChatOpen(true)}
            size="sm"
            variant="outline"
          >
            <MessageSquareTextIcon />
            Agent
          </Button>
        )}
      </div>
    </>
  );
}
