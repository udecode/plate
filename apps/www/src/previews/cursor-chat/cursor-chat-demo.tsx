'use client';

import { FileTextIcon, Grid2X2Icon, MessageSquareTextIcon } from 'lucide-react';
import { createEditor, EditorRoot } from 'platejs/react';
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
import {
  CollaborationPlugin,
  resolveRemoteCursorStyle,
} from '@/registry/components/editor/remote-cursor-overlay';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { BoardCursorChatSurface, CursorChatKit } from './cursor-chat';
import { CursorChatDemoOutboxContext } from './cursor-chat-effects';
import {
  CURSOR_CHAT_SENT_TTL_MS,
  type CursorChatPresence,
  encodeCursorChatMeta,
} from './cursor-chat-engine';

const ROOM = 'cursor-chat-demo';
const TITLE = 'Launch Day · API v2.4';
const SCHEMA = { id: ROOM, version: 2 } as const;
const DOC = [
  `# ${TITLE}`,
  'All edge traffic moved to the v2.4 gateway at 09:00 UTC, and p99 dropped from 42ms to **18ms**.',
  '## Go-Live Sign-off',
  '- **API Gateway:** canary holds at 100% with zero 5xx since cutover.',
  '- **Pricing & Docs:** staged on edge and cache warmed in all 14 regions.',
  '- **Deploy Script:** rollback tag v2.3.9 pinned and the dry run is green.',
  '## Open Call',
  'Waiting on design sign-off for the hero metrics before we flip the announcement.',
  '## Post-Launch Watch',
  '- **Error budget:** page on any 5xx rate above 0.1% for the first 24 hours.',
  '- **Latency:** alert if p99 climbs back over 25ms in any region.',
  '## Rollback & Escalation',
  '- **Primary on-call:** Lin in #launch-v24 with pager escalation at 5 minutes.',
  '- **Fast rollback:** edge-ctl promote v2.3.9 drains v2.4 in under 30 seconds.',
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
    id: `cursor-chat-${index}`,
    type: level ? 'heading' : 'paragraph',
    ...(level ? { level: level - 1 } : {}),
    ...(line.startsWith('- ') ? { indent: 1, listType: 'bulleted' } : {}),
  };
});

const PLUGINS = [...BasicNodesKit, ...ListKit];
const PEERS = [
  {
    // Above the Open Call card, which waits on Ada's sign-off.
    boardAnchor: { dx: 8, dy: -44, sticky: 'open-call', x: 0, y: 0 },
    boardPointer: { x: 180, y: 140 },
    caret: [7, 0, 35],
    id: 'ada-design',
    name: 'Ada',
    role: 'Design',
  },
  {
    // Open canvas under API Gateway so Lin's bubble and trailing burst clear every card.
    boardAnchor: { dx: 0, dy: 28, sticky: 'api-gateway', x: 0.14, y: 1 },
    boardPointer: { x: 56, y: 116 },
    caret: [3, 1, 7],
    id: 'lin',
    name: 'Lin',
    role: 'Engineering',
  },
].map((peer) => ({ ...peer, ...resolveRemoteCursorStyle(peer.id) }));
const USERS = Object.fromEntries(PEERS.map((peer) => [peer.id, peer]));
// Each surface's trigger quotes the exact phrase Lin sends beside API Gateway.
const LINES = {
  board: { emoji: '🔥', label: 'looks fire!', text: 'gateway looks fire!' },
  doc: {
    emoji: '🚀',
    label: 'ready to ship!',
    text: 'p99 at 18ms, ready to ship!',
  },
} as const;
const SURFACES = [
  { icon: <FileTextIcon className="size-3.5" />, id: 'doc', label: 'Doc' },
  { icon: <Grid2X2Icon className="size-3.5" />, id: 'board', label: 'Board' },
] as const;
// Three typing frames, the sent bubble with its burst, then the clear.
const LOCAL_DELAYS = [0, 80, 160, 220, 220 + CURSOR_CHAT_SENT_TTL_MS];
// Remote sync trails slightly so viewers see the message propagate from Lin's pane to Ada's.
const REMOTE_SYNC_LAG_MS = 120;

const createPeerEditors = () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: false,
    }),
    editor: () =>
      createEditor({
        id: 'cursor-chat-demo-room-owner',
        initialValue: structuredClone(INITIAL_VALUE),
        plugins: PLUGINS,
        schema: SCHEMA,
      }),
    storage: memoryStorage(),
  });
  const editors = PEERS.map((peer) =>
    createEditor({
      id: `cursor-chat-demo-${peer.id}-${SCHEMA.version}`,
      initialValue: structuredClone(INITIAL_VALUE),
      plugins: [
        ...PLUGINS,
        CollaborationPlugin.create({
          room: ROOM,
          transport: loopbackTransport(server, { room: ROOM, token: peer.id }),
        }),
        ...CursorChatKit,
      ],
      schema: SCHEMA,
      userId: peer.id,
    })
  );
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
  return editors;
};
type Peer = (typeof PEERS)[number];

export default function CursorChatDemo(): React.ReactNode {
  const [editors, setEditors] =
    React.useState<ReturnType<typeof createPeerEditors>>();
  const [surface, setSurface] = React.useState<'board' | 'doc'>('doc');
  const [demoOutbox, setDemoOutbox] = React.useState<CursorChatPresence | null>(
    null
  );
  const timersRef = React.useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const sentRef = React.useRef(0);

  React.useEffect(() => {
    const next = createPeerEditors();
    let active = true;
    queueMicrotask(() => {
      if (active) setEditors(next);
    });
    return () => {
      active = false;
      for (const editor of next) editor.destroy();
    };
  }, []);
  // A pending clear must not null Lin's board cursor after a surface switch.
  React.useEffect(
    () => () => {
      for (const timer of timersRef.current.splice(0)) clearTimeout(timer);
      setDemoOutbox(null);
    },
    [surface]
  );

  const switchSurface = (nextSurface: 'board' | 'doc') => {
    if (nextSurface === surface) return;
    for (const timer of timersRef.current.splice(0)) clearTimeout(timer);
    setDemoOutbox(null);
    editors?.[1]?.api.sync.setPresenceMeta(null);
    setSurface(nextSurface);
  };

  const line = LINES[surface];

  const say = () => {
    const lin = editors?.[1];
    if (!lin) return;
    for (const timer of timersRef.current.splice(0)) clearTimeout(timer);
    const { emoji, text } = line;
    sentRef.current += 1;
    const seq = sentRef.current;
    for (const [step, delay] of LOCAL_DELAYS.entries()) {
      const chat =
        step < 4 ? text.slice(0, (text.length * (step + 1)) / 4) : '';
      const presence: CursorChatPresence | null = chat
        ? {
            burstEmoji: step === 3 ? emoji : null,
            burstSeq: seq,
            phase: step < 3 ? 'typing' : 'sent',
            text: chat,
          }
        : null;
      const meta = presence ? encodeCursorChatMeta(presence) : null;
      timersRef.current.push(
        setTimeout(() => setDemoOutbox(presence), delay),
        setTimeout(
          () => lin.api.sync.setPresenceMeta(meta),
          delay + REMOTE_SYNC_LAG_MS
        )
      );
    }
  };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <div
        className="mx-auto flex h-dvh w-full max-w-7xl flex-col p-2 sm:p-4"
        data-cursor-chat-surface={surface}
        data-slot="cursor-chat-demo"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
          <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5 sm:h-12 sm:flex-row sm:items-center sm:gap-3 sm:py-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="flex shrink-0 -space-x-0.5">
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
              <span className="min-w-0 truncate text-sm font-medium">
                {TITLE}
              </span>
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground before:size-1.5 before:rounded-full before:bg-emerald-500 sm:ml-0">
                {PEERS.length} live
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div
                className="flex h-10 flex-1 items-center rounded-lg bg-muted p-0.5 sm:h-8 sm:flex-none"
                data-slot="cursor-chat-mode-switch"
                role="tablist"
              >
                {SURFACES.map(({ icon, id, label }) => (
                  <button
                    aria-selected={surface === id}
                    className="inline-flex h-full flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-foreground active:scale-[0.97] aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs sm:flex-none sm:px-2.5"
                    data-surface={id}
                    key={id}
                    onClick={() => switchSurface(id)}
                    role="tab"
                    type="button"
                  >
                    {icon}
                    {label}
                  </button>
                ))}
              </div>
              <Button
                className="h-10 shrink-0 sm:h-8 sm:w-44"
                data-slot="cursor-chat-trigger"
                onClick={say}
                size="sm"
              >
                <MessageSquareTextIcon data-icon="inline-start" />
                Say "{line.label}"
              </Button>
            </div>
          </div>
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-2 divide-y divide-border lg:grid-cols-2 lg:grid-rows-1 lg:divide-x lg:divide-y-0">
            {editors?.map((editor, index) => (
              <EditorRoot editor={editor} key={PEERS[index].id}>
                <CursorChatDemoOutboxContext
                  value={index === 1 ? demoOutbox : null}
                >
                  <PeerPane peer={PEERS[index]} surface={surface} />
                </CursorChatDemoOutboxContext>
              </EditorRoot>
            ))}
          </div>
        </div>
      </div>
    </UserDirectoryProvider>
  );
}

function PeerPane({ peer, surface }: { peer: Peer; surface: 'board' | 'doc' }) {
  return (
    <section
      className="flex min-h-0 min-w-0 flex-col overflow-hidden"
      data-peer={peer.id}
      data-slot="cursor-chat-peer-pane"
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: peer.color }}
          />
          <span className="font-medium">{peer.name}</span>
          <span className="text-xs text-muted-foreground">{peer.role}</span>
        </div>
        <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground sm:flex">
          Press
          <kbd className="rounded border bg-background px-1.5 font-mono">/</kbd>
        </span>
      </header>
      {surface === 'doc' ? (
        <EditorContainer>
          <Editor
            aria-label={`${peer.name} collaborative editor`}
            className="size-full px-4 py-2.5 text-[13px] leading-[1.38] sm:px-8 sm:pt-7 sm:pb-8 sm:text-[15px] sm:leading-7 [&_h1]:mt-0 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:tracking-tight sm:[&_h1]:mb-3 sm:[&_h1]:text-2xl [&_h2]:mt-3.5 [&_h2]:mb-0.5 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mt-5 sm:[&_h2]:mb-1.5 sm:[&_h2]:text-base [&_p]:py-0.5 sm:[&_p]:py-1"
            variant="none"
          />
        </EditorContainer>
      ) : (
        <div className="flex min-h-0 flex-1 p-3">
          <BoardCursorChatSurface
            anchor={peer.boardAnchor}
            initialPointer={peer.boardPointer}
          />
        </div>
      )}
    </section>
  );
}
