'use client';

import { cn } from 'cn';
import { definePlugin, insertText } from 'platejs';
import { mountedOf } from 'platejs/dom';
import {
  slotView,
  type SlotProps,
  useEditor,
  useSelectionGeometry,
} from 'platejs/react';
import type { SyncPeer } from 'platejs/sync';
import { useSyncPeers, useSyncSelection } from 'platejs/sync/react';
import * as React from 'react';

import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';

import {
  CursorChatBubble,
  CursorChatComposer,
  EmoteParticleLayer,
} from './cursor-chat-bubbles';
import { parseCursorChatMeta } from './cursor-chat-model';
import { type EmoteBurst, useCursorChat } from './use-cursor-chat';

const EDGE_PAD = 4;
// `RemoteCursorOverlay` folds a peer's name into a dot below this editor width.
const FOLDED_NAME_WIDTH = 440;

const resolveCaret = (geometry: ReturnType<typeof useSelectionGeometry>) =>
  geometry?.clipRect && geometry.focusRect
    ? { clip: geometry.clipRect, focus: geometry.focusRect }
    : null;

/** Pins chat above a caret, or below when the line above has no room, inside the editor. */
function AtCaret({
  caret: { clip, focus },
  className,
  room = 32,
  ...props
}: React.ComponentProps<'div'> & {
  caret: NonNullable<ReturnType<typeof resolveCaret>>;
  room?: number;
}) {
  const above = focus.top - clip.top >= room;
  const left = Math.max(focus.left, clip.left + EDGE_PAD);
  const roomRight = clip.left + clip.width - EDGE_PAD - left;

  return (
    <div
      className={cn(
        'pointer-events-none fixed top-0 left-0 z-40 motion-safe:transition-transform motion-safe:duration-[90ms] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] print:hidden',
        above ? '*:rounded-bl-xs' : '*:rounded-tl-xs',
        className
      )}
      style={{
        transform: `translate3d(${left}px, ${above ? focus.top : focus.top + focus.height}px, 0) translate(min(0px, calc(${roomRight}px - 100%)), ${above ? '-100%' : '0px'})`,
      }}
      {...props}
    />
  );
}

function RemoteCaretChat({
  editableRef,
  onBurst,
  peer,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  onBurst: EmoteBurst;
  peer: SyncPeer;
}) {
  const editor = useEditor();
  const selection = useSyncSelection(peer.writer, editor);
  const [caret, setCaret] = React.useState<{
    clip: DOMRect;
    focus: DOMRect;
  } | null>(null);

  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const host = editableRef.current;
      const pt = selection?.caret;
      if (!host || !pt) {
        setCaret(null);
        return;
      }
      const dom = mountedOf(editor)?.view.toDOM(pt);
      if (!dom) {
        setCaret(null);
        return;
      }
      const range = host.ownerDocument.createRange();
      range.setStart(dom[0], dom[1]);
      range.collapse(true);
      const focusRect = range.getBoundingClientRect();
      const clipRect = host.getBoundingClientRect();
      if (focusRect.height === 0 && focusRect.top === 0) {
        setCaret(null);
        return;
      }
      setCaret({ clip: clipRect, focus: focusRect });
    });
    return () => cancelAnimationFrame(frame);
  }, [editableRef, editor, selection]);
  if (!caret) return null;

  const meta =
    peer.data && typeof peer.data === 'object' && !Array.isArray(peer.data)
      ? (peer.data as Record<string, unknown>)
      : undefined;
  const chat = parseCursorChatMeta(meta);
  const chatting = Boolean(chat?.text || chat?.phase === 'typing');
  const nameFolded = caret.clip.width < FOLDED_NAME_WIDTH;

  return chatting || nameFolded ? (
    <AtCaret
      caret={caret}
      data-cursor-chat-phase={chat?.phase}
      data-remote-actor={peer.user}
      data-slot="cursor-chat-remote-bubble"
    >
      <CursorChatBubble
        actor={peer.user}
        chat={chat}
        // The 2px offset covers the folded dot, which overhangs the caret.
        className={cn(
          !chatting && 'relative top-0.5 -left-0.5 rounded-md px-2 py-0.5'
        )}
        onBurst={onBurst}
      />
    </AtCaret>
  ) : null;
}

/** Local and remote cursor chat pinned to live carets in a Plate editor. */
export function CursorChatOverlay({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current: mounted?.host instanceof HTMLDivElement ? mounted.host : null,
    }),
    [mounted]
  );
  const caret = resolveCaret(useSelectionGeometry({ editableRef }));
  const chat = useCursorChat({
    canOpen: () => caret !== null,
    onClose: () => editableRef.current?.focus({ preventScroll: true }),
    target: editableRef,
  });
  const peers = useSyncPeers(chat.editor);

  return (
    <>
      {peers.map((peer) => (
        <RemoteCaretChat
          editableRef={editableRef}
          key={peer.writer}
          onBurst={chat.burst}
          peer={peer}
        />
      ))}
      {caret && chat.said && !chat.draft && (
        <span
          aria-hidden
          className="pointer-events-none fixed top-0 left-0 z-35 w-0.5 rounded-full print:hidden"
          data-slot="cursor-chat-local-caret"
          style={{
            backgroundColor: resolveRemoteCursorStyle(chat.actor).color,
            height: caret.focus.height,
            transform: `translate3d(${caret.focus.left}px, ${caret.focus.top}px, 0)`,
          }}
        />
      )}
      {caret && chat.said && (
        <AtCaret
          caret={caret}
          data-cursor-chat-phase={chat.said.phase}
          data-slot="cursor-chat-local-bubble"
        >
          <CursorChatBubble
            actor={chat.actor}
            chat={chat.said}
            onBurst={chat.burst}
            onDismiss={chat.draft ? () => chat.close() : undefined}
          />
        </AtCaret>
      )}
      {caret && chat.typing && (
        <AtCaret caret={caret} className="py-2.5" room={76}>
          <CursorChatComposer
            chat={chat}
            onDoubleSlash={() =>
              chat.editor.update((tx) => {
                insertText(tx, '/');
              })
            }
          />
        </AtCaret>
      )}
      <EmoteParticleLayer particles={chat.particles} />
    </>
  );
}

/** Plate plugin attaching `/` cursor chat and emoji bursts to a Plate editor. */
export const CursorChatPlugin = definePlugin({
  build: () => [slotView('afterEditable', CursorChatOverlay)],
  key: 'cursorChat',
});

export const CursorChatKit = [CursorChatPlugin] as const;
