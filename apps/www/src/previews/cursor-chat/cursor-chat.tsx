'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  FileTextIcon,
  Grid2X2Icon,
  MessageSquareText,
  XIcon,
} from 'lucide-react';
import { InsertText, provide, selectionSet, slotFacet } from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  createEditor,
  definePlugin,
  type EditableSiblingProps,
  EditorRoot,
  useEditor,
  useSelectionGeometry,
} from 'platejs/react';
import { syncWhenSynced, syncSetPresenceMeta } from 'platejs/sync';
import {
  useSyncApi,
  useSyncRemoteCursor,
  useSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds,
  useSyncRemotePointer,
  useSyncRemotePointerIds,
} from 'platejs/sync/react';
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
import {
  UserDirectoryProvider,
  useUser,
} from '@/registry/components/editor/user-directory';

import * as engine from './cursor-chat-engine';

const DemoOutboxContext = React.createContext<engine.CursorChatPresence | null>(
  null
);

type BurstRequest = Readonly<{
  emoji: string;
  originX: number;
  originY: number;
  particles?: readonly string[];
  seed: number;
}>;
type LiveParticle = engine.EmoteParticle & Readonly<{ expiresAt: number }>;

const BOARD_SURFACE = 'board';
const EDGE_PAD = 4;
const BURST_CSS =
  '@keyframes cc-burst{0%{opacity:1;transform:translate3d(var(--x),var(--y),0) translate(-50%,-50%) scale(.45)}22%{opacity:1;transform:translate3d(calc(var(--x) + var(--dx)*.35),calc(var(--y) + var(--dy)*.65),0) translate(-50%,-50%) scale(1.1)}65%{opacity:1}100%{opacity:0;transform:translate3d(calc(var(--x) + var(--dx)),calc(var(--y) + var(--dy) + 95px),0) translate(-50%,-50%) rotate(var(--r)) scale(.8)}}';

// Spaces around `|` keep every Tailwind utility class whitespace-delimited for scanning.
const BOARD_STICKIES = [
  'api-gateway | API Gateway | Canary 100% · 0 5xx · p99 18ms | ready | top-[4%] left-[3%] lg:top-[5%] lg:left-[5%] | border-emerald-300/80 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100',
  'pricing-docs | Pricing & Docs | Edge staged · 14 regions warm | ready | top-[4%] left-[51%] lg:top-[30%] lg:left-[49%] | border-sky-300/80 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100',
  'deploy-script | Deploy Script | Rollback v2.3.9 · dry run green | ready | top-[52%] left-[3%] lg:top-[48%] lg:left-[5%] | border-violet-300/80 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-100',
  'open-call | Hero Metrics | Waiting on design sign-off | open | top-[52%] left-[51%] lg:top-[65%] lg:left-[49%] | border-amber-300/80 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100',
  'status-page | Status Page | All 14 edge regions green | ready | hidden lg:block lg:top-[82%] lg:left-[5%] | border-teal-300/80 bg-teal-50 text-teal-950 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-100',
].map((row) => row.split(' | '));

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(Math.max(v, lo), hi);
const safeSync = (fn: () => void) => {
  try {
    fn();
  } catch {
    // Read-only views and torn-down sessions ignore presence writes.
  }
};
const originFromEl = (
  el: HTMLElement | null,
  originX: number,
  originY: number
) => {
  const r = el?.getBoundingClientRect();
  return r
    ? { originX: r.right + 4, originY: r.top + 4 }
    : { originX, originY };
};
const clampPt = (x: number, y: number, w: number, h: number) => ({
  x: Math.round(clamp(x, 12, w - 24)),
  y: Math.round(clamp(y, 12, h - 24)),
});
const isSlashKey = (e: KeyboardEvent) =>
  e.key === '/' &&
  !(e.metaKey || e.ctrlKey || e.altKey || isComposingKeyEvent(e));
const anchorFromRect = (
  g: {
    clipRect?: { left: number; top: number; width: number } | null;
    focusRect?: { height: number; left: number; top: number } | null;
  } | null
) =>
  g?.focusRect && g.clipRect
    ? {
        clipLeft: g.clipRect.left,
        clipRight: g.clipRect.left + g.clipRect.width,
        clipTop: g.clipRect.top,
        height: Math.max(g.focusRect.height, 18),
        x: g.focusRect.left,
        y: g.focusRect.top,
      }
    : null;
type AnchorPoint = NonNullable<ReturnType<typeof anchorFromRect>>;

function usePeerIdentity(actor: string, fallback = actor) {
  const user = useUser(actor);
  return {
    ...resolveRemoteCursorStyle(actor),
    name: user?.name?.trim() || actor || fallback,
  };
}

function useCursorChatSurface(opts: {
  boardPointerRef?: React.RefObject<Readonly<{ x: number; y: number }>>;
  canSlash?: () => boolean;
  onOpen?: () => void;
  onRestoreFocus?: () => void;
  resolveBurstOrigin: (
    bubble: HTMLDivElement | null
  ) => Readonly<{ originX: number; originY: number }>;
  slashTarget?: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const localActor = editor.userId ?? 'you';
  const identity = usePeerIdentity(localActor);
  const demoOutbox = React.useContext(DemoOutboxContext);
  const bubbleRef = React.useRef<HTMLDivElement>(null);
  const [particles, setParticles] = React.useState<readonly LiveParticle[]>([]);
  const [chat, setChat] = React.useState<{
    phase: engine.CursorChatPhase | null;
    text: string;
  }>({ phase: null, text: '' });
  const ref = React.useRef({
    consumed: new Set<string>(),
    emoji: null as string | null,
    prune: undefined as ReturnType<typeof setTimeout> | undefined,
    seq: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });

  const spawnBurst = React.useCallback((request: BurstRequest) => {
    const now = Date.now();
    const count =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 3
        : 6;
    const spawned = engine
      .createEmoteParticles({ ...request, count })
      .map((p) => ({ ...p, expiresAt: now + p.lifetimeMs + 40 }));
    setParticles((prev) => [
      ...prev.filter((p) => p.expiresAt > now).slice(-48),
      ...spawned,
    ]);
    clearTimeout(ref.current.prune);
    ref.current.prune = setTimeout(
      () =>
        setParticles((prev) => prev.filter((p) => p.expiresAt > Date.now())),
      820
    );
  }, []);

  const emit = (phase: engine.CursorChatPhase | null, text = '') =>
    safeSync(() => {
      syncApi?.setPresenceMeta(
        phase
          ? engine.encodeCursorChatMeta({
              burstEmoji: ref.current.emoji,
              burstSeq: ref.current.seq,
              phase,
              text,
            })
          : null
      );
      if (opts.boardPointerRef) {
        syncApi?.setPresencePointer({
          surface: BOARD_SURFACE,
          ...opts.boardPointerRef.current,
        });
      }
    });

  const fireBurst = (emoji: string, burstParticles?: readonly string[]) => {
    ref.current.seq += 1;
    ref.current.emoji = emoji;
    spawnBurst({
      emoji,
      ...opts.resolveBurstOrigin(bubbleRef.current),
      particles: burstParticles ?? engine.resolveEmoteParticles(emoji),
      seed: ref.current.seq * 37 + localActor.length,
    });
  };

  const apply = (phase: engine.CursorChatPhase | null, text = '') => {
    setChat({ phase, text });
    emit(phase, text);
  };

  const reset = (phase: engine.CursorChatPhase | null) => {
    clearTimeout(ref.current.timer);
    ref.current.timer = undefined;
    ref.current.consumed.clear();
    ref.current.emoji = null;
    apply(phase);
  };

  const dismiss = (restoreFocus = false) => {
    reset(null);
    if (restoreFocus) opts.onRestoreFocus?.();
  };

  const setDraft = (raw: string, phase: engine.CursorChatPhase) => {
    const text =
      phase === 'sent'
        ? raw.trim()
        : raw.slice(0, engine.CURSOR_CHAT_MAX_CHARS);
    if (phase === 'sent' && !text) {
      dismiss(true);
      return;
    }
    const match = engine.detectEmoteTrigger(
      text,
      ref.current.consumed,
      phase === 'sent'
    );
    if (match) {
      ref.current.consumed.add(match.key);
      fireBurst(match.emoji, match.particles);
    }
    apply(phase, text);
    if (phase === 'sent') {
      opts.onRestoreFocus?.();
      clearTimeout(ref.current.timer);
      ref.current.timer = setTimeout(
        () => dismiss(false),
        engine.CURSOR_CHAT_SENT_TTL_MS
      );
    }
  };

  const onSlash = React.useEffectEvent((e: KeyboardEvent) => {
    const t = e.target;
    if (
      (opts.canSlash && !opts.canSlash()) ||
      !isSlashKey(e) ||
      t instanceof HTMLInputElement ||
      t instanceof HTMLTextAreaElement ||
      (!opts.slashTarget && t instanceof HTMLElement && t.isContentEditable)
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    opts.onOpen?.();
    reset('typing');
  });
  React.useEffect(() => {
    const el = opts.slashTarget ? opts.slashTarget.current : window;
    if (!el) return undefined;
    el.addEventListener('keydown', onSlash as EventListener, true);
    return () =>
      el.removeEventListener('keydown', onSlash as EventListener, true);
  }, [opts.slashTarget]);

  const onOutside = React.useEffectEvent((e: PointerEvent) => {
    if (e.target instanceof Node && bubbleRef.current?.contains(e.target)) {
      return;
    }
    if (chat.text.trim()) {
      setDraft(chat.text, 'sent');
    } else {
      dismiss(false);
    }
  });
  React.useEffect(() => {
    if (chat.phase !== 'typing') return undefined;
    document.addEventListener('pointerdown', onOutside, true);
    return () => document.removeEventListener('pointerdown', onOutside, true);
  }, [chat.phase]);

  const cleanup = React.useEffectEvent(() => {
    clearTimeout(ref.current.timer);
    clearTimeout(ref.current.prune);
    safeSync(() => {
      if (opts.boardPointerRef) syncApi?.setPresencePointer(null);
      syncApi?.setPresenceMeta(null);
    });
  });
  React.useEffect(() => () => cleanup(), []);

  const localBubble: engine.CursorChatPresence | null =
    chat.phase === 'sent'
      ? { burstEmoji: null, burstSeq: 0, phase: 'sent', text: chat.text }
      : !chat.phase &&
          demoOutbox &&
          (demoOutbox.text || demoOutbox.phase === 'typing')
        ? demoOutbox
        : null;

  return {
    ...chat,
    bubbleRef,
    dismiss,
    editor,
    identity,
    localActor,
    localBubble,
    onQuickEmote: (emoji: string) => {
      fireBurst(emoji);
      apply(
        'typing',
        (chat.text.trim() ? `${chat.text.trim()} ${emoji}` : emoji).slice(
          0,
          engine.CURSOR_CHAT_MAX_CHARS
        )
      );
    },
    particles,
    setDraft,
    spawnBurst,
    syncApi,
  };
}

function EmoteParticleLayer({
  particles,
}: {
  particles: readonly LiveParticle[];
}) {
  if (!particles.length) return null;
  return (
    <div
      aria-hidden="true"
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

function CursorChatComposer({
  above = false,
  onDoubleSlash,
  style,
  surface,
  variant,
}: {
  above?: boolean;
  onDoubleSlash?: () => void;
  style: React.CSSProperties;
  surface: ReturnType<typeof useCursorChatSurface>;
  variant: 'board' | 'doc';
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const { bubbleRef, ...s } = surface;
  const isDoc = variant === 'doc';
  const preview = engine.findPreviewEmote(s.text);

  return (
    <div
      ref={bubbleRef}
      className={cn(
        'z-40 flex flex-col gap-1 rounded-2xl p-2 shadow-lg ring-1 ring-black/15',
        isDoc
          ? cn(
              'fixed w-64 transition-[left,top] duration-75 print:hidden',
              above ? 'rounded-bl-xs' : 'rounded-tl-xs'
            )
          : 'absolute w-56 rounded-tl-xs'
      )}
      data-cursor-chat-phase="typing"
      data-local-actor={isDoc ? s.localActor : undefined}
      data-slot={isDoc ? 'cursor-chat-local-bubble' : 'board-cursor-chat-local'}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        ...style,
        backgroundColor: s.identity.color,
        color: s.identity.labelColor,
      }}
    >
      <div className="flex items-center gap-1.5">
        {isDoc && (
          <MessageSquareText
            aria-hidden
            className="size-3.5 shrink-0 opacity-85"
          />
        )}
        <input
          ref={inputRef}
          aria-label={`${s.identity.name}${isDoc ? '' : ' board'} cursor chat`}
          autoComplete="off"
          autoFocus
          className="min-w-0 flex-1 bg-transparent text-xs font-medium outline-hidden placeholder:text-current/65"
          data-slot={isDoc ? 'cursor-chat-input' : 'board-cursor-chat-input'}
          maxLength={engine.CURSOR_CHAT_MAX_CHARS}
          onChange={(e) => s.setDraft(e.target.value, 'typing')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              s.dismiss(isDoc);
            } else if (e.key === 'Enter' && !e.shiftKey) {
              s.setDraft(s.text, 'sent');
            } else if (onDoubleSlash && !s.text && isSlashKey(e.nativeEvent)) {
              s.dismiss(true);
              onDoubleSlash();
            } else {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
          }}
          placeholder={
            isDoc
              ? 'Say something… (try fire, ship, lgtm)'
              : 'Chat on board… (ship, fire)'
          }
          spellCheck={false}
          type="text"
          value={s.text}
        />
        {preview && (
          <span
            aria-hidden
            className="shrink-0 text-sm leading-none"
            data-slot={isDoc ? 'cursor-chat-preview-emote' : undefined}
          >
            {preview.emoji}
          </span>
        )}
        {isDoc && (
          <button
            aria-label="Send cursor chat"
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 transition-colors hover:bg-white/25"
            data-slot="cursor-chat-send"
            onClick={() => s.setDraft(s.text, 'sent')}
            onMouseDown={(e) => e.preventDefault()}
            type="button"
          >
            <ArrowUpIcon className="size-3" />
          </button>
        )}
      </div>
      {isDoc && (
        <div className="flex items-center justify-between gap-1 border-t border-white/15 pt-1">
          <div className="flex items-center gap-1">
            {engine.EMOTE_BURST_RULES.slice(0, 4).map((item) => (
              <button
                aria-label={`Burst ${item.label}`}
                className="inline-flex h-5 cursor-pointer items-center rounded-full bg-white/15 px-1.5 text-xs leading-none transition-transform hover:scale-110 hover:bg-white/25 active:scale-95"
                data-quick-emote={item.id}
                data-slot="cursor-chat-quick-emote"
                key={item.id}
                onClick={() => {
                  s.onQuickEmote(item.emoji);
                  inputRef.current?.focus({ preventScroll: true });
                }}
                onMouseDown={(e) => e.preventDefault()}
                type="button"
              >
                {item.emoji}
              </button>
            ))}
          </div>
          <span className="text-[10px] opacity-75">Enter · Esc</span>
        </div>
      )}
    </div>
  );
}

function PeerBubble({
  actor,
  anchor,
  board,
  chat,
  onBurst,
  onDismiss,
  peer,
}: {
  actor: string;
  anchor?: AnchorPoint;
  board?: {
    containerRef: React.RefObject<HTMLDivElement | null>;
    x: number;
    y: number;
  };
  chat: engine.CursorChatPresence | null;
  onBurst: (request: BurstRequest) => void;
  onDismiss?: () => void;
  peer?: string;
}) {
  const pillRef = React.useRef<HTMLDivElement>(null);
  const lastSeqRef = React.useRef(0);
  const { color, labelColor, name } = usePeerIdentity(actor, peer);

  React.useEffect(() => {
    if (!chat?.burstEmoji || chat.burstSeq <= lastSeqRef.current) return;
    lastSeqRef.current = chat.burstSeq;
    const r = board?.containerRef.current?.getBoundingClientRect();
    const ox = board
      ? (r?.left ?? 0) + board.x + 140
      : (anchor?.x ?? 240) + 160;
    const oy = board ? (r?.top ?? 0) + board.y - 16 : (anchor?.y ?? 180) - 36;
    onBurst({
      emoji: chat.burstEmoji,
      ...originFromEl(pillRef.current, ox, oy),
      particles: engine.resolveEmoteParticles(chat.burstEmoji),
      seed: chat.burstSeq * 31 + actor.length + (board ? 500 : 100),
    });
  }, [actor.length, anchor?.x, anchor?.y, board, chat, onBurst]);

  if (!board && (!anchor || !chat)) return null;

  const text = chat?.text ?? '';
  const preview = engine.findPreviewEmote(text);
  const above = Boolean(anchor && anchor.y - anchor.clipTop >= 32);
  const left = anchor ? Math.max(anchor.x, anchor.clipLeft + EDGE_PAD) : 0;
  const peerData = {
    'data-local-actor': peer ? undefined : actor,
    'data-remote-actor': peer ? actor : undefined,
    'data-remote-peer': peer,
  };
  const transform = board
    ? `translateX(min(0px, calc(100cqw - ${board.x + 14}px - 100%)))`
    : `translate3d(${left}px, ${anchor ? (above ? anchor.y : anchor.y + anchor.height) : 0}px, 0) translate(min(0px, calc(${anchor ? anchor.clipRight - EDGE_PAD - left : 0}px - 100%)), ${above ? '-100%' : '0px'})`;

  const pill = (
    <div
      ref={pillRef}
      {...(board ? {} : peerData)}
      className={cn(
        'inline-flex items-center rounded-2xl px-2.5 text-xs font-medium whitespace-nowrap shadow-md ring-1 ring-black/10',
        board
          ? 'mt-0.5 ml-2.5 max-w-[min(18rem,calc(100cqw-1.5rem))] gap-1 rounded-tl-xs py-1'
          : cn(
              onDismiss ? 'fixed' : 'pointer-events-none fixed',
              'top-0 left-0 z-40 max-w-[min(18rem,calc(100vw-2rem))] gap-1.5 py-1.5 motion-safe:transition-transform motion-safe:duration-[90ms] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] print:hidden',
              above ? 'rounded-bl-xs' : 'rounded-tl-xs'
            )
      )}
      data-cursor-chat-phase={board ? undefined : chat?.phase}
      data-slot={
        board
          ? undefined
          : peer
            ? 'cursor-chat-remote-bubble'
            : 'cursor-chat-local-bubble'
      }
      style={{ backgroundColor: color, color: labelColor, transform }}
    >
      <span className="shrink-0 font-semibold opacity-85">{name}</span>
      {text ? (
        <span className="truncate">{text}</span>
      ) : (
        chat?.phase === 'typing' && (
          <span
            aria-label="Typing"
            className="inline-flex items-center gap-0.5 py-0.5"
            data-slot="cursor-chat-typing-dots"
          >
            {[0, 120, 240].map((d) => (
              <span
                className="size-1 animate-bounce rounded-full bg-current opacity-80"
                key={d}
                style={{ animationDelay: `${d}ms` }}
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
          className="ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-75 hover:bg-white/15 hover:opacity-100"
          onClick={onDismiss}
          type="button"
        >
          <XIcon className="size-2.5" />
        </button>
      )}
    </div>
  );

  if (!board) return pill;
  return (
    <div
      {...peerData}
      className="pointer-events-none absolute z-40 transition-[left,top] duration-75"
      data-cursor-chat-phase={chat?.phase}
      data-slot={peer ? 'board-cursor-chat-remote' : 'board-cursor-chat-local'}
      style={{ left: board.x, top: board.y }}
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
      {pill}
    </div>
  );
}

function RemoteDocPeer({
  editableRef,
  onBurst,
  peer,
}: {
  editableRef: React.RefObject<HTMLElement | null>;
  onBurst: (request: BurstRequest) => void;
  peer: string;
}) {
  const editor = useEditor();
  const cursor = useSyncRemoteCursor(peer, editor);
  const geometry = useSyncRemoteCursorGeometry(peer, { editableRef, editor });
  const chat = engine.parseCursorChatMeta(cursor?.meta);
  const anchor = geometry?.visible?.focusRect ? anchorFromRect(geometry) : null;
  return cursor && chat && anchor && (chat.text || chat.phase === 'typing') ? (
    <PeerBubble
      actor={cursor.actor}
      anchor={anchor}
      chat={chat}
      onBurst={onBurst}
      peer={peer}
    />
  ) : null;
}

/** Interactive local + remote ephemeral cursor chat overlay attached to a Plate editor's live caret. */
export function CursorChatOverlay({ editableRef }: EditableSiblingProps) {
  const geometry = useSelectionGeometry({ editableRef });
  const [heldAnchor, setHeldAnchor] = React.useState<AnchorPoint | null>(null);
  const liveAnchor = anchorFromRect(geometry);
  const activeAnchor = liveAnchor ?? heldAnchor;

  const surface = useCursorChatSurface({
    onOpen: () => {
      const r = liveAnchor
        ? null
        : editableRef.current?.getBoundingClientRect();
      setHeldAnchor(
        liveAnchor ??
          (r?.width && r.height
            ? anchorFromRect({
                clipRect: r,
                focusRect: { height: 18, left: r.left + 24, top: r.top + 36 },
              })
            : null)
      );
    },
    onRestoreFocus: () => editableRef.current?.focus({ preventScroll: true }),
    resolveBurstOrigin: (bubble) =>
      originFromEl(
        bubble,
        (activeAnchor?.x ?? 242) + 18,
        (activeAnchor?.y ?? 192) - 12
      ),
    slashTarget: editableRef,
  });
  const peerIds = useSyncRemoteCursorIds(surface.editor);

  const above = !activeAnchor || activeAnchor.y - activeAnchor.clipTop >= 64;
  const bubbleStyle = activeAnchor
    ? {
        left: clamp(
          activeAnchor.x,
          activeAnchor.clipLeft + EDGE_PAD,
          Math.max(
            activeAnchor.clipLeft + EDGE_PAD,
            activeAnchor.clipRight - 260
          )
        ),
        top: Math.max(
          8,
          above
            ? activeAnchor.y - 76
            : activeAnchor.y + activeAnchor.height + 10
        ),
      }
    : undefined;

  return (
    <>
      {peerIds.map((peer) => (
        <RemoteDocPeer
          editableRef={editableRef}
          key={peer}
          onBurst={surface.spawnBurst}
          peer={peer}
        />
      ))}
      {surface.localBubble && activeAnchor && (
        <>
          {!surface.phase && (
            <span
              aria-hidden
              className="pointer-events-none fixed top-0 left-0 z-35 w-0.5 rounded-full print:hidden"
              data-slot="cursor-chat-local-caret"
              style={{
                backgroundColor: surface.identity.color,
                height: activeAnchor.height,
                transform: `translate3d(${activeAnchor.x}px, ${activeAnchor.y}px, 0)`,
              }}
            />
          )}
          <PeerBubble
            actor={surface.localActor}
            anchor={activeAnchor}
            chat={surface.localBubble}
            onBurst={surface.spawnBurst}
            onDismiss={surface.phase ? () => surface.dismiss(false) : undefined}
          />
        </>
      )}
      {surface.phase === 'typing' && bubbleStyle && (
        <CursorChatComposer
          above={above}
          onDoubleSlash={() =>
            surface.editor.update((tx) => {
              tx.run(InsertText, { text: '/' });
            })
          }
          style={bubbleStyle}
          surface={surface}
          variant="doc"
        />
      )}
      <EmoteParticleLayer particles={surface.particles} />
    </>
  );
}

function RemoteBoardPeer({
  containerRef,
  onBurst,
  peer,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onBurst: (request: BurstRequest) => void;
  peer: string;
}) {
  const editor = useEditor();
  const remote = useSyncRemotePointer(peer, { editor, surface: BOARD_SURFACE });
  const cursor = useSyncRemoteCursor(peer, editor);
  return remote ? (
    <PeerBubble
      actor={remote.actor}
      board={{ containerRef, x: remote.pointer.x, y: remote.pointer.y }}
      chat={engine.parseCursorChatMeta(cursor ? cursor.meta : remote.meta)}
      onBurst={onBurst}
      peer={peer}
    />
  ) : null;
}

/** Synced sticky-note board surface supporting `/` spatial cursor chat over native sync pointer presence. */
export function BoardCursorChatSurface({
  anchor,
  initialPointer,
}: {
  anchor?: (typeof DEMO_PEERS)[number]['boardAnchor'];
  initialPointer: Readonly<{ x: number; y: number }>;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [pointer, setPointer] = React.useState(initialPointer);
  const pointerRef = React.useRef(initialPointer);
  const activeRef = React.useRef(false);

  const surface = useCursorChatSurface({
    boardPointerRef: pointerRef,
    canSlash: () => activeRef.current,
    resolveBurstOrigin: (bubble) => {
      const r = containerRef.current?.getBoundingClientRect();
      return originFromEl(
        bubble,
        (r?.left ?? 0) + pointerRef.current.x + 12,
        (r?.top ?? 0) + pointerRef.current.y
      );
    },
  });
  const peerIds = useSyncRemotePointerIds({
    editor: surface.editor,
    surface: BOARD_SURFACE,
  });

  const publishPt = (next: Readonly<{ x: number; y: number }>) => {
    pointerRef.current = next;
    setPointer(next);
    safeSync(() =>
      surface.syncApi?.setPresencePointer({ surface: BOARD_SURFACE, ...next })
    );
  };

  const initPt = React.useEffectEvent(() => {
    const el = containerRef.current;
    const sticky =
      el && anchor
        ? el.querySelector<HTMLElement>(
            `[data-board-sticky="${anchor.sticky}"]`
          )
        : null;
    // The pane hidden below `md` has no layout, so it parks at `initialPointer`.
    publishPt(
      el?.clientWidth && sticky && anchor
        ? clampPt(
            sticky.offsetLeft + sticky.offsetWidth * anchor.x + anchor.dx,
            sticky.offsetTop + sticky.offsetHeight * anchor.y + anchor.dy,
            el.clientWidth,
            el.clientHeight
          )
        : initialPointer
    );
  });
  React.useEffect(
    () => initPt(),
    [surface.syncApi, anchor?.sticky, initialPointer.x, initialPointer.y]
  );

  const movePt = (e: React.PointerEvent<HTMLDivElement>) => {
    activeRef.current = true;
    if (surface.phase === 'typing') return;
    const r = e.currentTarget.getBoundingClientRect();
    publishPt(
      clampPt(e.clientX - r.left, e.clientY - r.top, r.width, r.height)
    );
  };

  return (
    <div
      ref={containerRef}
      aria-label={`${surface.identity.name} shared sticky board`}
      className="@container relative h-full min-h-0 w-full overflow-hidden rounded-lg border bg-[radial-gradient(circle,color-mix(in_oklab,var(--border)_65%,transparent)_1px,transparent_1px)] bg-[length:16px_16px]"
      data-slot="board-cursor-chat-surface"
      onPointerDown={movePt}
      onPointerEnter={() => {
        activeRef.current = true;
      }}
      onPointerLeave={() => {
        activeRef.current = false;
      }}
      onPointerMove={movePt}
    >
      {BOARD_STICKIES.map(([id, title, body, status, position, tone]) => (
        <div
          className={cn(
            'pointer-events-none absolute z-35 w-[46%] rounded-lg border px-2.5 py-1.5 shadow-xs lg:py-2',
            position,
            tone
          )}
          data-board-status={status}
          data-board-sticky={id}
          key={id}
        >
          <div className="flex items-start justify-between gap-1.5">
            <p className="min-w-0 text-xs leading-4 font-semibold">{title}</p>
            <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-current/10 px-1.5 text-[10px] font-medium">
              {status === 'ready' ? (
                <CheckIcon aria-hidden className="size-2.5" />
              ) : (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
                />
              )}
              {status === 'ready' ? 'Ready' : 'Open'}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-4 opacity-80 sm:text-xs">
            {body}
          </p>
        </div>
      ))}
      {peerIds.map((peer) => (
        <RemoteBoardPeer
          containerRef={containerRef}
          key={peer}
          onBurst={surface.spawnBurst}
          peer={peer}
        />
      ))}
      {surface.localBubble && (
        <PeerBubble
          actor={surface.localActor}
          board={{ containerRef, x: pointer.x, y: pointer.y }}
          chat={surface.localBubble}
          onBurst={surface.spawnBurst}
        />
      )}
      {surface.phase === 'typing' && (
        <CursorChatComposer
          style={{
            left: `min(${pointer.x + 8}px, calc(100% - 14.5rem))`,
            top: `min(${pointer.y + 8}px, calc(100% - 3rem))`,
          }}
          surface={surface}
          variant="board"
        />
      )}
      <EmoteParticleLayer particles={surface.particles} />
    </div>
  );
}

/** Plate plugin attaching `/` ephemeral cursor chat and emoji bursts to a Plate editor. */
export const CursorChatPlugin = definePlugin({
  build() {
    return [
      provide(slotFacet, {
        component: ({ editableRef }: EditableSiblingProps) => (
          <CursorChatOverlay editableRef={editableRef} />
        ),
        name: 'afterEditable',
        pluginKey: 'cursorChat',
      }),
    ];
  },
  key: 'cursorChat',
});

export const CursorChatKit = [CursorChatPlugin] as const;

const DEMO_TITLE = 'Launch Day · API v2.4';
const DEMO_SCHEMA = { id: 'cursor-chat-demo', version: 2 } as const;
const DEMO_PLUGINS = [...BasicNodesKit, ...ListKit];
const DEMO_VALUE = `# ${DEMO_TITLE}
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
        .flatMap((t, j) =>
          t ? [j % 2 ? { bold: true, text: t } : { text: t }] : []
        ),
      id: `cursor-chat-${i}`,
      type: level ? 'heading' : 'paragraph',
      ...(level ? { level: level - 1 } : {}),
      ...(line.startsWith('- ') ? { indent: 1, listType: 'bulleted' } : {}),
    };
  });

const DEMO_PEERS = [
  {
    boardAnchor: { dx: 8, dy: -44, sticky: 'open-call', x: 0, y: 0 },
    boardPointer: { x: 180, y: 140 },
    caret: [7, 0, 35],
    id: 'ada-design',
    name: 'Ada',
    role: 'Design',
  },
  {
    boardAnchor: { dx: 0, dy: 28, sticky: 'api-gateway', x: 0.14, y: 1 },
    boardPointer: { x: 56, y: 116 },
    caret: [3, 1, 7],
    id: 'lin',
    name: 'Lin',
    role: 'Engineering',
  },
].map((p) => ({ ...p, ...resolveRemoteCursorStyle(p.id) }));
const DEMO_USERS = Object.fromEntries(DEMO_PEERS.map((p) => [p.id, p]));
const DEMO_SURFACES = [
  {
    emoji: '🚀',
    icon: FileTextIcon,
    id: 'doc',
    label: 'Doc',
    say: 'ready to ship!',
    text: 'p99 at 18ms, ready to ship!',
  },
  {
    emoji: '🔥',
    icon: Grid2X2Icon,
    id: 'board',
    label: 'Board',
    say: 'looks fire!',
    text: 'gateway looks fire!',
  },
] as const;
const DEMO_DELAYS = [0, 80, 160, 220, 220 + engine.CURSOR_CHAT_SENT_TTL_MS];

const createDemoPeerEditors = () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: false,
    }),
    editor: () =>
      createEditor({
        id: 'cursor-chat-demo-room-owner',
        initialValue: structuredClone(DEMO_VALUE),
        plugins: DEMO_PLUGINS,
        schema: DEMO_SCHEMA,
      }),
    storage: memoryStorage(),
  });
  return DEMO_PEERS.map((p) =>
    createEditor({
      id: `cursor-chat-demo-${p.id}-${DEMO_SCHEMA.version}`,
      initialValue: structuredClone(DEMO_VALUE),
      plugins: [
        ...DEMO_PLUGINS,
        CollaborationPlugin.create({
          room: DEMO_SCHEMA.id,
          transport: loopbackTransport(server, {
            room: DEMO_SCHEMA.id,
            token: p.id,
          }),
        }),
        ...CursorChatKit,
      ],
      schema: DEMO_SCHEMA,
      userId: p.id,
    })
  );
};

export function CursorChatDemo(): React.ReactNode {
  const [editors, setEditors] =
    React.useState<ReturnType<typeof createDemoPeerEditors>>();
  const [surface, setSurface] = React.useState<'board' | 'doc'>('doc');
  const [activePeer, setActivePeer] = React.useState(DEMO_PEERS[0].id);
  const [demoOutbox, setDemoOutbox] =
    React.useState<engine.CursorChatPresence | null>(null);
  const timersRef = React.useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const sentRef = React.useRef(0);
  const clearTimers = () => timersRef.current.splice(0).forEach(clearTimeout);

  React.useEffect(() => {
    const next = createDemoPeerEditors();
    let active = true;
    queueMicrotask(() => active && setEditors(next));
    void Promise.all(next.map((ed) => syncWhenSynced(ed)))
      .then(() => {
        if (!active) return;
        next.forEach((ed, i) => {
          const [block, leaf, offset] = DEMO_PEERS[i].caret;
          const pt = { offset, path: [block, leaf] };
          ed.update((tx) => {
            selectionSet(tx, { anchor: pt, focus: pt });
          });
        });
      })
      .catch(() => {});
    return () => {
      active = false;
      clearTimers();
      next.forEach((ed) => ed.destroy());
    };
  }, []);

  const line = DEMO_SURFACES[surface === 'doc' ? 0 : 1];
  const say = () => {
    const lin = editors?.[1];
    if (!lin) return;
    clearTimers();
    sentRef.current += 1;
    const seq = sentRef.current;
    DEMO_DELAYS.forEach((delay, step) => {
      const presence: engine.CursorChatPresence | null =
        step < 4
          ? {
              burstEmoji: step === 3 ? line.emoji : null,
              burstSeq: seq,
              phase: step < 3 ? 'typing' : 'sent',
              text: line.text.slice(0, (line.text.length * (step + 1)) / 4),
            }
          : null;
      const meta = presence ? engine.encodeCursorChatMeta(presence) : null;
      timersRef.current.push(
        setTimeout(() => setDemoOutbox(presence), delay),
        setTimeout(() => syncSetPresenceMeta(lin, meta), delay + 120)
      );
    });
  };

  return (
    <UserDirectoryProvider initialUsers={DEMO_USERS}>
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
                className="flex h-8 shrink-0 items-center rounded-lg bg-muted p-0.5 md:hidden"
                data-slot="cursor-chat-peer-switch"
                role="group"
              >
                {DEMO_PEERS.map(({ color, id, name }) => (
                  <button
                    aria-pressed={activePeer === id}
                    className="relative inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2"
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
              <div className="hidden shrink-0 -space-x-0.5 md:flex">
                {DEMO_PEERS.map(({ color, id, labelColor, name }) => (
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
                {DEMO_TITLE}
              </span>
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground before:size-1.5 before:rounded-full before:bg-emerald-500 sm:ml-0">
                {DEMO_PEERS.length} live
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div
                className="flex h-10 flex-1 items-center rounded-lg bg-muted p-0.5 sm:h-8 sm:flex-none"
                data-slot="cursor-chat-mode-switch"
                role="tablist"
              >
                {DEMO_SURFACES.map(({ icon: Icon, id, label }) => (
                  <button
                    aria-selected={surface === id}
                    className="inline-flex h-full flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-foreground active:scale-[0.97] aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs sm:flex-none sm:px-2.5"
                    data-surface={id}
                    key={id}
                    onClick={() => {
                      if (id === surface) return;
                      clearTimers();
                      setDemoOutbox(null);
                      if (editors?.[1]) syncSetPresenceMeta(editors[1], null);
                      setSurface(id);
                    }}
                    role="tab"
                    type="button"
                  >
                    <Icon className="size-3.5 max-[359px]:hidden" />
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
                <MessageSquareText
                  className="max-[359px]:hidden"
                  data-icon="inline-start"
                />
                Say "{line.say}"
              </Button>
            </div>
          </div>
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1 divide-border md:grid-cols-2 md:divide-x">
            {editors?.map((editor, i) => {
              const peer = DEMO_PEERS[i];
              return (
                <EditorRoot editor={editor} key={peer.id}>
                  <DemoOutboxContext value={i === 1 ? demoOutbox : null}>
                    <section
                      className={cn(
                        'min-h-0 min-w-0 flex-col overflow-hidden md:flex',
                        activePeer === peer.id ? 'flex' : 'hidden'
                      )}
                      data-peer={peer.id}
                      data-slot="cursor-chat-peer-pane"
                    >
                      <header className="hidden h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 md:flex">
                        <div className="flex min-w-0 items-center gap-2 text-sm">
                          <span
                            aria-hidden
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: peer.color }}
                          />
                          <span className="font-medium">{peer.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {peer.role}
                          </span>
                        </div>
                        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                          Press
                          <kbd className="rounded border bg-background px-1.5 font-mono">
                            /
                          </kbd>
                        </span>
                      </header>
                      {surface === 'doc' ? (
                        <EditorContainer>
                          <Editor
                            aria-label={`${peer.name} collaborative editor`}
                            className="size-full px-4 py-3 text-sm leading-normal sm:px-8 sm:pt-7 sm:pb-8 sm:text-[15px] sm:leading-7 [&_h1]:mt-0 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:tracking-tight sm:[&_h1]:mb-3 sm:[&_h1]:text-2xl [&_h2]:mt-3.5 [&_h2]:mb-0.5 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mt-5 sm:[&_h2]:mb-1.5 sm:[&_h2]:text-base [&_p]:py-0.5 sm:[&_p]:py-1"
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
                  </DemoOutboxContext>
                </EditorRoot>
              );
            })}
          </div>
        </div>
      </div>
    </UserDirectoryProvider>
  );
}
