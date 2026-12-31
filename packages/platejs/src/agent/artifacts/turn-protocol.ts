import type {
  AgentArtifactDescriptor,
  AgentPermissionTier,
} from './permissions';
import type { ReviewCommentChip } from './review';
import type { WordDiffSpan } from './word-diff';

type ArtifactDocument = Readonly<{ children: readonly unknown[] }>;

/** Top-level addressable block target inside an artifact document. */
export type ArtifactBlockTarget = Readonly<{
  id: string;
  line?: number;
  text: string;
  type: string;
}>;

/** Lifecycle status of an artifact-scoped agent turn. */
export type ArtifactTurnStatus =
  | 'applied'
  | 'approval'
  | 'approved'
  | 'failed'
  | 'rejected'
  | 'review'
  | 'rewound'
  | 'stopped'
  | 'streaming';

const FINAL_STATUS = {
  auto: 'applied',
  'propose-only': 'review',
  supervised: 'approval',
} as const;

const STOP_MESSAGES = {
  edited: 'Stopped because you edited the artifact mid-stream.',
  failed: 'Stopped because the agent turn failed.',
  replaced: 'Stopped because a newer turn replaced this one.',
  rewound: 'Stopped because you rewound the artifact.',
  stopped: 'Stopped at your request.',
  switched: 'Stopped because you switched artifacts.',
} as const;

/** Why a turn ended before it was complete. */
export type ArtifactTurnStopReason = keyof typeof STOP_MESSAGES;

/** Streamed chunk emitted by an async-iterable artifact turn handler. */
export type ArtifactTurnChunk = Readonly<{
  text: string;
  type: 'delta' | 'reply' | 'snapshot';
}>;

/** Whole rewrite of a turn that does not stream. */
export type ArtifactTurnResult = Readonly<{
  reply?: string;
  rewrite: string;
}>;

/** Rewrites one block, in one answer or as a stream of chunks. */
export type ArtifactTurnHandler = (
  request: Readonly<{
    artifact: AgentArtifactDescriptor;
    before: string;
    blockId: string;
    chips: readonly ReviewCommentChip[];
    prompt: string;
    signal: AbortSignal;
    targetLabel?: string;
    text: string;
    tier: AgentPermissionTier;
    turnIndex: number;
  }>
) =>
  | ArtifactTurnResult
  | AsyncIterable<ArtifactTurnChunk>
  | Promise<ArtifactTurnResult>;

type DocumentNode = Readonly<{
  children?: unknown;
  id?: unknown;
  level?: unknown;
  line?: unknown;
  listStyleType?: unknown;
  listType?: unknown;
  text?: unknown;
  type?: unknown;
}>;

const isNode = (value: unknown): value is DocumentNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function nodeText(node: unknown): string {
  if (!isNode(node)) return '';
  if (typeof node.text === 'string') return node.text;
  return Array.isArray(node.children)
    ? node.children.map(nodeText).join('')
    : '';
}

function toTarget(node: unknown): ArtifactBlockTarget | null {
  if (!isNode(node) || !Array.isArray(node.children)) return null;
  const { id, line, type } = node;
  if (typeof id !== 'string' || !id) return null;
  return {
    id,
    ...(typeof line === 'number' && Number.isFinite(line) ? { line } : {}),
    text: nodeText(node),
    type: typeof type === 'string' && type ? type : 'paragraph',
  };
}

/** Lists the top-level blocks that have an id, in document order. */
export const listTargets = (
  value: ArtifactDocument
): readonly ArtifactBlockTarget[] =>
  value.children.flatMap((node) => toTarget(node) ?? []);

/** Returns the top-level block that a path is in, or null when it has no id. */
export const targetAtPath = (
  value: ArtifactDocument,
  path: readonly number[]
): ArtifactBlockTarget | null => toTarget(value.children[path[0] ?? -1]);

/** Picks the block of a turn: the preferred one, or else the first text that is not a heading. */
export function selectArtifactTarget(
  targets: readonly ArtifactBlockTarget[],
  preferredBlockId?: string
): ArtifactBlockTarget | null {
  const isBody = ({ type }: ArtifactBlockTarget) => type !== 'heading';
  return (
    (preferredBlockId
      ? targets.find(({ id }) => id === preferredBlockId)
      : undefined) ??
    targets.find((target) => isBody(target) && target.text.trim()) ??
    targets.find(isBody) ??
    targets[0] ??
    null
  );
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

const limitOf = (value: number | undefined, min: number, fallback: number) =>
  value !== undefined && Number.isFinite(value) && value > min
    ? Math.floor(value)
    : fallback;

/** Names a block for a person: its line, its first words, or its kind. */
export function describeTarget(
  target: ArtifactBlockTarget,
  options?: Readonly<{ maxQuoteChars?: number; style?: 'kind' | 'quote' }>
): string {
  if (target.line !== undefined && Number.isFinite(target.line)) {
    return `line ${target.line}`;
  }
  if (options?.style === 'quote') {
    const quote = clip(target.text, limitOf(options.maxQuoteChars, 4, 40));
    if (quote) return `"${quote}"`;
  }
  if (target.type === 'codeBlock') return 'the code block';
  return target.type === 'heading' ? 'the heading' : 'the paragraph';
}

const KIND_NOUNS: Readonly<Record<string, string>> = {
  blockquote: 'quote',
  callout: 'callout',
  code_block: 'code block',
  codeBlock: 'code block',
  listItem: 'list item',
  liveBlock: 'live block',
  table: 'table',
};

function kindNoun({ listStyleType, listType, type }: DocumentNode): string {
  if (typeof type === 'string' && Object.hasOwn(KIND_NOUNS, type)) {
    return KIND_NOUNS[type];
  }
  return typeof listStyleType === 'string' || typeof listType === 'string'
    ? 'list item'
    : 'paragraph';
}

/** Level of a heading, or null for another block. */
function headingLevel({ level, type }: DocumentNode): number | null {
  if (typeof type !== 'string' || !/^(?:h[1-6]|heading)$/.test(type)) {
    return null;
  }
  if (typeof level === 'number' && Number.isFinite(level)) return level;
  return type === 'heading' ? 2 : Number(type[1]);
}

type LabelOptions = Readonly<{
  artifactTitle?: string;
  maxHeadingChars?: number;
}>;

/** Names every top-level block after the heading above it, such as "Launch goals paragraph". */
export function buildArtifactTargetLabelMap(
  document: ArtifactDocument,
  options?: LabelOptions
): Readonly<Record<string, string>> {
  const max = limitOf(options?.maxHeadingChars, 6, 36);
  const artifactTitle = clip(options?.artifactTitle ?? '', max);
  const labels: Record<string, string> = {};
  let title = '';
  let section = '';
  let hasContent = false;

  for (const [index, node] of document.children.entries()) {
    if (!isNode(node)) continue;
    const id = typeof node.id === 'string' ? node.id : '';
    const level = headingLevel(node);
    if (level !== null) {
      const text = clip(nodeText(node), max);
      if (index === 0 || (level <= 2 && !title && !hasContent)) {
        title = text;
        section = '';
      } else {
        section = text || section;
      }
      if (id) labels[id] = text ? `${text} heading` : 'heading';
      continue;
    }

    const isIntro = !section && !hasContent;
    hasContent = true;
    if (!id) continue;
    const owner =
      section ||
      (title && isIntro ? 'Intro' : '') ||
      artifactTitle ||
      title ||
      (isIntro ? 'opening' : 'target');
    labels[id] = `${owner} ${kindNoun(node)}`;
  }
  return labels;
}

/** Names one block after the heading above it, or returns null when it is not in the document. */
export const describeDocumentTarget = (
  document: ArtifactDocument,
  blockId: string,
  options?: LabelOptions
): string | null =>
  (blockId && buildArtifactTargetLabelMap(document, options)[blockId]) || null;

/** Whether a word is an id that the editor made, such as `fill.0` or `vomfipr9td0l.1`. */
const isInternalBlockId = (value: string): boolean =>
  /^fill\.\d+$/.test(value) ||
  /^(?:blk|block|node)[_-][a-z0-9._-]{4,}$/i.test(value) ||
  /^(?=\d*[a-z])(?=[a-z]*\d)[a-z0-9]{10,16}\.\d+$/.test(value);

const FENCED_CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const TICKED_REF_RE = /(\b(?:the\s+)?block\s+)?`([A-Za-z0-9._:-]+)`/gi;
const BARE_REF_RE = /(\b(?:the\s+)?block\s+)([A-Za-z0-9._:-]+)\b/gi;
const DETERMINER_RE = /\b(?:a|an|my|our|that|the|this|your)\s+$/i;

/** Replaces block ids that leaked into the prose of a model with the names of the blocks. Code stays as it is. */
export function humanizeArtifactBlockIds(
  text: string,
  targetLabels: Readonly<Record<string, string>> = {},
  fallbackLabel = 'target paragraph'
): string {
  const humanize = (
    match: string,
    prefix: string | undefined,
    id: string,
    offset: number,
    all: string
  ) => {
    const label =
      targetLabels[id] || (isInternalBlockId(id) ? fallbackLabel : '');
    if (!label) return match;
    const hasDeterminer =
      /^the\s+/i.test(label) ||
      (!prefix && DETERMINER_RE.test(all.slice(0, offset)));
    return hasDeterminer ? label : `the ${label}`;
  };
  return text
    .split(FENCED_CODE_RE)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(TICKED_REF_RE, humanize).replace(BARE_REF_RE, humanize)
    )
    .join('');
}

/** Groups the spans of a word diff into replacements, with offsets in the text before. */
export function spansToHunks(spans: readonly WordDiffSpan[]): ReadonlyArray<
  Readonly<{
    deleteText: string;
    end: number;
    insertText: string;
    start: number;
  }>
> {
  const hunks: Array<{
    deleteText: string;
    end: number;
    insertText: string;
    start: number;
  }> = [];
  let offset = 0;
  for (const [index, { kind, text }] of spans.entries()) {
    let hunk = hunks.at(-1);
    const isOpen = hunk?.end === offset;
    const next = spans[index + 1];
    const isBridge =
      isOpen && /^\s+$/.test(text) && next && next.kind !== 'equal';
    if (kind !== 'equal' || isBridge) {
      if (!hunk || !isOpen) {
        hunk = { deleteText: '', end: offset, insertText: '', start: offset };
        hunks.push(hunk);
      }
      if (kind !== 'delete') hunk.insertText += text;
      if (kind !== 'insert') {
        hunk.deleteText += text;
        hunk.end += text.length;
      }
    }
    if (kind !== 'insert') offset += text.length;
  }
  return hunks;
}

/** Maps a permission tier to the status of a completed turn. */
export const resolveArtifactTurnFinalStatus = (
  tier: AgentPermissionTier
): 'applied' | 'approval' | 'review' => FINAL_STATUS[tier];

/** Returns the message for a turn that ended early. */
export const formatArtifactTurnStopMessage = (
  reason: ArtifactTurnStopReason
): string => STOP_MESSAGES[reason];
