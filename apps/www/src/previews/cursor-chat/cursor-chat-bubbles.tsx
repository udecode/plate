'use client';

import { cn } from 'cn';
import { ArrowUpIcon, MessageSquareText, XIcon } from 'lucide-react';
import * as React from 'react';

import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

import {
  CURSOR_CHAT_MAX_CHARS,
  type CursorChatPresence,
  EMOTE_BURST_RULES,
  type EmoteParticle,
  findPreviewEmote,
} from './cursor-chat-model';
import {
  type EmoteBurst,
  isSlashKey,
  type useCursorChat,
} from './use-cursor-chat';

const BURST_CSS =
  '@keyframes cc-burst{0%{opacity:1;transform:translate3d(var(--x),var(--y),0) translate(-50%,-50%) scale(.45)}22%{opacity:1;transform:translate3d(calc(var(--x) + var(--dx)*.35),calc(var(--y) + var(--dy)*.65),0) translate(-50%,-50%) scale(1.1)}65%{opacity:1}100%{opacity:0;transform:translate3d(calc(var(--x) + var(--dx)),calc(var(--y) + var(--dy) + 95px),0) translate(-50%,-50%) rotate(var(--r)) scale(.8)}}';

export function EmoteParticleLayer({
  particles,
}: {
  particles: readonly EmoteParticle[];
}) {
  if (!particles.length) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-30 overflow-hidden print:hidden"
      data-slot="cursor-chat-particles"
    >
      <style>{BURST_CSS}</style>
      {particles.map((p) => {
        const t = p.lifetimeMs / 1000;
        return (
          <span
            className="fixed top-0 left-0 text-base leading-none select-none"
            data-slot="cursor-chat-particle"
            key={p.id}
            style={
              {
                '--dx': `${(p.vx * t * 0.72).toFixed(1)}px`,
                '--dy': `${(p.vy * t * 0.55).toFixed(1)}px`,
                '--r': `${(p.rotation + p.rotationSpeed * t).toFixed(1)}deg`,
                '--x': `${p.x.toFixed(1)}px`,
                '--y': `${p.y.toFixed(1)}px`,
                animation: `cc-burst ${p.lifetimeMs}ms linear forwards`,
              } as React.CSSProperties
            }
          >
            {p.emoji}
          </span>
        );
      })}
    </div>
  );
}

const usePeer = (actor: string) => ({
  ...resolveRemoteCursorStyle(actor),
  name: useUser(actor)?.name.trim() || actor,
});

/** Name tag on a peer's cursor that grows into a speech bubble while they chat. */
export function CursorChatBubble({
  actor,
  chat,
  className,
  onBurst,
  onDismiss,
}: {
  actor: string;
  chat: CursorChatPresence | null;
  className?: string;
  onBurst: EmoteBurst;
  onDismiss?: () => void;
}) {
  const bubbleRef = React.useRef<HTMLDivElement>(null);
  const seenSeqRef = React.useRef(0);
  const { color, labelColor, name } = usePeer(actor);
  const text = chat?.text ?? '';
  const preview = findPreviewEmote(text);
  const burstSeq = chat?.burstEmoji ? chat.burstSeq : 0;

  const fireBurst = React.useEffectEvent(() => {
    if (chat?.burstEmoji) onBurst(bubbleRef.current, chat.burstEmoji);
  });
  React.useEffect(() => {
    if (burstSeq && burstSeq !== seenSeqRef.current) fireBurst();
    // Each message restarts at 0, so a repeated sequence number still bursts.
    seenSeqRef.current = burstSeq;
  }, [burstSeq]);

  return (
    <div
      ref={bubbleRef}
      className={cn(
        'flex max-w-[min(18rem,calc(100cqw-2rem))] items-center gap-1.5 rounded-2xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10',
        className
      )}
      style={{ backgroundColor: color, color: labelColor }}
    >
      <span className={cn('shrink-0 font-semibold', text && 'opacity-85')}>
        {name}
      </span>
      {text ? (
        <span className="truncate">{text}</span>
      ) : (
        chat?.phase === 'typing' && (
          <span
            aria-label="Typing"
            className="inline-flex items-center gap-0.5 py-0.5"
            data-slot="cursor-chat-typing-dots"
            role="img"
          >
            {[0, 120, 240].map((delay) => (
              <span
                className="size-1 rounded-full bg-current opacity-80 motion-safe:animate-bounce"
                key={delay}
                style={{ animationDelay: `${delay}ms` }}
              />
            ))}
          </span>
        )
      )}
      {preview && (
        <span aria-hidden className="shrink-0 text-sm leading-none">
          {preview.emoji}
        </span>
      )}
      {onDismiss && (
        <button
          aria-label="Dismiss cursor chat"
          className="pointer-events-auto extend-touch-target ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-75 hover:bg-white/15 hover:opacity-100"
          onClick={onDismiss}
          type="button"
        >
          <XIcon className="size-2.5" />
        </button>
      )}
    </div>
  );
}

/** Input bubble shown on the local cursor after `/`. */
export function CursorChatComposer({
  chat,
  onDoubleSlash,
}: {
  chat: ReturnType<typeof useCursorChat>;
  onDoubleSlash?: () => void;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const { actor, close, composerRef, draft, write } = chat;
  const { color, labelColor, name } = usePeer(actor);
  const text = draft?.text ?? '';
  const preview = findPreviewEmote(text);

  return (
    <div
      ref={composerRef}
      className="pointer-events-auto flex w-64 flex-col gap-1 rounded-2xl p-2 shadow-lg ring-1 ring-black/15"
      data-cursor-chat-phase="typing"
      data-slot="cursor-chat-local-bubble"
      onPointerDown={(event) => event.stopPropagation()}
      style={{ backgroundColor: color, color: labelColor }}
    >
      <div className="flex items-center gap-1.5">
        <MessageSquareText
          aria-hidden
          className="size-3.5 shrink-0 opacity-85"
        />
        <input
          ref={inputRef}
          aria-label={`${name} cursor chat`}
          autoComplete="off"
          autoFocus
          className="min-w-0 flex-1 bg-transparent text-xs font-medium outline-hidden placeholder:text-current/75"
          data-slot="cursor-chat-input"
          maxLength={CURSOR_CHAT_MAX_CHARS}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              close(true);
            } else if (event.key === 'Enter' && !event.shiftKey) {
              write(text, 'sent');
            } else if (
              onDoubleSlash &&
              !text &&
              isSlashKey(event.nativeEvent)
            ) {
              close(true);
              onDoubleSlash();
            } else {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}
          placeholder="Try fire, ship, lgtm…"
          spellCheck={false}
          type="text"
          value={text}
        />
        {preview && (
          <span
            aria-hidden
            className="shrink-0 text-sm leading-none"
            data-slot="cursor-chat-preview-emote"
          >
            {preview.emoji}
          </span>
        )}
        <button
          aria-label="Send cursor chat"
          className="extend-touch-target inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 transition-colors hover:bg-white/25"
          data-slot="cursor-chat-send"
          onClick={() => write(text, 'sent')}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <ArrowUpIcon className="size-3" />
        </button>
      </div>
      <div className="flex items-center gap-1 border-t border-white/15 pt-1">
        {EMOTE_BURST_RULES.slice(0, 4).map(({ emoji, id, label }) => (
          <button
            aria-label={`Burst ${label}`}
            className="relative inline-flex h-5 cursor-pointer items-center rounded-full bg-white/15 px-1.5 text-xs leading-none transition-transform hover:bg-white/25 active:scale-[0.97] pointer-coarse:after:absolute pointer-coarse:after:-inset-x-0.5 pointer-coarse:after:-inset-y-2.5"
            data-quick-emote={id}
            data-slot="cursor-chat-quick-emote"
            key={id}
            onClick={() => {
              write(`${text.trim()} ${emoji}`.trim());
              inputRef.current?.focus({ preventScroll: true });
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            {emoji}
          </button>
        ))}
        <span className="ml-auto text-xs opacity-85">Enter · Esc</span>
      </div>
    </div>
  );
}
