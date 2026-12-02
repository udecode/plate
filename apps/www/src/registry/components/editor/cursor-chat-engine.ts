import {
  SYNC_MAX_PRESENCE_META_BYTES,
  type SyncPresenceMeta,
} from 'platejs/sync';

/** Lifecycle state of a peer's ephemeral cursor chat bubble. */
export type CursorChatPhase = 'sent' | 'typing';

/** Ephemeral cursor chat and emote burst payload carried over sync presence. */
export type CursorChatPresence = Readonly<{
  /** Optional board-local X coordinate (integer px) when chatting on a board. */
  boardX?: number;
  /** Optional board-local Y coordinate (integer px) when chatting on a board. */
  boardY?: number;
  /** Emote glyph triggered by the most recent burst, if any. */
  burstEmoji: string | null;
  /** Monotonic sequence counter so remote peers fire each burst exactly once. */
  burstSeq: number;
  /** Composing (`typing`) or submitted (`sent`) bubble state. */
  phase: CursorChatPhase;
  /** Speech bubble text (UTF-8 bounded to fit inside 256-byte presence meta). */
  text: string;
}>;

/** Keyword or literal emoji rule that fires a themed emoji particle burst. */
export type EmoteBurstRule = Readonly<{
  /** Primary display emoji for the trigger. */
  emoji: string;
  /** Stable identifier for the rule. */
  id: string;
  /** Lowercase ASCII keywords matched on word boundaries. */
  keywords: readonly string[];
  /** Human-readable badge label shown inside the bubble. */
  label: string;
  /** Literal emoji characters that trigger this rule immediately on input. */
  literals: readonly string[];
  /** Palette of emojis emitted during the particle fountain. */
  particles: readonly string[];
}>;

/** Resolved emote burst trigger matched from a cursor chat message. */
export type EmoteBurstMatch = Readonly<{
  emoji: string;
  key: string;
  label: string;
  particles: readonly string[];
  ruleId: string;
}>;

/** One simulated emoji particle in viewport coordinates. */
export type EmoteParticle = Readonly<{
  ageMs: number;
  baseScale: number;
  emoji: string;
  id: string;
  lifetimeMs: number;
  opacity: number;
  rotation: number;
  rotationSpeed: number;
  scale: number;
  vx: number;
  vy: number;
  x: number;
  y: number;
}>;

/** Time (ms) a submitted speech bubble stays visible before fading away. */
export const CURSOR_CHAT_SENT_TTL_MS = 4800;

/** Maximum character hint for the local cursor chat input before byte clamping. */
export const CURSOR_CHAT_MAX_CHARS = 88;

/** Curated emote rules that fire particle fountains on keywords or literal emoji. */
export const EMOTE_BURST_RULES: readonly EmoteBurstRule[] = [
  {
    emoji: '🚀',
    id: 'ship',
    keywords: ['ship', 'shipit', 'launch', 'deploy', 'rocket', 'live'],
    label: 'Ship it',
    literals: ['🚀', '🛸'],
    particles: ['🚀', '✨', '🚀', '💨', '⭐'],
  },
  {
    emoji: '🔥',
    id: 'fire',
    keywords: ['fire', 'lit', 'cooking', 'cook', 'hot', 'flame'],
    label: 'Fire',
    literals: ['🔥'],
    particles: ['🔥', '✨', '🔥', '💥', '⚡'],
  },
  {
    emoji: '🎉',
    id: 'party',
    keywords: ['party', 'yay', 'woohoo', 'confetti', 'celebrate', 'tada'],
    label: 'Party',
    literals: ['🎉', '🥳', '🎊'],
    particles: ['🎉', '🥳', '✨', '🎊', '🎈'],
  },
  {
    emoji: '👏',
    id: 'lgtm',
    keywords: ['lgtm', 'nice', 'clap', 'bravo', 'approved', 'gg'],
    label: 'LGTM',
    literals: ['👏', '🙌', '👍'],
    particles: ['👏', '🙌', '✨', '👍', '💚'],
  },
  {
    emoji: '❤️',
    id: 'love',
    keywords: ['love', 'heart', 'awesome', 'amazing', 'perf'],
    label: 'Love',
    literals: ['❤️', '💖', '😍', '💜'],
    particles: ['❤️', '💖', '✨', '💜', '💫'],
  },
  {
    emoji: '✨',
    id: 'sparkles',
    keywords: ['magic', 'sparkle', 'sparkles', 'clean', 'crisp'],
    label: 'Clean',
    literals: ['✨', '🪄', '⭐'],
    particles: ['✨', '⭐', '💫', '🪄'],
  },
  {
    emoji: '⚡',
    id: 'fast',
    keywords: ['fast', 'instant', 'speed', 'zap', 'bolt', 'snappy'],
    label: 'Fast',
    literals: ['⚡'],
    particles: ['⚡', '✨', '💨', '⚡'],
  },
  {
    emoji: '💯',
    id: 'hundred',
    keywords: ['100', 'facts', 'real', 'perfect', 'nail', 'nailed'],
    label: '100',
    literals: ['💯'],
    particles: ['💯', '🔥', '✨', '💯'],
  },
  {
    emoji: '👀',
    id: 'eyes',
    keywords: ['eyes', 'look', 'check', 'watch', 'peek'],
    label: 'Eyes',
    literals: ['👀'],
    particles: ['👀', '✨', '👀', '🔍'],
  },
  {
    emoji: '😂',
    id: 'laugh',
    keywords: ['lol', 'lmao', 'haha', 'hehe'],
    label: 'Laugh',
    literals: ['😂', '🤣'],
    particles: ['😂', '🤣', '✨', '😂'],
  },
] as const;

/** One-tap quick emotes rendered inside the cursor chat composer. */
export const QUICK_EMOTES: ReadonlyArray<
  Readonly<{
    emoji: string;
    label: string;
    ruleId: string;
  }>
> = [
  { emoji: '🚀', label: 'Ship it', ruleId: 'ship' },
  { emoji: '🔥', label: 'Fire', ruleId: 'fire' },
  { emoji: '🎉', label: 'Party', ruleId: 'party' },
  { emoji: '👏', label: 'LGTM', ruleId: 'lgtm' },
] as const;

const utf8Encoder = new TextEncoder();

/** Returns the UTF-8 byte length of `value`. */
export const utf8ByteLength = (value: string): number =>
  utf8Encoder.encode(value).byteLength;

/**
 * Clamps `text` on Unicode code-point boundaries so its JSON-encoded UTF-8
 * byte length never exceeds `maxBytes`.
 */
export const clampTextToUtf8Bytes = (
  text: string,
  maxBytes: number
): string => {
  if (maxBytes <= 0 || text.length === 0) return '';
  if (utf8ByteLength(JSON.stringify(text)) <= maxBytes) return text;

  let result = '';

  for (const ch of text) {
    const candidate = result + ch;

    if (utf8ByteLength(JSON.stringify(candidate)) > maxBytes) {
      break;
    }
    result = candidate;
  }

  return result;
};

/** Looks up the emote particle palette for a primary burst emoji. */
export const resolveEmoteParticles = (emoji: string): readonly string[] => {
  for (const rule of EMOTE_BURST_RULES) {
    if (rule.emoji === emoji || rule.literals.includes(emoji)) {
      return rule.particles;
    }
  }

  return [emoji, '✨', emoji];
};

/** Finds the latest emote rule matched anywhere in `text` (for live badge preview). */
export const findPreviewEmote = (text: string): EmoteBurstRule | null => {
  if (!text) return null;

  let bestIndex = -1;
  let bestRule: EmoteBurstRule | null = null;
  const lower = text.toLowerCase();

  for (const rule of EMOTE_BURST_RULES) {
    for (const literal of rule.literals) {
      const idx = text.lastIndexOf(literal);

      if (idx > bestIndex) {
        bestIndex = idx;
        bestRule = rule;
      }
    }
    for (const keyword of rule.keywords) {
      const regex = new RegExp(`\\b${keyword}\\b`, 'g');
      let match = regex.exec(lower);

      while (match !== null) {
        if (match.index >= bestIndex) {
          bestIndex = match.index;
          bestRule = rule;
        }
        match = regex.exec(lower);
      }
    }
  }

  return bestRule;
};

/**
 * Detects the newest unconsumed emote trigger in `text`.
 *
 * Literal emoji trigger immediately on input. ASCII keywords trigger once the
 * word is terminated by whitespace/punctuation, or immediately when `isFinal`
 * is `true` (e.g. pressing Enter).
 */
export const detectEmoteTrigger = (
  text: string,
  consumedKeys: ReadonlySet<string>,
  isFinal = false
): EmoteBurstMatch | null => {
  if (!text) return null;

  const candidates: Array<{ index: number; match: EmoteBurstMatch }> = [];

  for (const rule of EMOTE_BURST_RULES) {
    for (const literal of rule.literals) {
      let fromIndex = 0;

      while (fromIndex < text.length) {
        const index = text.indexOf(literal, fromIndex);

        if (index === -1) break;
        const key = `lit:${rule.id}:${index}`;

        if (!consumedKeys.has(key)) {
          candidates.push({
            index,
            match: {
              emoji: rule.emoji,
              key,
              label: rule.label,
              particles: rule.particles,
              ruleId: rule.id,
            },
          });
        }
        fromIndex = index + literal.length;
      }
    }
  }

  const lower = text.toLowerCase();
  const wordRegex = /[a-z0-9]+/g;
  let wordMatch = wordRegex.exec(lower);

  while (wordMatch !== null) {
    const word = wordMatch[0];
    const start = wordMatch.index;
    const end = start + word.length;
    const terminated = isFinal || end < lower.length;

    if (terminated) {
      for (const rule of EMOTE_BURST_RULES) {
        if (!rule.keywords.includes(word)) continue;
        const key = `kw:${rule.id}:${start}`;

        if (!consumedKeys.has(key)) {
          candidates.push({
            index: start,
            match: {
              emoji: rule.emoji,
              key,
              label: rule.label,
              particles: rule.particles,
              ruleId: rule.id,
            },
          });
        }
      }
    }
    wordMatch = wordRegex.exec(lower);
  }

  if (candidates.length === 0) return null;

  candidates.sort((left, right) => right.index - left.index);

  return candidates[0]?.match ?? null;
};

/**
 * Serializes cursor chat state into compact `SyncPresenceMeta` guaranteed to
 * stay within `SYNC_MAX_PRESENCE_META_BYTES` (256 UTF-8 bytes).
 */
export const encodeCursorChatMeta = (
  state: CursorChatPresence
): SyncPresenceMeta => {
  const base: Record<string, unknown> = {
    cp: state.phase === 'sent' ? 's' : 't',
  };

  if (state.burstSeq > 0 && state.burstEmoji) {
    base.be = state.burstEmoji;
    base.bs = Math.max(0, Math.floor(state.burstSeq));
  }
  if (
    typeof state.boardX === 'number' &&
    Number.isFinite(state.boardX) &&
    typeof state.boardY === 'number' &&
    Number.isFinite(state.boardY)
  ) {
    base.bx = Math.round(state.boardX);
    base.by = Math.round(state.boardY);
  }

  const normalizedText = state.text.replace(/\s+/g, ' ');
  const fullCandidate: Record<string, unknown> = {
    ...base,
    cc: normalizedText,
  };

  if (
    utf8ByteLength(JSON.stringify(fullCandidate)) <=
    SYNC_MAX_PRESENCE_META_BYTES
  ) {
    return fullCandidate;
  }

  const overhead = utf8ByteLength(JSON.stringify({ ...base, cc: '' }));
  // `clampTextToUtf8Bytes` includes the surrounding JSON quotes (+2 bytes).
  const textBudget = Math.max(2, SYNC_MAX_PRESENCE_META_BYTES - overhead + 2);
  const clamped = clampTextToUtf8Bytes(normalizedText, textBudget);

  return {
    ...base,
    cc: clamped,
  };
};

/** Parses ephemeral cursor chat fields from a remote peer's `SyncPresenceMeta`. */
export const parseCursorChatMeta = (
  meta: SyncPresenceMeta | undefined
): CursorChatPresence | null => {
  if (!meta) return null;

  const hasText = typeof meta.cc === 'string';
  const hasPhase = meta.cp === 't' || meta.cp === 's';
  const hasBoard =
    typeof meta.bx === 'number' &&
    Number.isFinite(meta.bx) &&
    typeof meta.by === 'number' &&
    Number.isFinite(meta.by);
  const hasBurst =
    typeof meta.bs === 'number' &&
    Number.isSafeInteger(meta.bs) &&
    meta.bs > 0 &&
    typeof meta.be === 'string' &&
    meta.be.length > 0;

  if (!hasText && !hasPhase && !hasBoard && !hasBurst) {
    return null;
  }

  return {
    ...(hasBoard
      ? { boardX: meta.bx as number, boardY: meta.by as number }
      : {}),
    burstEmoji: hasBurst ? (meta.be as string) : null,
    burstSeq: hasBurst ? (meta.bs as number) : 0,
    phase: meta.cp === 's' ? 'sent' : 'typing',
    text: hasText ? (meta.cc as string) : '',
  };
};

const hashSeed = (seed: number): number => {
  let state = (seed | 0) + 0x6d_2b_79_f5;

  state = Math.imul(state ^ (state >>> 15), state | 1);
  state ^= state + Math.imul(state ^ (state >>> 7), state | 61);

  return ((state ^ (state >>> 14)) >>> 0) / 4_294_967_296;
};

/**
 * Generates a deterministic fountain of emoji particles centered at `(x, y)`.
 */
export const createEmoteParticles = ({
  count = 16,
  emoji,
  originX,
  originY,
  particles,
  seed,
}: Readonly<{
  count?: number;
  emoji: string;
  originX: number;
  originY: number;
  particles?: readonly string[];
  seed: number;
}>): readonly EmoteParticle[] => {
  const palette =
    particles && particles.length > 0
      ? particles
      : resolveEmoteParticles(emoji);
  const items: EmoteParticle[] = [];

  for (let i = 0; i < count; i += 1) {
    const r1 = hashSeed(seed * 97 + i * 13 + 1);
    const r2 = hashSeed(seed * 97 + i * 13 + 2);
    const r3 = hashSeed(seed * 97 + i * 13 + 3);
    const r4 = hashSeed(seed * 97 + i * 13 + 4);

    // Fountain cone centered upward (-90 deg) with natural horizontal spread.
    const spread =
      (i / Math.max(1, count - 1) - 0.5) * 1.35 + (r1 - 0.5) * 0.35;
    const angle = -Math.PI / 2 + spread;
    const speed = 155 + r2 * 185;
    const lifetimeMs = 900 + Math.round(r3 * 420);

    const baseScale = 0.78 + r2 * 0.44;

    items.push({
      ageMs: 0,
      baseScale,
      emoji: palette[i % palette.length] ?? emoji,
      id: `p-${seed}-${i}`,
      lifetimeMs,
      opacity: 1,
      rotation: (r4 - 0.5) * 28,
      rotationSpeed: (r1 - 0.5) * 220,
      scale: baseScale * 0.45,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 35,
      x: originX + (r3 - 0.5) * 12,
      y: originY + (r4 - 0.5) * 8,
    });
  }

  return items;
};

const PARTICLE_GRAVITY = 490;
const PARTICLE_DRAG = 0.985;

/** Advances all active emoji particles by `dtMs` and drops expired particles. */
export const stepEmoteParticles = (
  particles: readonly EmoteParticle[],
  dtMs: number
): readonly EmoteParticle[] => {
  if (particles.length === 0 || dtMs <= 0) return particles;

  const dtSec = Math.min(dtMs, 50) / 1000;
  const next: EmoteParticle[] = [];

  for (const particle of particles) {
    const ageMs = particle.ageMs + dtMs;

    if (ageMs >= particle.lifetimeMs) continue;

    const progress = ageMs / particle.lifetimeMs;
    const vx = particle.vx * PARTICLE_DRAG;
    const vy = particle.vy + PARTICLE_GRAVITY * dtSec;
    const x = particle.x + vx * dtSec;
    const y = particle.y + vy * dtSec;
    const rotation = particle.rotation + particle.rotationSpeed * dtSec;
    const popScale =
      progress < 0.16
        ? 0.45 + (progress / 0.16) * 0.7
        : 1.15 - ((progress - 0.16) / 0.84) * 0.35;
    const opacity =
      progress < 0.62 ? 1 : Math.max(0, 1 - (progress - 0.62) / 0.38);

    next.push({
      ...particle,
      ageMs,
      opacity,
      rotation,
      scale: particle.baseScale * popScale,
      vx,
      vy,
      x,
      y,
    });
  }

  return next;
};
