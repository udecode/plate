import { canonicalJson, isRecord } from '../../internal/engine-kit';
import { isPrototypeKey } from '../canonical-json';
import type { ArtifactCheckpoint } from './checkpoints';
import {
  ARTIFACT_DESIGN_RECORD_SET,
  type ArtifactDesignRecord,
  validateArtifactDesignRecord,
} from './design';
import type { AgentArtifactDescriptor, AgentArtifactKind } from './permissions';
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

/** Where a forked artifact comes from. */
export type ArtifactForkLineage = Readonly<{
  forkedAt: number;
  forkedBy: string;
  forkedFromShareId: string;
  receiptToken?: string;
  snapshotSha256: string;
}>;

/** Serializes JSON with sorted keys, byte for byte like `canonical.ts` of the business security kernel. `undefined` is null in an array and at the top. */
export const canonicalizeWorkspaceJson = (value: unknown): string =>
  canonicalJson(value, canonicalizeWorkspaceJson) ?? 'null';

/** Whether a share is still open. Any revocation time closes it, and so does an invalid clock. */
export const isArtifactShareActive = (
  share: ArtifactShareSpec,
  nowMs: number = Date.now()
): boolean =>
  Number.isFinite(share.expiresAt) &&
  nowMs < share.expiresAt &&
  Number.isFinite(nowMs) &&
  (share.revokedAt === null || share.revokedAt === undefined);

const PRIVATE_NODE_KEYS = new Set([
  'authored',
  'authoredId',
  'locked',
  'sectionId',
  'suggestion',
  'suggestionId',
]);

function stripNode(node: unknown, visibleIds: Set<string>): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripNode(item, visibleIds));
  }
  if (!isRecord(node)) return node;
  if (typeof node.id === 'string' && node.id) visibleIds.add(node.id);
  return Object.fromEntries(
    Object.getOwnPropertyNames(node)
      .filter(
        (key) =>
          !isPrototypeKey(key) &&
          !PRIVATE_NODE_KEYS.has(key) &&
          node[key] !== undefined
      )
      .map((key) => [key, stripNode(node[key], visibleIds)])
  );
}

/**
 * Makes a document safe to share. Suggestions, locks and section ids go, and of
 * the records only valid design records of blocks that the reader sees stay.
 */
export function sanitizeDocumentForShare(
  document: Readonly<Record<string, unknown>>,
  allowedTargetIds?: ReadonlySet<string>
): Readonly<Record<string, unknown>> {
  const visibleIds = new Set<string>();
  const { children, records, roots } = document;
  const sanitized: Record<string, unknown> = {
    children: stripNode(Array.isArray(children) ? children : [], visibleIds),
  };

  const cleanRoots = Object.entries(isRecord(roots) ? roots : {})
    .filter(([key, nodes]) => !isPrototypeKey(key) && Array.isArray(nodes))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, nodes]) => [key, stripNode(nodes, visibleIds)]);
  if (cleanRoots.length > 0) sanitized.roots = Object.fromEntries(cleanRoots);

  const design =
    isRecord(records) && Object.hasOwn(records, ARTIFACT_DESIGN_RECORD_SET)
      ? records[ARTIFACT_DESIGN_RECORD_SET]
      : undefined;
  const targets = allowedTargetIds ?? visibleIds;
  const cleanDesign: Array<[string, ArtifactDesignRecord]> = [];
  for (const key of Object.keys(isRecord(design) ? design : {}).sort()) {
    const result = validateArtifactDesignRecord(
      (design as Record<string, unknown>)[key],
      key
    );
    if (result.ok && targets.has(result.record.targetId)) {
      cleanDesign.push([key, result.record]);
    }
  }
  if (cleanDesign.length > 0) {
    sanitized.records = {
      [ARTIFACT_DESIGN_RECORD_SET]: Object.fromEntries(cleanDesign),
    };
  }
  return sanitized;
}

/** Copies a share into a new artifact of the reader, at version 1 and without comments. */
export function buildLocalArtifactFork(
  input: Readonly<{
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
  }>
): Readonly<{
  artifact: AgentArtifactDescriptor;
  checkpoint: ArtifactCheckpoint;
  comments: readonly ArtifactReviewComment[];
  document: Readonly<Record<string, unknown>>;
  documentJson: string;
  lineage: ArtifactForkLineage;
}> {
  const { forkedBy, kind, language, newArtifactId, shareId, snapshotSha256 } =
    input;
  const document = sanitizeDocumentForShare(input.document);
  const documentJson = canonicalizeWorkspaceJson(document);
  const forkedAt = Number.isFinite(input.forkedAt) ? input.forkedAt : 0;
  const receipt = input.receiptToken
    ? { receiptToken: input.receiptToken }
    : {};
  return {
    artifact: {
      id: newArtifactId,
      kind,
      ...(language ? { language } : {}),
      title: input.title,
      updatedAt: forkedAt,
      version: 1,
    },
    checkpoint: {
      artifactId: newArtifactId,
      authorId: forkedBy,
      bookmarked: true,
      createdAt: forkedAt,
      documentJson,
      documentSha256: snapshotSha256,
      id: `cp-fork-${sanitizeRefSegment(newArtifactId)}-1`,
      label: `Remixed from share ${sanitizeRefSegment(shareId)}`,
      permissionTier: 'propose-only',
      ...receipt,
      turnIndex: 0,
      version: 1,
    },
    comments: [],
    document,
    documentJson,
    lineage: {
      forkedAt,
      forkedBy,
      forkedFromShareId: shareId,
      ...receipt,
      snapshotSha256,
    },
  };
}
