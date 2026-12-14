'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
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
  detectEmoteTrigger,
  encodeCursorChatMeta,
  findPreviewEmote,
  parseCursorChatMeta,
  resolveEmoteParticles,
} from './cursor-chat-engine';

type BoardStatus = 'open' | 'ready';

type BoardSticky = Readonly<{
  body: string;
  id: string;
  // Percent offsets so the four cards spread over any board size; `lg:` covers the tall side-by-side panes.
  position: string;
  status: BoardStatus;
  title: string;
  tone: string;
}>;

const BOARD_STICKIES: readonly BoardSticky[] = [
  {
    body: 'Canary 100% · 0 5xx · p99 18ms',
    id: 'api-gateway',
    position: 'top-[4%] left-[3%] lg:top-[5%] lg:left-[5%]',
    status: 'ready',
    title: 'API Gateway',
    tone: 'border-emerald-300/80 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100',
  },
  {
    body: 'Edge staged · 14 regions warm',
    id: 'pricing-docs',
    position: 'top-[4%] left-[51%] lg:top-[30%] lg:left-[49%]',
    status: 'ready',
    title: 'Pricing & Docs',
    tone: 'border-sky-300/80 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100',
  },
  {
    body: 'Rollback v2.3.9 · dry run green',
    id: 'deploy-script',
    position: 'top-[52%] left-[3%] lg:top-[48%] lg:left-[5%]',
    status: 'ready',
    title: 'Deploy Script',
    tone: 'border-violet-300/80 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-100',
  },
  {
    body: 'Waiting on design sign-off',
    id: 'open-call',
    position: 'top-[52%] left-[51%] lg:top-[65%] lg:left-[49%]',
    status: 'open',
    title: 'Hero Metrics',
    tone: 'border-amber-300/80 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100',
  },
  {
    body: 'All 14 edge regions green',
    id: 'status-page',
    position: 'hidden lg:block lg:top-[82%] lg:left-[5%]',
    status: 'ready',
    title: 'Status Page',
    tone: 'border-teal-300/80 bg-teal-50 text-teal-950 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-100',
  },
];

/** Starting pointer pinned to a sticky: `x`/`y` pick a point on its box (0-1), `dx`/`dy` shift it in px. */
export type BoardStickyAnchor = Readonly<{
  dx: number;
  dy: number;
  sticky: string;
  x: number;
  y: number;
}>;

const clampPointer = (x: number, y: number, width: number, height: number) => ({
  x: Math.round(Math.max(12, Math.min(width - 24, x))),
  y: Math.round(Math.max(12, Math.min(height - 24, y))),
});

const resolveStickyAnchor = (
  container: HTMLElement | null,
  anchor: BoardStickyAnchor | undefined
) => {
  if (!container || !anchor) return null;

  const sticky = container.querySelector<HTMLElement>(
    `[data-board-sticky="${anchor.sticky}"]`
  );

  if (!sticky) return null;

  return clampPointer(
    sticky.offsetLeft + sticky.offsetWidth * anchor.x + anchor.dx,
    sticky.offsetTop + sticky.offsetHeight * anchor.y + anchor.dy,
    container.clientWidth,
    container.clientHeight
  );
};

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
  const pillRef = React.useRef<HTMLDivElement>(null);
  const lastBurstSeqRef = React.useRef(0);
  const seedRef = React.useRef(500);

  const bx = remotePointer?.pointer.x;
  const by = remotePointer?.pointer.y;

  React.useEffect(() => {
    if (!chat || !chat.burstEmoji || chat.burstSeq <= 0) return;
    if (chat.burstSeq <= lastBurstSeqRef.current) return;

    lastBurstSeqRef.current = chat.burstSeq;
    seedRef.current += 1;

    const pillRect = pillRef.current?.getBoundingClientRect();
    const rect = containerRef.current?.getBoundingClientRect();
    const origin = pillRect
      ? trailingEdgeOrigin(pillRect)
      : {
          originX: rect ? rect.left + 140 : 200,
          originY: rect ? rect.top + 90 : 180,
        };

    onBurst({
      emoji: chat.burstEmoji,
      ...origin,
      particles: resolveEmoteParticles(chat.burstEmoji),
      seed: seedRef.current + chat.burstSeq * 23,
    });
  }, [chat, containerRef, onBurst]);

  if (!remotePointer || bx === undefined || by === undefined) return null;

  const { color, labelColor } = resolveRemoteCursorStyle(remotePointer.actor);
  const name = user?.name?.trim() || remotePointer.actor || peer;
  const preview = chat ? findPreviewEmote(chat.text) : null;
  const hasBubble =
    chat !== null && (chat.text.length > 0 || chat.phase === 'typing');

  return (
    <div
      className="pointer-events-none absolute z-40 transition-[left,top] duration-75"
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
        ref={pillRef}
        className="mt-0.5 ml-2.5 inline-flex max-w-[min(18rem,calc(100cqw-1.5rem))] items-center gap-1 rounded-2xl rounded-tl-xs px-2.5 py-1 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10"
        style={{
          backgroundColor: color,
          color: labelColor,
          // Slide left by only the overflow past the board's right edge (`cqw` is the board width).
          transform: `translateX(min(0px, calc(100cqw - ${bx + 14}px - 100%)))`,
        }}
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
  anchor,
  initialPointer,
}: {
  /** Pins the starting pointer beside a sticky; `initialPointer` is the fallback. */
  readonly anchor?: BoardStickyAnchor;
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
  const echoPillRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const demoOutbox = React.useContext(CursorChatDemoOutboxContext);
  const lastEchoBurstSeqRef = React.useRef(0);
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
  const anchorSticky = anchor?.sticky;
  const anchorX = anchor?.x ?? 0;
  const anchorY = anchor?.y ?? 0;
  const anchorDx = anchor?.dx ?? 0;
  const anchorDy = anchor?.dy ?? 0;

  React.useEffect(() => {
    const start = resolveStickyAnchor(
      containerRef.current,
      anchorSticky === undefined
        ? undefined
        : {
            dx: anchorDx,
            dy: anchorDy,
            sticky: anchorSticky,
            x: anchorX,
            y: anchorY,
          }
    ) ?? { x: initialX, y: initialY };

    pointerRef.current = start;
    setPointer(start);
    publishBoardPointer(start);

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
  }, [
    anchorDx,
    anchorDy,
    anchorSticky,
    anchorX,
    anchorY,
    initialX,
    initialY,
    publishBoardPointer,
    syncApi,
  ]);

  const fireBurst = React.useCallback(
    (emoji: string, customParticles?: readonly string[]) => {
      burstSeqRef.current += 1;
      lastBurstEmojiRef.current = emoji;

      const bubbleRect = boardBubbleRef.current?.getBoundingClientRect();
      const rect = containerRef.current?.getBoundingClientRect();
      const origin = bubbleRect
        ? trailingEdgeOrigin(bubbleRect)
        : {
            originX: (rect?.left ?? 0) + pointerRef.current.x + 12,
            originY: (rect?.top ?? 0) + pointerRef.current.y,
          };

      spawnBurst({
        emoji,
        ...origin,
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

  React.useEffect(() => {
    if (!demoOutbox || !demoOutbox.burstEmoji || demoOutbox.burstSeq <= 0) {
      return;
    }
    if (demoOutbox.burstSeq <= lastEchoBurstSeqRef.current) return;

    lastEchoBurstSeqRef.current = demoOutbox.burstSeq;

    const pillRect = echoPillRef.current?.getBoundingClientRect();
    const rect = containerRef.current?.getBoundingClientRect();
    const origin = pillRect
      ? trailingEdgeOrigin(pillRect)
      : {
          originX: (rect?.left ?? 0) + pointerRef.current.x + 140,
          originY: (rect?.top ?? 0) + pointerRef.current.y - 16,
        };

    spawnBurst({
      emoji: demoOutbox.burstEmoji,
      ...origin,
      particles: resolveEmoteParticles(demoOutbox.burstEmoji),
      seed: demoOutbox.burstSeq * 53 + localActor.length,
    });
  }, [demoOutbox, localActor.length, spawnBurst]);

  const preview = findPreviewEmote(text);
  const echoPreview = demoOutbox ? findPreviewEmote(demoOutbox.text) : null;
  const showDemoEcho =
    !open &&
    demoOutbox !== null &&
    (demoOutbox.text.length > 0 || demoOutbox.phase === 'typing');

  return (
    <div
      ref={containerRef}
      aria-label={`${localName} shared sticky board`}
      className="@container relative h-full min-h-0 w-full overflow-hidden rounded-lg border bg-[radial-gradient(circle,color-mix(in_oklab,var(--border)_65%,transparent)_1px,transparent_1px)] bg-[length:16px_16px]"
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
        const next = clampPointer(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height
        );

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
        const next = clampPointer(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height
        );

        pointerRef.current = next;
        setPointer(next);
        publishBoardPointer(next);
      }}
    >
      {BOARD_STICKIES.map((sticky) => (
        // Cards sit above the particle layer (z-30) so a burst passes behind their text, never over it.
        <div
          className={cn(
            'pointer-events-none absolute z-35 w-[46%] rounded-lg border px-2.5 py-1.5 shadow-xs lg:py-2',
            sticky.position,
            sticky.tone
          )}
          data-board-status={sticky.status}
          data-board-sticky={sticky.id}
          key={sticky.id}
        >
          <div className="flex items-start justify-between gap-1.5">
            <p className="min-w-0 text-xs leading-4 font-semibold">
              {sticky.title}
            </p>
            <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-current/10 px-1.5 text-[10px] font-medium">
              {sticky.status === 'ready' ? (
                <CheckIcon aria-hidden className="size-2.5" />
              ) : (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
                />
              )}
              {sticky.status === 'ready' ? 'Ready' : 'Open'}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-4 opacity-80 sm:text-xs">
            {sticky.body}
          </p>
        </div>
      ))}

      {syncApi && (
        <RemoteBoardPeers containerRef={containerRef} onBurst={spawnBurst} />
      )}

      {showDemoEcho && demoOutbox && (
        <div
          className="pointer-events-none absolute z-40 transition-[left,top] duration-75"
          data-local-actor={localActor}
          data-slot="board-cursor-chat-local"
          style={{ left: pointer.x, top: pointer.y }}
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
            ref={echoPillRef}
            className="mt-0.5 ml-2.5 inline-flex max-w-[min(18rem,calc(100cqw-1.5rem))] items-center gap-1 rounded-2xl rounded-tl-xs px-2.5 py-1 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10"
            style={{
              backgroundColor: color,
              color: labelColor,
              transform: `translateX(min(0px, calc(100cqw - ${pointer.x + 14}px - 100%)))`,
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
        </div>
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
            left: `min(${pointer.x + 8}px, calc(100% - 14.5rem))`,
            top: `min(${pointer.y + 8}px, calc(100% - 3rem))`,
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
