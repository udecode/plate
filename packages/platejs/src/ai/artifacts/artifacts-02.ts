import { escapePromptXmlAttr, formatPromptMention } from '../prompt';
import {
  type AgentArtifactDescriptor,
  ARTIFACT_DESIGN_ACCENTS,
  ARTIFACT_DESIGN_PADDINGS,
  ARTIFACT_DESIGN_RADII,
  ARTIFACT_DESIGN_RECORD_SET,
  ARTIFACT_DESIGN_SURFACES,
  ARTIFACT_DESIGN_TOKEN_KEYS,
  ARTIFACT_DESIGN_TONES,
  type ArtifactCheckpoint,
  type ArtifactDesignAccent,
  type ArtifactDesignDiff,
  type ArtifactDesignPadding,
  type ArtifactDesignRadius,
  type ArtifactDesignRecord,
  type ArtifactDesignSurface,
  type ArtifactDesignTokenKey,
  type ArtifactDesignTone,
  type ArtifactDesignValidationResult,
  type ArtifactForkLineage,
  type ArtifactReviewComment,
  type BuildLocalArtifactForkInput,
  canonicalizeWorkspaceJson,
  DEFAULT_MAX_QUOTE_CHARS,
  FORBIDDEN_DESIGN_KEYS,
  type LocalArtifactForkResult,
  type ReviewCommentChip,
  sanitizeRefSegment,
} from './artifacts-01';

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

function isSafeArtifactDesignTargetId(value: unknown): value is string {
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
      const rootNodes = Object.hasOwn(document.roots, rootKey)
        ? document.roots[rootKey]
        : undefined;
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
