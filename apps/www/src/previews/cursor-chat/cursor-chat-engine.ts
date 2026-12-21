import {
  SYNC_MAX_PRESENCE_META_BYTES,
  type SyncPresenceMeta,
} from 'platejs/sync';

export type CursorChatPhase = 'sent' | 'typing';
export type CursorChatPresence = Readonly<{
  burstEmoji: string | null;
  burstSeq: number;
  phase: CursorChatPhase;
  text: string;
}>;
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

export const CURSOR_CHAT_SENT_TTL_MS = 4800;
export const CURSOR_CHAT_MAX_CHARS = 88;

export const EMOTE_BURST_RULES = [
  'ship|🚀|Ship it|ship shipit launch deploy rocket live|🚀 🛸|🚀 ✨ 🚀 💨 ⭐',
  'fire|🔥|Fire|fire lit cooking cook hot flame|🔥|🔥 ✨ 🔥 💥 ⚡',
  'party|🎉|Party|party yay woohoo confetti celebrate tada|🎉 🥳 🎊|🎉 🥳 ✨ 🎊 🎈',
  'lgtm|👏|LGTM|lgtm nice clap bravo approved gg|👏 🙌 👍|👏 🙌 ✨ 👍 💚',
  'love|❤️|Love|love heart awesome amazing perf|❤️ 💖 😍 💜|❤️ 💖 ✨ 💜 💫',
  'sparkles|✨|Clean|magic sparkle sparkles clean crisp|✨ 🪄 ⭐|✨ ⭐ 💫 🪄',
  'fast|⚡|Fast|fast instant speed zap bolt snappy|⚡|⚡ ✨ 💨 ⚡',
  'hundred|💯|100|100 facts real perfect nail nailed|💯|💯 🔥 ✨ 💯',
  'eyes|👀|Eyes|eyes look check watch peek|👀|👀 ✨ 👀 🔍',
  'laugh|😂|Laugh|lol lmao haha hehe|😂 🤣|😂 🤣 ✨ 😂',
].map((spec) => {
  const [id, emoji, label, kw, lit, p] = spec.split('|');
  return {
    emoji,
    id,
    keywords: kw.split(' '),
    label,
    literals: lit.split(' '),
    particles: p.split(' '),
  };
});

type EmoteRule = (typeof EMOTE_BURST_RULES)[number];
const KW_MAP = new Map<string, EmoteRule>();
const LIT_MAP = new Map<string, EmoteRule>();
for (const rule of EMOTE_BURST_RULES) {
  for (const k of rule.keywords) KW_MAP.set(k, rule);
  for (const l of [...rule.literals, rule.emoji]) LIT_MAP.set(l, rule);
}

const enc = new TextEncoder();
export const utf8ByteLength = (v: string) => enc.encode(v).byteLength;

export const clampTextToUtf8Bytes = (text: string, maxBytes: number) => {
  if (maxBytes <= 0 || !text) return '';
  if (utf8ByteLength(JSON.stringify(text)) <= maxBytes) return text;
  let out = '';
  for (const ch of text) {
    if (utf8ByteLength(JSON.stringify(out + ch)) > maxBytes) break;
    out += ch;
  }
  return out;
};

export const resolveEmoteParticles = (emoji: string): readonly string[] =>
  LIT_MAP.get(emoji)?.particles ?? [emoji, '✨', emoji];

type EmoteMatch = Readonly<{
  emoji: string;
  key: string;
  particles: readonly string[];
  ruleId: string;
}>;

export const detectEmoteTrigger = (
  text: string,
  consumed?: ReadonlySet<string>,
  isFinal = false
): EmoteMatch | null => {
  if (!text) return null;
  let bestIdx = -1;
  let best: EmoteMatch | null = null;
  const pick = (idx: number, key: string, r: EmoteRule) => {
    if (!consumed?.has(key) && idx >= bestIdx) {
      bestIdx = idx;
      best = { emoji: r.emoji, key, particles: r.particles, ruleId: r.id };
    }
  };
  for (const [lit, r] of LIT_MAP) {
    for (
      let i = text.indexOf(lit);
      i >= 0;
      i = text.indexOf(lit, i + lit.length)
    ) {
      pick(i, `lit:${r.id}:${i}`, r);
    }
  }
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]+/g)) {
    const r = KW_MAP.get(m[0]);
    if (r && (isFinal || m.index + m[0].length < lower.length)) {
      pick(m.index, `kw:${r.id}:${m.index}`, r);
    }
  }
  return best;
};

export const findPreviewEmote = (text: string) => {
  const id = detectEmoteTrigger(text, undefined, true)?.ruleId;
  return id ? (EMOTE_BURST_RULES.find((r) => r.id === id) ?? null) : null;
};

export const encodeCursorChatMeta = (
  s: CursorChatPresence
): SyncPresenceMeta => {
  const base: Record<string, unknown> = {
    cp: s.phase === 'sent' ? 's' : 't',
    ...(s.burstSeq > 0 && s.burstEmoji
      ? { be: s.burstEmoji, bs: Math.max(0, Math.floor(s.burstSeq)) }
      : {}),
  };
  const cc = s.text.replace(/\s+/g, ' ');
  const full = { ...base, cc };
  if (utf8ByteLength(JSON.stringify(full)) <= SYNC_MAX_PRESENCE_META_BYTES) {
    return full;
  }
  const budget = Math.max(
    2,
    SYNC_MAX_PRESENCE_META_BYTES -
      utf8ByteLength(JSON.stringify({ ...base, cc: '' })) +
      2
  );
  return { ...base, cc: clampTextToUtf8Bytes(cc, budget) };
};

export const parseCursorChatMeta = (
  meta: SyncPresenceMeta | undefined
): CursorChatPresence | null => {
  if (!meta) return null;
  const text = typeof meta.cc === 'string' ? meta.cc : null;
  const burst =
    typeof meta.bs === 'number' &&
    Number.isSafeInteger(meta.bs) &&
    meta.bs > 0 &&
    typeof meta.be === 'string' &&
    meta.be.length > 0;
  return text !== null || meta.cp === 't' || meta.cp === 's' || burst
    ? {
        burstEmoji: burst ? (meta.be as string) : null,
        burstSeq: burst ? (meta.bs as number) : 0,
        phase: meta.cp === 's' ? 'sent' : 'typing',
        text: text ?? '',
      }
    : null;
};

const hashSeed = (seed: number) => {
  let s = (seed | 0) + 0x6d_2b_79_f5;
  s = Math.imul(s ^ (s >>> 15), s | 1);
  s ^= s + Math.imul(s ^ (s >>> 7), s | 61);
  return ((s ^ (s >>> 14)) >>> 0) / 4_294_967_296;
};

export const createEmoteParticles = ({
  count = 6,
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
  const pal = particles?.length ? particles : resolveEmoteParticles(emoji);
  return Array.from({ length: count }, (_, i) => {
    const r = (k: number) => hashSeed(seed * 97 + i * 13 + k);
    const [r1, r2, r3, r4] = [r(1), r(2), r(3), r(4)];
    const a =
      -Math.PI * 0.26 +
      (i / Math.max(1, count - 1) - 0.5) * 0.95 +
      (r1 - 0.5) * 0.08;
    const spd = 82 + (i % 2) * 38 + r2 * 28;
    const rad = 6 + (i % 2) * 10;
    const baseScale = 0.78 + r2 * 0.22;
    return {
      ageMs: 0,
      baseScale,
      emoji: pal[i % pal.length] ?? emoji,
      id: `p-${seed}-${i}`,
      lifetimeMs: 600 + Math.round(r3 * 160),
      opacity: 1,
      rotation: (r4 - 0.5) * 20,
      rotationSpeed: (r1 - 0.5) * 140,
      scale: baseScale * 0.45,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd - 10,
      x: originX + Math.cos(a) * rad,
      y: originY + Math.sin(a) * rad,
    };
  });
};

export const stepEmoteParticles = (
  particles: readonly EmoteParticle[],
  dtMs: number
): readonly EmoteParticle[] => {
  if (!particles.length || dtMs <= 0) return particles;
  const dt = Math.min(dtMs, 50) / 1000;
  return particles.flatMap((p) => {
    const ageMs = p.ageMs + dtMs;
    if (ageMs >= p.lifetimeMs) return [];
    const t = ageMs / p.lifetimeMs;
    const vx = p.vx * 0.985;
    const vy = p.vy + 490 * dt;
    const pop =
      t < 0.16 ? 0.45 + (t / 0.16) * 0.7 : 1.15 - ((t - 0.16) / 0.84) * 0.35;
    return [
      {
        ...p,
        ageMs,
        opacity: t < 0.62 ? 1 : Math.max(0, 1 - (t - 0.62) / 0.38),
        rotation: p.rotation + p.rotationSpeed * dt,
        scale: p.baseScale * pop,
        vx,
        vy,
        x: p.x + vx * dt,
        y: p.y + vy * dt,
      },
    ];
  });
};
