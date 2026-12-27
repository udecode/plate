import type {
  AgentArtifactDescriptor,
  AgentPermissionTier,
} from './permissions';
import type { ReviewCommentChip } from './review';
import type { WordDiffSpan } from './word-diff';

/** Path of integer child indices into a Plate document tree. */
export type ArtifactPath = readonly number[];

/** Caret position inside a leaf text node of an artifact document. */
export type ArtifactPoint = Readonly<{
  offset: number;
  path: ArtifactPath;
}>;

/** Minimal structural document shape accepted by pure artifact target helpers. */
export type ArtifactDocumentLike = Readonly<{
  children: readonly unknown[];
}>;

/** Top-level addressable block target inside an artifact document. */
export type ArtifactBlockTarget = Readonly<{
  id: string;
  line?: number;
  text: string;
  type: string;
}>;

/** Contiguous replacement hunk expressed in character offsets of the `before` text. */
export type ArtifactTextHunk = Readonly<{
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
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

/** Cause recorded when an in-flight artifact turn halts before completion. */
export type ArtifactTurnStopReason =
  | 'edited'
  | 'failed'
  | 'replaced'
  | 'rewound'
  | 'stopped'
  | 'switched';

/** Input passed to a turn handler for one rewrite turn on one target block. */
export type ArtifactTurnRequest = Readonly<{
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
}>;

/** Streamed chunk emitted by an async-iterable artifact turn handler. */
export type ArtifactTurnChunk = Readonly<{
  text: string;
  type: 'delta' | 'reply' | 'snapshot';
}>;

/** One-shot rewrite result returned by a non-streaming artifact turn handler. */
export type ArtifactTurnResult = Readonly<{
  reply?: string;
  rewrite: string;
}>;

/** Turn handler producing either a one-shot rewrite or an async stream of chunks. */
export type ArtifactTurnHandler = (
  request: ArtifactTurnRequest
) =>
  | ArtifactTurnResult
  | AsyncIterable<ArtifactTurnChunk>
  | Promise<ArtifactTurnResult>;

/** Immutable state snapshot of one executed or in-flight artifact turn. */
export type ArtifactTurnRecord = Readonly<{
  artifactId: string;
  blockId: string;
  changeId: string;
  checkpointId?: string;
  error?: string;
  id: string;
  prompt: string;
  reply: string;
  status: ArtifactTurnStatus;
  stopReason?: ArtifactTurnStopReason;
  tier: AgentPermissionTier;
  totalWords: number;
  turnIndex: number;
  words: number;
}>;

/** Formatting options for `describeTarget`. */
export type DescribeTargetOptions = Readonly<{
  maxQuoteChars?: number;
  style?: 'kind' | 'quote';
}>;

/** Formatting options for `describeDocumentTarget` and `buildArtifactTargetLabelMap`. */
export type DescribeDocumentTargetOptions = Readonly<{
  artifactTitle?: string;
  maxHeadingChars?: number;
}>;

const DEFAULT_DESCRIBE_QUOTE_CHARS = 40;
const DEFAULT_HEADING_LABEL_CHARS = 36;

const FINAL_TURN_STATUS: Readonly<
  Record<AgentPermissionTier, 'applied' | 'approval' | 'review'>
> = {
  auto: 'applied',
  'propose-only': 'review',
  supervised: 'approval',
};

const TURN_STOP_MESSAGES: Readonly<Record<ArtifactTurnStopReason, string>> = {
  edited: 'Stopped because you edited the artifact mid-stream.',
  failed: 'Stopped because the agent turn failed.',
  replaced: 'Stopped because a newer turn replaced this one.',
  rewound: 'Stopped because you rewound the artifact.',
  stopped: 'Stopped at your request.',
  switched: 'Stopped because you switched artifacts.',
};

function isPlainNode(
  value: unknown
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractNodeText(node: unknown): string {
  if (!isPlainNode(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';

  let out = '';
  for (const child of node.children) {
    out += extractNodeText(child);
  }

  return out;
}

function toBlockTarget(node: unknown): ArtifactBlockTarget | null {
  if (!isPlainNode(node) || !Array.isArray(node.children)) return null;
  if (typeof node.id !== 'string' || node.id.length === 0) return null;

  const type =
    typeof node.type === 'string' && node.type.length > 0
      ? node.type
      : 'paragraph';
  const line =
    typeof node.line === 'number' && Number.isFinite(node.line)
      ? node.line
      : undefined;

  return {
    id: node.id,
    ...(line !== undefined ? { line } : {}),
    text: extractNodeText(node),
    type,
  };
}

/** Lists all top-level element blocks carrying a non-empty `id` in document order. */
export function listTargets(
  value: ArtifactDocumentLike
): readonly ArtifactBlockTarget[] {
  const targets: ArtifactBlockTarget[] = [];

  for (const node of value.children) {
    const target = toBlockTarget(node);
    if (target) targets.push(target);
  }

  return targets;
}

/** Resolves the top-level addressable block target at `path[0]`, or `null` when unavailable. */
export function targetAtPath(
  value: ArtifactDocumentLike,
  path: ArtifactPath
): ArtifactBlockTarget | null {
  if (path.length === 0) return null;
  const topIndex = path[0];
  if (
    !Number.isInteger(topIndex) ||
    topIndex < 0 ||
    topIndex >= value.children.length
  ) {
    return null;
  }

  return toBlockTarget(value.children[topIndex]);
}

/**
 * Picks the target block for a turn: `preferredBlockId` when present, otherwise
 * the first non-heading block with visible text, falling back to `targets[0]`.
 */
export function selectArtifactTarget(
  targets: readonly ArtifactBlockTarget[],
  preferredBlockId?: string
): ArtifactBlockTarget | null {
  if (preferredBlockId) {
    const preferred = targets.find((item) => item.id === preferredBlockId);
    if (preferred) return preferred;
  }

  return (
    targets.find(
      (item) => item.type !== 'heading' && item.text.trim().length > 0
    ) ??
    targets.find((item) => item.type !== 'heading') ??
    targets[0] ??
    null
  );
}

/** Formats a concise human-readable label for a block target. */
export function describeTarget(
  target: ArtifactBlockTarget,
  options?: DescribeTargetOptions
): string {
  if (target.line !== undefined && Number.isFinite(target.line)) {
    return `line ${target.line}`;
  }

  if (options?.style === 'quote') {
    const clean = target.text.replace(/\s+/g, ' ').trim();
    if (clean.length > 0) {
      const limit =
        options.maxQuoteChars !== undefined &&
        Number.isFinite(options.maxQuoteChars) &&
        options.maxQuoteChars > 4
          ? Math.floor(options.maxQuoteChars)
          : DEFAULT_DESCRIBE_QUOTE_CHARS;
      const clipped =
        clean.length > limit
          ? `${clean.slice(0, limit - 1).trimEnd()}…`
          : clean;

      return `"${clipped}"`;
    }
  }

  if (target.type === 'codeBlock') return 'the code block';
  if (target.type === 'heading') return 'the heading';

  return 'the paragraph';
}

const HEADING_TYPES = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'heading']);

const clipLabel = (text: string, maxChars: number): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;

  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
};

const isHeadingNode = (node: Readonly<Record<string, unknown>>): boolean =>
  typeof node.type === 'string' && HEADING_TYPES.has(node.type);

const headingLevelOf = (node: Readonly<Record<string, unknown>>): number => {
  if (typeof node.level === 'number' && Number.isFinite(node.level)) {
    return node.level;
  }
  if (typeof node.type === 'string' && /^h[1-6]$/.test(node.type)) {
    return Number(node.type.slice(1));
  }

  return 2;
};

const blockKindNoun = (node: Readonly<Record<string, unknown>>): string => {
  const type = typeof node.type === 'string' ? node.type : 'paragraph';

  if (HEADING_TYPES.has(type)) return 'heading';
  if (type === 'codeBlock' || type === 'code_block') return 'code block';
  if (type === 'blockquote') return 'quote';
  if (type === 'table') return 'table';
  if (type === 'callout') return 'callout';
  if (type === 'liveBlock') return 'live block';
  if (
    type === 'listItem' ||
    typeof node.listStyleType === 'string' ||
    typeof node.listType === 'string'
  ) {
    return 'list item';
  }

  return 'paragraph';
};

/**
 * Builds a map from top-level block IDs to concise human-readable target labels
 * using surrounding headings (for example, `"Launch goals paragraph"`).
 */
export function buildArtifactTargetLabelMap(
  document: ArtifactDocumentLike,
  options?: DescribeDocumentTargetOptions
): Readonly<Record<string, string>> {
  const maxHeadingChars =
    options?.maxHeadingChars !== undefined &&
    Number.isFinite(options.maxHeadingChars) &&
    options.maxHeadingChars > 6
      ? Math.floor(options.maxHeadingChars)
      : DEFAULT_HEADING_LABEL_CHARS;
  const fallbackTitle = options?.artifactTitle
    ? clipLabel(options.artifactTitle, maxHeadingChars)
    : '';
  const labels: Record<string, string> = {};
  let docTitle = '';
  let sectionHeading = '';
  let sawFirstContent = false;

  for (let index = 0; index < document.children.length; index += 1) {
    const node = document.children[index];
    if (!isPlainNode(node)) continue;

    const text = clipLabel(extractNodeText(node), maxHeadingChars);
    const id =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

    if (isHeadingNode(node)) {
      const level = headingLevelOf(node);
      if (index === 0 || (level <= 2 && !docTitle && !sawFirstContent)) {
        docTitle = text;
        sectionHeading = '';
      } else if (text) {
        sectionHeading = text;
      }

      if (id) {
        labels[id] = text ? `${text} heading` : 'heading';
      }
      continue;
    }

    const kind = blockKindNoun(node);
    const isIntro = !sectionHeading && !sawFirstContent;
    sawFirstContent = true;

    if (!id) continue;

    if (sectionHeading) {
      labels[id] = `${sectionHeading} ${kind}`;
    } else if (docTitle && isIntro) {
      labels[id] = kind === 'paragraph' ? 'Intro paragraph' : `Intro ${kind}`;
    } else if (fallbackTitle) {
      labels[id] = `${fallbackTitle} ${kind}`;
    } else if (docTitle) {
      labels[id] = `${docTitle} ${kind}`;
    } else {
      labels[id] = isIntro ? `opening ${kind}` : `target ${kind}`;
    }
  }

  return labels;
}

/**
 * Resolves a human-readable target label for one `blockId` inside `document`
 * (for example, `"Launch goals paragraph"`), or `null` when absent.
 */
export function describeDocumentTarget(
  document: ArtifactDocumentLike,
  blockId: string,
  options?: DescribeDocumentTargetOptions
): string | null {
  if (!blockId) return null;

  return buildArtifactTargetLabelMap(document, options)[blockId] ?? null;
}

const SYNTHETIC_SYNC_BLOCK_ID_RE = /^[a-z0-9]{10,16}\.\d+$/;
const FILL_BLOCK_ID_RE = /^fill\.\d+$/;
const GENERATED_BLOCK_ID_RE = /^(?:blk|block|node)[_-][a-z0-9._-]{4,}$/i;

/** Returns whether `value` matches an internal generated block ID. */
export function isInternalBlockId(value: string): boolean {
  if (FILL_BLOCK_ID_RE.test(value) || GENERATED_BLOCK_ID_RE.test(value)) {
    return true;
  }
  if (SYNTHETIC_SYNC_BLOCK_ID_RE.test(value)) {
    const prefix = value.slice(0, value.indexOf('.'));

    return /[a-z]/.test(prefix) && /\d/.test(prefix);
  }

  return false;
}

const FENCED_CODE_SPLIT_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const BACKTICK_BLOCK_REF_RE = /(\b(?:the\s+)?block\s+)?`([A-Za-z0-9._:-]+)`/gi;
const BARE_BLOCK_REF_RE = /\b(the\s+)?block\s+([A-Za-z0-9._:-]+)\b/gi;
const PRECEDING_DETERMINER_RE = /\b(?:a|an|my|our|that|the|this|your)\s+$/i;

const formatHumanTargetPhrase = (
  label: string,
  prefixBeforeMatch: string,
  absorbedBlockPrefix: boolean
): string => {
  if (!absorbedBlockPrefix && PRECEDING_DETERMINER_RE.test(prefixBeforeMatch)) {
    return label;
  }

  return /^the\s+/i.test(label) ? label : `the ${label}`;
};

/**
 * Replaces leaked internal block IDs (such as `` `vomfipr9td0l.1` `` or
 * `` `fill.0` ``) in assistant prose with human-readable target labels while
 * leaving fenced code blocks and unrelated inline code untouched.
 */
export function humanizeArtifactBlockIds(
  text: string,
  targetLabels?: Readonly<Record<string, string>>,
  fallbackLabel = 'target paragraph'
): string {
  if (!text) return text;

  const lookup = (id: string): string | null => {
    const mapped = targetLabels?.[id];
    if (mapped) return mapped;
    if (isInternalBlockId(id)) return fallbackLabel;

    return null;
  };

  return text
    .split(FENCED_CODE_SPLIT_RE)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;

      const afterBackticks = segment.replace(
        BACKTICK_BLOCK_REF_RE,
        (
          match,
          blockPrefix: string | undefined,
          id: string,
          offset: number,
          full: string
        ) => {
          const label = lookup(id);
          if (!label) return match;

          return formatHumanTargetPhrase(
            label,
            full.slice(0, offset),
            Boolean(blockPrefix)
          );
        }
      );

      return afterBackticks.replace(
        BARE_BLOCK_REF_RE,
        (
          match,
          _thePrefix: string | undefined,
          id: string,
          offset: number,
          full: string
        ) => {
          const label = lookup(id);
          if (!label) return match;

          return formatHumanTargetPhrase(label, full.slice(0, offset), true);
        }
      );
    })
    .join('');
}

/**
 * Resolves a character offset within a block node's concatenated leaf text into
 * a leaf `{ path, offset }` point. Clamps negative offsets to `0` and oversized
 * offsets to the end of the final text leaf; returns `null` when no text leaf exists.
 */
export function pointAtOffset(
  node: unknown,
  blockPath: ArtifactPath,
  targetOffset: number
): ArtifactPoint | null {
  let remaining =
    Number.isFinite(targetOffset) && targetOffset > 0
      ? Math.floor(targetOffset)
      : 0;
  let lastPoint: ArtifactPoint | null = null;

  const visit = (
    current: unknown,
    path: readonly number[]
  ): ArtifactPoint | null => {
    if (!isPlainNode(current)) return null;

    if (typeof current.text === 'string') {
      const { length } = current.text;
      lastPoint = { offset: length, path };
      if (remaining <= length) {
        return { offset: remaining, path };
      }
      remaining -= length;

      return null;
    }

    if (Array.isArray(current.children)) {
      for (let i = 0; i < current.children.length; i += 1) {
        const hit = visit(current.children[i], [...path, i]);
        if (hit) return hit;
      }
    }

    return null;
  };

  return visit(node, blockPath) ?? lastPoint;
}

/**
 * Groups word-diff spans into contiguous replacement hunks indexed in `before`
 * character offsets. Coalesces lone whitespace-only `'equal'` bridges between
 * adjacent edits so tracked rewrites read as coherent phrases.
 */
export function spansToHunks(
  spans: readonly WordDiffSpan[]
): readonly ArtifactTextHunk[] {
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
      if (open && next && next.kind !== 'equal' && /^\s+$/.test(span.text)) {
        open.deleteText += span.text;
        open.insertText += span.text;
        open.end += span.text.length;
      }
      offset += span.text.length;
      continue;
    }

    if (span.kind === 'delete') {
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
}

/** Counts whitespace-delimited words in a streamed or completed rewrite string. */
export function countArtifactWords(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

/** Maps a resolved permission tier to the terminal status of a completed turn. */
export function resolveArtifactTurnFinalStatus(
  tier: AgentPermissionTier
): 'applied' | 'approval' | 'review' {
  return FINAL_TURN_STATUS[tier];
}

/** Returns the default user-facing status message for a halted artifact turn. */
export function formatArtifactTurnStopMessage(
  reason: ArtifactTurnStopReason
): string {
  return TURN_STOP_MESSAGES[reason];
}
