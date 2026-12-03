'use client';

import { FileTextIcon, Grid2X2Icon, SparklesIcon } from 'lucide-react';
import { createEditor, EditorRoot } from 'platejs/react';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from 'platejs/sync/server';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  BoardCursorChatSurface,
  CursorChatKit,
} from '@/registry/components/editor/cursor-chat';
import {
  CURSOR_CHAT_SENT_TTL_MS,
  encodeCursorChatMeta,
} from '@/registry/components/editor/cursor-chat-engine';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  CollaborationPlugin,
  resolveRemoteCursorStyle,
} from '@/registry/components/editor/remote-cursor-overlay';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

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
    boardPointer: { x: 112, y: 74 },
    caret: [7, 0, 35],
    id: 'ada',
    name: 'Ada',
    role: 'Design',
  },
  {
    boardPointer: { x: 248, y: 118 },
    caret: [3, 1, 21],
    id: 'lin',
    name: 'Lin',
    role: 'Engineering',
  },
].map((peer) => ({ ...peer, ...resolveRemoteCursorStyle(peer.id) }));
const USERS = Object.fromEntries(PEERS.map((peer) => [peer.id, peer]));
const REACTIONS = [
  { emoji: '🚀', text: 'p99 at 18ms, ready to ship!' },
  { emoji: '🔥', text: 'hero metrics look fire!' },
  { emoji: '🎉', text: 'lgtm, time to party!' },
];
const SURFACES = [
  { icon: <FileTextIcon className="size-3.5" />, id: 'doc', label: 'Doc' },
  { icon: <Grid2X2Icon className="size-3.5" />, id: 'board', label: 'Board' },
] as const;
// Three typing frames, the sent bubble with its burst, then the clear.
const FRAME_DELAYS = [0, 100, 200, 300, 300 + CURSOR_CHAT_SENT_TTL_MS];

const createPeerEditors = () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: false }),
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
    },
    [surface]
  );

  const shipIt = () => {
    const lin = editors?.[1];
    if (!lin) return;
    for (const timer of timersRef.current.splice(0)) clearTimeout(timer);
    const { emoji, text } = REACTIONS[sentRef.current % REACTIONS.length];
    sentRef.current += 1;
    const { x, y } = PEERS[1].boardPointer;
    const board = surface === 'board' ? { boardX: x, boardY: y } : null;
    for (const [step, delay] of FRAME_DELAYS.entries()) {
      const chat =
        step < 4 ? text.slice(0, (text.length * (step + 1)) / 4) : '';
      const meta = encodeCursorChatMeta({
        ...board,
        burstEmoji: step === 3 ? emoji : null,
        burstSeq: sentRef.current,
        phase: step < 3 ? 'typing' : 'sent',
        text: chat,
      });
      const show = () =>
        lin.api.sync.setPresenceMeta(board || chat ? meta : null);
      timersRef.current.push(setTimeout(show, delay));
    }
  };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <div
        className="mx-auto w-full max-w-5xl p-4"
        data-cursor-chat-surface={surface}
        data-slot="cursor-chat-demo"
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
                {PEERS.length} live
              </span>
            </div>
            <div
              className="flex shrink-0 items-center rounded-lg bg-muted p-0.5"
              data-slot="cursor-chat-mode-switch"
              role="tablist"
            >
              {SURFACES.map(({ icon, id, label }) => (
                <button
                  aria-selected={surface === id}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
                  data-surface={id}
                  key={id}
                  onClick={() => setSurface(id)}
                  role="tab"
                  type="button"
                >
                  {icon}
                  {label}
                </button>
              ))}
            </div>
            <Button data-slot="cursor-chat-trigger" onClick={shipIt} size="sm">
              <SparklesIcon data-icon="inline-start" />
              Say "ship it!"
            </Button>
          </div>
          <div className="grid min-h-[456px] min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            {editors?.map((editor, index) => (
              <EditorRoot editor={editor} key={PEERS[index].id}>
                <PeerPane peer={PEERS[index]} surface={surface} />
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
      className="flex h-[492px] min-w-0 flex-col overflow-hidden lg:h-[456px]"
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
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          Press
          <kbd className="rounded border bg-background px-1.5 font-mono">/</kbd>
        </span>
      </header>
      {surface === 'doc' ? (
        <EditorContainer>
          <Editor
            aria-label={`${peer.name} collaborative editor`}
            className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-6 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
            variant="none"
          />
        </EditorContainer>
      ) : (
        <div className="flex min-h-0 flex-1 p-3">
          <BoardCursorChatSurface initialPointer={peer.boardPointer} />
        </div>
      )}
    </section>
  );
}
