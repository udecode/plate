'use client';

import { hasPlugin, type Json } from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import { useEditor } from 'platejs/react';
import { SyncPlugin, syncSetPresence } from 'platejs/sync';
import * as React from 'react';

import {
  createEmoteParticles,
  CURSOR_CHAT_MAX_CHARS,
  CURSOR_CHAT_SENT_TTL_MS,
  type CursorChatPhase,
  type CursorChatPresence,
  detectEmoteTrigger,
  type EmoteParticle,
  encodeCursorChatMeta,
} from './cursor-chat-model';

/** Presence a host scripts onto the local cursor, such as the demo's one-click line. */
export const CursorChatScriptContext =
  React.createContext<CursorChatPresence | null>(null);

export type EmoteBurst = (source: HTMLElement | null, emoji: string) => void;

export const isSlashKey = (e: KeyboardEvent) =>
  e.key === '/' &&
  !(e.metaKey || e.ctrlKey || e.altKey || isComposingKeyEvent(e));

/** Owns one local cursor chat: `/` to open, live presence while typing, bursts, and expiry. */
export function useCursorChat({
  canOpen,
  onClose,
  target,
}: {
  canOpen: () => boolean;
  onClose?: () => void;
  /** Element whose `/` opens the composer. Defaults to the whole window. */
  target?: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();
  const hasSync = hasPlugin(editor, SyncPlugin);
  const pointerRef = React.useRef<{
    surface: string;
    x: number;
    y: number;
  } | null>(null);
  const chatMetaRef = React.useRef<Record<string, Json> | null>(null);
  const publishPresence = React.useCallback(() => {
    if (!hasSync) return;
    const payload: Record<string, Json> = {};
    if (chatMetaRef.current) Object.assign(payload, chatMetaRef.current);
    if (pointerRef.current) payload.pointer = pointerRef.current;
    syncSetPresence(editor, Object.keys(payload).length > 0 ? payload : null);
  }, [editor, hasSync]);
  const syncApi = React.useMemo(
    () =>
      hasSync
        ? {
            setPresenceMeta: (meta: Record<string, Json> | null) => {
              chatMetaRef.current = meta;
              publishPresence();
            },
            setPresencePointer: (
              pointer: { surface: string; x: number; y: number } | null
            ) => {
              pointerRef.current = pointer;
              publishPresence();
            },
          }
        : null,
    [hasSync, publishPresence]
  );
  const script = React.useContext(CursorChatScriptContext);
  const composerRef = React.useRef<HTMLDivElement>(null);
  const firedRef = React.useRef(new Set<string>());
  const burstSeedRef = React.useRef(0);
  const [draft, setDraft] = React.useState<CursorChatPresence | null>(null);
  const [particles, setParticles] = React.useState<readonly EmoteParticle[]>(
    []
  );

  const burst: EmoteBurst = (source, emoji) => {
    if (!source) return;
    const box = source.getBoundingClientRect();
    burstSeedRef.current += 1;
    const spawned = createEmoteParticles({
      count: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 3
        : 6,
      emoji,
      // Particles drift right, so a bubble at the viewport edge bursts inward.
      originX: Math.min(box.right + 4, window.innerWidth - 72),
      originY: box.top + 4,
      seed: burstSeedRef.current,
    });
    setParticles((prev) => [...prev.slice(-48), ...spawned]);
    setTimeout(
      () => setParticles((prev) => prev.filter((p) => !spawned.includes(p))),
      820
    );
  };

  const live = draft ?? script;
  React.useEffect(() => {
    syncApi?.setPresenceMeta(live && encodeCursorChatMeta(live));
  }, [live, syncApi]);
  React.useEffect(() => () => syncApi?.setPresenceMeta(null), [syncApi]);

  const close = (restoreFocus = false) => {
    setDraft(null);
    if (restoreFocus) onClose?.();
  };

  const write = (raw: string, phase: CursorChatPhase = 'typing') => {
    const sent = phase === 'sent';
    const text = sent ? raw.trim() : raw.slice(0, CURSOR_CHAT_MAX_CHARS);
    if (sent && !text) {
      close(true);
      return;
    }
    const match = detectEmoteTrigger(text, firedRef.current, sent);
    if (match) {
      firedRef.current.add(match.key);
      burst(composerRef.current, match.emoji);
    }
    setDraft({
      burstEmoji: match?.emoji ?? draft?.burstEmoji ?? null,
      burstSeq: (draft?.burstSeq ?? 0) + (match ? 1 : 0),
      phase,
      text,
    });
    if (sent) onClose?.();
  };

  const onSlash = React.useEffectEvent((event: Event) => {
    const typingTarget = target
      ? 'input, textarea'
      : 'input, textarea, [contenteditable="true"]';
    if (
      !(event instanceof KeyboardEvent && isSlashKey(event) && canOpen()) ||
      (event.target instanceof Element && event.target.closest(typingTarget))
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    firedRef.current.clear();
    setDraft({ burstEmoji: null, burstSeq: 0, phase: 'typing', text: '' });
  });
  React.useEffect(() => {
    const element = target ? target.current : window;
    element?.addEventListener('keydown', onSlash, true);
    return () => element?.removeEventListener('keydown', onSlash, true);
  }, [target]);

  const onOutside = React.useEffectEvent((event: PointerEvent) => {
    if (
      event.target instanceof Node &&
      composerRef.current?.contains(event.target)
    ) {
      return;
    }
    if (draft?.text.trim()) write(draft.text, 'sent');
    else close();
  });
  const onExpire = React.useEffectEvent(() => close());
  React.useEffect(() => {
    if (draft?.phase === 'sent') {
      const timer = setTimeout(onExpire, CURSOR_CHAT_SENT_TTL_MS);
      return () => clearTimeout(timer);
    }
    if (draft?.phase === 'typing') {
      document.addEventListener('pointerdown', onOutside, true);
      return () => document.removeEventListener('pointerdown', onOutside, true);
    }
    return undefined;
  }, [draft?.phase]);

  return {
    actor: editor.userId ?? 'you',
    burst,
    close,
    composerRef,
    draft,
    editor,
    particles,
    /** What this peer sees over their own cursor once the composer is closed. */
    said:
      draft?.phase === 'sent'
        ? { ...draft, burstEmoji: null, burstSeq: 0 }
        : draft
          ? null
          : script,
    syncApi,
    typing: draft?.phase === 'typing',
    write,
  };
}
