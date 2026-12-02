'use client';

import {
  FileTextIcon,
  Grid2X2,
  RotateCcwIcon,
  SparklesIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import { webSocketTransport } from 'platejs/sync';
import { useSyncStatus } from 'platejs/sync/react';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BoardCursorChatSurface,
  CursorChatKit,
} from '@/registry/components/editor/cursor-chat';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  CollaborationPlugin,
  resolveRemoteCursorStyle,
} from '@/registry/components/editor/remote-cursor-overlay';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const ROOM_NAME = 'cursor-chat-demo';
const SCHEMA = {
  id: 'cursor-chat-demo',
  version: 1,
} as const;

type DemoPeer = Readonly<{
  id: 'ada' | 'lin';
  initialBoardPointer: Readonly<{ x: number; y: number }>;
  initialCaret: Readonly<{ offset: number; path: [number, number] }>;
  name: string;
  role: string;
}>;

const PEERS = [
  {
    id: 'ada',
    initialBoardPointer: { x: 112, y: 74 },
    initialCaret: { offset: 49, path: [1, 0] },
    name: 'Ada',
    role: 'Laptop 1',
  },
  {
    id: 'lin',
    initialBoardPointer: { x: 248, y: 118 },
    initialCaret: { offset: 52, path: [2, 0] },
    name: 'Lin',
    role: 'Laptop 2',
  },
] as const satisfies readonly DemoPeer[];

const DEMO_USERS: Readonly<Record<string, UserProfile>> = Object.freeze({
  ada: { id: 'ada', name: 'Ada' },
  lin: { id: 'lin', name: 'Lin' },
});

const createSeededCursorChatValue = (): EditorDocumentValue => ({
  children: [
    {
      children: [{ text: 'Launch Day Check-in' }],
      id: 'cc-heading',
      level: 3,
      type: 'heading',
    },
    {
      children: [{ text: 'API v2 migration is live and p99 dropped to 18ms.' }],
      id: 'cc-p1',
      type: 'paragraph',
    },
    {
      children: [
        { text: 'Pricing page and deploy script are ready for review.' },
      ],
      id: 'cc-p2',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Click any line and press / for a live cursor bubble.',
        },
      ],
      id: 'cc-p3',
      type: 'paragraph',
    },
  ],
});

const DOC_PLUGINS = [...BasicBlocksKit, ...BasicMarksKit];

const createDemoServer = () =>
  createSyncServer({
    authorize: (request) => ({
      access: 'edit',
      actor: request.token || 'guest',
      decide: false,
    }),
    editor: () =>
      createEditor({
        id: 'cursor-chat-room-owner',
        initialValue: createSeededCursorChatValue(),
        plugins: DOC_PLUGINS,
        schema: SCHEMA,
      }),
    storage: memoryStorage(),
  });

type DemoServer = ReturnType<typeof createDemoServer>;

const createSplitPeerEditor = (server: DemoServer, peer: DemoPeer) =>
  createEditor({
    id: `cursor-chat-demo-${peer.id}`,
    initialValue: createSeededCursorChatValue(),
    plugins: [
      ...DOC_PLUGINS,
      CollaborationPlugin.create({
        room: ROOM_NAME,
        transport: loopbackTransport(server, {
          room: ROOM_NAME,
          token: peer.id,
        }),
      }),
      ...CursorChatKit,
    ],
    schema: SCHEMA,
    userId: peer.id,
  });

const createRemoteWsEditor = ({
  room,
  url,
  user,
}: Readonly<{ room: string; url: string; user: string }>) =>
  createEditor({
    id: `cursor-chat-ws-${room}-${user}`,
    initialValue: createSeededCursorChatValue(),
    plugins: [
      ...DOC_PLUGINS,
      CollaborationPlugin.create({
        room,
        transport: webSocketTransport({
          token: () => user,
          url,
        }),
      }),
      ...CursorChatKit,
    ],
    schema: SCHEMA,
    userId: user,
  });

type DemoEditor = ReturnType<typeof createSplitPeerEditor>;

type DemoRuntime =
  | Readonly<{
      destroy: () => void;
      editors: readonly [DemoEditor, DemoEditor];
      kind: 'split';
    }>
  | Readonly<{
      destroy: () => void;
      editor: DemoEditor;
      kind: 'ws';
      peerName: string;
      room: string;
    }>;

const parseWsQuery = (): Readonly<{
  room: string;
  url: string;
  user: string;
}> | null => {
  if (typeof window === 'undefined') return null;

  const params = new URLSearchParams(window.location.search);
  const url = params.get('ws')?.trim();

  if (!url || (!url.startsWith('ws://') && !url.startsWith('wss://'))) {
    return null;
  }

  return {
    room: params.get('room')?.trim() || ROOM_NAME,
    url,
    user: params.get('user')?.trim() || 'ada',
  };
};

const createDemoRuntime = (): DemoRuntime => {
  const ws = parseWsQuery();

  if (ws) {
    const editor = createRemoteWsEditor(ws);

    return {
      destroy: () => editor.destroy(),
      editor,
      kind: 'ws',
      peerName: ws.user,
      room: ws.room,
    };
  }

  const server = createDemoServer();
  const editors = [
    createSplitPeerEditor(server, PEERS[0]),
    createSplitPeerEditor(server, PEERS[1]),
  ] as const;

  void Promise.all(editors.map((editor) => editor.api.sync.whenSynced()))
    .then(() => {
      for (let i = 0; i < editors.length; i += 1) {
        const editor = editors[i];
        const peer = PEERS[i];

        if (!editor || !peer) continue;
        try {
          editor.update.selection.set({
            anchor: peer.initialCaret,
            focus: peer.initialCaret,
          });
        } catch {
          // Ignore if unmounted before initial caret placement.
        }
      }
    })
    .catch(() => {
      // Ignore teardown cancellation.
    });

  return {
    destroy: () => {
      for (const editor of editors) {
        editor.destroy();
      }
    },
    editors,
    kind: 'split',
  };
};

export default function CursorChatDemo(): React.ReactNode {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <CursorChatSession
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function CursorChatSession({ onReset }: { readonly onReset: () => void }) {
  const [runtime, setRuntime] = React.useState<DemoRuntime | null>(null);
  const [surface, setSurface] = React.useState<'board' | 'doc'>('doc');

  React.useEffect(() => {
    const nextRuntime = createDemoRuntime();
    let active = true;

    queueMicrotask(() => {
      if (active) {
        setRuntime(nextRuntime);
      }
    });

    return () => {
      active = false;
      nextRuntime.destroy();
    };
  }, []);

  const users = React.useMemo(() => {
    if (!runtime || runtime.kind !== 'ws') return DEMO_USERS;

    return {
      ...DEMO_USERS,
      [runtime.peerName]: {
        id: runtime.peerName,
        name: runtime.peerName,
      },
    };
  }, [runtime]);

  if (!runtime) {
    return (
      <output className="flex h-full min-h-96 items-center justify-center bg-background text-sm text-muted-foreground">
        Connecting live sync room…
      </output>
    );
  }

  return (
    <UserDirectoryProvider initialUsers={users}>
      <div
        className="flex h-full w-full flex-col overflow-hidden bg-background"
        data-cursor-chat-surface={surface}
        data-slot="cursor-chat-demo"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 py-2 backdrop-blur-xs sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">
              Cursor Chat
            </span>
            <span className="hidden items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground sm:inline-flex">
              <SparklesIcon className="size-3" />
              Press{' '}
              <kbd className="rounded bg-background px-1 font-mono text-[10px] text-foreground shadow-2xs">
                /
              </kbd>{' '}
              to chat
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div
              className="inline-flex items-center rounded-full border bg-muted/60 p-0.5"
              data-slot="cursor-chat-mode-switch"
              role="tablist"
            >
              <button
                aria-selected={surface === 'doc'}
                className={
                  surface === 'doc'
                    ? 'inline-flex cursor-pointer items-center gap-1 rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-foreground shadow-2xs'
                    : 'inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground'
                }
                data-surface="doc"
                onClick={() => setSurface('doc')}
                role="tab"
                type="button"
              >
                <FileTextIcon className="size-3" />
                Doc
              </button>
              <button
                aria-selected={surface === 'board'}
                className={
                  surface === 'board'
                    ? 'inline-flex cursor-pointer items-center gap-1 rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-foreground shadow-2xs'
                    : 'inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground'
                }
                data-surface="board"
                onClick={() => setSurface('board')}
                role="tab"
                type="button"
              >
                <Grid2X2 className="size-3" />
                Board
              </button>
            </div>

            <Button
              aria-label="Reset cursor chat room"
              className="h-7 gap-1 rounded-full px-2 text-xs text-muted-foreground"
              data-slot="cursor-chat-reset"
              onClick={onReset}
              size="xs"
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </Button>
          </div>
        </header>

        {runtime.kind === 'split' ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-hidden p-2.5 lg:grid-cols-2 lg:gap-4 lg:p-4">
            {runtime.editors.map((editor, index) => {
              const peer = PEERS[index];

              if (!peer) return null;

              return (
                <EditorRoot editor={editor} key={peer.id}>
                  <PeerPane
                    editor={editor}
                    initialBoardPointer={peer.initialBoardPointer}
                    peerId={peer.id}
                    peerName={peer.name}
                    peerRole={peer.role}
                    surface={surface}
                  />
                </EditorRoot>
              );
            })}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col p-3 lg:p-4">
            <EditorRoot editor={runtime.editor}>
              <PeerPane
                editor={runtime.editor}
                initialBoardPointer={PEERS[0].initialBoardPointer}
                peerId={runtime.peerName}
                peerName={runtime.peerName}
                peerRole={runtime.room}
                surface={surface}
              />
            </EditorRoot>
          </div>
        )}
      </div>
    </UserDirectoryProvider>
  );
}

function PeerPane({
  editor,
  initialBoardPointer,
  peerId,
  peerName,
  peerRole,
  surface,
}: {
  readonly editor: DemoEditor;
  readonly initialBoardPointer: Readonly<{ x: number; y: number }>;
  readonly peerId: string;
  readonly peerName: string;
  readonly peerRole: string;
  readonly surface: 'board' | 'doc';
}) {
  const status = useSyncStatus(editor);
  const { color } = resolveRemoteCursorStyle(peerId);
  const synced = status.connection === 'connected' && !status.stalled;

  return (
    <section
      className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-2xs"
      data-peer={peerId}
      data-slot="cursor-chat-peer-pane"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/35 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full ring-2 ring-background"
            style={{ backgroundColor: color }}
          />
          <span className="truncate text-xs font-semibold text-foreground">
            {peerName}
          </span>
          <span className="text-[11px] text-muted-foreground">{peerRole}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-border">
            <span
              aria-hidden
              className={
                synced
                  ? 'size-1.5 rounded-full bg-emerald-500'
                  : 'size-1.5 rounded-full bg-amber-500'
              }
            />
            {synced ? 'Synced' : 'Connecting'}
          </span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-2.5 sm:p-3">
        {surface === 'doc' ? (
          <EditorFrame className="min-h-0 flex-1">
            <EditorContainer className="h-full overflow-y-auto overscroll-contain rounded-lg bg-background">
              <Editor
                aria-label={`${peerName} collaborative editor`}
                className="px-3.5 py-2.5 text-base leading-snug sm:px-5 sm:py-4 [&_h3]:mb-1 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:tracking-tight [&_p]:mb-1.5"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        ) : (
          <BoardCursorChatSurface initialPointer={initialBoardPointer} />
        )}
      </div>
    </section>
  );
}
