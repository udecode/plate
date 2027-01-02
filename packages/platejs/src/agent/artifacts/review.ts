import {
  escapePromptXmlAttr,
  formatPromptMention,
} from '../prompt/token-codec';

/** Anchored review comment attached to a specific block inside an agent artifact. */
export type ArtifactReviewComment = Readonly<{
  artifactId: string;
  authorId: string;
  blockId: string;
  body: string;
  createdAt: number;
  id: string;
  lineEnd?: number;
  lineStart?: number;
  pinLabel?: string;
  pinX?: number;
  pinY?: number;
  quote: string;
  resolved?: boolean;
  targetId?: string;
  targetLabel?: string;
}>;

/** Prompt chip that refers to an open review comment. */
export type ReviewCommentChip = Readonly<{
  artifactId: string;
  blockId: string;
  commentId: string;
  label: string;
  mentionTag: string;
  quote: string;
  ref: string;
  safeText: string;
}>;

/** Keeps the characters that are safe in a ref or an id. */
export const sanitizeRefSegment = (segment: string): string =>
  segment.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'item';

const DEFAULT_MAX_QUOTE_CHARS = 180;

function chipOf(
  comment: ArtifactReviewComment,
  target: Readonly<{
    blockId: string;
    label: string;
    position?: string;
    ref: string;
  }>,
  maxQuoteChars: number
): ReviewCommentChip {
  const { blockId, label, position = '', ref } = target;
  const limit =
    Number.isFinite(maxQuoteChars) && maxQuoteChars > 8
      ? Math.floor(maxQuoteChars)
      : DEFAULT_MAX_QUOTE_CHARS;
  const text = comment.quote.replace(/[\r\n]+/g, ' ').trim();
  const quote = escapePromptXmlAttr(
    text.length > limit ? `${text.slice(0, limit - 1)}…` : text
  ).trim();
  const body = escapePromptXmlAttr(comment.body).trim();
  const mentionTag = formatPromptMention({ label, ref });
  return {
    artifactId: comment.artifactId,
    blockId,
    commentId: comment.id,
    label: escapePromptXmlAttr(label).trim(),
    mentionTag,
    quote,
    ref,
    safeText: `${mentionTag}${position} ${quote ? `"${quote}" -> ` : ''}${body}`,
  };
}

const refOf = (kind: string, ids: readonly string[]) =>
  [kind, ...ids.map(sanitizeRefSegment)].join(':');

/** Turns a review comment into a prompt chip. The text is escaped and on one line, so a comment cannot forge a prompt tag. */
export function formatReviewCommentChip(
  comment: ArtifactReviewComment,
  maxQuoteChars: number = DEFAULT_MAX_QUOTE_CHARS
): ReviewCommentChip {
  const { artifactId, blockId, id, lineEnd, lineStart } = comment;
  const target = comment.targetLabel?.trim() || comment.pinLabel?.trim();
  const lines =
    lineEnd === undefined || lineEnd === lineStart ? '' : `-${lineEnd}`;
  let label = `Comment on ${target}`;
  if (lineStart !== undefined) label = `Comment L${lineStart}${lines}`;
  else if (!target) label = `Comment ${sanitizeRefSegment(blockId)}`;

  return chipOf(
    comment,
    {
      blockId,
      label,
      ref: refOf('artifact-comment', [artifactId, blockId, id]),
    },
    maxQuoteChars
  );
}

/** Turns a comment that is pinned on a design preview into a prompt chip with the place of its pin. */
export function formatPreviewPinChip(
  comment: ArtifactReviewComment,
  maxQuoteChars: number = DEFAULT_MAX_QUOTE_CHARS
): ReviewCommentChip {
  const { artifactId, id } = comment;
  const targetId = comment.targetId ?? comment.blockId;
  const { pinX, pinY } = normalizePreviewPinCoords(comment.pinX, comment.pinY);
  const target = comment.pinLabel?.trim() || `#${sanitizeRefSegment(targetId)}`;

  return chipOf(
    comment,
    {
      blockId: targetId,
      label: `Pin ${target}`,
      position: ` (${Math.round(pinX * 100)}%,${Math.round(pinY * 100)}%)`,
      ref: refOf('artifact-pin', [artifactId, targetId, id]),
    },
    maxQuoteChars
  );
}

/** Holds pin coordinates between 0 and 1. A missing coordinate is the middle. */
export function normalizePreviewPinCoords(
  x: unknown,
  y: unknown
): Readonly<{ pinX: number; pinY: number }> {
  const clamp = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000
      : 0.5;
  return { pinX: clamp(x), pinY: clamp(y) };
}
