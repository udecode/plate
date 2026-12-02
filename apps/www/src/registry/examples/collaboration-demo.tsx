'use client';

import {
  Loader2Icon,
  RefreshCwIcon,
  SparklesIcon,
  UnplugIcon,
} from 'lucide-react';
import { createSyncServerAgent, type EditorAgent } from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin } from 'platejs/markdown';
import { createEditor, EditorRoot } from 'platejs/react';
import { useSyncStatus } from 'platejs/sync/react';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { CollaborationPlugin } from '@/registry/components/editor/remote-cursor-overlay';
import { SyncReview } from '@/registry/components/editor/sync-review';
import { SyncStatusIndicator } from '@/registry/components/editor/sync-status-indicator';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const ROOM_NAME = 'collaboration-demo';
const AI_ACTOR_ID = 'ai-coauthor';
const SCHEMA = {
  id: 'collaboration-demo',
  version: 1,
} as const;
const INITIAL_VALUE = [
  {
    children: [
      {
        text: 'Q4 launch notes: draft the release checklist together and polish any section with the AI co-author.',
      },
    ],
    id: 'collab-p1',
    type: 'paragraph',
  },
];

const DEMO_PLUGINS = [...BasicNodesKit, MarkdownPlugin, AuthoredPlugin];

type DemoPeer = Readonly<{
  color: string;
  id: 'ada' | 'lin';
  name: string;
}>;

const PEERS = [
  { color: 'bg-violet-500', id: 'ada', name: 'Ada' },
  { color: 'bg-sky-500', id: 'lin', name: 'Lin' },
] as const satisfies readonly DemoPeer[];

const DEMO_USERS: Readonly<Record<string, UserProfile>> = Object.freeze({
  ada: { id: 'ada', name: 'Ada' },
  [AI_ACTOR_ID]: { id: AI_ACTOR_ID, name: 'AI Co-author' },
  lin: { id: 'lin', name: 'Lin' },
});

const cloneInitialValue = () => structuredClone(INITIAL_VALUE);

const createDemoServer = () =>
  createSyncServer({
    authorize: (request) => ({
      access: 'edit',
      actor: request.token || 'guest',
      decide: false,
      delegatedActors: [{ access: 'edit', actor: AI_ACTOR_ID }],
    }),
    editor: () =>
      createEditor({
        id: 'collaboration-demo-room-owner',
        initialValue: cloneInitialValue(),
        plugins: DEMO_PLUGINS,
        schema: SCHEMA,
      }),
    storage: memoryStorage(),
  });

type DemoServer = ReturnType<typeof createDemoServer>;

const createPeerEditor = (server: DemoServer, peer: DemoPeer) =>
  createEditor({
    id: `collaboration-demo-${ROOM_NAME}-${peer.id}-${SCHEMA.version}`,
    initialValue: cloneInitialValue(),
    plugins: [
      ...DEMO_PLUGINS,
      CollaborationPlugin.create({
        delegatedActors: [AI_ACTOR_ID],
        room: ROOM_NAME,
        transport: loopbackTransport(server, {
          room: ROOM_NAME,
          token: peer.id,
        }),
      }),
    ],
    schema: SCHEMA,
    userId: peer.id,
  });

type DemoEditor = ReturnType<typeof createPeerEditor>;

type DemoRuntime = Readonly<{
  coauthor: EditorAgent;
  destroy: () => void;
  editors: readonly [DemoEditor, DemoEditor];
}>;

const createDemoRuntime = (): DemoRuntime => {
  const server = createDemoServer();
  const editors = [
    createPeerEditor(server, PEERS[0]),
    createPeerEditor(server, PEERS[1]),
  ] as const;
  const coauthor = createSyncServerAgent(server, {
    access: 'edit',
    authorId: AI_ACTOR_ID,
    editorId: 'main-coauthor',
    filter: 'allow-all',
    room: ROOM_NAME,
  });

  return {
    coauthor,
    destroy: () => {
      coauthor.dispose();
      for (const editor of editors) {
        editor.destroy();
      }
    },
    editors,
  };
};

export default function CollaborativeEditingDemo(): React.ReactNode {
  const [runtime, setRuntime] = React.useState<DemoRuntime | null>(null);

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

  if (!runtime) {
    return (
      <output className="flex min-h-96 items-center justify-center text-sm text-muted-foreground">
        Opening the shared room…
      </output>
    );
  }

  return (
    <UserDirectoryProvider initialUsers={DEMO_USERS}>
      <CollaborationRoom runtime={runtime} />
    </UserDirectoryProvider>
  );
}

function CollaborationRoom({ runtime }: { runtime: DemoRuntime }) {
  const [aiBusy, setAiBusy] = React.useState(false);
  const [aiError, setAiError] = React.useState<string | null>(null);

  const askCoauthor = async () => {
    setAiBusy(true);
    setAiError(null);

    try {
      runtime.coauthor.setPresence({
        label: 'Writing',
        selection: null,
        state: 'thinking',
      });
      const readRes = await runtime.coauthor.execute('editor_read', {});

      if (
        !readRes.ok ||
        readRes.kind !== 'read' ||
        readRes.blocks.length === 0
      ) {
        setAiError('The co-author could not read the room.');

        return;
      }

      const [firstBlock] = readRes.blocks;
      const editRes = await runtime.coauthor.execute('editor_edit', {
        blockId: firstBlock.id,
        expectedRevision: firstBlock.revision,
        markdown: `${firstBlock.markdown} Offline edits merge the moment they reconnect.`,
      });

      if (!editRes.ok) {
        setAiError(editRes.reason);
      }
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3 p-4"
      data-collaboration-demo="local-sync-room"
      data-editor-count="2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <div className="flex -space-x-1.5">
            {PEERS.map((peer) => (
              <span
                aria-hidden
                className={`flex size-6 items-center justify-center rounded-full text-[11px] font-semibold text-white ring-2 ring-background ${peer.color}`}
                key={peer.id}
              >
                {peer.name[0]}
              </span>
            ))}
          </div>
          <span className="font-medium">Ada and Lin, live in one room</span>
        </div>
        <div className="flex items-center gap-2">
          {aiError && (
            <span
              className="text-xs text-destructive"
              data-ai-collab-status=""
              role="alert"
            >
              {aiError}
            </span>
          )}
          <Button
            data-ai-collab-action="edit"
            disabled={aiBusy}
            onClick={() => {
              void askCoauthor();
            }}
            size="sm"
          >
            {aiBusy ? (
              <Loader2Icon className="animate-spin" data-icon="inline-start" />
            ) : (
              <SparklesIcon data-icon="inline-start" />
            )}
            Ask AI co-author
          </Button>
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
        {runtime.editors.map((editor, index) => {
          const peer = PEERS[index];

          return (
            <EditorRoot editor={editor} key={peer.id}>
              <PeerPane editor={editor} peer={peer} />
            </EditorRoot>
          );
        })}
      </div>
    </div>
  );
}

function PeerPane({ editor, peer }: { editor: DemoEditor; peer: DemoPeer }) {
  const status = useSyncStatus(editor);
  const offline = status.connection === 'offline';

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
      data-peer={peer.id}
    >
      <header className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span aria-hidden className={`size-2 rounded-full ${peer.color}`} />
          {peer.name}
        </div>
        <div className="flex items-center gap-1">
          <SyncStatusIndicator editor={editor} />
          <Button
            aria-label={
              offline ? `Reconnect ${peer.name}` : `Disconnect ${peer.name}`
            }
            data-connection-action={offline ? 'connect' : 'disconnect'}
            onClick={() => {
              editor.api.sync.setOnline(offline);
            }}
            size="icon-xs"
            title={offline ? 'Go online' : 'Go offline'}
            variant="ghost"
          >
            {offline ? <RefreshCwIcon /> : <UnplugIcon />}
          </Button>
        </div>
      </header>
      <SyncReview className="px-3 pt-3 empty:hidden" editor={editor} />
      <EditorContainer className="h-64 flex-none">
        <Editor
          aria-busy={status.connection === 'opening'}
          aria-label={`${peer.name} collaborative editor`}
          className="size-full px-5 py-4 text-base"
          variant="none"
        />
      </EditorContainer>
    </section>
  );
}
