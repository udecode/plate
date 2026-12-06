'use client';

import { cn } from 'cn';
import { ArrowUpIcon, MessageSquareText, XIcon } from 'lucide-react';
import {
  definePlugin,
  type EditableSiblingProps,
  useEditor,
  useSelectionGeometry,
} from 'platejs/react';
import {
  useSyncApi,
  useSyncRemoteCursor,
  useSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds,
  useSyncRemotePointer,
  useSyncRemotePointerIds,
} from 'platejs/sync/react';
import * as React from 'react';

import {
  CURSOR_CHAT_MAX_CHARS,
  CURSOR_CHAT_SENT_TTL_MS,
  type CursorChatPhase,
  type CursorChatPresence,
  createEmoteParticles,
  detectEmoteTrigger,
  type EmoteParticle,
  encodeCursorChatMeta,
  findPreviewEmote,
  parseCursorChatMeta,
  QUICK_EMOTES,
  resolveEmoteParticles,
  stepEmoteParticles,
} from '@/registry/components/editor/cursor-chat-engine';
import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

type BurstRequest = Readonly<{
  emoji: string;
  originX: number;
  originY: number;
  particles?: readonly string[];
  seed: number;
}>;

type AnchorPoint = Readonly<{
  clipBottom: number;
  clipLeft: number;
  clipRight: number;
  clipTop: number;
  height: number;
  x: number;
  y: number;
}>;

const BUBBLE_MAX_WIDTH = 248;
const BUBBLE_EDGE_PAD = 8;

const clampBubbleLeft = (
  x: number,
  clipLeft: number,
  clipRight: number,
  estimatedWidth = BUBBLE_MAX_WIDTH
): number => {
  const minLeft = clipLeft + BUBBLE_EDGE_PAD;
  const maxLeft = Math.max(
    minLeft,
    clipRight -
      Math.min(estimatedWidth, clipRight - clipLeft - 16) -
      BUBBLE_EDGE_PAD
  );

  return Math.min(Math.max(x, minLeft), maxLeft);
};

const isReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useEmoteBurstEngine() {
  const [particles, setParticles] = React.useState<readonly EmoteParticle[]>(
    []
  );
  const particlesRef = React.useRef<readonly EmoteParticle[]>([]);
  const rafRef = React.useRef<number | null>(null);
  const lastFrameRef = React.useRef<number | null>(null);

  const stopLoop = React.useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
  }, []);

  const spawnBurst = React.useCallback((request: BurstRequest) => {
    const reduced = isReducedMotion();
    const spawned = createEmoteParticles({
      count: reduced ? 4 : 16,
      emoji: request.emoji,
      originX: request.originX,
      originY: request.originY,
      particles: request.particles,
      seed: request.seed,
    });
    const combined = [...particlesRef.current.slice(-48), ...spawned];

    particlesRef.current = combined;
    setParticles(combined);

    if (rafRef.current === null) {
      lastFrameRef.current = null;
      const step = (now: number) => {
        const prev = lastFrameRef.current ?? now;

        lastFrameRef.current = now;
        const dt = Math.max(1, now - prev);
        const next = stepEmoteParticles(particlesRef.current, dt);

        particlesRef.current = next;
        setParticles(next);

        if (next.length > 0) {
          rafRef.current = requestAnimationFrame(step);
        } else {
          rafRef.current = null;
          lastFrameRef.current = null;
        }
      };

      rafRef.current = requestAnimationFrame(step);
    }
  }, []);

  React.useEffect(() => stopLoop, [stopLoop]);

  return { particles, spawnBurst };
}

function EmoteParticleLayer({
  particles,
}: {
  readonly particles: readonly EmoteParticle[];
}) {
  if (particles.length === 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden print:hidden"
      data-slot="cursor-chat-particles"
    >
      {particles.map((particle) => (
        <span
          className="fixed top-0 left-0 text-xl leading-none select-none"
          data-slot="cursor-chat-particle"
          key={particle.id}
          style={{
            opacity: particle.opacity,
            transform: `translate3d(${particle.x}px, ${particle.y}px, 0) translate(-50%, -50%) rotate(${particle.rotation}deg) scale(${particle.scale})`,
          }}
        >
          {particle.emoji}
        </span>
      ))}
    </div>
  );
}

function TypingDots({ color }: { readonly color: string }) {
  return (
    <span
      aria-label="Typing"
      className="inline-flex items-center gap-0.5 py-0.5"
      data-slot="cursor-chat-typing-dots"
    >
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:0ms]"
        style={{ backgroundColor: color }}
      />
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:120ms]"
        style={{ backgroundColor: color }}
      />
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:240ms]"
        style={{ backgroundColor: color }}
      />
    </span>
  );
}

function RemoteCursorChatPeer({
  editableRef,
  onBurst,
  peer,
}: {
  readonly editableRef: React.RefObject<HTMLElement | null>;
  readonly onBurst: (request: BurstRequest) => void;
  readonly peer: string;
}) {
  const editor = useEditor();
  const cursor = useSyncRemoteCursor(peer, editor);
  const geometry = useSyncRemoteCursorGeometry(peer, {
    editableRef,
    editor,
  });
  const user = useUser(cursor?.actor);
  const chat = parseCursorChatMeta(cursor?.meta);
  const lastBurstSeqRef = React.useRef(0);
  const burstSeedRef = React.useRef(100);

  const focusRect = geometry?.focusRect ?? null;
  const clipRect = geometry?.clipRect ?? null;

  React.useEffect(() => {
    if (!chat || !chat.burstEmoji || chat.burstSeq <= 0) return;
    if (chat.burstSeq <= lastBurstSeqRef.current) return;

    lastBurstSeqRef.current = chat.burstSeq;
    burstSeedRef.current += 1;

    const editableRect = editableRef.current?.getBoundingClientRect();
    const originX = focusRect
      ? focusRect.left + 8
      : editableRect
        ? editableRect.left + editableRect.width * 0.5
        : 240;
    const originY = focusRect
      ? focusRect.top - 8
      : editableRect
        ? editableRect.top + 48
        : 180;

    onBurst({
      emoji: chat.burstEmoji,
      originX,
      originY,
      particles: resolveEmoteParticles(chat.burstEmoji),
      seed: burstSeedRef.current + chat.burstSeq * 17,
    });
  }, [chat, editableRef, focusRect, onBurst]);

  if (!cursor || !chat || !focusRect || !clipRect) return null;
  if (chat.text.length === 0 && chat.phase !== 'typing') return null;

  const { color, labelColor } = resolveRemoteCursorStyle(cursor.actor);
  const name = user?.name?.trim() || cursor.actor || peer;
  const placeAbove = focusRect.top - clipRect.top >= 62;
  const left = clampBubbleLeft(
    focusRect.left,
    clipRect.left,
    clipRect.left + clipRect.width,
    220
  );
  const top = placeAbove
    ? focusRect.top - 56
    : focusRect.top + Math.max(focusRect.height, 18) + 26;
  const preview = findPreviewEmote(chat.text);

  return (
    <div
      className={cn(
        'pointer-events-none fixed z-40 inline-flex max-w-60 items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium shadow-md ring-1 ring-black/10 transition-[left,top,opacity] duration-75',
        placeAbove ? 'rounded-2xl rounded-bl-xs' : 'rounded-2xl rounded-tl-xs'
      )}
      data-cursor-chat-phase={chat.phase}
      data-remote-actor={cursor.actor}
      data-remote-peer={peer}
      data-slot="cursor-chat-remote-bubble"
      style={{
        backgroundColor: color,
        color: labelColor,
        left,
        top,
      }}
    >
      <span className="shrink-0 font-semibold opacity-85">{name}</span>
      {chat.text.length > 0 ? (
        <span className="truncate">{chat.text}</span>
      ) : (
        <TypingDots color={labelColor} />
      )}
      {preview && (
        <span aria-hidden className="shrink-0 text-sm leading-none">
          {preview.emoji}
        </span>
      )}
    </div>
  );
}

function RemoteCursorChatPeers({
  editableRef,
  onBurst,
}: {
  readonly editableRef: React.RefObject<HTMLElement | null>;
  readonly onBurst: (request: BurstRequest) => void;
}) {
  const editor = useEditor();
  const peerIds = useSyncRemoteCursorIds(editor);

  return (
    <>
      {peerIds.map((peer) => (
        <RemoteCursorChatPeer
          editableRef={editableRef}
          key={peer}
          onBurst={onBurst}
          peer={peer}
        />
      ))}
    </>
  );
}

const readFallbackAnchor = (
  editable: HTMLElement | null
): AnchorPoint | null => {
  if (!editable) return null;

  const editableRect = editable.getBoundingClientRect();

  if (editableRect.width <= 0 || editableRect.height <= 0) return null;

  const sel = editable.ownerDocument.defaultView?.getSelection();

  if (sel && sel.rangeCount > 0 && editable.contains(sel.anchorNode)) {
    const range = sel.getRangeAt(0).cloneRange();

    range.collapse(false);
    const rect = range.getBoundingClientRect();

    if (rect.height > 0 || rect.left > 0 || rect.top > 0) {
      return {
        clipBottom: editableRect.bottom,
        clipLeft: editableRect.left,
        clipRight: editableRect.right,
        clipTop: editableRect.top,
        height: Math.max(rect.height, 18),
        x: rect.left,
        y: rect.top,
      };
    }
  }

  return {
    clipBottom: editableRect.bottom,
    clipLeft: editableRect.left,
    clipRight: editableRect.right,
    clipTop: editableRect.top,
    height: 18,
    x: editableRect.left + 24,
    y: editableRect.top + 36,
  };
};

/**
 * Interactive local + remote ephemeral cursor chat overlay attached to a Plate
 * editor's live caret. Press `/` in the editor to open a speech bubble that
 * streams keystrokes and keyword-triggered emoji particle bursts to peers via
 * `editor.api.sync.setPresenceMeta`.
 */
export function CursorChatOverlay({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const geometry = useSelectionGeometry({ editableRef });
  const localActor = editor.userId ?? 'you';
  const localUser = useUser(localActor);
  const localName = localUser?.name?.trim() || localActor;
  const { color, labelColor } = resolveRemoteCursorStyle(localActor);

  const [open, setOpen] = React.useState(false);
  const [phase, setPhase] = React.useState<CursorChatPhase>('typing');
  const [text, setText] = React.useState('');
  const [heldAnchor, setHeldAnchor] = React.useState<AnchorPoint | null>(null);

  const inputRef = React.useRef<HTMLInputElement>(null);
  const bubbleRef = React.useRef<HTMLDivElement>(null);
  const burstSeqRef = React.useRef(0);
  const lastBurstEmojiRef = React.useRef<string | null>(null);
  const consumedKeysRef = React.useRef<Set<string>>(new Set());
  const dismissTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const { particles, spawnBurst } = useEmoteBurstEngine();

  const clearDismissTimer = React.useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const liveAnchor = React.useMemo<AnchorPoint | null>(() => {
    if (geometry?.focusRect && geometry.clipRect) {
      return {
        clipBottom: geometry.clipRect.top + geometry.clipRect.height,
        clipLeft: geometry.clipRect.left,
        clipRight: geometry.clipRect.left + geometry.clipRect.width,
        clipTop: geometry.clipRect.top,
        height: Math.max(geometry.focusRect.height, 18),
        x: geometry.focusRect.left,
        y: geometry.focusRect.top,
      };
    }

    return null;
  }, [geometry]);

  const activeAnchor = liveAnchor ?? heldAnchor;

  const publishPresence = React.useCallback(
    (next: CursorChatPresence | null) => {
      if (!syncApi) return;
      try {
        syncApi.setPresenceMeta(next ? encodeCursorChatMeta(next) : null);
      } catch {
        // Ignore read-only / preview views where presence writes are refused.
      }
    },
    [syncApi]
  );

  const dismiss = React.useCallback(
    (restoreFocus = false) => {
      clearDismissTimer();
      setOpen(false);
      setPhase('typing');
      setText('');
      consumedKeysRef.current.clear();
      lastBurstEmojiRef.current = null;
      publishPresence(null);
      if (restoreFocus) {
        editableRef.current?.focus({ preventScroll: true });
      }
    },
    [clearDismissTimer, editableRef, publishPresence]
  );

  const fireLocalBurst = React.useCallback(
    (emoji: string, customParticles?: readonly string[]) => {
      burstSeqRef.current += 1;
      lastBurstEmojiRef.current = emoji;

      const anchor = activeAnchor ?? readFallbackAnchor(editableRef.current);
      const originX = anchor ? anchor.x + 18 : 260;
      const originY = anchor ? anchor.y - 12 : 180;

      spawnBurst({
        emoji,
        originX,
        originY,
        particles: customParticles ?? resolveEmoteParticles(emoji),
        seed: burstSeqRef.current * 31 + localActor.length,
      });

      return burstSeqRef.current;
    },
    [activeAnchor, editableRef, localActor.length, spawnBurst]
  );

  const openComposer = React.useCallback(() => {
    clearDismissTimer();
    const anchor = liveAnchor ?? readFallbackAnchor(editableRef.current);

    setHeldAnchor(anchor);
    setOpen(true);
    setPhase('typing');
    setText('');
    consumedKeysRef.current.clear();
    lastBurstEmojiRef.current = null;

    publishPresence({
      burstEmoji: null,
      burstSeq: burstSeqRef.current,
      phase: 'typing',
      text: '',
    });

    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, [clearDismissTimer, editableRef, liveAnchor, publishPresence]);

  const submitMessage = React.useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();

      if (trimmed.length === 0) {
        dismiss(true);

        return;
      }

      const finalMatch = detectEmoteTrigger(
        trimmed,
        consumedKeysRef.current,
        true
      );

      if (finalMatch) {
        consumedKeysRef.current.add(finalMatch.key);
        fireLocalBurst(finalMatch.emoji, finalMatch.particles);
      }

      setText(trimmed);
      setPhase('sent');
      publishPresence({
        burstEmoji: lastBurstEmojiRef.current,
        burstSeq: burstSeqRef.current,
        phase: 'sent',
        text: trimmed,
      });

      editableRef.current?.focus({ preventScroll: true });

      clearDismissTimer();
      dismissTimerRef.current = setTimeout(() => {
        dismiss(false);
      }, CURSOR_CHAT_SENT_TTL_MS);
    },
    [clearDismissTimer, dismiss, editableRef, fireLocalBurst, publishPresence]
  );

  const handleTextChange = React.useCallback(
    (nextText: string) => {
      const clamped = nextText.slice(0, CURSOR_CHAT_MAX_CHARS);

      setText(clamped);

      const match = detectEmoteTrigger(clamped, consumedKeysRef.current, false);

      if (match) {
        consumedKeysRef.current.add(match.key);
        fireLocalBurst(match.emoji, match.particles);
      }

      publishPresence({
        burstEmoji: lastBurstEmojiRef.current,
        burstSeq: burstSeqRef.current,
        phase: 'typing',
        text: clamped,
      });
    },
    [fireLocalBurst, publishPresence]
  );

  const handleQuickEmote = React.useCallback(
    (emoji: string) => {
      const ruleParticles = resolveEmoteParticles(emoji);

      fireLocalBurst(emoji, ruleParticles);

      const nextText =
        text.trim().length === 0 ? emoji : `${text.trim()} ${emoji}`;
      const clamped = nextText.slice(0, CURSOR_CHAT_MAX_CHARS);

      setText(clamped);
      publishPresence({
        burstEmoji: emoji,
        burstSeq: burstSeqRef.current,
        phase,
        text: clamped,
      });
      if (phase === 'typing') {
        inputRef.current?.focus({ preventScroll: true });
      }
    },
    [fireLocalBurst, phase, publishPresence, text]
  );

  const onSlashTrigger = React.useEffectEvent(() => {
    openComposer();
  });

  React.useEffect(() => {
    const editable = editableRef.current;

    if (!editable) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing
      ) {
        return;
      }

      const { target } = event;

      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      onSlashTrigger();
    };

    editable.addEventListener('keydown', handleKeyDown, true);

    return () => {
      editable.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [editableRef]);

  const onOutsidePointerDown = React.useEffectEvent((event: PointerEvent) => {
    const { target } = event;

    if (target instanceof Node && bubbleRef.current?.contains(target)) {
      return;
    }

    if (text.trim().length > 0) {
      submitMessage(text);
    } else {
      dismiss(false);
    }
  });

  React.useEffect(() => {
    if (!open || phase !== 'typing') return undefined;

    document.addEventListener('pointerdown', onOutsidePointerDown);

    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown);
    };
  }, [open, phase]);

  React.useEffect(
    () => () => {
      clearDismissTimer();
      publishPresence(null);
    },
    [clearDismissTimer, publishPresence]
  );

  const preview = findPreviewEmote(text);
  const placeAbove = activeAnchor
    ? activeAnchor.y - activeAnchor.clipTop >= 64
    : true;
  const bubbleLeft = activeAnchor
    ? clampBubbleLeft(
        activeAnchor.x,
        activeAnchor.clipLeft,
        activeAnchor.clipRight,
        phase === 'typing' ? 256 : 220
      )
    : 24;
  const bubbleTop = activeAnchor
    ? placeAbove
      ? activeAnchor.y - (phase === 'typing' ? 76 : 44)
      : activeAnchor.y + activeAnchor.height + 10
    : 24;

  return (
    <>
      {syncApi && (
        <RemoteCursorChatPeers editableRef={editableRef} onBurst={spawnBurst} />
      )}

      {open && activeAnchor && (
        <div
          ref={bubbleRef}
          className={cn(
            'fixed z-40 flex flex-col gap-1 shadow-lg ring-1 ring-black/15 transition-[left,top] duration-75 print:hidden',
            phase === 'typing'
              ? 'w-64 rounded-2xl p-2'
              : 'max-w-60 rounded-2xl px-2.5 py-1.5',
            placeAbove ? 'rounded-bl-xs' : 'rounded-tl-xs'
          )}
          data-cursor-chat-phase={phase}
          data-local-actor={localActor}
          data-slot="cursor-chat-local-bubble"
          style={{
            backgroundColor: color,
            color: labelColor,
            left: bubbleLeft,
            top: Math.max(8, bubbleTop),
          }}
        >
          {phase === 'typing' ? (
            <>
              <div className="flex items-center gap-1.5">
                <MessageSquareText
                  aria-hidden
                  className="size-3.5 shrink-0 opacity-85"
                />
                <input
                  ref={inputRef}
                  aria-label={`${localName} cursor chat`}
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-xs font-medium outline-hidden placeholder:text-current/65"
                  data-slot="cursor-chat-input"
                  maxLength={CURSOR_CHAT_MAX_CHARS}
                  onChange={(event) => handleTextChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      dismiss(true);

                      return;
                    }
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      event.stopPropagation();
                      submitMessage(text);

                      return;
                    }
                    if (
                      event.key === '/' &&
                      text.length === 0 &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.altKey
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      dismiss(true);
                      editor.update.text.insert('/');
                    }
                  }}
                  placeholder="Say something… (try fire, ship, lgtm)"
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
                  className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 transition-colors hover:bg-white/25"
                  data-slot="cursor-chat-send"
                  onClick={() => submitMessage(text)}
                  onMouseDown={(event) => event.preventDefault()}
                  type="button"
                >
                  <ArrowUpIcon className="size-3" />
                </button>
              </div>
              <div className="flex items-center justify-between gap-1 border-t border-white/15 pt-1">
                <div className="flex items-center gap-1">
                  {QUICK_EMOTES.map((item) => (
                    <button
                      aria-label={`Burst ${item.label}`}
                      className="inline-flex h-5 cursor-pointer items-center rounded-full bg-white/15 px-1.5 text-xs leading-none transition-transform hover:scale-110 hover:bg-white/25 active:scale-95"
                      data-quick-emote={item.ruleId}
                      data-slot="cursor-chat-quick-emote"
                      key={item.ruleId}
                      onClick={() => handleQuickEmote(item.emoji)}
                      onMouseDown={(event) => event.preventDefault()}
                      type="button"
                    >
                      {item.emoji}
                    </button>
                  ))}
                </div>
                <span className="text-[10px] opacity-75">Enter · Esc</span>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <span className="shrink-0 font-semibold opacity-85">
                {localName}
              </span>
              <span className="truncate">{text}</span>
              {preview && (
                <span aria-hidden className="shrink-0 text-sm leading-none">
                  {preview.emoji}
                </span>
              )}
              <button
                aria-label="Dismiss cursor chat"
                className="ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-75 hover:bg-white/15 hover:opacity-100"
                onClick={() => dismiss(false)}
                type="button"
              >
                <XIcon className="size-2.5" />
              </button>
            </div>
          )}
        </div>
      )}

      <EmoteParticleLayer particles={particles} />
    </>
  );
}

/**
 * Plate plugin that attaches `/` ephemeral cursor chat and keyword-triggered
 * emoji particle bursts to any local or synced Plate editor.
 */
export const CursorChatPlugin = definePlugin('cursorChat', {
  slots: {
    afterEditable: ({ editableRef }) => (
      <CursorChatOverlay editableRef={editableRef} />
    ),
  },
});

/** Drop-in Plate kit adding `/` live cursor chat & emote bursts. */
export const CursorChatKit = [CursorChatPlugin] as const;

type BoardSticky = Readonly<{
  accent: string;
  body: string;
  id: string;
  title: string;
  x: number;
  y: number;
}>;

const BOARD_STICKIES: readonly BoardSticky[] = [
  {
    accent:
      'border-amber-300/80 bg-amber-50 text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-100',
    body: 'Press / to chat',
    id: 'sticky-1',
    title: 'Free Sync',
    x: 16,
    y: 16,
  },
  {
    accent:
      'border-sky-300/80 bg-sky-50 text-sky-950 dark:border-sky-700/60 dark:bg-sky-950/50 dark:text-sky-100',
    body: 'fire · ship · party',
    id: 'sticky-2',
    title: 'Emote Bursts',
    x: 204,
    y: 24,
  },
  {
    accent:
      'border-emerald-300/80 bg-emerald-50 text-emerald-950 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-emerald-100',
    body: 'Live v4 presence',
    id: 'sticky-3',
    title: 'Ship v2 Beta',
    x: 84,
    y: 118,
  },
];

const BOARD_SURFACE = 'board';

const RemoteBoardCursorPeer = React.memo(
  ({
    containerRef,
    onBurst,
    peer,
  }: {
    readonly containerRef: React.RefObject<HTMLDivElement | null>;
    readonly onBurst: (request: BurstRequest) => void;
    readonly peer: string;
  }) => {
    const editor = useEditor();
    const remotePointer = useSyncRemotePointer(peer, {
      editor,
      surface: BOARD_SURFACE,
    });
    const user = useUser(remotePointer?.actor);
    const chat = parseCursorChatMeta(remotePointer?.meta);
    const lastBurstSeqRef = React.useRef(0);
    const seedRef = React.useRef(500);

    const bx = remotePointer?.pointer.x;
    const by = remotePointer?.pointer.y;

    React.useEffect(() => {
      if (!chat || !chat.burstEmoji || chat.burstSeq <= 0) return;
      if (chat.burstSeq <= lastBurstSeqRef.current) return;

      lastBurstSeqRef.current = chat.burstSeq;
      seedRef.current += 1;

      const rect = containerRef.current?.getBoundingClientRect();
      const originX =
        rect && bx !== undefined
          ? rect.left + bx
          : rect
            ? rect.left + 140
            : 200;
      const originY =
        rect && by !== undefined ? rect.top + by : rect ? rect.top + 90 : 180;

      onBurst({
        emoji: chat.burstEmoji,
        originX,
        originY,
        particles: resolveEmoteParticles(chat.burstEmoji),
        seed: seedRef.current + chat.burstSeq * 23,
      });
    }, [bx, by, chat, containerRef, onBurst]);

    if (!remotePointer || bx === undefined || by === undefined) return null;

    const { color, labelColor } = resolveRemoteCursorStyle(remotePointer.actor);
    const name = user?.name?.trim() || remotePointer.actor || peer;
    const preview = chat ? findPreviewEmote(chat.text) : null;
    const hasBubble =
      chat !== null && (chat.text.length > 0 || chat.phase === 'typing');

    return (
      <div
        className="pointer-events-none absolute z-30 transition-[left,top] duration-75"
        data-remote-actor={remotePointer.actor}
        data-remote-peer={peer}
        data-slot="board-cursor-chat-remote"
        style={{ left: bx, top: by }}
      >
        <svg
          aria-hidden="true"
          className="size-4 drop-shadow-xs"
          fill={color}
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
          className="mt-0.5 ml-2.5 inline-flex max-w-52 items-center gap-1 rounded-2xl rounded-tl-xs px-2.5 py-1 text-xs font-medium shadow-md ring-1 ring-black/10"
          style={{ backgroundColor: color, color: labelColor }}
        >
          <span className="shrink-0 font-semibold opacity-85">{name}</span>
          {hasBubble &&
            chat !== null &&
            (chat.text.length > 0 ? (
              <span className="truncate">{chat.text}</span>
            ) : (
              <TypingDots color={labelColor} />
            ))}
          {preview && (
            <span aria-hidden className="shrink-0 text-sm leading-none">
              {preview.emoji}
            </span>
          )}
        </div>
      </div>
    );
  }
);
RemoteBoardCursorPeer.displayName = 'RemoteBoardCursorPeer';

function RemoteBoardPeers({
  containerRef,
  onBurst,
}: {
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly onBurst: (request: BurstRequest) => void;
}) {
  const editor = useEditor();
  const peerIds = useSyncRemotePointerIds({ editor, surface: BOARD_SURFACE });

  return (
    <>
      {peerIds.map((peer) => (
        <RemoteBoardCursorPeer
          containerRef={containerRef}
          key={peer}
          onBurst={onBurst}
          peer={peer}
        />
      ))}
    </>
  );
}

/**
 * Synced sticky-note board surface supporting `/` spatial cursor chat and
 * keyword-triggered emoji bursts over Plate sync presence.
 */
export function BoardCursorChatSurface({
  initialPointer,
}: {
  readonly initialPointer: Readonly<{ x: number; y: number }>;
}) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const localActor = editor.userId ?? 'you';
  const localUser = useUser(localActor);
  const localName = localUser?.name?.trim() || localActor;
  const { color, labelColor } = resolveRemoteCursorStyle(localActor);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const boardBubbleRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [pointer, setPointer] = React.useState(initialPointer);
  const [open, setOpen] = React.useState(false);
  const [phase, setPhase] = React.useState<CursorChatPhase>('typing');
  const [text, setText] = React.useState('');
  const boardActiveRef = React.useRef(false);

  const pointerRef = React.useRef(initialPointer);
  const burstSeqRef = React.useRef(0);
  const lastBurstEmojiRef = React.useRef<string | null>(null);
  const consumedKeysRef = React.useRef<Set<string>>(new Set());
  const dismissTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const { particles, spawnBurst } = useEmoteBurstEngine();

  const publishBoardPointer = React.useCallback(
    (nextPointer: Readonly<{ x: number; y: number }>) => {
      if (!syncApi) return;
      try {
        syncApi.setPresencePointer({
          surface: BOARD_SURFACE,
          x: nextPointer.x,
          y: nextPointer.y,
        });
      } catch {
        // Ignore refused writes in read-only views.
      }
    },
    [syncApi]
  );

  const publishBoardPresence = React.useCallback(
    (
      nextPointer: Readonly<{ x: number; y: number }>,
      nextPhase: CursorChatPhase,
      nextText: string
    ) => {
      if (!syncApi) return;
      publishBoardPointer(nextPointer);
      try {
        const hasChat =
          nextPhase === 'typing' ||
          nextText.length > 0 ||
          (burstSeqRef.current > 0 && lastBurstEmojiRef.current !== null);

        syncApi.setPresenceMeta(
          hasChat
            ? encodeCursorChatMeta({
                burstEmoji: lastBurstEmojiRef.current,
                burstSeq: burstSeqRef.current,
                phase: nextPhase,
                text: nextText,
              })
            : null
        );
      } catch {
        // Ignore refused writes in read-only views.
      }
    },
    [publishBoardPointer, syncApi]
  );

  const initialX = initialPointer.x;
  const initialY = initialPointer.y;

  React.useEffect(() => {
    publishBoardPointer({ x: initialX, y: initialY });

    return () => {
      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
      }
      if (syncApi) {
        try {
          syncApi.setPresencePointer(null);
          syncApi.setPresenceMeta(null);
        } catch {
          // Ignore on teardown.
        }
      }
    };
  }, [initialX, initialY, publishBoardPointer, syncApi]);

  const fireBurst = React.useCallback(
    (emoji: string, customParticles?: readonly string[]) => {
      burstSeqRef.current += 1;
      lastBurstEmojiRef.current = emoji;

      const rect = containerRef.current?.getBoundingClientRect();
      const originX = (rect?.left ?? 0) + pointerRef.current.x + 12;
      const originY = (rect?.top ?? 0) + pointerRef.current.y;

      spawnBurst({
        emoji,
        originX,
        originY,
        particles: customParticles ?? resolveEmoteParticles(emoji),
        seed: burstSeqRef.current * 43 + localActor.length,
      });
    },
    [localActor.length, spawnBurst]
  );

  const dismiss = React.useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setOpen(false);
    setPhase('typing');
    setText('');
    consumedKeysRef.current.clear();
    lastBurstEmojiRef.current = null;
    publishBoardPresence(pointerRef.current, 'sent', '');
  }, [publishBoardPresence]);

  const submit = React.useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();

      if (trimmed.length === 0) {
        dismiss();

        return;
      }

      const finalMatch = detectEmoteTrigger(
        trimmed,
        consumedKeysRef.current,
        true
      );

      if (finalMatch) {
        consumedKeysRef.current.add(finalMatch.key);
        fireBurst(finalMatch.emoji, finalMatch.particles);
      }

      setText(trimmed);
      setPhase('sent');
      publishBoardPresence(pointerRef.current, 'sent', trimmed);

      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
      }
      dismissTimerRef.current = setTimeout(() => {
        dismiss();
      }, CURSOR_CHAT_SENT_TTL_MS);
    },
    [dismiss, fireBurst, publishBoardPresence]
  );

  const openBoardComposer = React.useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setOpen(true);
    setPhase('typing');
    setText('');
    consumedKeysRef.current.clear();
    lastBurstEmojiRef.current = null;
    publishBoardPresence(pointerRef.current, 'typing', '');
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, [publishBoardPresence]);

  const onBoardWindowKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      !boardActiveRef.current ||
      open ||
      event.key !== '/' ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing
    ) {
      return;
    }

    const { target } = event;

    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    openBoardComposer();
  });

  React.useEffect(() => {
    window.addEventListener('keydown', onBoardWindowKeyDown);

    return () => {
      window.removeEventListener('keydown', onBoardWindowKeyDown);
    };
  }, []);

  const preview = findPreviewEmote(text);

  return (
    <div
      ref={containerRef}
      aria-label={`${localName} shared sticky board`}
      className="relative h-full min-h-56 w-full overflow-hidden rounded-lg border bg-[radial-gradient(circle,color-mix(in_oklab,var(--border)_65%,transparent)_1px,transparent_1px)] bg-[length:16px_16px]"
      data-slot="board-cursor-chat-surface"
      onPointerDown={(event) => {
        if (
          event.target instanceof Node &&
          boardBubbleRef.current?.contains(event.target)
        ) {
          return;
        }
        boardActiveRef.current = true;
        const rect = event.currentTarget.getBoundingClientRect();
        const next = {
          x: Math.round(
            Math.max(12, Math.min(rect.width - 24, event.clientX - rect.left))
          ),
          y: Math.round(
            Math.max(12, Math.min(rect.height - 24, event.clientY - rect.top))
          ),
        };

        pointerRef.current = next;
        setPointer(next);
        publishBoardPointer(next);
      }}
      onPointerEnter={() => {
        boardActiveRef.current = true;
      }}
      onPointerLeave={() => {
        boardActiveRef.current = false;
      }}
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const next = {
          x: Math.round(
            Math.max(12, Math.min(rect.width - 24, event.clientX - rect.left))
          ),
          y: Math.round(
            Math.max(12, Math.min(rect.height - 24, event.clientY - rect.top))
          ),
        };

        pointerRef.current = next;
        setPointer(next);
        publishBoardPointer(next);
      }}
    >
      {BOARD_STICKIES.map((sticky) => (
        <div
          className={cn(
            'pointer-events-none absolute w-44 rounded-lg border px-3 py-2 shadow-xs',
            sticky.accent
          )}
          key={sticky.id}
          style={{ left: sticky.x, top: sticky.y }}
        >
          <p className="text-base leading-tight font-semibold">
            {sticky.title}
          </p>
          <p className="mt-0.5 text-base leading-snug opacity-80">
            {sticky.body}
          </p>
        </div>
      ))}

      {syncApi && (
        <RemoteBoardPeers containerRef={containerRef} onBurst={spawnBurst} />
      )}

      {open && (
        <div
          ref={boardBubbleRef}
          className={cn(
            'absolute z-40 flex flex-col gap-1 rounded-2xl rounded-tl-xs shadow-lg ring-1 ring-black/15',
            phase === 'typing' ? 'w-56 p-2' : 'w-fit max-w-56 px-2.5 py-1.5'
          )}
          data-cursor-chat-phase={phase}
          data-slot="board-cursor-chat-local"
          style={{
            backgroundColor: color,
            color: labelColor,
            left: Math.min(pointer.x + 8, 180),
            top: Math.min(pointer.y + 8, 128),
          }}
        >
          {phase === 'typing' ? (
            <div className="flex items-center gap-1.5">
              <input
                ref={inputRef}
                aria-label={`${localName} board cursor chat`}
                className="min-w-0 flex-1 bg-transparent text-xs font-medium outline-hidden placeholder:text-current/65"
                data-slot="board-cursor-chat-input"
                maxLength={CURSOR_CHAT_MAX_CHARS}
                onChange={(event) => {
                  const clamped = event.target.value.slice(
                    0,
                    CURSOR_CHAT_MAX_CHARS
                  );

                  setText(clamped);
                  const match = detectEmoteTrigger(
                    clamped,
                    consumedKeysRef.current,
                    false
                  );

                  if (match) {
                    consumedKeysRef.current.add(match.key);
                    fireBurst(match.emoji, match.particles);
                  }
                  publishBoardPresence(pointerRef.current, 'typing', clamped);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    dismiss();
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    submit(text);
                  }
                }}
                placeholder="Chat on board… (ship, fire)"
                type="text"
                value={text}
              />
              {preview && (
                <span aria-hidden className="shrink-0 text-sm leading-none">
                  {preview.emoji}
                </span>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <span className="shrink-0 font-semibold opacity-85">
                {localName}
              </span>
              <span className="truncate">{text}</span>
              {preview && (
                <span aria-hidden className="shrink-0 text-sm leading-none">
                  {preview.emoji}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      <EmoteParticleLayer particles={particles} />
    </div>
  );
}
