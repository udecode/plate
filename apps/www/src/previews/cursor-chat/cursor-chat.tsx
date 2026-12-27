'use client';

import { cn } from 'cn';
import { FileTextIcon, Grid2X2Icon, MessageSquareText } from 'lucide-react';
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

import { BoardCursorChatSurface } from './cursor-chat-board';
import { CURSOR_CHAT_SENT_TTL_MS, findPreviewEmote } from './cursor-chat-model';
import { CursorChatKit } from './cursor-chat-overlay';
import { CursorChatScriptContext } from './use-cursor-chat';

const TITLE = 'Launch Day · API v2.4';
const ROOM = 'cursor-chat-demo';
const SCHEMA = { id: ROOM, version: 2 } as const;
const PLUGINS = [...BasicNodesKit, ...ListKit];
const VALUE = `# ${TITLE}
All edge traffic moved to the v2.4 gateway at 09:00 UTC, and p99 dropped from 42ms to **18ms**.
## Go-Live Sign-off
- **API Gateway:** canary holds at 100% with zero 5xx since cutover.
- **Pricing & Docs:** staged on edge and cache warmed in all 14 regions.
- **Deploy Script:** rollback tag v2.3.9 pinned and the dry run is green.
## Open Call
Waiting on design sign-off for the hero metrics before we flip the announcement.
## Post-Launch Watch
- **Error budget:** page on any 5xx rate above 0.1% for the first 24 hours.
- **Latency:** alert if p99 climbs back over 25ms in any region.`
  .split('\n')
  .map((line, i) => {
    const level = /^#+ /u.exec(line)?.[0].length;
    return {
      children: line
        .replace(/^(?:#+|-) /u, '')
        .split('**')
        .flatMap((text, j) =>
          text ? [j % 2 ? { bold: true, text } : { text }] : []
        ),
      id: `cursor-chat-${i}`,
      type: level ? 'heading' : 'paragraph',
      ...(level ? { level: level - 1 } : {}),
      ...(line.startsWith('- ') ? { indent: 1, listType: 'bulleted' } : {}),
    };
  });

const PEERS = [
  {
    caret: { offset: 35, path: [7, 0] },
    id: 'ada-design',
    name: 'Ada',
    pointer: { sticky: 'Hero Metrics', x: 24, y: -50 },
    role: 'Design',
  },
  {
    caret: { offset: 7, path: [3, 1] },
    id: 'lin',
    name: 'Lin',
    pointer: { sticky: 'API Gateway', x: 32, y: 66 },
    role: 'Engineering',
  },
].map((peer) => ({ ...peer, ...resolveRemoteCursorStyle(peer.id) }));
const USERS = Object.fromEntries(PEERS.map((peer) => [peer.id, peer]));

const SURFACES = {
  board: { icon: Grid2X2Icon, lead: 'gateway', say: 'looks fire!' },
  doc: { icon: FileTextIcon, lead: 'p99 at 18ms,', say: 'ready to ship!' },
};
const SCRIPT_STEPS = 4;
const SCRIPT_STEP_MS = 90;

const SEGMENTS = 'flex shrink-0 items-center rounded-lg bg-muted p-0.5';
const SEGMENT =
  'relative inline-flex h-full flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground capitalize transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-foreground active:scale-[0.97] aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2';

const createPeerEditors = () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: false,
    }),
    editor: () =>
      createEditor({
        id: `${ROOM}-owner`,
        initialValue: structuredClone(VALUE),
        plugins: PLUGINS,
        schema: SCHEMA,
      }),
    storage: memoryStorage(),
  });
  return PEERS.map(({ caret, id }) =>
    createEditor({
      id: `${ROOM}-${id}`,
      initialSelection: { anchor: caret, focus: caret },
      initialValue: structuredClone(VALUE),
      plugins: [
        ...PLUGINS,
        CollaborationPlugin.create({
          room: ROOM,
          transport: loopbackTransport(server, { room: ROOM, token: id }),
        }),
        ...CursorChatKit,
      ],
      schema: SCHEMA,
      userId: id,
    })
  );
};

export function CursorChatDemo(): React.ReactNode {
  const [editors, setEditors] =
    React.useState<ReturnType<typeof createPeerEditors>>();
  const [surface, setSurface] = React.useState<keyof typeof SURFACES>('doc');
  const [activePeer, setActivePeer] = React.useState(PEERS[0].id);
  // Lin's scripted line types out over steps 1-4, holds as sent, then clears to 0.
  const [step, setStep] = React.useState(0);

  React.useEffect(() => {
    const next = createPeerEditors();
    let active = true;
    queueMicrotask(() => active && setEditors(next));
    return () => {
      active = false;
      next.forEach((editor) => editor.destroy());
    };
  }, []);

  const sent = step === SCRIPT_STEPS;
  React.useEffect(() => {
    if (!step) return undefined;
    const timer = setTimeout(
      () => setStep(sent ? 0 : step + 1),
      sent ? CURSOR_CHAT_SENT_TTL_MS : SCRIPT_STEP_MS
    );
    return () => clearTimeout(timer);
  }, [sent, step]);

  const { lead, say } = SURFACES[surface];
  const line = `${lead} ${say}`;
  const script = step
    ? ({
        burstEmoji: sent ? (findPreviewEmote(line)?.emoji ?? null) : null,
        burstSeq: 1,
        phase: sent ? 'sent' : 'typing',
        text: line.slice(0, (line.length * step) / SCRIPT_STEPS),
      } as const)
    : null;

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
              <div
                aria-label="Teammate view"
                className={cn(SEGMENTS, 'h-8 md:hidden')}
                data-slot="cursor-chat-peer-switch"
                role="group"
              >
                {PEERS.map(({ color, id, name }) => (
                  <button
                    aria-pressed={activePeer === id}
                    className={SEGMENT}
                    key={id}
                    onClick={() => setActivePeer(id)}
                    type="button"
                  >
                    <span
                      aria-hidden
                      className="size-2 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    {name}
                  </button>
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
                aria-label="Surface"
                className={cn(SEGMENTS, 'h-10 flex-1 sm:h-8 sm:flex-none')}
                data-slot="cursor-chat-mode-switch"
                role="group"
              >
                {(['doc', 'board'] as const).map((id) => {
                  const { icon: Icon } = SURFACES[id];
                  return (
                    <button
                      aria-pressed={surface === id}
                      className={SEGMENT}
                      data-surface={id}
                      key={id}
                      onClick={() => {
                        setSurface(id);
                        if (id !== surface) setStep(0);
                      }}
                      type="button"
                    >
                      <Icon className="size-3.5 max-[359px]:hidden" />
                      {id}
                    </button>
                  );
                })}
              </div>
              <Button
                className="h-10 shrink-0 sm:h-8 sm:w-44"
                data-slot="cursor-chat-trigger"
                onClick={() => setStep(1)}
                size="sm"
              >
                <MessageSquareText
                  className="max-[359px]:hidden"
                  data-icon="inline-start"
                />
                Say "{say}"
              </Button>
            </div>
          </div>
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1 divide-border md:grid-cols-2 md:divide-x">
            {editors?.map((editor, i) => {
              const { color, id, name, pointer, role } = PEERS[i];
              return (
                <EditorRoot editor={editor} key={id}>
                  <CursorChatScriptContext value={i === 1 ? script : null}>
                    <section
                      className={cn(
                        'flex min-h-0 min-w-0 flex-col overflow-hidden max-md:col-start-1 max-md:row-start-1',
                        // An unseen Board keeps its layout, so its pointer still parks by a sticky.
                        activePeer !== id &&
                          (surface === 'doc'
                            ? 'max-md:hidden'
                            : 'max-md:invisible')
                      )}
                      data-peer={id}
                      data-slot="cursor-chat-peer-pane"
                    >
                      <header className="hidden h-9 shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-3 text-xs text-muted-foreground md:flex">
                        <span
                          aria-hidden
                          className="size-2 rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        <span className="text-sm font-medium text-foreground">
                          {name}
                        </span>
                        {role}
                        <span className="ml-auto">Press</span>
                        <kbd className="-ml-1 rounded border bg-background px-1.5 font-mono">
                          /
                        </kbd>
                      </header>
                      {surface === 'doc' ? (
                        <EditorContainer>
                          <Editor
                            aria-label={`${name} collaborative editor`}
                            className="min-h-full w-full px-4 py-3 text-sm leading-normal sm:px-8 sm:pt-7 sm:pb-8 sm:text-[15px] sm:leading-7 [&_h1]:mt-0 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:tracking-tight sm:[&_h1]:mb-3 sm:[&_h1]:text-2xl [&_h2]:mt-3.5 [&_h2]:mb-0.5 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mt-5 sm:[&_h2]:mb-1.5 sm:[&_h2]:text-base [&_p]:py-0.5 sm:[&_p]:py-1"
                            variant="none"
                          />
                        </EditorContainer>
                      ) : (
                        <div className="min-h-0 flex-1 p-3">
                          <BoardCursorChatSurface initialPointer={pointer} />
                        </div>
                      )}
                    </section>
                  </CursorChatScriptContext>
                </EditorRoot>
              );
            })}
          </div>
        </div>
      </div>
    </UserDirectoryProvider>
  );
}
