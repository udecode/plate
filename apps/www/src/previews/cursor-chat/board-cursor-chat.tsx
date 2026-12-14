'use client';

import { cn } from 'cn';
import { isComposingKeyEvent } from 'platejs/dom';
import { useEditor } from 'platejs/react';
import {
  useSyncApi,
  useSyncRemotePointer,
  useSyncRemotePointerIds,
} from 'platejs/sync/react';
import * as React from 'react';

import { resolveRemoteCursorStyle } from '@/registry/components/editor/remote-cursor-overlay';
import { useUser } from '@/registry/components/editor/user-directory';

import {
  type BurstRequest,
  EmoteParticleLayer,
  TypingDots,
  useEmoteBurstEngine,
} from './cursor-chat-effects';
import {
  CURSOR_CHAT_MAX_CHARS,
  CURSOR_CHAT_SENT_TTL_MS,
  type CursorChatPhase,
  detectEmoteTrigger,
  encodeCursorChatMeta,
  findPreviewEmote,
  parseCursorChatMeta,
  resolveEmoteParticles,
} from './cursor-chat-engine';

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

function RemoteBoardCursorPeer({
  containerRef,
  onBurst,
  peer,
}: {
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly onBurst: (request: BurstRequest) => void;
  readonly peer: string;
}) {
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
      rect && bx !== undefined ? rect.left + bx : rect ? rect.left + 140 : 200;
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
      isComposingKeyEvent(event)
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
