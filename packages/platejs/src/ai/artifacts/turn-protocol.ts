import type {
  AgentArtifactDescriptor,
  AgentPermissionTier,
  ReviewCommentChip,
  WordDiffSpan,
} from './artifacts-01';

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

const DEFAULT_DESCRIBE_QUOTE_CHARS = 40;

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
