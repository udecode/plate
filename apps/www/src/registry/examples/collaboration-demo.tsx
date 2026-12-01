'use client';

import {
  FileTextIcon,
  Redo2Icon,
  RefreshCwIcon,
  SparklesIcon,
  Undo2Icon,
  UnplugIcon,
} from 'lucide-react';
import {
  createSyncServerAgent,
  type EditorAgent,
  type EditorAgentTraceEvent,
} from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin } from 'platejs/markdown';
import {
  createEditor,
  EditorRoot,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import { useSyncStatus } from 'platejs/sync/react';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { AgentTraceDrawer } from '@/registry/components/editor/agent-trace-drawer';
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
const PR_DRAFT_ROOM_NAME = 'collaboration-demo-pr-draft';
const AI_ACTOR_ID = 'ai-coauthor';
const AI_REVIEWER_ID = 'ai-reviewer';
const SCHEMA = {
  id: 'collaboration-demo',
  version: 1,
} as const;
const INITIAL_VALUE = [
  {
    children: [
      {
        text: 'Ada and Lin edit independent documents through a local sync room.',
      },
    ],
    id: 'collab-p1',
    type: 'paragraph',
  },
];

const DEMO_PLUGINS = [...BasicNodesKit, MarkdownPlugin, AuthoredPlugin];

type DemoPeer = Readonly<{
  id: 'ada' | 'lin';
  name: string;
}>;

const PEERS = [
  {
    id: 'ada',
    name: 'Ada',
  },
  {
    id: 'lin',
    name: 'Lin',
  },
] as const satisfies readonly DemoPeer[];

const DEMO_USERS: Readonly<Record<string, UserProfile>> = Object.freeze({
  ada: { id: 'ada', name: 'Ada' },
  [AI_ACTOR_ID]: { id: AI_ACTOR_ID, name: 'AI Co-author' },
  [AI_REVIEWER_ID]: { id: AI_REVIEWER_ID, name: 'AI Reviewer' },
  lin: { id: 'lin', name: 'Lin' },
});

const cloneInitialValue = () => structuredClone(INITIAL_VALUE);

const createDemoServer = () =>
  createSyncServer({
    authorize: (request) => ({
      access: 'edit',
      actor: request.token || 'guest',
      decide: false,
      delegatedActors: [
        { access: 'edit', actor: AI_ACTOR_ID },
        { access: 'suggest', actor: AI_REVIEWER_ID },
      ],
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

const createPeerEditor = (
  server: DemoServer,
  peer: DemoPeer,
  schemaVersion = SCHEMA.version,
  roomName = ROOM_NAME
) =>
  createEditor({
    id: `collaboration-demo-${roomName}-${peer.id}-${schemaVersion}`,
    initialValue: cloneInitialValue(),
    plugins: [
      ...DEMO_PLUGINS,
      CollaborationPlugin.create({
        delegatedActors: [AI_ACTOR_ID, AI_REVIEWER_ID],
        room: roomName,
        transport: loopbackTransport(server, {
          room: roomName,
          token: peer.id,
        }),
      }),
    ],
    schema: {
      id: SCHEMA.id,
      version: schemaVersion,
    },
    userId: peer.id,
  });

type DemoEditor = ReturnType<typeof createPeerEditor>;

type DemoRuntime = Readonly<{
  destroy: () => void;
  draftAgent: EditorAgent;
  draftEditor: DemoEditor;
  editors: readonly [DemoEditor, DemoEditor];
  mainAgent: EditorAgent;
  reviewerAgent: EditorAgent;
  server: DemoServer;
}>;

const broadcastDemoTrace = (
  server: DemoServer,
  roomName: string,
  event: EditorAgentTraceEvent
) => {
  void server
    .broadcast(roomName, {
      name: 'agent-trace',
      payload: event,
    })
    .catch(() => {
      // Ephemeral trace broadcasts never block demo edits.
    });
};

const createDemoRuntime = (): DemoRuntime => {
  const server = createDemoServer();
  const editors = [
    createPeerEditor(server, PEERS[0]),
    createPeerEditor(server, PEERS[1]),
  ] as const;
  const draftEditor = createPeerEditor(
    server,
    PEERS[0],
    SCHEMA.version,
    PR_DRAFT_ROOM_NAME
  );
  const mainAgent = createSyncServerAgent(server, {
    access: 'edit',
    authorId: AI_ACTOR_ID,
    editorId: 'main-coauthor',
    filter: 'allow-all',
    onTrace: (event) => broadcastDemoTrace(server, ROOM_NAME, event),
    room: ROOM_NAME,
  });
  const reviewerAgent = createSyncServerAgent(server, {
    access: 'suggest',
    authorId: AI_REVIEWER_ID,
    editorId: 'main-reviewer',
    filter: 'allow-all',
    onTrace: (event) => broadcastDemoTrace(server, ROOM_NAME, event),
    room: ROOM_NAME,
  });
  const draftAgent = createSyncServerAgent(server, {
    access: 'edit',
    authorId: AI_ACTOR_ID,
    editorId: 'pr-draft-coauthor',
    filter: 'allow-all',
    onTrace: (event) => broadcastDemoTrace(server, PR_DRAFT_ROOM_NAME, event),
    room: PR_DRAFT_ROOM_NAME,
  });

  return {
    destroy: () => {
      mainAgent.dispose();
      reviewerAgent.dispose();
      draftAgent.dispose();
      draftEditor.destroy();
      for (const editor of editors) {
        editor.destroy();
      }
    },
    draftAgent,
    draftEditor,
    editors,
    mainAgent,
    reviewerAgent,
    server,
  };
};

const probeSchemaJoin = async (
  server: DemoServer,
  version: number
): Promise<Readonly<{ accepted: boolean; message: string }>> => {
  const editor = createEditor({
    id: `collaboration-demo-schema-probe-${version}`,
    initialValue: cloneInitialValue(),
    plugins: [
      ...DEMO_PLUGINS,
      CollaborationPlugin.create({
        room: ROOM_NAME,
        transport: loopbackTransport(server, {
          room: ROOM_NAME,
          token: `probe-v${version}`,
        }),
      }),
    ],
    schema: { id: SCHEMA.id, version },
    userId: `probe-v${version}`,
  });

  try {
    const finalStatus = await new Promise<
      ReturnType<typeof editor.api.sync.status>
    >((resolve) => {
      const check = () => {
        const current = editor.api.sync.status();

        if (
          current.connection === 'connected' ||
          current.connection === 'stopped'
        ) {
          stop();
          resolve(current);
        }
      };
      const stop = editor.api.sync.subscribeStatus(check);

      check();
    });

    if (finalStatus.connection === 'connected') {
      return {
        accepted: true,
        message: `Schema v${version} joined a fresh endpoint at version ${finalStatus.version ?? 0} without replacing the editors.`,
      };
    }

    return {
      accepted: false,
      message: `Schema v${version} was rejected by the room (schema mismatch).`,
    };
  } finally {
    editor.destroy();
  }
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
        Starting a local collaboration room…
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
  const [schemaResult, setSchemaResult] = React.useState<{
    kind: 'recovered' | 'rejected';
    message: string;
  } | null>(null);
  const [aiBusy, setAiBusy] = React.useState(false);
  const [aiStatus, setAiStatus] = React.useState<string | null>(null);
  const [draftOpen, setDraftOpen] = React.useState(false);
  const [draftBusy, setDraftBusy] = React.useState(false);

  const runAiCoauthorEdit = async () => {
    setAiBusy(true);
    setAiStatus(null);

    try {
      runtime.mainAgent.setPresence({
        label: 'Thinking',
        selection: null,
        state: 'thinking',
      });
      const readRes = await runtime.mainAgent.execute('editor_read', {});

      if (
        !readRes.ok ||
        readRes.kind !== 'read' ||
        readRes.blocks.length === 0
      ) {
        setAiStatus('AI co-author could not read the room.');

        return;
      }

      const [firstBlock] = readRes.blocks;
      const editRes = await runtime.mainAgent.execute('editor_edit', {
        blockId: firstBlock.id,
        expectedRevision: firstBlock.revision,
        markdown: `${firstBlock.markdown} AI co-author refined this sentence live.`,
      });

      if (!editRes.ok) {
        setAiStatus(editRes.reason);

        return;
      }

      setAiStatus(
        'AI co-author edited the room directly with a live presence cursor.'
      );
    } finally {
      setAiBusy(false);
    }
  };

  const runMultiAgentReview = async () => {
    setAiBusy(true);
    setAiStatus(null);

    try {
      runtime.mainAgent.setPresence({
        label: 'Drafting',
        selection: null,
        state: 'thinking',
      });
      runtime.reviewerAgent.setPresence({
        label: 'Reviewing',
        selection: null,
        state: 'reading',
      });

      const readRes = await runtime.mainAgent.execute('editor_read', {});

      if (
        !readRes.ok ||
        readRes.kind !== 'read' ||
        readRes.blocks.length === 0
      ) {
        setAiStatus('Multi-agent room could not read the document.');

        return;
      }

      const [firstBlock] = readRes.blocks;
      const editRes = await runtime.mainAgent.execute('editor_edit', {
        blockId: firstBlock.id,
        expectedRevision: firstBlock.revision,
        markdown: `${firstBlock.markdown} Drafted by AI Co-author.`,
        reason: 'Draft concise summary update',
      });

      if (!editRes.ok) {
        setAiStatus(editRes.reason);

        return;
      }

      const reviewerRead = await runtime.reviewerAgent.execute(
        'editor_read',
        {}
      );

      if (
        !reviewerRead.ok ||
        reviewerRead.kind !== 'read' ||
        reviewerRead.blocks.length === 0
      ) {
        setAiStatus('AI Reviewer could not inspect the updated room.');

        return;
      }

      const [updatedBlock] = reviewerRead.blocks;
      const reviewRes = await runtime.reviewerAgent.execute('editor_edit', {
        blockId: updatedBlock.id,
        expectedRevision: updatedBlock.revision,
        markdown: `${updatedBlock.markdown} Verified by propose-only AI Reviewer.`,
        reason: 'Propose grammar and tone polish',
      });

      if (!reviewRes.ok) {
        setAiStatus(reviewRes.reason);

        return;
      }

      setAiStatus(
        'AI Co-author and propose-only AI Reviewer co-edited the room with live carets and trace events.'
      );
    } finally {
      setAiBusy(false);
    }
  };

  const runIsolatedPrDraft = async () => {
    setDraftOpen(true);
    setDraftBusy(true);

    try {
      runtime.draftAgent.setPresence({
        label: 'Drafting PR',
        selection: null,
        state: 'thinking',
      });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 60);
      });
      const readRes = await runtime.draftAgent.execute('editor_read', {});

      if (
        !readRes.ok ||
        readRes.kind !== 'read' ||
        readRes.blocks.length === 0
      ) {
        return;
      }

      const [firstBlock] = readRes.blocks;

      await runtime.draftAgent.execute('editor_edit', {
        blockId: firstBlock.id,
        expectedRevision: firstBlock.revision,
        markdown:
          'Isolated PR draft: AI rewrites this branch live while the main room stays untouched.',
      });
    } finally {
      setDraftBusy(false);
    }
  };

  const rejectIncompatibleSchema = async () => {
    const result = await probeSchemaJoin(runtime.server, SCHEMA.version + 1);

    setSchemaResult({
      kind: 'rejected',
      message: result.accepted
        ? 'The incompatible schema unexpectedly joined the room.'
        : result.message,
    });
  };

  const recoverCompatibleSchema = async () => {
    const result = await probeSchemaJoin(runtime.server, SCHEMA.version);

    setSchemaResult({
      kind: result.accepted ? 'recovered' : 'rejected',
      message: result.message,
    });
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-4 p-4"
      data-collaboration-demo="local-sync-room"
      data-editor-count="2"
    >
      <Alert>
        <AlertTitle>Local sync room boundary</AlertTitle>
        <AlertDescription>
          This credential-free room runs an in-process sync server over loopback
          transport for two independent editors. Production apps own transport,
          auth, storage, and room names.
        </AlertDescription>
      </Alert>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        {runtime.editors.map((editor, index) => {
          const peer = PEERS[index];

          return (
            <EditorRoot editor={editor} key={peer.id}>
              <PeerCard editor={editor} peer={peer} />
            </EditorRoot>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          data-ai-collab-action="edit"
          disabled={aiBusy}
          onClick={() => {
            void runAiCoauthorEdit();
          }}
          size="sm"
          variant="secondary"
        >
          <SparklesIcon data-icon="inline-start" />
          AI refine main room
        </Button>
        <Button
          data-ai-collab-action="multi-agent"
          disabled={aiBusy}
          onClick={() => {
            void runMultiAgentReview();
          }}
          size="sm"
          variant="secondary"
        >
          <SparklesIcon data-icon="inline-start" />
          Run 2-agent review
        </Button>
        <Button
          data-ai-collab-action="pr-draft"
          disabled={draftBusy}
          onClick={() => {
            void runIsolatedPrDraft();
          }}
          size="sm"
          variant="outline"
        >
          <FileTextIcon data-icon="inline-start" />
          Draft in isolated PR room
        </Button>
        <Button
          data-schema-action="reject"
          onClick={() => {
            void rejectIncompatibleSchema();
          }}
          size="sm"
          variant="outline"
        >
          Reject schema v2
        </Button>
        <Button
          data-schema-action="recover"
          onClick={() => {
            void recoverCompatibleSchema();
          }}
          size="sm"
          variant="outline"
        >
          <RefreshCwIcon data-icon="inline-start" />
          Recover with schema v1
        </Button>
      </div>

      {aiStatus && (
        <Alert data-ai-collab-status="">
          <AlertTitle>AI co-author</AlertTitle>
          <AlertDescription>{aiStatus}</AlertDescription>
        </Alert>
      )}

      <AgentTraceDrawer editor={runtime.editors[0]} />

      {draftOpen && (
        <EditorRoot editor={runtime.draftEditor}>
          <Card className="min-w-0" data-pr-draft-room={PR_DRAFT_ROOM_NAME}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <CardTitle>Isolated PR draft room</CardTitle>
                  <CardDescription>
                    Separate sync room ({PR_DRAFT_ROOM_NAME}) where AI drafts
                    live with server presence while Ada and Lin&apos;s main room
                    stays untouched.
                  </CardDescription>
                </div>
                <Badge variant="secondary">
                  {draftBusy ? 'AI Drafting' : 'Draft Ready'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              <EditorContainer className="h-40">
                <Editor
                  aria-label="Isolated PR draft editor"
                  className="px-6 py-4"
                  variant="demo"
                />
              </EditorContainer>
            </CardContent>
          </Card>
        </EditorRoot>
      )}

      {schemaResult && (
        <Alert
          data-schema-status={schemaResult.kind}
          variant={schemaResult.kind === 'rejected' ? 'destructive' : 'default'}
        >
          <AlertTitle>
            {schemaResult.kind === 'rejected'
              ? 'Incompatible schema rejected'
              : 'Compatible schema recovered'}
          </AlertTitle>
          <AlertDescription>{schemaResult.message}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function PeerCard({ editor, peer }: { editor: DemoEditor; peer: DemoPeer }) {
  const status = useSyncStatus(editor);
  const offline = status.connection === 'offline';

  return (
    <Card className="min-w-0" data-peer={peer.id}>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle>{peer.name}</CardTitle>
            <CardDescription>
              Independent editor (v{status.version ?? 0}
              {status.unsent > 0 ? `, ${status.unsent} queued` : ''})
            </CardDescription>
          </div>
          <SyncStatusIndicator editor={editor} />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <SyncReview editor={editor} />
        <EditorContainer className="h-64">
          <Editor
            aria-label={`${peer.name} collaborative editor`}
            aria-busy={status.connection === 'opening'}
            className="px-6 py-4"
            variant="demo"
          />
        </EditorContainer>
      </CardContent>
      <PeerControls editor={editor} offline={offline} peer={peer} />
    </Card>
  );
}

function PeerControls({
  editor,
  offline,
  peer,
}: {
  editor: DemoEditor;
  offline: boolean;
  peer: DemoPeer;
}) {
  const history = useEditorSelector(editor, (current) =>
    current.read.history()
  );
  const { canRedo, canUndo } = useEditorHistory({ editor });
  const redoDepth = history.redos.length;
  const undoDepth = history.undos.length;

  const toggleConnection = () => {
    editor.api.sync.setOnline(offline);
  };

  return (
    <CardFooter className="flex flex-wrap gap-2">
      <Button
        aria-label={`Undo ${peer.name}`}
        data-history-action="undo"
        disabled={!canUndo}
        onClick={() => {
          editor.api.history.undo();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        size="sm"
        variant="outline"
      >
        <Undo2Icon data-icon="inline-start" />
        Undo ({undoDepth})
      </Button>
      <Button
        aria-label={`Redo ${peer.name}`}
        data-history-action="redo"
        disabled={!canRedo}
        onClick={() => {
          editor.api.history.redo();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        size="sm"
        variant="outline"
      >
        <Redo2Icon data-icon="inline-start" />
        Redo ({redoDepth})
      </Button>
      <Button
        aria-label={
          offline ? `Reconnect ${peer.name}` : `Disconnect ${peer.name}`
        }
        data-connection-action={offline ? 'connect' : 'disconnect'}
        onClick={toggleConnection}
        size="sm"
        variant="outline"
      >
        <UnplugIcon data-icon="inline-start" />
        {offline ? 'Reconnect' : 'Go offline'}
      </Button>
    </CardFooter>
  );
}
