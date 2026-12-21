import {
  cloneValue,
  type Descendant,
  ElementApi,
  type ElementNode,
  NodeApi,
  TextApi,
  type Value,
} from 'platejs';
import { sha256HexSync } from 'platejs/ai/memory';

export type AuthorshipOrigin = 'ai' | 'pasted' | 'typed';
type ReplayAnomalyFlag = 'ai-block' | 'paste-burst';

type ProvenanceSpan = Readonly<{
  authorId: string;
  end: number;
  eventId: string;
  origin: AuthorshipOrigin;
  start: number;
}>;

export type DocumentProvenance = Readonly<
  Record<string, readonly ProvenanceSpan[]>
>;

export type ReplayEvent = Readonly<{
  authorId: string;
  chainHash: string;
  charDelta: number;
  documentHash: string;
  flag: ReplayAnomalyFlag | null;
  id: string;
  index: number;
  origin: AuthorshipOrigin;
  prevHash: string;
  provenance: DocumentProvenance;
  signature: string;
  summary: string;
  timestampMs: number;
  value: Value;
}>;

export type WritingReplaySession = Readonly<{
  authors: Readonly<Record<string, string>>;
  events: readonly ReplayEvent[];
  signingKey: string;
  signingKeyId: string;
}>;

export const PASTE_BURST_CHAR_THRESHOLD = 24;
export const GENESIS_HASH = '0'.repeat(64);
export const DEFAULT_SIGNING_KEY_ID = 'ed-auth-2026-hmac-sha256';
export const DEFAULT_SIGNING_KEY = 'writing-replay-demo-receipt-key-v1';

const AUTHOR_BY_ORIGIN: Record<AuthorshipOrigin, string> = {
  ai: 'ai',
  pasted: 'clipboard',
  typed: 'maya',
};

export const SEEDED_REPLAY_AUTHORS: Readonly<Record<string, string>> =
  Object.freeze({
    ai: 'AI Assistant',
    clipboard: 'External Paste',
    maya: 'Maya Lin',
  });

export const LIVE_AI_SAMPLE_CHUNKS: readonly string[] = [
  'Cryptographic authorship receipts bind each keystroke burst ',
  'to a verifiable hash chain, letting editors distinguish ',
  'deliberate human revision from one-click generation.',
];

export const LIVE_PASTE_SAMPLE_TEXT =
  'According to archival records, coastal trade leagues preserved independent legal registries across three political transitions.';

const UTF8 = new TextEncoder();

const hexToBytes = (hex: string) =>
  Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
    Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  );

/** Computes a synchronous FIPS 180-4 SHA-256 hex digest of a UTF-8 string. */
export const sha256Hex = (input: string): string => sha256HexSync(input);

/** Computes a synchronous RFC 2104 HMAC-SHA256 hex signature over Plate's SHA-256 primitive. */
export const hmacSha256Hex = (key: string, message: string): string => {
  const raw = UTF8.encode(key);
  const block = new Uint8Array(64);
  const msg = UTF8.encode(message);
  const inner = new Uint8Array(64 + msg.length);
  const outer = new Uint8Array(96);

  block.set(raw.length > 64 ? hexToBytes(sha256HexSync(raw)) : raw);
  for (let i = 0; i < 64; i += 1) {
    inner[i] = block[i] ^ 0x36;
    outer[i] = block[i] ^ 0x5c;
  }
  inner.set(msg, 64);
  outer.set(hexToBytes(sha256HexSync(inner)), 64);

  return sha256HexSync(outer);
};

type Leaf = Readonly<{ bk: string | null; pk: string; text: string }>;

const extractLeaves = (
  nodes: readonly Descendant[],
  pre = '',
  bid: string | null = null,
  out: Leaf[] = []
) => {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const pk = pre ? `${pre},${i}` : String(i);

    if (TextApi.isText(n)) {
      out.push({ bk: bid ? `${bid}:${i}` : null, pk, text: n.text });
    } else if (ElementApi.isElement(n)) {
      const nextId = typeof n.id === 'string' && n.id ? n.id : bid;

      extractLeaves(n.children, pk, nextId, out);
    }
  }

  return out;
};

const mergeSpans = (spans: readonly ProvenanceSpan[]) => {
  const out: ProvenanceSpan[] = [];

  for (const s of spans) {
    if (s.end <= s.start) continue;

    const p = out.at(-1);

    if (
      p?.end === s.start &&
      p.origin === s.origin &&
      p.authorId === s.authorId
    ) {
      out[out.length - 1] = { ...p, end: s.end, eventId: s.eventId };
    } else {
      out.push(s);
    }
  }

  return out;
};

const spliceSpans = (
  spans: readonly ProvenanceSpan[],
  a: string,
  b: string,
  meta: Pick<ProvenanceSpan, 'authorId' | 'eventId' | 'origin'>
) => {
  let pre = 0;
  const min = Math.min(a.length, b.length);

  while (pre < min && a[pre] === b[pre]) pre += 1;

  let aEnd = a.length;
  let bEnd = b.length;

  while (aEnd > pre && bEnd > pre && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const ins = bEnd - pre;
  const shift = ins - (aEnd - pre);
  const out: ProvenanceSpan[] = [];
  let inserted = ins === 0;

  for (const s of spans) {
    if (s.end <= pre) {
      out.push(s);
      continue;
    }
    if (s.start < pre) out.push({ ...s, end: pre });
    if (!inserted) {
      out.push({ ...meta, end: pre + ins, start: pre });
      inserted = true;
    }
    if (s.end > aEnd) {
      out.push({
        ...s,
        end: s.end + shift,
        start: Math.max(s.start, aEnd) + shift,
      });
    }
  }

  if (!inserted) out.push({ ...meta, end: pre + ins, start: pre });

  return mergeSpans(out);
};

/** Advances per-leaf character provenance across edits, splits, pastes, and AI inserts. */
export const advanceProvenance = (input: {
  readonly authorId: string;
  readonly eventId: string;
  readonly nextValue: Value;
  readonly origin: AuthorshipOrigin;
  readonly prevProvenance: DocumentProvenance;
  readonly prevValue: Value;
}) => {
  const prevLeaves = extractLeaves(input.prevValue);
  const nextLeaves = extractLeaves(input.nextValue);
  const byPath = new Map<string, Leaf>();
  const byBlock = new Map<string, Leaf>();
  let prevTotal = 0;

  for (const l of prevLeaves) {
    prevTotal += l.text.length;
    byPath.set(l.pk, l);
    if (l.bk) byBlock.set(l.bk, l);
  }

  const meta = {
    authorId: input.authorId,
    eventId: input.eventId,
    origin: input.origin,
  };
  const provenance: Record<string, readonly ProvenanceSpan[]> = {};
  let nextTotal = 0;

  for (let i = 0; i < nextLeaves.length; i += 1) {
    const l = nextLeaves[i];

    nextTotal += l.text.length;

    const pMatch = byPath.get(l.pk);
    const sameBlock = !pMatch?.bk || !l.bk || pMatch.bk === l.bk;
    const prev =
      (l.bk ? byBlock.get(l.bk) : undefined) ??
      (sameBlock ? pMatch : undefined);

    if (prev) {
      const prior = input.prevProvenance[prev.pk] ?? [];

      provenance[l.pk] =
        prev.text === l.text
          ? prior
          : spliceSpans(prior, prev.text, l.text, meta);
      continue;
    }

    const sib = nextLeaves[i - 1];
    const sibPrev =
      sib && ((sib.bk ? byBlock.get(sib.bk) : undefined) ?? byPath.get(sib.pk));

    if (sib && sibPrev && l.text && sibPrev.text === sib.text + l.text) {
      const off = sib.text.length;

      provenance[l.pk] = mergeSpans(
        (input.prevProvenance[sibPrev.pk] ?? []).map((s) => ({
          ...s,
          end: Math.min(s.end, sibPrev.text.length) - off,
          start: Math.max(s.start, off) - off,
        }))
      );
      continue;
    }

    provenance[l.pk] = l.text.length
      ? [{ ...meta, end: l.text.length, start: 0 }]
      : [];
  }

  return {
    charDelta: nextTotal - prevTotal,
    provenance: provenance as DocumentProvenance,
  };
};

/** Classifies a live editor commit into typed, pasted, or AI provenance. */
export const classifyLiveEdit = ({
  charDelta,
  explicitOrigin,
  isPaste,
}: {
  readonly charDelta: number;
  readonly explicitOrigin?: AuthorshipOrigin | null;
  readonly isPaste?: boolean;
}): {
  readonly flag: ReplayAnomalyFlag | null;
  readonly origin: AuthorshipOrigin;
} => {
  if (explicitOrigin === 'ai') {
    return { flag: charDelta >= 20 ? 'ai-block' : null, origin: 'ai' };
  }
  if (
    explicitOrigin === 'pasted' ||
    isPaste ||
    charDelta >= PASTE_BURST_CHAR_THRESHOLD
  ) {
    return {
      flag: charDelta >= PASTE_BURST_CHAR_THRESHOLD ? 'paste-burst' : null,
      origin: 'pasted',
    };
  }

  return { flag: null, origin: 'typed' };
};

/** Sums character counts and percentages across typed, pasted, and AI spans. */
export const computeAuthorshipBreakdown = (provenance: DocumentProvenance) => {
  const c = { ai: 0, pasted: 0, typed: 0 };

  for (const spans of Object.values(provenance)) {
    for (const s of spans) c[s.origin] += Math.max(0, s.end - s.start);
  }

  const totalChars = c.typed + c.pasted + c.ai;
  const pct = (n: number) =>
    totalChars ? Math.round((n / totalChars) * 100) : 0;
  const typedPercent = pct(c.typed);
  const pastedPercent = pct(c.pasted);

  return {
    aiChars: c.ai,
    aiPercent: totalChars ? Math.max(0, 100 - typedPercent - pastedPercent) : 0,
    pastedChars: c.pasted,
    pastedPercent,
    totalChars,
    typedChars: c.typed,
    typedPercent,
  };
};

/** Computes a deterministic SHA-256 digest of a document value's structure and text. */
export const hashDocumentValue = (value: Value): string =>
  sha256Hex(JSON.stringify(value));

const chainHashOf = (
  f: Pick<
    ReplayEvent,
    | 'authorId'
    | 'charDelta'
    | 'documentHash'
    | 'index'
    | 'origin'
    | 'prevHash'
    | 'timestampMs'
  >
) =>
  sha256Hex(
    JSON.stringify([
      f.index,
      f.timestampMs,
      f.authorId,
      f.origin,
      f.charDelta,
      f.prevHash,
      f.documentHash,
    ])
  );

const defaultSummary = (origin: AuthorshipOrigin, delta: number) =>
  origin === 'pasted'
    ? `Pasted +${Math.max(0, delta)} chars`
    : origin === 'ai'
      ? `AI generated +${Math.max(0, delta)} chars`
      : delta < 0
        ? `Revised (${delta} chars)`
        : `Typed +${delta} chars`;

/** Appends a cryptographically chained and HMAC-signed frame to a timeline. */
export const appendReplayEvent = (
  events: readonly ReplayEvent[],
  input: Readonly<{
    authorId: string;
    flag?: ReplayAnomalyFlag | null;
    origin: AuthorshipOrigin;
    signingKey: string;
    summary?: string;
    timestampMs: number;
    value: Value;
  }>
): readonly ReplayEvent[] => {
  const prev = events.at(-1);
  const index = events.length;
  const id = `ev-${String(index + 1).padStart(3, '0')}`;
  const value = cloneValue(input.value);
  const { charDelta, provenance } = advanceProvenance({
    authorId: input.authorId,
    eventId: id,
    nextValue: value,
    origin: input.origin,
    prevProvenance: prev?.provenance ?? {},
    prevValue: prev?.value ?? [],
  });
  const base = {
    authorId: input.authorId,
    charDelta,
    documentHash: hashDocumentValue(value),
    index,
    origin: input.origin,
    prevHash: prev?.chainHash ?? GENESIS_HASH,
    timestampMs: input.timestampMs,
  };
  const chainHash = chainHashOf(base);

  return [
    ...events,
    {
      ...base,
      chainHash,
      flag: input.flag ?? null,
      id,
      provenance,
      signature: hmacSha256Hex(input.signingKey, chainHash),
      summary: input.summary ?? defaultSummary(input.origin, charDelta),
      value,
    },
  ];
};

/** Records a live Plate commit into the signed timeline, or returns null when unchanged. */
export const recordLiveCommit = (
  events: readonly ReplayEvent[],
  after: Value,
  before: Value,
  signingKey: string,
  explicitOrigin: AuthorshipOrigin | null,
  isDomPaste: boolean,
  summary?: string
): readonly ReplayEvent[] | null => {
  const prev = events.at(-1);
  const nextValue = cloneValue(after);

  if (prev && prev.documentHash === hashDocumentValue(nextValue)) return null;

  const { flag, origin } = classifyLiveEdit({
    charDelta: NodeApi.string(after).length - NodeApi.string(before).length,
    explicitOrigin,
    isPaste: isDomPaste || explicitOrigin === 'pasted',
  });

  return appendReplayEvent(events, {
    authorId: AUTHOR_BY_ORIGIN[origin],
    flag,
    origin,
    signingKey,
    summary,
    timestampMs: (prev?.timestampMs ?? 0) + 1800,
    value: nextValue,
  });
};

/** Verifies every document digest, chain link, and HMAC signature in order. */
export const verifyReplayChain = (
  events: readonly ReplayEvent[],
  signingKey: string
) => {
  let prevHash = GENESIS_HASH;

  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    const docHash = hashDocumentValue(e.value);
    const mismatch = (
      [
        ['prev-hash-broken', prevHash, e.prevHash],
        ['document-tampered', docHash, e.documentHash],
        [
          'hash-mismatch',
          chainHashOf({ ...e, documentHash: docHash }),
          e.chainHash,
        ],
        [
          'signature-mismatch',
          hmacSha256Hex(signingKey, e.chainHash),
          e.signature,
        ],
      ] as const
    ).find(([, exp, found]) => found !== exp);

    if (mismatch) {
      return {
        brokenAtIndex: i,
        checkedCount: i + 1,
        expectedHash: mismatch[1],
        foundHash: mismatch[2],
        reason: mismatch[0],
        status: 'tampered' as const,
      };
    }

    prevHash = e.chainHash;
  }

  return {
    checkedCount: events.length,
    rootHash: events.at(-1)?.chainHash ?? GENESIS_HASH,
    status: 'verified' as const,
  };
};

/** Forges one event's provenance to `'typed'` without re-signing so verification fails. */
export const forgeEventOriginForTamperTest = (
  events: readonly ReplayEvent[],
  targetIndex: number
): readonly ReplayEvent[] =>
  events.map((e, i) =>
    i === targetIndex
      ? {
          ...e,
          flag: null,
          origin: 'typed',
          summary: `${e.summary} (forged as typed)`,
        }
      : e
  );

export const formatReplayClock = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));

  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
};

export const formatShortHash = (hash: string): string =>
  hash.length > 14 ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : hash;

type EssayKey = 'h1' | 'p1' | 'p2' | 'p3' | 'p4';

const ESSAY_KEYS: readonly EssayKey[] = ['h1', 'p1', 'p2', 'p3', 'p4'];
const P2_PASTE =
  'Urban historians note that municipal guilds, harbor charters, and merchant courts operate independently of dynastic succession.';
const P2_REWRITE = [
  'operate  dynastic',
  'operate apart from dynastic',
] as const;
const P2_TAIL = [
  'dynastic succession.',
  'dynastic succession, so Alexandria outlasted four rulers.',
] as const;
const P3_A = 'In modern publishing and education, ';
const P3_B = 'transparent revision trails matter for the same reason: ';
const P3_C = 'durable trust comes from seeing how ideas were built.';

const SEEDED_SCRIPT: ReadonlyArray<
  readonly [number, EssayKey, string | readonly [string, string], string]
> = [
  [0, 'h1', 'Why Cities', 'Started essay title'],
  [2400, 'h1', ' Outlive Empires', 'Completed essay title'],
  [6200, 'p1', 'Empires collapse ', 'Typed opening subject'],
  [10_100, 'p1', 'when trade routes shift, ', 'Typed trade routes clause'],
  [15_400, 'p1', 'yet port cities ', 'Drafted port cities claim'],
  [20_200, 'p1', 'keep surviving after ', 'Typed first verb draft'],
  [24_900, 'p1', ['surviving after ', ''], 'Backspaced weak verb'],
  [31_400, 'p1', 'reinventing themselves ', 'Rewrote with sharper verb'],
  [37_800, 'p1', 'long after ', 'Typed imperial borders phrase'],
  [43_600, 'p1', 'imperial borders dissolve.', 'Finished opening thesis'],
  [74_000, 'p2', P2_PASTE, 'Clipboard paste burst (+127 chars in 14ms)'],
  [86_400, 'p2', ['independently of', ''], 'Trimmed pasted wording'],
  [93_200, 'p2', P2_REWRITE, 'Rewrote pasted phrase by hand'],
  [104_000, 'p2', P2_TAIL, 'Added human example clause'],
  [138_000, 'p3', P3_A, 'AI Assistant started drafting paragraph'],
  [139_100, 'p3', P3_B, 'AI Assistant streamed rationale'],
  [140_300, 'p3', P3_C, 'AI Assistant finished block (+143 chars)'],
  [166_000, 'p4', 'A finished page ', 'Started closing sentence'],
  [172_200, 'p4', 'hides its origin; ', 'Drafted contrast clause'],
  [178_500, 'p4', 'a signed timeline proves ', 'Typed timeline claim'],
  [184_000, 'p4', 'who wrote every word.', 'Completed signed essay'],
];

/** Builds the deterministic seeded EdTech essay replay session over the live chain engine. */
export const createSeededWritingReplaySession = (
  options?: Readonly<{ signingKey?: string; signingKeyId?: string }>
): WritingReplaySession => {
  const signingKey = options?.signingKey ?? DEFAULT_SIGNING_KEY;
  const signingKeyId = options?.signingKeyId ?? DEFAULT_SIGNING_KEY_ID;
  const blocks: Partial<Record<EssayKey, string>> = {};
  let events: readonly ReplayEvent[] = [];

  for (const [ts, key, delta, summary] of SEEDED_SCRIPT) {
    const prev = blocks[key] ?? '';

    blocks[key] =
      typeof delta === 'string'
        ? prev + delta
        : prev.replace(delta[0], delta[1]);

    const origin: AuthorshipOrigin =
      key === 'p3' ? 'ai' : ts === 74_000 ? 'pasted' : 'typed';
    const value: ElementNode[] = [];

    for (const k of ESSAY_KEYS) {
      const text = blocks[k];

      if (text === undefined) continue;
      value.push(
        k === 'h1'
          ? { children: [{ text }], id: 'replay-h1', level: 2, type: 'heading' }
          : { children: [{ text }], id: `replay-${k}`, type: 'paragraph' }
      );
    }

    events = appendReplayEvent(events, {
      authorId: AUTHOR_BY_ORIGIN[origin],
      flag:
        origin === 'pasted'
          ? 'paste-burst'
          : origin === 'ai'
            ? 'ai-block'
            : null,
      origin,
      signingKey,
      summary,
      timestampMs: ts,
      value,
    });
  }

  return { authors: SEEDED_REPLAY_AUTHORS, events, signingKey, signingKeyId };
};
