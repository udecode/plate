'use client';

import { cn } from 'cn';
import { ArrowUpIcon, MessageSquareText, XIcon } from 'lucide-react';
import { isComposingKeyEvent } from 'platejs/dom';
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
} from 'platejs/sync/react';
import * as React from 'react';

import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

import {
  BUBBLE_EDGE_PAD,
  type BurstRequest,
  clampBubbleLeft,
  CursorChatDemoOutboxContext,
  EmoteParticleLayer,
  trailingEdgeOrigin,
  TypingDots,
  useEmoteBurstEngine,
} from './cursor-chat-effects';
import {
  CURSOR_CHAT_MAX_CHARS,
  CURSOR_CHAT_SENT_TTL_MS,
  type CursorChatPhase,
  type CursorChatPresence,
  detectEmoteTrigger,
  encodeCursorChatMeta,
  findPreviewEmote,
  parseCursorChatMeta,
  QUICK_EMOTES,
  resolveEmoteParticles,
} from './cursor-chat-engine';

export { BoardCursorChatSurface } from './board-cursor-chat';

type AnchorPoint = Readonly<{
  clipBottom: number;
  clipLeft: number;
  clipRight: number;
  clipTop: number;
  height: number;
  x: number;
  y: number;
}>;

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
  const bubbleRef = React.useRef<HTMLDivElement>(null);
  const lastBurstSeqRef = React.useRef(0);
  const burstSeedRef = React.useRef(100);

  const focusRect = geometry?.focusRect ?? null;
  const clipRect = geometry?.clipRect ?? null;

  React.useEffect(() => {
    if (!chat || !chat.burstEmoji || chat.burstSeq <= 0) return;
    if (chat.burstSeq <= lastBurstSeqRef.current) return;

    lastBurstSeqRef.current = chat.burstSeq;
    burstSeedRef.current += 1;

    const bubbleRect = bubbleRef.current?.getBoundingClientRect();
    const editableRect = editableRef.current?.getBoundingClientRect();
    const origin = bubbleRect
      ? trailingEdgeOrigin(bubbleRect)
      : {
          originX: editableRect
            ? editableRect.left + editableRect.width * 0.5
            : 240,
          originY: editableRect ? editableRect.top + 48 : 180,
        };

    onBurst({
      emoji: chat.burstEmoji,
      ...origin,
      particles: resolveEmoteParticles(chat.burstEmoji),
      seed: burstSeedRef.current + chat.burstSeq * 17,
    });
  }, [chat, editableRef, onBurst]);

  if (!cursor || !chat || !focusRect || !clipRect) return null;
  if (chat.text.length === 0 && chat.phase !== 'typing') return null;

  const { color, labelColor } = resolveRemoteCursorStyle(cursor.actor);
  const name = user?.name?.trim() || cursor.actor || peer;
  // The bubble replaces the overlay's name label, so it sits exactly where that label does.
  const placeAbove = focusRect.top - clipRect.top >= 32;
  const left = Math.max(focusRect.left, clipRect.left + BUBBLE_EDGE_PAD);
  const room = clipRect.left + clipRect.width - BUBBLE_EDGE_PAD - left;
  const top = placeAbove
    ? focusRect.top
    : focusRect.top + Math.max(focusRect.height, 16);
  const preview = findPreviewEmote(chat.text);

  return (
    <div
      ref={bubbleRef}
      className={cn(
        'pointer-events-none fixed top-0 left-0 z-40 inline-flex max-w-[min(18rem,calc(100vw-2rem))] items-center gap-1.5 rounded-2xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10 motion-safe:transition-transform motion-safe:duration-[90ms] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)]',
        placeAbove ? 'rounded-bl-xs' : 'rounded-tl-xs'
      )}
      data-cursor-chat-phase={chat.phase}
      data-remote-actor={cursor.actor}
      data-remote-peer={peer}
      data-slot="cursor-chat-remote-bubble"
      style={{
        backgroundColor: color,
        color: labelColor,
        // Shift left only by the overflow past the pane edge, measured in the bubble's own width.
        transform: `translate3d(${left}px, ${top}px, 0) translate(min(0px, calc(${room}px - 100%)), ${placeAbove ? '-100%' : '0px'})`,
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
  const echoBubbleRef = React.useRef<HTMLDivElement>(null);
  const demoOutbox = React.useContext(CursorChatDemoOutboxContext);
  const lastEchoBurstSeqRef = React.useRef(0);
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

      const bubbleRect = bubbleRef.current?.getBoundingClientRect();
      const anchor = activeAnchor ?? readFallbackAnchor(editableRef.current);
      const origin = bubbleRect
        ? trailingEdgeOrigin(bubbleRect)
        : {
            originX: anchor ? anchor.x + 18 : 260,
            originY: anchor ? anchor.y - 12 : 180,
          };

      spawnBurst({
        emoji,
        ...origin,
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
        isComposingKeyEvent(event)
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

  React.useEffect(() => {
    if (!demoOutbox || !demoOutbox.burstEmoji || demoOutbox.burstSeq <= 0) {
      return;
    }
    if (demoOutbox.burstSeq <= lastEchoBurstSeqRef.current) return;

    lastEchoBurstSeqRef.current = demoOutbox.burstSeq;

    const bubbleRect = echoBubbleRef.current?.getBoundingClientRect();
    const anchor = activeAnchor ?? readFallbackAnchor(editableRef.current);
    const origin = bubbleRect
      ? trailingEdgeOrigin(bubbleRect)
      : {
          originX: anchor ? anchor.x + 160 : 260,
          originY: anchor ? anchor.y - 36 : 160,
        };

    spawnBurst({
      emoji: demoOutbox.burstEmoji,
      ...origin,
      particles: resolveEmoteParticles(demoOutbox.burstEmoji),
      seed: demoOutbox.burstSeq * 47 + localActor.length,
    });
  }, [activeAnchor, demoOutbox, editableRef, localActor.length, spawnBurst]);

  const preview = findPreviewEmote(text);
  const echoPreview = demoOutbox ? findPreviewEmote(demoOutbox.text) : null;
  const showDemoEcho =
    !open &&
    demoOutbox !== null &&
    activeAnchor !== null &&
    (demoOutbox.text.length > 0 || demoOutbox.phase === 'typing');
  const echoPlaceAbove = activeAnchor
    ? activeAnchor.y - activeAnchor.clipTop >= 32
    : true;
  const echoLeft = activeAnchor
    ? Math.max(activeAnchor.x, activeAnchor.clipLeft + BUBBLE_EDGE_PAD)
    : 24;
  const echoRoom = activeAnchor
    ? activeAnchor.clipRight - BUBBLE_EDGE_PAD - echoLeft
    : 240;
  const echoTop = activeAnchor
    ? echoPlaceAbove
      ? activeAnchor.y
      : activeAnchor.y + Math.max(activeAnchor.height, 16)
    : 24;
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

      {showDemoEcho && activeAnchor && demoOutbox && (
        <>
          <span
            aria-hidden
            className="pointer-events-none fixed top-0 left-0 z-35 w-0.5 rounded-full print:hidden"
            data-slot="cursor-chat-local-caret"
            style={{
              backgroundColor: color,
              height: Math.max(activeAnchor.height, 16),
              transform: `translate3d(${activeAnchor.x}px, ${activeAnchor.y}px, 0)`,
            }}
          />
          <div
            ref={echoBubbleRef}
            className={cn(
              'pointer-events-none fixed top-0 left-0 z-40 inline-flex max-w-[min(18rem,calc(100vw-2rem))] items-center gap-1.5 rounded-2xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10 motion-safe:transition-transform motion-safe:duration-[90ms] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] print:hidden',
              echoPlaceAbove ? 'rounded-bl-xs' : 'rounded-tl-xs'
            )}
            data-cursor-chat-phase={demoOutbox.phase}
            data-local-actor={localActor}
            data-slot="cursor-chat-local-bubble"
            style={{
              backgroundColor: color,
              color: labelColor,
              transform: `translate3d(${echoLeft}px, ${echoTop}px, 0) translate(min(0px, calc(${echoRoom}px - 100%)), ${echoPlaceAbove ? '-100%' : '0px'})`,
            }}
          >
            <span className="shrink-0 font-semibold opacity-85">
              {localName}
            </span>
            {demoOutbox.text.length > 0 ? (
              <span className="truncate">{demoOutbox.text}</span>
            ) : (
              <TypingDots color={labelColor} />
            )}
            {echoPreview && (
              <span aria-hidden className="shrink-0 text-sm leading-none">
                {echoPreview.emoji}
              </span>
            )}
          </div>
        </>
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
