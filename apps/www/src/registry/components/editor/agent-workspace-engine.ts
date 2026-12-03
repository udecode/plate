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
  pinLabel?: string;
  pinX?: number;
  pinY?: number;
  quote: string;
  resolved?: boolean;
  targetId?: string;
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
export const DEFAULT_MAX_PREVIEW_PINS = 64;

export const ARTIFACT_DESIGN_RECORD_SET = 'artifactDesignState';

export const ARTIFACT_DESIGN_TONES = [
  'amber',
  'blue',
  'emerald',
  'rose',
  'violet',
  'zinc',
] as const;

export const ARTIFACT_DESIGN_ACCENTS = [
  'blue',
  'default',
  'emerald',
  'violet',
] as const;

export const ARTIFACT_DESIGN_PADDINGS = [
  'comfortable',
  'compact',
  'spacious',
] as const;

export const ARTIFACT_DESIGN_RADII = [
  '2xl',
  'full',
  'lg',
  'md',
  'sm',
  'xl',
] as const;

export const ARTIFACT_DESIGN_SURFACES = [
  'dark',
  'default',
  'elevated',
  'subtle',
] as const;

export type ArtifactDesignTone = (typeof ARTIFACT_DESIGN_TONES)[number];
export type ArtifactDesignAccent = (typeof ARTIFACT_DESIGN_ACCENTS)[number];
export type ArtifactDesignPadding = (typeof ARTIFACT_DESIGN_PADDINGS)[number];
export type ArtifactDesignRadius = (typeof ARTIFACT_DESIGN_RADII)[number];
export type ArtifactDesignSurface = (typeof ARTIFACT_DESIGN_SURFACES)[number];

export type ArtifactDesignTokenKey =
  | 'accent'
  | 'padding'
  | 'radius'
  | 'surface'
  | 'tone';

export const ARTIFACT_DESIGN_TOKEN_KEYS: readonly ArtifactDesignTokenKey[] = [
  'accent',
  'padding',
  'radius',
  'surface',
  'tone',
];

export type ArtifactDesignTokenValues = Readonly<{
  accent?: ArtifactDesignAccent;
  padding?: ArtifactDesignPadding;
  radius?: ArtifactDesignRadius;
  surface?: ArtifactDesignSurface;
  tone?: ArtifactDesignTone;
}>;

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

const FORBIDDEN_DESIGN_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
]);

const DESIGN_TOKEN_VALUE_SETS: Readonly<
  Record<ArtifactDesignTokenKey, ReadonlySet<string>>
> = {
  accent: new Set<string>(ARTIFACT_DESIGN_ACCENTS),
  padding: new Set<string>(ARTIFACT_DESIGN_PADDINGS),
  radius: new Set<string>(ARTIFACT_DESIGN_RADII),
  surface: new Set<string>(ARTIFACT_DESIGN_SURFACES),
  tone: new Set<string>(ARTIFACT_DESIGN_TONES),
};

const DESIGN_TOKEN_KEY_SET = new Set<string>(ARTIFACT_DESIGN_TOKEN_KEYS);

const SAFE_DESIGN_TARGET_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSafeArtifactDesignTargetId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_DESIGN_TARGET_ID_RE.test(value) &&
    !FORBIDDEN_DESIGN_KEYS.has(value)
  );
}

/**
 * Validates one `artifactDesignState` record against closed enum token sets.
 * Rejects prototype keys, undeclared keys, arbitrary CSS/URL strings, and
 * mismatched or unsafe target IDs.
 */
export function validateArtifactDesignRecord(
  value: unknown,
  expectedTargetId?: string
): ArtifactDesignValidationResult {
  if (!isPlainRecord(value)) {
    return {
      code: 'design-record-invalid',
      ok: false,
      reason: 'Design record must be a plain JSON object.',
    };
  }

  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    if (FORBIDDEN_DESIGN_KEYS.has(key)) {
      return {
        code: 'design-token-unknown-key',
        ok: false,
        reason: `Forbidden key "${key}" is not allowed in design records.`,
        token: key,
      };
    }
    if (key !== 'targetId' && !DESIGN_TOKEN_KEY_SET.has(key)) {
      return {
        code: 'design-token-unknown-key',
        ok: false,
        reason: `Unknown design token "${key}" is not allowed.`,
        token: key,
      };
    }
  }

  const rawTargetId = Object.hasOwn(value, 'targetId')
    ? value.targetId
    : expectedTargetId;
  if (!isSafeArtifactDesignTargetId(rawTargetId)) {
    return {
      code: 'design-target-invalid',
      ok: false,
      reason: 'Design record requires a safe non-empty targetId.',
    };
  }
  if (expectedTargetId !== undefined && rawTargetId !== expectedTargetId) {
    return {
      code: 'design-target-invalid',
      ok: false,
      reason: `Design record targetId "${rawTargetId}" must match record key "${expectedTargetId}".`,
    };
  }

  const normalized: {
    accent?: ArtifactDesignAccent;
    padding?: ArtifactDesignPadding;
    radius?: ArtifactDesignRadius;
    surface?: ArtifactDesignSurface;
    targetId: string;
    tone?: ArtifactDesignTone;
  } = { targetId: rawTargetId };

  for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
    if (!Object.hasOwn(value, token) || value[token] === undefined) continue;
    const candidate = value[token];
    if (
      typeof candidate !== 'string' ||
      !DESIGN_TOKEN_VALUE_SETS[token].has(candidate)
    ) {
      return {
        code: 'design-token-invalid-value',
        ok: false,
        reason: `Invalid value for closed design token "${token}".`,
        token,
      };
    }
    if (token === 'accent') {
      normalized.accent = candidate as ArtifactDesignAccent;
    } else if (token === 'padding') {
      normalized.padding = candidate as ArtifactDesignPadding;
    } else if (token === 'radius') {
      normalized.radius = candidate as ArtifactDesignRadius;
    } else if (token === 'surface') {
      normalized.surface = candidate as ArtifactDesignSurface;
    } else if (token === 'tone') {
      normalized.tone = candidate as ArtifactDesignTone;
    }
  }

  return { ok: true, record: normalized };
}

/**
 * Computes deterministic visual-token diffs between two `artifactDesignState`
 * record maps without prototype-key lookups.
 */
export function diffArtifactDesignRecords(
  before: Readonly<Record<string, unknown>> | null | undefined,
  after: Readonly<Record<string, unknown>> | null | undefined
): readonly ArtifactDesignDiff[] {
  const beforeMap = new Map<string, Record<string, unknown>>();
  const afterMap = new Map<string, Record<string, unknown>>();
  const allTargets = new Set<string>();

  if (isPlainRecord(before)) {
    for (const key of Object.getOwnPropertyNames(before)) {
      if (FORBIDDEN_DESIGN_KEYS.has(key)) continue;
      const entry = before[key];
      if (isPlainRecord(entry)) {
        beforeMap.set(key, entry);
        allTargets.add(key);
      }
    }
  }

  if (isPlainRecord(after)) {
    for (const key of Object.getOwnPropertyNames(after)) {
      if (FORBIDDEN_DESIGN_KEYS.has(key)) continue;
      const entry = after[key];
      if (isPlainRecord(entry)) {
        afterMap.set(key, entry);
        allTargets.add(key);
      }
    }
  }

  const diffs: ArtifactDesignDiff[] = [];
  const sortedTargets = [...allTargets].sort();

  for (const targetId of sortedTargets) {
    const prev = beforeMap.get(targetId);
    const next = afterMap.get(targetId);

    for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
      const prevVal =
        prev && Object.hasOwn(prev, token) && typeof prev[token] === 'string'
          ? prev[token]
          : 'default';
      const nextVal =
        next && Object.hasOwn(next, token) && typeof next[token] === 'string'
          ? next[token]
          : 'default';

      if (prevVal !== nextVal) {
        diffs.push({
          after: nextVal,
          before: prevVal,
          targetId,
          token,
        });
      }
    }
  }

  return diffs;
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
  const escapedQuote = escapeXmlField(clippedQuote);
  const escapedBody = escapeXmlField(comment.body);
  const rawLabel = comment.pinLabel?.trim() || `#${safeTarget}`;
  const label = escapeXmlField(`Pin ${rawLabel}`);
  const mentionTag = `<mention ref="${escapeXmlField(ref)}">${label}</mention>`;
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

const SHARE_STRIPPED_NODE_KEYS = new Set<string>([
  'authored',
  'authoredId',
  'locked',
  'sectionId',
  'suggestion',
  'suggestionId',
]);

function stripNodeForShare(node: unknown, visibleIds: Set<string>): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripNodeForShare(item, visibleIds));
  }
  if (!isPlainRecord(node)) return node;

  const next: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(node)) {
    if (FORBIDDEN_DESIGN_KEYS.has(key) || SHARE_STRIPPED_NODE_KEYS.has(key)) {
      continue;
    }
    const val = node[key];
    if (key === 'id' && typeof val === 'string' && val.length > 0) {
      visibleIds.add(val);
    }
    if (key === 'children' && Array.isArray(val)) {
      next.children = stripNodeForShare(val, visibleIds);
    } else if (isPlainRecord(val) || Array.isArray(val)) {
      next[key] = stripNodeForShare(val, visibleIds);
    } else if (val !== undefined) {
      next[key] = val;
    }
  }

  return next;
}

/**
 * Strips pending authored/suggestion/lock metadata from a document snapshot
 * and filters `records.artifactDesignState` strictly to valid closed-enum
 * records targeting surviving visible block IDs (or `allowedTargetIds` when
 * supplied). Keeps non-design records out of public share snapshots.
 */
export function sanitizeDocumentForShare(
  document: Readonly<Record<string, unknown>>,
  allowedTargetIds?: ReadonlySet<string>
): Readonly<Record<string, unknown>> {
  const visibleIds = new Set<string>();
  const rawChildren = Array.isArray(document.children) ? document.children : [];
  const children = stripNodeForShare(rawChildren, visibleIds) as unknown[];

  const sanitized: Record<string, unknown> = { children };

  if (isPlainRecord(document.roots)) {
    const cleanRoots: Record<string, unknown> = {};
    let hasRoots = false;
    for (const rootKey of Object.getOwnPropertyNames(document.roots).sort()) {
      if (FORBIDDEN_DESIGN_KEYS.has(rootKey)) continue;
      const rootNodes = document.roots[rootKey];
      if (Array.isArray(rootNodes)) {
        cleanRoots[rootKey] = stripNodeForShare(rootNodes, visibleIds);
        hasRoots = true;
      }
    }
    if (hasRoots) {
      sanitized.roots = cleanRoots;
    }
  }

  const effectiveTargets = allowedTargetIds ?? visibleIds;

  if (isPlainRecord(document.records)) {
    const rawDesign = Object.hasOwn(
      document.records,
      ARTIFACT_DESIGN_RECORD_SET
    )
      ? document.records[ARTIFACT_DESIGN_RECORD_SET]
      : undefined;

    if (isPlainRecord(rawDesign)) {
      const cleanDesign: Record<string, ArtifactDesignRecord> = {};
      let hasDesign = false;

      for (const recordKey of Object.getOwnPropertyNames(rawDesign).sort()) {
        if (FORBIDDEN_DESIGN_KEYS.has(recordKey)) continue;
        const validation = validateArtifactDesignRecord(
          rawDesign[recordKey],
          recordKey
        );
        if (!validation.ok) continue;
        if (!effectiveTargets.has(validation.record.targetId)) continue;
        cleanDesign[recordKey] = validation.record;
        hasDesign = true;
      }

      if (hasDesign) {
        sanitized.records = {
          [ARTIFACT_DESIGN_RECORD_SET]: cleanDesign,
        };
      }
    }
  }

  return sanitized;
}

/**
 * Builds an isolated viewer-local Remix/Fork artifact from a sanitized share
 * snapshot. Always starts at `version: 1`, `turnIndex: 0`, empty `comments`,
 * and strips any pending authored/lock metadata or unreferenced design records.
 */
export function buildLocalArtifactFork(
  input: BuildLocalArtifactForkInput
): LocalArtifactForkResult {
  const sanitizedDocument = sanitizeDocumentForShare(input.document);
  const documentJson = canonicalizeWorkspaceJson(sanitizedDocument);
  const forkedAt = Number.isFinite(input.forkedAt) ? input.forkedAt : 0;

  const artifact: AgentArtifactDescriptor = {
    id: input.newArtifactId,
    kind: input.kind,
    ...(input.language ? { language: input.language } : {}),
    title: input.title,
    updatedAt: forkedAt,
    version: 1,
  };

  const checkpoint: ArtifactCheckpoint = {
    artifactId: input.newArtifactId,
    authorId: input.forkedBy,
    bookmarked: true,
    createdAt: forkedAt,
    documentJson,
    documentSha256: input.snapshotSha256,
    id: `cp-fork-${sanitizeRefSegment(input.newArtifactId)}-1`,
    label: `Remixed from share ${sanitizeRefSegment(input.shareId)}`,
    permissionTier: 'propose-only',
    ...(input.receiptToken ? { receiptToken: input.receiptToken } : {}),
    turnIndex: 0,
    version: 1,
  };

  const lineage: ArtifactForkLineage = {
    forkedAt,
    forkedBy: input.forkedBy,
    forkedFromShareId: input.shareId,
    ...(input.receiptToken ? { receiptToken: input.receiptToken } : {}),
    snapshotSha256: input.snapshotSha256,
  };

  return {
    artifact,
    checkpoint,
    comments: [],
    document: sanitizedDocument,
    documentJson,
    lineage,
  };
}
