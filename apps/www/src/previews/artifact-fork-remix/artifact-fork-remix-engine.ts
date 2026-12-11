export type ForkBlockKind = 'heading' | 'note' | 'paragraph';

/** One top-level block of a forkable artifact. `internal` blocks never leave the author. */
export type ForkBlock = Readonly<{
  id: string;
  internal?: boolean;
  kind: ForkBlockKind;
  text: string;
}>;

export type ForkRevision = Readonly<{
  authorId: string;
  blocks: readonly ForkBlock[];
  id: string;
  /** Short scrubber label such as `v3`. */
  label: string;
  parentId: string | null;
  /** What changed, such as `SLA tightened`. */
  summary: string;
}>;

/** The portable part of a revision that a `#fork=` link carries. */
export type ForkSnapshot = Readonly<{
  blocks: readonly ForkBlock[];
  label: string;
  title: string;
  v: 1;
}>;

export type WordDiffSpan = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

export type WordHunk = Readonly<{
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
}>;

export type BlockDiff = Readonly<{
  block: ForkBlock;
  /** Hunks in offsets of the base block's text; empty for added and removed blocks. */
  hunks: readonly WordHunk[];
  status: 'added' | 'changed' | 'equal' | 'removed';
}>;

export type RevisionDiff = Readonly<{
  added: number;
  blocks: readonly BlockDiff[];
  removed: number;
}>;

export type SharedProjection = Readonly<{
  blocks: readonly ForkBlock[];
  /** UTF-8 bytes of internal text left in the projection. */
  internalBytes: number;
  strippedCount: number;
}>;

export const ARTIFACT_TITLE = 'Q3 Launch Brief';

export const ARTIFACT_AUTHOR_ID = 'maya';

export const FORK_HASH_PREFIX = '#fork=';

const MAX_HASH_LENGTH = 32_768;
const MAX_BLOCKS = 64;
const MAX_TEXT = 4000;
const BLOCK_KINDS: readonly ForkBlockKind[] = ['heading', 'note', 'paragraph'];
const BLOCK_ID = /^[\w-]{1,64}$/u;

const INTERNAL_NOTE: ForkBlock = {
  id: 'internal-note',
  internal: true,
  kind: 'note',
  text: 'Internal margin note: Enterprise floor is $3,800/yr; do not expose before the Q3 board review.',
};

const brief = (texts: Readonly<Record<string, string>>): ForkBlock[] => [
  { id: 'title', kind: 'heading', text: 'Q3 Launch Brief — Realtime Sync' },
  { id: 'intro', kind: 'paragraph', text: texts.intro ?? '' },
  { id: 'rollout-heading', kind: 'heading', text: 'Rollout & SLA' },
  { id: 'rollout', kind: 'paragraph', text: texts.rollout ?? '' },
  { id: 'pricing-heading', kind: 'heading', text: 'Pricing' },
  { id: 'pricing', kind: 'paragraph', text: texts.pricing ?? '' },
  { id: 'checklist-heading', kind: 'heading', text: 'Launch checklist' },
  { id: 'checklist', kind: 'paragraph', text: texts.checklist ?? '' },
  INTERNAL_NOTE,
];

const V1_TEXT = {
  checklist:
    'Finish the load test, brief support, and update the status page before the first wave goes out.',
  intro:
    'Realtime Sync keeps every document live across tabs, devices and teammates. It reaches all paid workspaces in Q3 behind a staged rollout.',
  pricing:
    'Realtime Sync is included in Pro and Business. Free workspaces get a 7-day trial on up to three shared documents.',
  rollout:
    'We ship to 10% of workspaces first, then widen over 8 weeks. Sync targets 99.5% monthly uptime, with legacy WebSocket polling as the fallback when a region degrades.',
};

const V2_TEXT = {
  ...V1_TEXT,
  checklist:
    'Finish the Durable Objects load test, brief support, and update the status page before the first wave goes out.',
  rollout:
    'We ship to 10% of workspaces first, then widen over 4 weeks. Sync targets 99.95% monthly uptime on Cloudflare Durable Objects, so there is no polling fallback to maintain.',
};

const V3_TEXT = {
  ...V2_TEXT,
  checklist:
    'Pass the Durable Objects load test at 10k concurrent editors, brief support with the escalation runbook, and publish the status page before wave one.',
  intro:
    'Realtime Sync keeps every document live across tabs, devices and teammates. It reaches all paid workspaces in Q3 with a 99.95% SLA and a self-hosted option that guarantees zero PII leaves your network.',
  pricing:
    'Realtime Sync is included in Pro for up to 25 editors per document, and in Business with unlimited editors, audit history, and SSO. Free workspaces get a 14-day trial on three shared documents.',
};

/** Maya's three shared revisions, oldest first. */
export const SEED_REVISIONS: readonly ForkRevision[] = [
  {
    authorId: ARTIFACT_AUTHOR_ID,
    blocks: brief(V1_TEXT),
    id: 'v1',
    label: 'v1',
    parentId: null,
    summary: 'Initial draft',
  },
  {
    authorId: ARTIFACT_AUTHOR_ID,
    blocks: brief(V2_TEXT),
    id: 'v2',
    label: 'v2',
    parentId: 'v1',
    summary: 'SLA tightened',
  },
  {
    authorId: ARTIFACT_AUTHOR_ID,
    blocks: brief(V3_TEXT),
    id: 'v3',
    label: 'v3',
    parentId: 'v2',
    summary: 'Final brief',
  },
];

export const DEFAULT_ACTIVE_REVISION_ID = 'v3';

export const DEFAULT_BOOKMARKS: readonly string[] = ['v2'];

export const FOLLOW_UP_PROMPTS: readonly string[] = [
  'Trim rollout to 2 weeks',
  'Add EU residency note',
];

export const findRevision = (
  revisions: readonly ForkRevision[],
  id: string
): ForkRevision | undefined => revisions.find((item) => item.id === id);

/** Moves `delta` steps through the scrubber, clamped to the ends. */
export const stepRevision = (
  revisions: readonly ForkRevision[],
  id: string,
  delta: number
): ForkRevision | undefined => {
  const index = revisions.findIndex((item) => item.id === id);

  if (index === -1) return revisions.at(-1);

  return revisions[Math.min(revisions.length - 1, Math.max(0, index + delta))];
};

export const toggleBookmark = (
  bookmarks: readonly string[],
  id: string
): readonly string[] =>
  bookmarks.includes(id)
    ? bookmarks.filter((item) => item !== id)
    : [...bookmarks, id];

export const nextRevisionLabel = (revisions: readonly ForkRevision[]) =>
  `v${
    Math.max(
      0,
      ...revisions.map((item) => Number(/^v(\d+)$/u.exec(item.label)?.[1] ?? 0))
    ) + 1
  }`;

/** The revision a diff compares against by default: the parent, else the one before. */
export const defaultDiffBase = (
  revisions: readonly ForkRevision[],
  target: Readonly<{ id: string; parentId: string | null }>
): ForkRevision | undefined => {
  const parent = target.parentId
    ? findRevision(revisions, target.parentId)
    : undefined;

  if (parent && parent.id !== target.id) return parent;

  const index = revisions.findIndex((item) => item.id === target.id);

  return index > 0 ? revisions[index - 1] : undefined;
};

export const countWords = (text: string) => text.match(/\S+/gu)?.length ?? 0;

const tokenize = (text: string) =>
  text.match(
    /\s+|[\p{L}\p{N}]+(?:[.'’%-][\p{L}\p{N}]+)*%?|[^\s\p{L}\p{N}]+/gu
  ) ?? [];

/** Deterministic LCS diff over words and whitespace runs, adjacent spans merged. */
export const diffWords = (before: string, after: string): WordDiffSpan[] => {
  const a = tokenize(before);
  const b = tokenize(after);
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }

  const spans: WordDiffSpan[] = [];
  const push = (kind: WordDiffSpan['kind'], text: string) => {
    const last = spans.at(-1);

    if (last?.kind === kind) {
      spans[spans.length - 1] = { kind, text: last.text + text };
    } else {
      spans.push({ kind, text });
    }
  };
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('equal', a[i]);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      push('delete', a[i]);
      i += 1;
    } else {
      push('insert', b[j]);
      j += 1;
    }
  }
  for (; i < a.length; i += 1) push('delete', a[i]);
  for (; j < b.length; j += 1) push('insert', b[j]);

  return spans;
};

/**
 * Groups adjacent deletions and insertions into hunks in `before` offsets.
 * A whitespace-only bridge between two changes joins them, so a rewrite reads
 * as one red phrase and one green phrase instead of interleaved word pairs.
 */
export const toHunks = (spans: readonly WordDiffSpan[]): WordHunk[] => {
  const hunks: Array<{
    deleteText: string;
    end: number;
    insertText: string;
    start: number;
  }> = [];
  let offset = 0;

  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    const last = hunks.at(-1);
    const open = last && last.end === offset ? last : null;

    if (span.kind === 'equal') {
      const next = spans[index + 1];

      if (open && next && next.kind !== 'equal' && /^\s+$/u.test(span.text)) {
        open.deleteText += span.text;
        open.insertText += span.text;
        open.end += span.text.length;
      }
      offset += span.text.length;
    } else if (span.kind === 'delete') {
      if (open) {
        open.deleteText += span.text;
        open.end += span.text.length;
      } else {
        hunks.push({
          deleteText: span.text,
          end: offset + span.text.length,
          insertText: '',
          start: offset,
        });
      }
      offset += span.text.length;
    } else if (open) {
      open.insertText += span.text;
    } else {
      hunks.push({
        deleteText: '',
        end: offset,
        insertText: span.text,
        start: offset,
      });
    }
  }

  return hunks;
};

/**
 * Compares two block lists by block id. Target order wins; a block only the
 * base holds stays at its base position as `removed`.
 */
export const diffRevisions = (
  base: readonly ForkBlock[],
  target: readonly ForkBlock[]
): RevisionDiff => {
  const baseById = new Map(base.map((block) => [block.id, block]));
  const targetIds = new Set(target.map((block) => block.id));
  const blocks: BlockDiff[] = [];
  let added = 0;
  let removed = 0;
  let baseIndex = 0;

  const flushRemoved = (until: number) => {
    for (; baseIndex < until; baseIndex += 1) {
      const block = base[baseIndex];

      if (targetIds.has(block.id)) continue;
      removed += countWords(block.text);
      blocks.push({ block, hunks: [], status: 'removed' });
    }
  };

  for (const block of target) {
    const before = baseById.get(block.id);

    if (!before) {
      added += countWords(block.text);
      blocks.push({ block, hunks: [], status: 'added' });
      continue;
    }

    flushRemoved(base.indexOf(before) + 1);

    const spans = diffWords(before.text, block.text);

    for (const span of spans) {
      if (span.kind === 'insert') added += countWords(span.text);
      if (span.kind === 'delete') removed += countWords(span.text);
    }

    const hunks = toHunks(spans);

    blocks.push({
      block,
      hunks,
      status: hunks.length > 0 ? 'changed' : 'equal',
    });
  }
  flushRemoved(base.length);

  return { added, blocks, removed };
};

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * Projects blocks for a recipient. With `stripInternal`, internal blocks are
 * dropped before anything is encoded, so no internal byte reaches the link.
 */
export const projectShared = (
  blocks: readonly ForkBlock[],
  options: Readonly<{ stripInternal: boolean }>
): SharedProjection => {
  const kept = options.stripInternal
    ? blocks.filter((block) => !block.internal)
    : blocks;

  return {
    blocks: kept,
    internalBytes: kept
      .filter((block) => block.internal)
      .reduce((sum, block) => sum + utf8Bytes(block.text), 0),
    strippedCount: blocks.length - kept.length,
  };
};

/** Deep-frozen copy of a revision's blocks for a viewer-local fork. */
export const cloneBlocks = (
  blocks: readonly ForkBlock[]
): readonly ForkBlock[] =>
  Object.freeze(blocks.map((block) => Object.freeze({ ...block })));

const toBase64Url = (text: string) => {
  let binary = '';

  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
};

const fromBase64Url = (encoded: string) => {
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));

  return new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0)
  );
};

export const encodeForkHash = (snapshot: ForkSnapshot) =>
  `${FORK_HASH_PREFIX}${toBase64Url(JSON.stringify(snapshot))}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const parseBlock = (value: unknown): ForkBlock | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['id', 'internal', 'kind', 'text'])
  ) {
    return null;
  }

  const { id, internal, kind, text } = value;
  const blockKind = BLOCK_KINDS.find((item) => item === kind);

  if (typeof id !== 'string' || !BLOCK_ID.test(id)) return null;
  if (!blockKind || !isText(text, MAX_TEXT)) return null;
  if (internal !== undefined && typeof internal !== 'boolean') return null;

  return internal
    ? { id, internal, kind: blockKind, text }
    : { id, kind: blockKind, text };
};

/** Decodes a `#fork=` hash, or returns null for anything that does not match the snapshot schema. */
export const decodeForkHash = (hash: string): ForkSnapshot | null => {
  if (!hash.startsWith(FORK_HASH_PREFIX) || hash.length > MAX_HASH_LENGTH) {
    return null;
  }

  const encoded = hash.slice(FORK_HASH_PREFIX.length);

  if (!/^[\w-]+$/u.test(encoded)) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(fromBase64Url(encoded));
  } catch {
    return null;
  }

  if (
    !isRecord(parsed) ||
    !hasOnlyKeys(parsed, ['blocks', 'label', 'title', 'v'])
  ) {
    return null;
  }

  const { blocks, label, title, v } = parsed;

  if (v !== 1 || !isText(label, 32) || !isText(title, 200)) return null;
  if (
    !Array.isArray(blocks) ||
    blocks.length === 0 ||
    blocks.length > MAX_BLOCKS
  ) {
    return null;
  }

  const parsedBlocks = blocks.map(parseBlock);
  const ids = new Set<string>();

  for (const block of parsedBlocks) {
    if (!block || ids.has(block.id)) return null;
    ids.add(block.id);
  }

  return {
    blocks: parsedBlocks.flatMap((block) => block ?? []),
    label,
    title,
    v: 1,
  };
};

const sentence = (text: string) => {
  const trimmed = text.trim().replace(/[.!?]+$/u, '');

  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
};

const reviseBlock = (
  blocks: readonly ForkBlock[],
  id: string,
  revise: (text: string) => string
) => {
  const target = blocks.some((block) => block.id === id)
    ? id
    : blocks.findLast((block) => block.kind === 'paragraph' && !block.internal)
        ?.id;

  return blocks.map((block) =>
    block.id === target ? { ...block, text: revise(block.text) } : block
  );
};

/**
 * Applies a follow-up prompt to a source revision and returns the next
 * revision. Known prompts rewrite the matching sentence; any other prompt
 * lands as a closing sentence on the launch checklist.
 */
export const createFollowUpRevision = (
  revisions: readonly ForkRevision[],
  options: Readonly<{
    authorId: string;
    blocks: readonly ForkBlock[];
    parentId: string | null;
    prompt: string;
  }>
): ForkRevision => {
  const prompt = options.prompt.trim();
  const lower = prompt.toLowerCase();
  const weeks = /rollout to (\d+) weeks?/u.exec(lower)?.[1];
  let blocks: ForkBlock[];
  let summary: string;

  if (weeks) {
    const window = `widen over ${weeks} weeks`;

    blocks = reviseBlock(options.blocks, 'rollout', (text) =>
      /widen over \d+ weeks/u.test(text)
        ? text.replace(/widen over \d+ weeks/u, window)
        : `${text} The full rollout now completes in ${weeks} weeks.`
    );
    summary = `Rollout ${weeks} weeks`;
  } else if (lower.includes('eu')) {
    blocks = reviseBlock(
      options.blocks,
      'rollout',
      (text) =>
        `${text} EU workspaces keep sync data in Frankfurt and Dublin by default.`
    );
    summary = 'EU residency';
  } else {
    blocks = reviseBlock(
      options.blocks,
      'checklist',
      (text) => `${text} ${sentence(prompt)}`
    );
    summary = prompt.length > 24 ? `${prompt.slice(0, 23).trimEnd()}…` : prompt;
  }

  const label = nextRevisionLabel(revisions);

  return {
    authorId: options.authorId,
    blocks,
    id: label,
    label,
    parentId: options.parentId,
    summary,
  };
};
