import { escapePromptXmlAttr, formatPromptMention } from '../prompt';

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

/** Prompt chip projection referencing an unresolved artifact review comment. */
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

const DEFAULT_MAX_QUOTE_CHARS = 180;

/** Default upper bound on pinned design preview targets per artifact. */
export const DEFAULT_MAX_PREVIEW_PINS = 64;

export function sanitizeRefSegment(segment: string): string {
  return segment.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'item';
}

/**
 * Formats a line/block review comment into a chip-safe composer reference.
 * Escapes `&`, `<`, `>`, `"`, and newlines so untrusted comment text can never
 * forge `<mention>` or `<quote>` framing tags.
 */
export function formatReviewCommentChip(
  comment: ArtifactReviewComment,
  maxQuoteChars: number = DEFAULT_MAX_QUOTE_CHARS
): ReviewCommentChip {
  const safeArtifact = sanitizeRefSegment(comment.artifactId);
  const safeBlock = sanitizeRefSegment(comment.blockId);
  const safeComment = sanitizeRefSegment(comment.id);
  const ref = `artifact-comment:${safeArtifact}:${safeBlock}:${safeComment}`;

  const humanTarget =
    comment.targetLabel?.trim() || comment.pinLabel?.trim() || '';
  const lineSuffix =
    comment.lineStart !== undefined
      ? comment.lineEnd !== undefined && comment.lineEnd !== comment.lineStart
        ? `L${comment.lineStart}-${comment.lineEnd}`
        : `L${comment.lineStart}`
      : humanTarget || safeBlock;

  const limit =
    Number.isFinite(maxQuoteChars) && maxQuoteChars > 8
      ? Math.floor(maxQuoteChars)
      : DEFAULT_MAX_QUOTE_CHARS;

  const rawQuote = comment.quote.replace(/[\r\n]+/g, ' ').trim();
  const clippedQuote =
    rawQuote.length > limit ? `${rawQuote.slice(0, limit - 1)}…` : rawQuote;
  const escapedQuote = escapePromptXmlAttr(clippedQuote).trim();
  const escapedBody = escapePromptXmlAttr(comment.body).trim();
  const rawLabel = (
    comment.lineStart === undefined && humanTarget
      ? `Comment on ${humanTarget}`
      : `Comment ${lineSuffix}`
  ).trim();
  const label = escapePromptXmlAttr(rawLabel).trim();
  const mentionTag = formatPromptMention({ label: rawLabel, ref });
  const safeText = escapedQuote
    ? `${mentionTag} "${escapedQuote}" -> ${escapedBody}`
    : `${mentionTag} ${escapedBody}`;

  return {
    artifactId: comment.artifactId,
    blockId: comment.blockId,
    commentId: comment.id,
    label,
    mentionTag,
    quote: escapedQuote,
    ref,
    safeText,
  };
}

/**
 * Clamps finite relative pin coordinates to `[0, 1]`, defaulting non-finite
 * inputs to `0.5`.
 */
export function normalizePreviewPinCoords(
  x: unknown,
  y: unknown
): Readonly<{ pinX: number; pinY: number }> {
  const clamp = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0.5;
    if (value < 0) return 0;
    if (value > 1) return 1;

    return Math.round(value * 10_000) / 10_000;
  };

  return { pinX: clamp(x), pinY: clamp(y) };
}

/**
 * Resolves whether a preview comment pin can anchor to a visible non-zero
 * target rect, falling back to `'orphaned'` when hidden or removed.
 */
export function resolvePreviewPinAnchor(
  comment: ArtifactReviewComment,
  visibleTargets: ReadonlyMap<
    string,
    Readonly<{ height: number; width: number }>
  >
): 'anchored' | 'orphaned' {
  const key = comment.targetId ?? comment.blockId;
  if (!key) return 'orphaned';
  const rect = visibleTargets.get(key);
  if (
    !rect ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return 'orphaned';
  }

  return 'anchored';
}

/**
 * Formats a visual preview comment pin into an XML-escaped `<mention>` chip
 * for `PromptEditor`, preventing tag or newline injection.
 */
export function formatPreviewPinChip(
  comment: ArtifactReviewComment,
  maxQuoteChars: number = DEFAULT_MAX_QUOTE_CHARS
): ReviewCommentChip {
  const safeArtifact = sanitizeRefSegment(comment.artifactId);
  const rawTarget = comment.targetId ?? comment.blockId;
  const safeTarget = sanitizeRefSegment(rawTarget);
  const safePin = sanitizeRefSegment(comment.id);
  const ref = `artifact-pin:${safeArtifact}:${safeTarget}:${safePin}`;
  const coords = normalizePreviewPinCoords(comment.pinX, comment.pinY);

  const limit =
    Number.isFinite(maxQuoteChars) && maxQuoteChars > 8
      ? Math.floor(maxQuoteChars)
      : DEFAULT_MAX_QUOTE_CHARS;

  const rawQuote = comment.quote.replace(/[\r\n]+/g, ' ').trim();
  const clippedQuote =
    rawQuote.length > limit ? `${rawQuote.slice(0, limit - 1)}…` : rawQuote;
  const escapedQuote = escapePromptXmlAttr(clippedQuote).trim();
  const escapedBody = escapePromptXmlAttr(comment.body).trim();
  const rawLabel = `Pin ${comment.pinLabel?.trim() || `#${safeTarget}`}`.trim();
  const label = escapePromptXmlAttr(rawLabel).trim();
  const mentionTag = formatPromptMention({ label: rawLabel, ref });
  const pct = `(${Math.round(coords.pinX * 100)}%,${Math.round(coords.pinY * 100)}%)`;
  const safeText = escapedQuote
    ? `${mentionTag} ${pct} "${escapedQuote}" -> ${escapedBody}`
    : `${mentionTag} ${pct} ${escapedBody}`;

  return {
    artifactId: comment.artifactId,
    blockId: rawTarget,
    commentId: comment.id,
    label,
    mentionTag,
    quote: escapedQuote,
    ref,
    safeText,
  };
}
