import {
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type TextNode,
} from 'platejs';
import { sha256HexSync } from 'platejs/agent/memory';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;
const nodesText = (nodes: readonly NodeJSON[]): string =>
  nodes.map(nodeText).join('');

export type AuthorshipOrigin = 'ai' | 'pasted' | 'typed';

type SpanSource = Readonly<{
  authorId: string;
  eventId: string;
  origin: AuthorshipOrigin;
}>;

type ProvenanceSpan = SpanSource & Readonly<{ end: number; start: number }>;

/** Authorship spans keyed by the comma-joined path of each text node. */
export type DocumentProvenance = Readonly<
  Record<string, readonly ProvenanceSpan[]>
>;

type SignedFields = Readonly<{
  authorId: string;
  charDelta: number;
  documentHash: string;
  index: number;
  origin: AuthorshipOrigin;
  prevHash: string;
  timestampMs: number;
}>;

export type ReplayEvent = SignedFields &
  Readonly<{
    chainHash: string;
    flag: 'ai-block' | 'paste-burst' | null;
    id: string;
    provenance: DocumentProvenance;
    signature: string;
    summary: string;
    value: readonly NodeJSON[];
  }>;

export type ReplayVerification = ReturnType<typeof verifyReplayChain>;

const AUTHOR_BY_ORIGIN: Readonly<Record<AuthorshipOrigin, string>> = {
  ai: 'ai',
  pasted: 'clipboard',
  typed: 'maya',
};

const AI_BLOCK_CHARS = 20;
const PASTE_BURST_CHARS = 24;
const GENESIS_HASH = '0'.repeat(64);
const UTF8 = new TextEncoder();

const hexToBytes = (hex: string) =>
  Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
    Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  );

/** Computes a synchronous RFC 2104 HMAC-SHA256 hex signature. */
export const hmacSha256Hex = (key: string, message: string) => {
  const raw = UTF8.encode(key);
  const block = new Uint8Array(64);

  block.set(raw.length > 64 ? hexToBytes(sha256HexSync(raw)) : raw);

  const digest = (mask: number, bytes: Uint8Array) =>
    sha256HexSync(
      Uint8Array.from([...block.map((byte) => byte ^ mask), ...bytes])
    );

  return digest(0x5c, hexToBytes(digest(0x36, UTF8.encode(message))));
};

type TextBlock = Readonly<{
  leaves: ReadonlyArray<Readonly<{ path: string; text: string }>>;
  text: string;
}>;

function* walkTextLeaves(
  nodes: readonly NodeJSON[],
  parent: ElementNode | null = null,
  prefix: readonly number[] = []
): Generator<readonly [TextNode, readonly number[], ElementNode | null]> {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];
    if (isElementNode(node)) {
      yield* walkTextLeaves(node.children, node, path);
    } else {
      yield [node, path, parent];
    }
  }
}

/** Groups text nodes by block, so formatting a word never splits its history. */
const collectBlocks = (value: readonly NodeJSON[]) => {
  const blocks = new Map<string, TextBlock>();

  for (const [{ text }, path, parent] of walkTextLeaves(value)) {
    const key = String(parent?.id ?? path.slice(0, -1));
    const block = blocks.get(key) ?? { leaves: [], text: '' };

    blocks.set(key, {
      leaves: [...block.leaves, { path: path.join(','), text }],
      text: block.text + text,
    });
  }

  return blocks;
};

const repeat = (source: SpanSource, length: number) =>
  Array.from({ length }, () => source);

/** Replaces the changed middle of a text, keeping the source of every surviving character. */
const spliceSources = (
  sources: readonly SpanSource[],
  before: string,
  after: string,
  source: SpanSource
) => {
  const shared = Math.min(before.length, after.length);
  let start = 0;
  let tail = 0;

  while (start < shared && before[start] === after[start]) start += 1;
  while (
    tail < shared - start &&
    before.at(-1 - tail) === after.at(-1 - tail)
  ) {
    tail += 1;
  }

  return [
    ...sources.slice(0, start),
    ...repeat(source, after.length - tail - start),
    ...sources.slice(before.length - tail),
  ];
};

const toSpans = (sources: readonly SpanSource[]) => {
  const spans: ProvenanceSpan[] = [];

  for (const [start, { authorId, eventId, origin }] of sources.entries()) {
    const last = spans.at(-1);
    const end = start + 1;

    if (last?.origin === origin && last.authorId === authorId) {
      spans[spans.length - 1] = { ...last, end, eventId };
    } else {
      spans.push({ authorId, end, eventId, origin, start });
    }
  }

  return spans;
};

/** Carries each character's source across edits, splits, pastes, and AI inserts. */
export const advanceProvenance = ({
  nextValue,
  prevProvenance,
  prevValue,
  ...source
}: SpanSource &
  Readonly<{
    nextValue: readonly NodeJSON[];
    prevProvenance: DocumentProvenance;
    prevValue: readonly NodeJSON[];
  }>): DocumentProvenance => {
  const prevBlocks = collectBlocks(prevValue);
  const sourcesOf = (block?: TextBlock) =>
    (block?.leaves ?? [])
      .flatMap(({ path }) => prevProvenance[path] ?? [])
      .flatMap((span) => repeat(span, span.end - span.start));
  const provenance: Record<string, readonly ProvenanceSpan[]> = {};
  let above: { before?: TextBlock; text: string } = { text: '' };

  for (const [key, { leaves, text }] of collectBlocks(nextValue)) {
    const before = prevBlocks.get(key);
    const isSplitTail = !before && above.before?.text === above.text + text;
    const sources = isSplitTail
      ? sourcesOf(above.before).slice(above.text.length)
      : spliceSources(sourcesOf(before), before?.text ?? '', text, source);
    let offset = 0;

    for (const leaf of leaves) {
      const end = offset + leaf.text.length;

      provenance[leaf.path] = toSpans(sources.slice(offset, end));
      offset = end;
    }
    above = { before, text };
  }

  return provenance;
};

/** Classifies a live commit. An untagged burst counts as pasted, because nobody types that fast. */
export const classifyLiveEdit = ({
  charDelta,
  explicitOrigin,
}: Readonly<{
  charDelta: number;
  explicitOrigin?: AuthorshipOrigin;
}>): Pick<ReplayEvent, 'flag' | 'origin'> => {
  const burst = charDelta >= PASTE_BURST_CHARS;
  const origin = explicitOrigin ?? (burst ? 'pasted' : 'typed');

  if (origin === 'ai' && charDelta >= AI_BLOCK_CHARS) {
    return { flag: 'ai-block', origin };
  }

  return { flag: burst && origin === 'pasted' ? 'paste-burst' : null, origin };
};

/** Sums character counts and percentages across typed, pasted, and AI spans. */
export const computeAuthorshipBreakdown = (provenance: DocumentProvenance) => {
  const chars = { ai: 0, pasted: 0, typed: 0 };

  for (const span of Object.values(provenance).flat()) {
    chars[span.origin] += span.end - span.start;
  }

  const total = chars.ai + chars.pasted + chars.typed;
  const percent = (count: number) =>
    total ? Math.round((count / total) * 100) : 0;
  const pasted = percent(chars.pasted);
  const typed = percent(chars.typed);
  const ai = total ? Math.max(0, 100 - pasted - typed) : 0;

  return { chars, percents: { ai, pasted, typed } };
};

/** Computes a deterministic SHA-256 digest of a document value's structure and text. */
export const hashDocumentValue = (value: readonly NodeJSON[]) =>
  sha256HexSync(JSON.stringify(value));

const chainHashOf = (fields: SignedFields) =>
  sha256HexSync(
    JSON.stringify([
      fields.index,
      fields.timestampMs,
      fields.authorId,
      fields.origin,
      fields.charDelta,
      fields.prevHash,
      fields.documentHash,
    ])
  );

/** Appends a hash-chained, HMAC-signed commit. An omitted origin is classified from its size. */
export const appendReplayEvent = (
  events: readonly ReplayEvent[],
  input: Readonly<{
    authorId?: string;
    origin?: AuthorshipOrigin;
    signingKey: string;
    summary?: string;
    timestampMs?: number;
    value: readonly NodeJSON[];
  }>
): readonly ReplayEvent[] => {
  const prev = events.at(-1);
  const index = events.length;
  const id = `ev-${String(index + 1).padStart(3, '0')}`;
  const value = structuredClone(input.value);
  const prevValue = prev?.value ?? [];
  const charDelta = nodesText(value).length - nodesText(prevValue).length;
  const { flag, origin } = classifyLiveEdit({
    charDelta,
    explicitOrigin: input.origin,
  });
  const authorId = input.authorId ?? AUTHOR_BY_ORIGIN[origin];
  const fields = {
    authorId,
    charDelta,
    documentHash: hashDocumentValue(value),
    index,
    origin,
    prevHash: prev?.chainHash ?? GENESIS_HASH,
    timestampMs: input.timestampMs ?? (prev?.timestampMs ?? 0) + 1800,
  };
  const chainHash = chainHashOf(fields);

  return [
    ...events,
    {
      ...fields,
      chainHash,
      flag,
      id,
      provenance: advanceProvenance({
        authorId,
        eventId: id,
        nextValue: value,
        origin,
        prevProvenance: prev?.provenance ?? {},
        prevValue,
      }),
      signature: hmacSha256Hex(input.signingKey, chainHash),
      summary: input.summary ?? `${charDelta < 0 ? '' : '+'}${charDelta} chars`,
      value,
    },
  ];
};

/** Verifies every document digest, chain link, and HMAC signature in order. */
export const verifyReplayChain = (
  events: readonly ReplayEvent[],
  signingKey: string
) => {
  let prevHash = GENESIS_HASH;

  for (const [brokenAtIndex, event] of events.entries()) {
    const documentHash = hashDocumentValue(event.value);
    const chainHash = chainHashOf({ ...event, documentHash });
    const signature = hmacSha256Hex(signingKey, event.chainHash);
    const mismatch = (
      [
        ['prev-hash-broken', prevHash, event.prevHash],
        ['document-tampered', documentHash, event.documentHash],
        ['hash-mismatch', chainHash, event.chainHash],
        ['signature-mismatch', signature, event.signature],
      ] as const
    ).find(([, computed, signed]) => computed !== signed);

    if (mismatch) {
      const [reason, computedHash, signedHash] = mismatch;

      return {
        brokenAtIndex,
        computedHash,
        reason,
        signedHash,
        status: 'tampered' as const,
      };
    }

    prevHash = event.chainHash;
  }

  return {
    checkedCount: events.length,
    computedHash: prevHash,
    signedHash: prevHash,
    status: 'verified' as const,
  };
};

/** Relabels one commit as human typing without re-signing it, which breaks the chain there. */
export const relabelAsTyped = (
  events: readonly ReplayEvent[],
  targetIndex: number | null
): readonly ReplayEvent[] =>
  events.map((event, i) =>
    i === targetIndex ? { ...event, flag: null, origin: 'typed' } : event
  );
