// Zero-dependency Web-Standard (ES2023+DOM, "types": []) engine shared
// byte-identically across MIT copied registry, Pro @plate-pro/agent-workspace,
// and Business @plate-business/security-kernel.

export type AgentArtifactKind = 'code' | 'doc' | 'plan';

export type AgentPermissionTier = 'auto' | 'propose-only' | 'supervised';

export type AgentWorkspaceAccess = 'edit' | 'suggest';

export type AgentWorkspaceDelivery = 'direct' | 'suggest';

export type PermissionResolution = Readonly<{
  cap: AgentPermissionTier;
  effective: AgentPermissionTier;
  escalated: boolean;
  invalidRequested: boolean;
  requested: AgentPermissionTier;
}>;

export type WordDiffSpan = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

export type StreamedWordDiffResult = Readonly<{
  complete: boolean;
  spans: readonly WordDiffSpan[];
  totalWords: number;
  visibleWordCount: number;
}>;

export type ArtifactReviewComment = Readonly<{
  artifactId: string;
  authorId: string;
  blockId: string;
  body: string;
  createdAt: number;
  id: string;
  lineEnd?: number;
  lineStart?: number;
  quote: string;
  resolved?: boolean;
}>;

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

export type ArtifactCheckpoint = Readonly<{
  artifactId: string;
  authorId: string;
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

export type AgentArtifactDescriptor = Readonly<{
  id: string;
  kind: AgentArtifactKind;
  language?: string;
  title: string;
  updatedAt: number;
  version: number;
}>;

export const DEFAULT_MAX_CHECKPOINTS = 50;
export const DEFAULT_MAX_LCS_CELLS = 250_000;
export const DEFAULT_MAX_QUOTE_CHARS = 180;

const PERMISSION_RANKS: Readonly<Record<AgentPermissionTier, 0 | 1 | 2>> = {
  auto: 2,
  'propose-only': 0,
  supervised: 1,
};

const VALID_ARTIFACT_KINDS = new Set<string>(['code', 'doc', 'plan']);

export function isAgentArtifactKind(
  value: unknown
): value is AgentArtifactKind {
  return typeof value === 'string' && VALID_ARTIFACT_KINDS.has(value);
}

export function parsePermissionTier(
  value: unknown
): AgentPermissionTier | null {
  if (value === 'propose-only' || value === 'supervised' || value === 'auto') {
    return value;
  }

  return null;
}

export function permissionTierRank(tier: AgentPermissionTier): 0 | 1 | 2 {
  return PERMISSION_RANKS[tier];
}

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

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        pushSpan(spans, 'equal', aMid[i]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        pushSpan(spans, 'delete', aMid[i]);
        i += 1;
      } else {
        pushSpan(spans, 'insert', bMid[j]);
        j += 1;
      }
    }
    while (i < m) {
      pushSpan(spans, 'delete', aMid[i]);
      i += 1;
    }
    while (j < n) {
      pushSpan(spans, 'insert', bMid[j]);
      j += 1;
    }
  }

  if (suffix > 0) {
    pushSpan(
      spans,
      'equal',
      beforeTokens.slice(beforeTokens.length - suffix).join('')
    );
  }

  return spans;
}

/**
 * Computes a progressive word-level tracked diff for streamed agent rewrites.
 * Clamps `revealedWords` to a finite non-negative integer.
 */
export function computeStreamedWordDiff(
  beforeText: string,
  afterText: string,
  revealedWords?: number
): StreamedWordDiffResult {
  const afterTokens = tokenizeWords(afterText);
  const wordTokenIndexes: number[] = [];

  for (let i = 0; i < afterTokens.length; i += 1) {
    if (/\S/.test(afterTokens[i])) {
      wordTokenIndexes.push(i);
    }
  }

  const totalWords = wordTokenIndexes.length;

  if (revealedWords === undefined) {
    return {
      complete: true,
      spans: diffWords(beforeText, afterText),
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
      spans: diffWords(beforeText, afterText),
      totalWords,
      visibleWordCount: totalWords,
    };
  }

  const partialAfter =
    clamped === 0
      ? ''
      : afterTokens.slice(0, wordTokenIndexes[clamped - 1] + 1).join('');

  return {
    complete: false,
    spans: diffWords(beforeText, partialAfter),
    totalWords,
    visibleWordCount: clamped,
  };
}

function escapeXmlField(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .trim();
}

function sanitizeRefSegment(segment: string): string {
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

  const lineSuffix =
    comment.lineStart !== undefined
      ? comment.lineEnd !== undefined && comment.lineEnd !== comment.lineStart
        ? `L${comment.lineStart}-${comment.lineEnd}`
        : `L${comment.lineStart}`
      : safeBlock;

  const limit =
    Number.isFinite(maxQuoteChars) && maxQuoteChars > 8
      ? Math.floor(maxQuoteChars)
      : DEFAULT_MAX_QUOTE_CHARS;

  const rawQuote = comment.quote.replace(/[\r\n]+/g, ' ').trim();
  const clippedQuote =
    rawQuote.length > limit ? `${rawQuote.slice(0, limit - 1)}…` : rawQuote;
  const escapedQuote = escapeXmlField(clippedQuote);
  const escapedBody = escapeXmlField(comment.body);
  const label = escapeXmlField(`Comment ${lineSuffix}`);
  const mentionTag = `<mention ref="${escapeXmlField(ref)}">${label}</mention>`;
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
 * and enforcing a bounded history cap.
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

  return combined.slice(combined.length - limit);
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
