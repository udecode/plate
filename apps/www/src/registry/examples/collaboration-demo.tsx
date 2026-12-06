'use client';

import { Loader2Icon, RefreshCwIcon, UnplugIcon } from 'lucide-react';
import { createSyncServerAgent } from 'platejs/ai';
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
  { caret: [4, 1, 22], id: 'lin', name: 'Lin', role: 'Engineering' },
].map((peer) => ({ ...peer, ...resolveRemoteCursorStyle(peer.id) }));
const DEMO_USERS = {
  [AI_ID]: { id: AI_ID, name: 'AI Co-author' },
  ada: { id: 'ada', name: 'Ada' },
  lin: { id: 'lin', name: 'Lin' },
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
    editorId: 'main-coauthor',
    filter: 'allow-all',
    room: ROOM,
  });
  // Park each teammate's caret on its own block so each pane opens with the other's live cursor.
  void Promise.all(editors.map((editor) => editor.api.sync.whenSynced()))
    .then(() => {
      for (const [index, editor] of editors.entries()) {
        const [block, leaf, offset] = PEERS[index].caret;
        const pt = { offset, path: [block, leaf] };
        editor.update.selection.set({ anchor: pt, focus: pt });
      }
    })
    .catch(() => {});
  const destroy = () => {
    coauthor.dispose();
    for (const editor of editors) editor.destroy();
  };
  return { coauthor, destroy, editors };
};

type DemoRuntime = ReturnType<typeof createDemoRuntime>;
type DemoEditor = DemoRuntime['editors'][number];
type DemoPeer = (typeof PEERS)[number];

export default function CollaborativeEditingDemo(): React.ReactNode {
  const [runtime, setRuntime] = React.useState<DemoRuntime>();
  const [aiBusy, setAiBusy] = React.useState(false);
  const [aiError, setAiError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const next = createDemoRuntime();
    let active = true;
    queueMicrotask(() => {
      if (active) setRuntime(next);
    });
    return () => {
      active = false;
      next.destroy();
    };
  }, []);

  const askCoauthor = async () => {
    if (!runtime) return;
    const { coauthor: ai } = runtime;
    setAiBusy(true);
    setAiError(null);
    try {
      ai.setPresence({ label: 'Drafting', selection: null, state: 'writing' });
      const read = await ai.execute('editor_read', {});
      const blocks = read.ok && read.kind === 'read' ? read.blocks : [];
      const target =
        blocks.find((b) => b.id === 'collab-rollback') ?? blocks.at(-1);
      const edit = target
        ? await ai.execute('editor_edit', {
            blockId: target.id,
            expectedRevision: target.revision,
            markdown: ROLLBACK[target.markdown.includes('1%') ? 1 : 0],
          })
        : null;
      if (!edit?.ok) setAiError(edit?.reason ?? 'Could not read the doc.');
    } finally {
      setAiBusy(false);
      setTimeout(() => ai.setPresence(null), 1200);
    }
  };

  return (
    <UserDirectoryProvider initialUsers={DEMO_USERS}>
      <div
        className="mx-auto w-full max-w-5xl p-4"
        data-collaboration-demo="local-sync-room"
        data-editor-count="2"
      >
        <div className="overflow-hidden rounded-xl border border-border bg-background">
          <div className="flex h-11 items-center gap-2 border-b border-border px-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="flex shrink-0 -space-x-1.5">
                {PEERS.map(({ color, id, labelColor, name }) => (
                  <span
                    aria-hidden
                    className="flex size-6 items-center justify-center rounded-full text-[11px] font-semibold ring-2 ring-background"
                    key={id}
                    style={{ backgroundColor: color, color: labelColor }}
                  >
                    {name[0]}
                  </span>
                ))}
              </div>
              <span className="truncate text-sm font-medium">{TITLE}</span>
              <span className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground before:size-1.5 before:rounded-full before:bg-emerald-500 sm:inline-flex">
                {PEERS.length} editing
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
              disabled={aiBusy || !runtime}
              onClick={() => void askCoauthor()}
              size="sm"
            >
              {aiBusy ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : (
                <PlateAiIcon data-icon="inline-start" />
              )}
              Ask AI co-author
            </Button>
          </div>
          <div className="grid min-h-[456px] min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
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

function PeerPane({ editor, peer }: { editor: DemoEditor; peer: DemoPeer }) {
  const status = useSyncStatus(editor);
  const offline = status.connection === 'offline';

  return (
    <section
      className="flex h-[492px] min-w-0 flex-col overflow-hidden lg:h-[456px]"
      data-peer={peer.id}
    >
      <header className="flex h-9 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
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
            data-connection-action={offline ? 'connect' : 'disconnect'}
            onClick={() => editor.api.sync.setOnline(offline)}
            size="icon-xs"
            title={offline ? 'Go online' : 'Go offline'}
            variant="ghost"
          >
            {offline ? <RefreshCwIcon /> : <UnplugIcon />}
          </Button>
        </div>
      </header>
      <SyncReview className="px-3 pt-3 empty:hidden" editor={editor} />
      <EditorContainer>
        <Editor
          aria-busy={status.connection === 'opening'}
          aria-label={`${peer.name} collaborative editor`}
          className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-6 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
          variant="none"
        />
      </EditorContainer>
    </section>
  );
}
