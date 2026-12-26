import { escapePromptXmlAttr, formatPromptMention } from '../prompt';

/** Supported side-by-side artifact types edited inside the agent workspace. */
export type AgentArtifactKind = 'code' | 'doc' | 'plan';

/** Workspace autonomy ceiling controlling whether agent edits propose, pause, or apply automatically. */
export type AgentPermissionTier = 'auto' | 'propose-only' | 'supervised';

/** Effective editor access mode derived from the resolved permission tier. */
export type AgentWorkspaceAccess = 'edit' | 'suggest';

/** Delivery mode determining whether agent writes commit directly or as tracked suggestions. */
export type AgentWorkspaceDelivery = 'direct' | 'suggest';

/** Resolved effective permission tier paired with escalation and invalid-input diagnostics. */
export type PermissionResolution = Readonly<{
  cap: AgentPermissionTier;
  effective: AgentPermissionTier;
  escalated: boolean;
  invalidRequested: boolean;
  requested: AgentPermissionTier;
}>;

/** Single equal, inserted, or deleted word-level diff span between artifact revisions. */
export type WordDiffSpan = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Progressive slice of word-level diff spans revealed during streaming artifact updates. */
export type StreamedWordDiffResult = Readonly<{
  complete: boolean;
  spans: readonly WordDiffSpan[];
  totalWords: number;
  visibleWordCount: number;
}>;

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

/** Saved point-in-time snapshot of an artifact document with metadata and bookmark flag. */
export type ArtifactCheckpoint = Readonly<{
  artifactId: string;
  authorId: string;
  bookmarked?: boolean;
  createdAt: number;
  documentJson: string;
  documentSha256?: string;
  id: string;
  label: string;
  parentCheckpointId?: string;
  permissionTier: AgentPermissionTier;
  receiptToken?: string;
  targetCheckpointId?: string;
  turnIndex: number;
  version: number;
}>;

/** Share configuration controlling audience, comments, and checkpoint pinning for an artifact. */
export type ArtifactShareSpec = Readonly<{
  allowComments?: boolean;
  artifactId: string;
  audience: string;
  checkpointId?: string;
  createdAt: number;
  createdBy: string;
  expiresAt: number;
  revokedAt?: number | null;
  shareId: string;
  shareSeq: number;
}>;

/** Summary metadata describing one artifact tab inside an agent workspace. */
export type AgentArtifactDescriptor = Readonly<{
  id: string;
  kind: AgentArtifactKind;
  language?: string;
  title: string;
  updatedAt: number;
  version: number;
}>;

/** Default retention limit for checkpoints kept per artifact. */
export const DEFAULT_MAX_CHECKPOINTS = 50;

const DEFAULT_MAX_LCS_CELLS = 250_000;

export const DEFAULT_MAX_QUOTE_CHARS = 180;

/** Default upper bound on pinned design preview targets per artifact. */
export const DEFAULT_MAX_PREVIEW_PINS = 64;

/** Document record-set key storing per-block artifact design token overrides. */
export const ARTIFACT_DESIGN_RECORD_SET = 'artifactDesignState';

/** Allowlisted semantic color tones for artifact design token overrides. */
export const ARTIFACT_DESIGN_TONES = [
  'amber',
  'blue',
  'emerald',
  'rose',
  'violet',
  'zinc',
] as const;

/** Allowlisted accent palettes for artifact design token overrides. */
export const ARTIFACT_DESIGN_ACCENTS = [
  'blue',
  'default',
  'emerald',
  'violet',
] as const;

/** Allowlisted density presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_PADDINGS = [
  'comfortable',
  'compact',
  'spacious',
] as const;

/** Allowlisted border-radius presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_RADII = [
  '2xl',
  'full',
  'lg',
  'md',
  'sm',
  'xl',
] as const;

/** Allowlisted surface elevation presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_SURFACES = [
  'dark',
  'default',
  'elevated',
  'subtle',
] as const;

/** Union of allowlisted artifact design tone values. */
export type ArtifactDesignTone = (typeof ARTIFACT_DESIGN_TONES)[number];

/** Union of allowlisted artifact design accent values. */
export type ArtifactDesignAccent = (typeof ARTIFACT_DESIGN_ACCENTS)[number];

/** Union of allowlisted artifact design padding values. */
export type ArtifactDesignPadding = (typeof ARTIFACT_DESIGN_PADDINGS)[number];

/** Union of allowlisted artifact design corner radius values. */
export type ArtifactDesignRadius = (typeof ARTIFACT_DESIGN_RADII)[number];

/** Union of allowlisted artifact design surface values. */
export type ArtifactDesignSurface = (typeof ARTIFACT_DESIGN_SURFACES)[number];

/** Property names permitted inside an artifact design token override record. */
export type ArtifactDesignTokenKey =
  | 'accent'
  | 'padding'
  | 'radius'
  | 'surface'
  | 'tone';

/** Ordered tuple of allowlisted artifact design token keys. */
export const ARTIFACT_DESIGN_TOKEN_KEYS: readonly ArtifactDesignTokenKey[] = [
  'accent',
  'padding',
  'radius',
  'surface',
  'tone',
];

/** Partial map of validated design token overrides applied to an artifact block. */
export type ArtifactDesignTokenValues = Readonly<{
  accent?: ArtifactDesignAccent;
  padding?: ArtifactDesignPadding;
  radius?: ArtifactDesignRadius;
  surface?: ArtifactDesignSurface;
  tone?: ArtifactDesignTone;
}>;

/** Design token override record anchored to a specific target block identifier. */
export type ArtifactDesignRecord = Readonly<
  ArtifactDesignTokenValues & {
    targetId: string;
  }
>;

export type ArtifactDesignDiff = Readonly<{
  after: string;
  before: string;
  targetId: string;
  token: ArtifactDesignTokenKey;
}>;

export type ArtifactDesignValidationResult =
  | Readonly<{ ok: true; record: ArtifactDesignRecord }>
  | Readonly<{
      code:
        | 'design-record-invalid'
        | 'design-target-invalid'
        | 'design-token-invalid-value'
        | 'design-token-unknown-key';
      ok: false;
      reason: string;
      token?: string;
    }>;

/** Provenance record linking a forked artifact back to its source share and receipt token. */
export type ArtifactForkLineage = Readonly<{
  forkedAt: number;
  forkedBy: string;
  forkedFromShareId: string;
  receiptToken?: string;
  snapshotSha256: string;
}>;

export type BuildLocalArtifactForkInput = Readonly<{
  document: Readonly<Record<string, unknown>>;
  forkedAt: number;
  forkedBy: string;
  kind: AgentArtifactKind;
  language?: string;
  newArtifactId: string;
  receiptToken?: string;
  shareId: string;
  snapshotSha256: string;
  title: string;
}>;

export type LocalArtifactForkResult = Readonly<{
  artifact: AgentArtifactDescriptor;
  checkpoint: ArtifactCheckpoint;
  comments: readonly ArtifactReviewComment[];
  document: Readonly<Record<string, unknown>>;
  documentJson: string;
  lineage: ArtifactForkLineage;
}>;

const PERMISSION_RANKS: Readonly<Record<AgentPermissionTier, 0 | 1 | 2>> = {
  auto: 2,
  'propose-only': 0,
  supervised: 1,
};

const VALID_ARTIFACT_KINDS = new Set<string>(['code', 'doc', 'plan']);

/** Type guard verifying a value is a supported agent artifact kind. */
export function isAgentArtifactKind(
  value: unknown
): value is AgentArtifactKind {
  return typeof value === 'string' && VALID_ARTIFACT_KINDS.has(value);
}

/** Parses an untrusted permission tier value or returns null when unrecognized. */
export function parsePermissionTier(
  value: unknown
): AgentPermissionTier | null {
  if (value === 'propose-only' || value === 'supervised' || value === 'auto') {
    return value;
  }

  return null;
}

/** Maps a permission tier to its numeric rank for monotonic clamping. */
export function permissionTierRank(tier: AgentPermissionTier): 0 | 1 | 2 {
  return PERMISSION_RANKS[tier];
}

/** Returns the most restrictive tier across the provided permission values. */
export function minPermissionTier(
  ...tiers: ReadonlyArray<AgentPermissionTier | null | undefined>
): AgentPermissionTier {
  let lowest: AgentPermissionTier = 'auto';
  let sawValid = false;

  for (const tier of tiers) {
    if (tier === null || tier === undefined) continue;
    const parsed = parsePermissionTier(tier);
    if (!parsed) return 'propose-only';
    sawValid = true;
    if (PERMISSION_RANKS[parsed] < PERMISSION_RANKS[lowest]) {
      lowest = parsed;
    }
  }

  return sawValid ? lowest : 'propose-only';
}

/** Clamps a requested permission tier against the managed cap and flags escalation attempts. */
export function resolvePermissionTier(
  requested: unknown,
  managedCap: AgentPermissionTier
): PermissionResolution {
  const safeCap = parsePermissionTier(managedCap) ?? 'propose-only';
  const parsedRequested = parsePermissionTier(requested);

  if (!parsedRequested) {
    return {
      cap: safeCap,
      effective: 'propose-only',
      escalated: true,
      invalidRequested: true,
      requested: 'propose-only',
    };
  }

  const escalated =
    PERMISSION_RANKS[parsedRequested] > PERMISSION_RANKS[safeCap];

  return {
    cap: safeCap,
    effective: escalated ? safeCap : parsedRequested,
    escalated,
    invalidRequested: false,
    requested: parsedRequested,
  };
}

/** Maps a workspace permission tier to Plate's `EditorAgentAccess` (`'edit' | 'suggest'`). */
export function permissionTierToAgentAccess(
  tier: AgentPermissionTier
): AgentWorkspaceAccess {
  return tier === 'auto' ? 'edit' : 'suggest';
}

/** Maps a workspace permission tier to per-call `editor_edit` delivery (`'direct' | 'suggest'`). */
export function permissionTierToDelivery(
  tier: AgentPermissionTier
): AgentWorkspaceDelivery {
  return tier === 'auto' ? 'direct' : 'suggest';
}

/**
 * Matches `business/src/registry/security-kernel/canonical.ts` byte-for-byte:
 * UTF-16 code-unit `.sort()`, omitting `undefined` object entries, encoding
 * `undefined` array slots and top-level `undefined` as `null`.
 */
export function canonicalizeWorkspaceJson(value: unknown): string {
  if (value === undefined) {
    return 'null';
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? 'null' : canonicalizeWorkspaceJson(item)
    );

    return `[${items.join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];

  for (const key of keys) {
    const entryValue = record[key];
    if (entryValue === undefined) continue;
    entries.push(
      `${JSON.stringify(key)}:${canonicalizeWorkspaceJson(entryValue)}`
    );
  }

  return `{${entries.join(',')}}`;
}

function tokenizeWords(text: string): string[] {
  if (text.length === 0) return [];
  const matches = text.match(/\S+|\s+/g);

  return matches ?? [];
}

function pushSpan(
  spans: Array<{ kind: WordDiffSpan['kind']; text: string }>,
  kind: WordDiffSpan['kind'],
  text: string
): void {
  if (text.length === 0) return;
  const last = spans.at(-1);
  if (last && last.kind === kind) {
    last.text += text;

    return;
  }
  spans.push({ kind, text });
}

function countNonWhitespaceTokens(tokens: readonly string[]): number {
  let count = 0;
  for (const token of tokens) {
    if (/\S/.test(token)) count += 1;
  }
  return count;
}

function countWordsInText(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

// Collapse whitespace-only equal bridges between adjacent edits so replaced
// phrases read as one deleted run followed by one inserted run.
function coalesceWhitespaceBridges(
  rawSpans: readonly WordDiffSpan[]
): Array<{ kind: WordDiffSpan['kind']; text: string }> {
  const out: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
  let delBuf = '';
  let insBuf = '';

  const flush = () => {
    if (delBuf.length > 0) {
      pushSpan(out, 'delete', delBuf);
      delBuf = '';
    }
    if (insBuf.length > 0) {
      pushSpan(out, 'insert', insBuf);
      insBuf = '';
    }
  };

  for (let index = 0; index < rawSpans.length; index += 1) {
    const span = rawSpans[index];
    if (span.kind === 'delete') {
      delBuf += span.text;
      continue;
    }
    if (span.kind === 'insert') {
      insBuf += span.text;
      continue;
    }

    const hasOpenEdit = delBuf.length > 0 || insBuf.length > 0;
    const next = rawSpans[index + 1];
    if (hasOpenEdit && next && next.kind !== 'equal' && !/\S/.test(span.text)) {
      delBuf += span.text;
      insBuf += span.text;
      continue;
    }

    flush();
    pushSpan(out, 'equal', span.text);
  }

  flush();
  return out;
}

const REWRITE_COLLAPSE_MIN_CHANGED_WORDS = 3;
const REWRITE_COLLAPSE_MAX_KEPT_RATIO = 0.4;
const REWRITE_COLLAPSE_FRAGMENTED_GROUPS = 3;
const REWRITE_COLLAPSE_FRAGMENTED_MAX_KEPT_RATIO = 0.55;
const REWRITE_COLLAPSE_MAX_AFFIX_WORDS = 2;

function countEditGroups(spans: readonly WordDiffSpan[]): number {
  let groups = 0;
  let inEdit = false;
  for (const span of spans) {
    if (span.kind === 'equal') {
      inEdit = false;
    } else if (!inEdit) {
      groups += 1;
      inEdit = true;
    }
  }
  return groups;
}

// Shift shared boundary whitespace out of the leading edge of a deleted or
// inserted span so a line wrap never paints a dangling space sliver before the
// changed word.
function normalizeBoundaryWhitespace(
  spans: Array<{ kind: WordDiffSpan['kind']; text: string }>
): Array<{ kind: WordDiffSpan['kind']; text: string }> {
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1];
    const curr = spans[i];
    if (prev.kind !== 'equal' || curr.kind === 'equal') continue;

    const lead = curr.text.match(/^(\s+)/)?.[1];
    if (!lead || /\s$/.test(prev.text)) continue;

    const next = spans[i + 1];
    if (
      next &&
      next.kind !== 'equal' &&
      next.kind !== curr.kind &&
      next.text.startsWith(lead)
    ) {
      prev.text += lead;
      curr.text = curr.text.slice(lead.length);
      next.text = next.text.slice(lead.length);
      continue;
    }

    if (next && next.kind === 'equal' && next.text.startsWith(lead)) {
      prev.text += lead;
      curr.text = curr.text.slice(lead.length) + lead;
      next.text = next.text.slice(lead.length);
    }
  }

  return spans.filter((span) => span.text.length > 0);
}

/**
 * Deterministic word-level diff bounded by flat `Int32Array` cell count
 * (`m * n <= maxCells`, default 250,000 = <= 1 MB) after common prefix/suffix
 * trimming. Falls back to linear prefix/suffix diff above the cell cap.
 */
export function diffWords(
  beforeText: string,
  afterText: string,
  maxCells: number = DEFAULT_MAX_LCS_CELLS
): readonly WordDiffSpan[] {
  if (beforeText === afterText) {
    return beforeText.length > 0 ? [{ kind: 'equal', text: beforeText }] : [];
  }

  const beforeTokens = tokenizeWords(beforeText);
  const afterTokens = tokenizeWords(afterText);

  let prefix = 0;
  const minLen = Math.min(beforeTokens.length, afterTokens.length);
  while (prefix < minLen && beforeTokens[prefix] === afterTokens[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeTokens[beforeTokens.length - 1 - suffix] ===
      afterTokens[afterTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const spans: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
  if (prefix > 0) {
    pushSpan(spans, 'equal', beforeTokens.slice(0, prefix).join(''));
  }

  const aMid = beforeTokens.slice(prefix, beforeTokens.length - suffix);
  const bMid = afterTokens.slice(prefix, afterTokens.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  const cellLimit =
    Number.isFinite(maxCells) && maxCells > 0
      ? Math.floor(maxCells)
      : DEFAULT_MAX_LCS_CELLS;

  if (m === 0) {
    if (n > 0) pushSpan(spans, 'insert', bMid.join(''));
  } else if (n === 0) {
    pushSpan(spans, 'delete', aMid.join(''));
  } else if (m * n > cellLimit) {
    pushSpan(spans, 'delete', aMid.join(''));
    pushSpan(spans, 'insert', bMid.join(''));
  } else {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (aMid[i] === bMid[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    const rawMid: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        pushSpan(rawMid, 'equal', aMid[i]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        pushSpan(rawMid, 'delete', aMid[i]);
        i += 1;
      } else {
        pushSpan(rawMid, 'insert', bMid[j]);
        j += 1;
      }
    }
    while (i < m) {
      pushSpan(rawMid, 'delete', aMid[i]);
      i += 1;
    }
    while (j < n) {
      pushSpan(rawMid, 'insert', bMid[j]);
      j += 1;
    }

    const cleanedMid = coalesceWhitespaceBridges(rawMid);
    const beforeWords = countNonWhitespaceTokens(beforeTokens);
    const afterWords = countNonWhitespaceTokens(afterTokens);
    const prefixWords = countNonWhitespaceTokens(beforeTokens.slice(0, prefix));
    const suffixWords =
      suffix > 0
        ? countNonWhitespaceTokens(
            beforeTokens.slice(beforeTokens.length - suffix)
          )
        : 0;
    let midKeptWords = 0;
    for (const span of cleanedMid) {
      if (span.kind === 'equal') {
        midKeptWords += countWordsInText(span.text);
      }
    }
    const keptWords = prefixWords + midKeptWords + suffixWords;
    const deletedWords = beforeWords - keptWords;
    const insertedWords = afterWords - keptWords;
    const maxWords = Math.max(beforeWords, afterWords);
    const editGroups = countEditGroups(cleanedMid);
    const isLowOverlapRewrite =
      keptWords / maxWords < REWRITE_COLLAPSE_MAX_KEPT_RATIO;
    const isFragmentedRewrite =
      editGroups >= REWRITE_COLLAPSE_FRAGMENTED_GROUPS &&
      keptWords / maxWords < REWRITE_COLLAPSE_FRAGMENTED_MAX_KEPT_RATIO;

    if (
      editGroups >= 2 &&
      deletedWords >= REWRITE_COLLAPSE_MIN_CHANGED_WORDS &&
      insertedWords >= REWRITE_COLLAPSE_MIN_CHANGED_WORDS &&
      maxWords > 0 &&
      (isLowOverlapRewrite || isFragmentedRewrite)
    ) {
      if (
        prefixWords <= REWRITE_COLLAPSE_MAX_AFFIX_WORDS &&
        suffixWords <= REWRITE_COLLAPSE_MAX_AFFIX_WORDS
      ) {
        return [
          { kind: 'delete', text: beforeText },
          { kind: 'insert', text: afterText },
        ];
      }
      pushSpan(spans, 'delete', aMid.join(''));
      pushSpan(spans, 'insert', bMid.join(''));
    } else {
      for (const span of cleanedMid) {
        pushSpan(spans, span.kind, span.text);
      }
    }
  }

  if (suffix > 0) {
    pushSpan(
      spans,
      'equal',
      beforeTokens.slice(beforeTokens.length - suffix).join('')
    );
  }

  return normalizeBoundaryWhitespace(spans);
}

function revealInsertSpanWords(
  text: string,
  maxWords: number
): Readonly<{ revealed: string; usedWords: number }> {
  if (maxWords <= 0 || !text) return { revealed: '', usedWords: 0 };
  const tokens = tokenizeWords(text);
  let words = 0;
  let endTokenIndex = -1;

  for (let i = 0; i < tokens.length; i += 1) {
    if (/\S/.test(tokens[i])) {
      words += 1;
      if (words <= maxWords) {
        endTokenIndex = i;
      }
      if (words === maxWords) break;
    }
  }

  if (endTokenIndex < 0) return { revealed: '', usedWords: 0 };
  if (words < maxWords) {
    return { revealed: text, usedWords: words };
  }

  return {
    revealed: tokens.slice(0, endTokenIndex + 1).join(''),
    usedWords: words,
  };
}

/**
 * Computes a progressive word-level tracked diff for streamed agent rewrites.
 * Fixes the diff structure up front and only grows inserted spans so words
 * never un-strike or rearrange mid-stream.
 */
export function computeStreamedWordDiff(
  beforeText: string,
  afterText: string,
  revealedWords?: number
): StreamedWordDiffResult {
  const finalSpans = diffWords(beforeText, afterText);
  const totalWords = countWordsInText(afterText);

  if (revealedWords === undefined) {
    return {
      complete: true,
      spans: finalSpans,
      totalWords,
      visibleWordCount: totalWords,
    };
  }

  const clamped =
    Number.isFinite(revealedWords) && revealedWords > 0
      ? Math.min(totalWords, Math.floor(revealedWords))
      : 0;

  if (clamped >= totalWords) {
    return {
      complete: true,
      spans: finalSpans,
      totalWords,
      visibleWordCount: totalWords,
    };
  }

  let remaining = clamped;
  const spans: WordDiffSpan[] = [];

  for (const span of finalSpans) {
    if (span.kind === 'delete') {
      pushSpan(spans, 'delete', span.text);
      continue;
    }
    if (span.kind === 'equal') {
      pushSpan(spans, 'equal', span.text);
      remaining = Math.max(0, remaining - countWordsInText(span.text));
      continue;
    }
    if (remaining <= 0) continue;
    const { revealed, usedWords } = revealInsertSpanWords(span.text, remaining);
    if (revealed) {
      pushSpan(spans, 'insert', revealed);
    }
    remaining = Math.max(0, remaining - usedWords);
  }

  return {
    complete: false,
    spans,
    totalWords,
    visibleWordCount: clamped,
  };
}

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
 * Appends an immutable turn checkpoint while preserving existing checkpoints
 * and enforcing a bounded history cap. Bookmarked checkpoints are preserved
 * ahead of unbookmarked entries when pruning above `maxEntries`.
 */
export function appendArtifactCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  next: ArtifactCheckpoint,
  maxEntries: number = DEFAULT_MAX_CHECKPOINTS
): readonly ArtifactCheckpoint[] {
  const limit =
    Number.isFinite(maxEntries) && maxEntries >= 1
      ? Math.floor(maxEntries)
      : DEFAULT_MAX_CHECKPOINTS;
  const combined = [...checkpoints, next];

  if (combined.length <= limit) {
    return combined;
  }

  let excess = combined.length - limit;
  const dropIndices = new Set<number>();

  for (let i = 0; i < combined.length - 1 && excess > 0; i += 1) {
    if (!combined[i].bookmarked) {
      dropIndices.add(i);
      excess -= 1;
    }
  }

  for (let i = 0; i < combined.length - 1 && excess > 0; i += 1) {
    if (!dropIndices.has(i)) {
      dropIndices.add(i);
      excess -= 1;
    }
  }

  return combined.filter((_, index) => !dropIndices.has(index));
}

/**
 * Toggles or sets a checkpoint's `bookmarked` milestone flag without mutating
 * checkpoint ordering, version numbers, or history.
 */
export function toggleCheckpointBookmark(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string,
  bookmarked?: boolean
): readonly ArtifactCheckpoint[] {
  if (!checkpointId) return checkpoints;
  let changed = false;

  const updated = checkpoints.map((checkpoint) => {
    if (checkpoint.id !== checkpointId) return checkpoint;
    const nextBookmarked =
      bookmarked === undefined ? !checkpoint.bookmarked : bookmarked;
    if (Boolean(checkpoint.bookmarked) === nextBookmarked) {
      return checkpoint;
    }
    changed = true;

    return {
      ...checkpoint,
      bookmarked: nextBookmarked,
    };
  });

  return changed ? updated : checkpoints;
}

/**
 * Looks up a checkpoint by ID without mutating checkpoint history.
 */
export function resolveRewindCheckpoint(
  checkpoints: readonly ArtifactCheckpoint[],
  checkpointId: string
): Readonly<{ checkpoint: ArtifactCheckpoint; index: number }> | null {
  if (!checkpointId) return null;

  for (let index = checkpoints.length - 1; index >= 0; index -= 1) {
    const checkpoint = checkpoints[index];
    if (checkpoint.id === checkpointId) {
      return { checkpoint, index };
    }
  }

  return null;
}

/**
 * Fails closed on non-finite timestamps, `nowMs >= share.expiresAt`, or any
 * non-nullish `revokedAt` (including `0`).
 */
export function isArtifactShareActive(
  share: ArtifactShareSpec,
  nowMs: number = Date.now()
): boolean {
  if (!Number.isFinite(nowMs) || !Number.isFinite(share.expiresAt)) {
    return false;
  }
  if (share.revokedAt !== null && share.revokedAt !== undefined) {
    return false;
  }

  return nowMs < share.expiresAt;
}

export const FORBIDDEN_DESIGN_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
]);
