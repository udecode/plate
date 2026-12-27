'use client';

import { cn } from 'cn';
import { Loader2Icon, RefreshCwIcon, UnplugIcon } from 'lucide-react';
import { selectionSet } from 'platejs';
import { createSyncServerAgent } from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin } from 'platejs/markdown';
import { createEditor, EditorRoot } from 'platejs/react';
import { syncSetOnline, syncWhenSynced } from 'platejs/sync';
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
import { ListKit } from '@/registry/components/editor/list';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  CollaborationPlugin,
  resolveRemoteCursorStyle,
} from '@/registry/components/editor/remote-cursor-overlay';
import { SyncReview } from '@/registry/components/editor/sync-review';
import { SyncStatusIndicator } from '@/registry/components/editor/sync-status-indicator';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const ROOM = 'collaboration-demo';
const TITLE = 'Checkout v3 Launch Notes';
const AI_ID = 'ai-coauthor';
const AI_LEASE_ID = 'main-coauthor';
const AI_DRAFT_DELAY_MS = 450;
const AI_ATTRIBUTION_HOLD_MS = 2400;
const SCHEMA = { id: ROOM, version: 2 } as const;
const DOC = [
  `# ${TITLE}`,
  'Enterprise rollout opens **November 18** at 09:00 UTC. Traffic ramps from 10% to 100% once retry latency clears.',
  '## Release Checklist',
  '- **Payments:** idempotency keys verified against the processor sandbox.',
  '- **Support:** refund macros and the launch runbook are live in the help center.',
  '- **Infra:** retry queue alerts page on-call above a 2% failure rate.',
  '## Rollback Plan',
  'Draft: confirm automatic rollback threshold and status page response window before go-live.',
];

const INITIAL_VALUE = DOC.map((line, index) => {
  const level = /^#+ /u.exec(line)?.[0].length;
  return {
    children: line
      .replace(/^(?:#+|-) /u, '')
      .split('**')
      .flatMap((text, i) =>
        text ? [i % 2 ? { bold: true, text } : { text }] : []
      ),
    id: index === DOC.length - 1 ? 'collab-rollback' : `collab-${index}`,
    type: level ? 'heading' : 'paragraph',
    ...(level ? { level: level - 1 } : {}),
    ...(line.startsWith('- ') ? { indent: 1, listType: 'bulleted' } : {}),
  };
});

const ROLLBACK = [
  '**Auto-rollback:** revert to v2 when checkout errors pass 1% for 5 minutes. The status page updates within 10 minutes, and support pauses refund macros until recovery.',
  '**Auto-rollback:** revert to v2 when checkout errors pass 0.5% or p95 latency doubles for 5 minutes. Lin owns the call; the status page updates within 10 minutes.',
];
const PLUGINS = [...BasicNodesKit, ...ListKit, MarkdownPlugin, AuthoredPlugin];
const PEERS = [
  { caret: [1, 2, 13], id: 'ada', name: 'Ada', role: 'Product' },
  { caret: [5, 1, 51], id: 'lin', name: 'Lin', role: 'Engineering' },
].map((peer) => ({ ...peer, ...resolveRemoteCursorStyle(peer.id) }));
const DEMO_USERS = {
  [AI_ID]: { id: AI_ID, name: 'AI Co-author' },
  ada: { id: 'ada', name: 'Ada' },
  lin: { id: 'lin', name: 'Lin' },
};
const AI_GRANT = {
  access: 'edit' as const,
  actor: AI_ID,
  decide: false,
};

const createDemoRuntime = () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token || 'guest',
      decide: false,
      delegatedActors: [{ access: 'edit', actor: AI_ID }],
    }),
    editor: () =>
      createEditor({
        id: 'collaboration-demo-room-owner',
        initialValue: structuredClone(INITIAL_VALUE),
        plugins: PLUGINS,
        schema: SCHEMA,
      }),
    storage: memoryStorage(),
  });
  const editors = PEERS.map((peer) =>
    createEditor({
      id: `collaboration-demo-${ROOM}-${peer.id}-${SCHEMA.version}`,
      initialValue: structuredClone(INITIAL_VALUE),
      plugins: [
        ...PLUGINS,
        CollaborationPlugin.create({
          delegatedActors: [AI_ID],
          room: ROOM,
          transport: loopbackTransport(server, { room: ROOM, token: peer.id }),
        }),
      ],
      schema: SCHEMA,
      userId: peer.id,
    })
  );
  const coauthor = createSyncServerAgent(server, {
    access: 'edit',
    authorId: AI_ID,
    editorId: AI_LEASE_ID,
    lens: 'allow-all',
    room: ROOM,
  });
  // Park each teammate's caret on its own block so each pane opens with the other's live cursor.
  void Promise.all(editors.map((editor) => syncWhenSynced(editor)))
    .then(() => {
      for (const [index, editor] of editors.entries()) {
        const [block, leaf, offset] = PEERS[index].caret;
        const pt = { offset, path: [block, leaf] };
        editor.update((tx) => {
          selectionSet(tx, { anchor: pt, focus: pt });
        });
      }
    })
    .catch(() => {});
  const destroy = () => {
    coauthor.dispose();
    for (const editor of editors) editor.destroy();
  };
  return { coauthor, destroy, editors, server };
};

type DemoRuntime = ReturnType<typeof createDemoRuntime>;
type DemoEditor = DemoRuntime['editors'][number];
type DemoPeer = (typeof PEERS)[number];

export default function CollaborativeEditingDemo(): React.ReactNode {
  const [runtime, setRuntime] = React.useState<DemoRuntime>();
  const [aiBusy, setAiBusy] = React.useState(false);
  const [aiError, setAiError] = React.useState<string | null>(null);
  const clearPresenceTimerRef = React.useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    const next = createDemoRuntime();
    let active = true;
    queueMicrotask(() => {
      if (active) setRuntime(next);
    });
    return () => {
      active = false;
      mountedRef.current = false;
      if (clearPresenceTimerRef.current) {
        clearTimeout(clearPresenceTimerRef.current);
        clearPresenceTimerRef.current = null;
      }
      next.destroy();
    };
  }, []);

  const askCoauthor = async () => {
    if (!runtime || aiBusy) return;
    const { coauthor: ai, server } = runtime;
    if (clearPresenceTimerRef.current) {
      clearTimeout(clearPresenceTimerRef.current);
      clearPresenceTimerRef.current = null;
    }
    setAiBusy(true);
    setAiError(null);
    try {
      const read = await ai.execute('editor_read', {});
      const blocks = read.ok && read.kind === 'read' ? read.blocks : [];
      const target =
        blocks.find((b) => b.id === 'collab-rollback') ?? blocks.at(-1);
      if (!target) {
        setAiError('Could not read the doc.');
        return;
      }

      const nextMarkdown = ROLLBACK[target.markdown.includes('1%') ? 1 : 0];
      const draftEndOffset = target.markdown.replaceAll('**', '').length;
      await server.setPresence(
        ROOM,
        AI_GRANT,
        {
          meta: { ai: true, label: 'Drafting', state: 'writing' },
          selection: {
            anchor: { id: target.id, offset: draftEndOffset },
            focus: { id: target.id, offset: draftEndOffset },
          },
        },
        { leaseId: AI_LEASE_ID }
      );
      await new Promise((resolve) => {
        setTimeout(resolve, AI_DRAFT_DELAY_MS);
      });
      if (!mountedRef.current) return;

      const edit = await ai.execute('editor_edit', {
        blockId: target.id,
        expectedRevision: target.revision,
        markdown: nextMarkdown,
      });
      if (!edit.ok) {
        setAiError(edit.reason ?? 'Could not update the rollback plan.');
        ai.setPresence(null);
        return;
      }

      const writtenLength = nextMarkdown.replaceAll('**', '').length;
      await server.setPresence(
        ROOM,
        AI_GRANT,
        {
          meta: { ai: true, label: 'Updated', state: 'idle' },
          selection: {
            anchor: { id: target.id, offset: 0 },
            focus: { id: target.id, offset: writtenLength },
          },
        },
        { leaseId: AI_LEASE_ID }
      );
      clearPresenceTimerRef.current = setTimeout(() => {
        clearPresenceTimerRef.current = null;
        ai.setPresence(null);
      }, AI_ATTRIBUTION_HOLD_MS);
    } finally {
      if (mountedRef.current) setAiBusy(false);
    }
  };

  return (
    <UserDirectoryProvider initialUsers={DEMO_USERS}>
      <div
        className="mx-auto flex w-full max-w-6xl flex-col p-4 lg:h-full"
        data-collaboration-demo="local-sync-room"
        data-editor-count="2"
      >
        <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-background lg:min-h-0 lg:flex-1">
          <RoomHeader
            aiBusy={aiBusy}
            aiError={aiError}
            editors={runtime?.editors}
            onAskCoauthor={() => void askCoauthor()}
          />
          <div className="grid min-w-0 grid-cols-1 divide-y divide-border lg:min-h-0 lg:flex-1 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            {runtime?.editors.map((editor, index) => (
              <EditorRoot editor={editor} key={PEERS[index].id}>
                <PeerPane editor={editor} peer={PEERS[index]} />
              </EditorRoot>
            ))}
          </div>
        </div>
      </div>
    </UserDirectoryProvider>
  );
}

function RoomHeader({
  aiBusy,
  aiError,
  editors,
  onAskCoauthor,
}: {
  aiBusy: boolean;
  aiError: string | null;
  editors?: readonly DemoEditor[];
  onAskCoauthor: () => void;
}) {
  const adaStatus = useSyncStatus(editors?.[0] ?? null);
  const linStatus = useSyncStatus(editors?.[1] ?? null);
  const statuses = [adaStatus, linStatus];
  const offlineFlags = editors
    ? statuses.map((status) => status.connection === 'offline')
    : PEERS.map(() => false);
  const offlineCount = offlineFlags.filter(Boolean).length;
  const onlineCount = PEERS.length - offlineCount;
  const statusSummary =
    offlineCount > 0
      ? `${onlineCount} editing · ${offlineCount} offline`
      : aiBusy
        ? `${onlineCount} editing · AI drafting`
        : `${onlineCount} editing`;
  const dotClass =
    offlineCount === PEERS.length
      ? 'before:bg-destructive'
      : offlineCount > 0
        ? 'before:bg-amber-600 dark:before:bg-amber-400'
        : 'before:bg-emerald-600 dark:before:bg-emerald-400';

  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="flex shrink-0 items-center gap-1">
          {PEERS.map(({ color, id, labelColor, name }, index) => {
            const isOffline = offlineFlags[index];

            return (
              <span
                aria-hidden
                className={cn(
                  'flex size-6 items-center justify-center rounded-full text-[11px] font-semibold transition-colors',
                  isOffline && 'bg-muted text-foreground/80 ring-1 ring-border'
                )}
                data-offline={isOffline ? '' : undefined}
                data-peer-avatar={id}
                key={id}
                style={
                  isOffline
                    ? undefined
                    : { backgroundColor: color, color: labelColor }
                }
                title={isOffline ? `${name} (Offline)` : name}
              >
                {name[0]}
              </span>
            );
          })}
        </div>
        <span className="truncate text-sm font-medium">{TITLE}</span>
        <span
          className={cn(
            'hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground before:size-1.5 before:rounded-full sm:inline-flex',
            dotClass
          )}
          data-room-status=""
        >
          {statusSummary}
        </span>
      </div>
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
        disabled={aiBusy || !editors}
        onClick={onAskCoauthor}
        size="sm"
      >
        {aiBusy ? (
          <Loader2Icon className="animate-spin" data-icon="inline-start" />
        ) : (
          <PlateAiIcon data-icon="inline-start" />
        )}
        {aiBusy ? 'Drafting…' : 'Ask AI co-author'}
      </Button>
    </div>
  );
}

function PeerPane({ editor, peer }: { editor: DemoEditor; peer: DemoPeer }) {
  const status = useSyncStatus(editor);
  const offline = status.connection === 'offline';

  return (
    <section
      className="flex min-h-0 min-w-0 flex-col overflow-hidden lg:h-full"
      data-peer={peer.id}
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: peer.color }}
          />
          <span className="font-medium">{peer.name}</span>
          <span className="text-xs text-muted-foreground">{peer.role}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {offline && status.unsent > 0 && (
            <span className="text-xs text-muted-foreground">
              {status.unsent} queued
            </span>
          )}
          <SyncStatusIndicator editor={editor} />
          <Button
            aria-label={`${offline ? 'Reconnect' : 'Disconnect'} ${peer.name}`}
            className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground sm:px-2"
            data-connection-action={offline ? 'connect' : 'disconnect'}
            onClick={() => syncSetOnline(editor, offline)}
            size="xs"
            title={offline ? 'Reconnect' : 'Go offline'}
            variant="ghost"
          >
            {offline ? (
              <RefreshCwIcon className="size-3.5" />
            ) : (
              <UnplugIcon className="size-3.5" />
            )}
            <span className="hidden sm:inline">
              {offline ? 'Reconnect' : 'Go offline'}
            </span>
          </Button>
        </div>
      </header>
      <SyncReview className="px-3 pt-3 empty:hidden" editor={editor} />
      <EditorContainer className="h-auto lg:min-h-0 lg:flex-1">
        <Editor
          aria-busy={status.connection === 'opening'}
          aria-label={`${peer.name} collaborative editor`}
          className="min-h-full w-full px-5 pt-4 pb-6 text-sm leading-relaxed sm:px-6 lg:pb-8 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
          variant="none"
        />
      </EditorContainer>
    </section>
  );
}
