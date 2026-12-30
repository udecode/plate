'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { SyncPeer } from 'platejs/sync';
import { useSyncPeers } from 'platejs/sync/react';
import * as React from 'react';

import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';

import {
  CursorChatBubble,
  CursorChatComposer,
  EmoteParticleLayer,
} from './cursor-chat-bubbles';
import { parseCursorChatMeta } from './cursor-chat-model';
import { type EmoteBurst, useCursorChat } from './use-cursor-chat';

const SURFACE = 'board';

const STICKIES = [
  ['API Gateway', '#10b981', 'Canary 100% · 0 5xx · p99 18ms'],
  ['Pricing & Docs', '#0ea5e9', 'Edge staged · 14 regions warm'],
  ['Deploy Script', '#8b5cf6', 'Rollback v2.3.9 · dry run green'],
  ['Hero Metrics', '#f59e0b', 'Waiting on design sign-off', 'Open'],
  ['Status Page', '#14b8a6', 'All 14 edge regions green'],
];

/** A peer's arrow with its chat underneath, kept inside the board. */
function BoardCursor({
  actor,
  children,
  x,
  y,
  ...props
}: React.ComponentProps<'div'> & { actor: string; x: number; y: number }) {
  return (
    <div
      className="pointer-events-none absolute z-40 transition-[left,top] duration-75"
      style={{ left: x, top: y }}
      {...props}
    >
      <svg
        aria-hidden
        className="size-4 drop-shadow-xs"
        fill={resolveRemoteCursorStyle(actor).color}
        viewBox="0 0 18 18"
      >
        <path
          d="M2.5 2.2L15.2 7.4L9.7 9.8L7.3 15.3L2.5 2.2Z"
          stroke="white"
          strokeLinejoin="round"
          strokeWidth="1.4"
        />
      </svg>
      <div
        className="mt-0.5 ml-2.5 w-max *:rounded-tl-xs"
        style={{
          transform: `translate(min(0px, calc(100cqw - ${x + 14}px - 100%)), min(0px, calc(100cqh - ${y + 22}px - 100%)))`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function readPeerPointer(
  peer: SyncPeer,
  surface: string
): { x: number; y: number } | null {
  if (!peer.data || typeof peer.data !== 'object' || Array.isArray(peer.data)) {
    return null;
  }
  const ptr = (peer.data as Record<string, unknown>).pointer;
  if (!ptr || typeof ptr !== 'object' || Array.isArray(ptr)) return null;
  const rec = ptr as Record<string, unknown>;
  if (rec.surface !== surface) return null;
  if (typeof rec.x !== 'number' || typeof rec.y !== 'number') return null;
  return { x: rec.x, y: rec.y };
}

function RemoteBoardCursor({
  onBurst,
  peer,
}: {
  onBurst: EmoteBurst;
  peer: SyncPeer;
}) {
  const pointer = readPeerPointer(peer, SURFACE);
  if (!pointer) return null;

  const actor = peer.user;
  const meta =
    peer.data && typeof peer.data === 'object' && !Array.isArray(peer.data)
      ? (peer.data as Record<string, unknown>)
      : undefined;
  const chat = parseCursorChatMeta(meta);
  return (
    <BoardCursor
      actor={actor}
      data-cursor-chat-phase={chat?.phase}
      data-remote-actor={actor}
      data-slot="board-cursor-chat-remote"
      x={pointer.x}
      y={pointer.y}
    >
      <CursorChatBubble actor={actor} chat={chat} onBurst={onBurst} />
    </BoardCursor>
  );
}

/** Shared sticky board where `/` opens cursor chat on each peer's live pointer. */
export function BoardCursorChatSurface({
  initialPointer: { sticky, x, y },
}: {
  /** Board coordinates, measured from the titled `sticky` when set. */
  initialPointer: Readonly<{ sticky?: string; x: number; y: number }>;
}) {
  const boardRef = React.useRef<HTMLDivElement>(null);
  const hoveredRef = React.useRef(false);
  const [pointer, setPointer] = React.useState({ x, y });
  const chat = useCursorChat({ canOpen: () => hoveredRef.current });
  const { actor, editor, said, syncApi } = chat;
  const peers = useSyncPeers(editor).filter(
    (peer) => readPeerPointer(peer, SURFACE) !== null
  );

  const moveTo = (next: typeof pointer) => {
    setPointer(next);
    syncApi?.setPresencePointer({ surface: SURFACE, ...next });
  };

  const park = React.useEffectEvent(() => {
    const origin = boardRef.current?.querySelector<HTMLElement>(
      `[data-board-sticky="${sticky}"]`
    );
    moveTo({
      x: x + (origin?.offsetLeft ?? 0),
      y: y + (origin?.offsetTop ?? 0),
    });
  });
  React.useEffect(() => {
    park();
    return () => syncApi?.setPresencePointer(null);
  }, [syncApi]);

  const followPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    hoveredRef.current = true;
    if (chat.typing) return;
    const box = event.currentTarget.getBoundingClientRect();
    moveTo({
      x: Math.round(event.clientX - box.left),
      y: Math.round(event.clientY - box.top),
    });
  };

  return (
    <>
      <div
        ref={boardRef}
        aria-label="Shared sticky board"
        className="[container-type:size] relative size-full min-h-0 overflow-hidden rounded-lg border bg-[radial-gradient(circle,color-mix(in_oklab,var(--border)_65%,transparent)_1px,transparent_1px)] bg-[length:16px_16px]"
        data-slot="board-cursor-chat-surface"
        onPointerDown={followPointer}
        onPointerEnter={() => {
          hoveredRef.current = true;
        }}
        onPointerLeave={() => {
          hoveredRef.current = false;
        }}
        onPointerMove={followPointer}
        role="group"
      >
        {STICKIES.map(([title, tone, body, status = 'Ready'], i) => (
          <div
            className={cn(
              'pointer-events-none absolute w-[62%] rounded-lg border border-(--tone)/40 bg-[color-mix(in_oklab,var(--tone)_10%,var(--background))] px-2.5 py-2 text-xs/4 shadow-xs @md:w-[46%]',
              i % 2 ? 'right-[5%]' : 'left-[5%]'
            )}
            data-board-sticky={title}
            key={title}
            style={
              { '--tone': tone, top: `${5 + i * 19}%` } as React.CSSProperties
            }
          >
            <div className="flex items-center justify-between gap-1.5">
              <p className="truncate font-semibold">{title}</p>
              <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-(--tone)/20 px-1.5 font-medium">
                {status === 'Ready' ? (
                  <CheckIcon aria-hidden className="size-2.5" />
                ) : (
                  <span className="size-1.5 rounded-full bg-(--tone) motion-safe:animate-pulse" />
                )}
                {status}
              </span>
            </div>
            <p className="mt-0.5 truncate text-foreground/70">{body}</p>
          </div>
        ))}
        {peers.map((peer) => (
          <RemoteBoardCursor
            key={peer.writer}
            onBurst={chat.burst}
            peer={peer}
          />
        ))}
        {(said || chat.typing) && (
          <BoardCursor
            actor={actor}
            data-cursor-chat-phase={said?.phase}
            data-slot="board-cursor-chat-local"
            {...pointer}
          >
            {said ? (
              <CursorChatBubble
                actor={actor}
                chat={said}
                onBurst={chat.burst}
              />
            ) : (
              <CursorChatComposer chat={chat} />
            )}
          </BoardCursor>
        )}
      </div>
      <EmoteParticleLayer particles={chat.particles} />
    </>
  );
}
