import { isRecord } from '../../internal/engine-kit';
import type { ArtifactCheckpoint } from './checkpoints';
import {
  FORBIDDEN_DESIGN_KEYS,
  ARTIFACT_DESIGN_RECORD_SET,
  type ArtifactDesignRecord,
  validateArtifactDesignRecord,
} from './design';
import type { AgentArtifactKind, AgentArtifactDescriptor } from './permissions';
import { type ArtifactReviewComment, sanitizeRefSegment } from './review';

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

/** Provenance record linking a forked artifact back to its source share and receipt token. */
export type ArtifactForkLineage = Readonly<{
  forkedAt: number;
  forkedBy: string;
  forkedFromShareId: string;
  receiptToken?: string;
  snapshotSha256: string;
}>;

type BuildLocalArtifactForkInput = Readonly<{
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

type LocalArtifactForkResult = Readonly<{
  artifact: AgentArtifactDescriptor;
  checkpoint: ArtifactCheckpoint;
  comments: readonly ArtifactReviewComment[];
  document: Readonly<Record<string, unknown>>;
  documentJson: string;
  lineage: ArtifactForkLineage;
}>;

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
  if (!isRecord(node)) return node;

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
    } else if (isRecord(val) || Array.isArray(val)) {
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

  if (isRecord(document.roots)) {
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

  if (isRecord(document.records)) {
    const rawDesign = Object.hasOwn(
      document.records,
      ARTIFACT_DESIGN_RECORD_SET
    )
      ? document.records[ARTIFACT_DESIGN_RECORD_SET]
      : undefined;

    if (isRecord(rawDesign)) {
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
