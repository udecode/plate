import { canonicalJsonStringify } from '../internal/engine-kit';
import {
  type DocShareOrgCeiling,
  type DocSharePolicy,
  type EffectiveDocAccessResult,
  isNonEmptyString,
  matchesScope,
  computeMemberDisableExport,
  sha256HexUtf8,
} from './access';

/** Default 30-minute clustering window used to group consecutive autosave versions. */
export const DEFAULT_VERSION_CLUSTER_WINDOW_MS = 30 * 60 * 1000;

/** Canonical SHA-256 digest representing an empty projected version history list. */
export const EMPTY_VERSION_HISTORY_DIGEST_SHA256 =
  '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

/** Filter mode (`all`, `named`, or `recent`) for projecting document version history. */
export type DocVersionFilter = 'all' | 'named' | 'recent';

/** Immutable version snapshot metadata record used for Named Version History projection. */
export interface DocVersionRecord {
  readonly authorId: string;
  readonly authorName?: string;
  readonly blockCount: number;
  readonly charCount: number;
  readonly contentSha256: string;
  readonly createdAtMs: number;
  readonly docId: string;
  readonly isNamed: boolean;
  readonly name?: string;
  readonly parentVersionId?: string;
  readonly revision: number;
  readonly snapshotRef?: string;
  readonly spaceId: string;
  readonly summary?: string;
  readonly tenantId?: string;
  readonly versionId: string;
}

/** Clustered timeline group of consecutive version snapshots sharing a time window or milestone. */
export interface DocVersionGroup {
  readonly authors: readonly string[];
  readonly endAtMs: number;
  readonly groupId: string;
  readonly hasNamedVersion: boolean;
  readonly label: string;
  readonly latestVersionId: string;
  readonly startAtMs: number;
  readonly versions: readonly DocVersionRecord[];
}

/** Options configuring cluster window size, filter mode, and recent-item cap in `groupDocVersions`. */
export interface GroupDocVersionsOptions {
  readonly clusterWindowMs?: number;
  readonly filter?: DocVersionFilter;
  readonly recentLimit?: number;
}

/** Inputs for projecting authorized version history groups and a history digest for an actor. */
export interface ProjectVersionHistoryInput {
  readonly access: EffectiveDocAccessResult;
  readonly clusterWindowMs?: number;
  readonly docExists: boolean;
  readonly docId: string;
  readonly filter?: DocVersionFilter;
  readonly policy: DocSharePolicy;
  readonly recentLimit?: number;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly versions: readonly DocVersionRecord[];
}

/** Authorized version history projection with grouped milestones and canonical SHA-256 history digest. */
export type ProjectedVersionHistoryResult =
  | {
      readonly allowed: false;
      readonly code: 'doc-unavailable';
      readonly groups: readonly [];
      readonly historyDigestSha256: string;
      readonly snapshotDownloadAllowed: false;
      readonly versions: readonly [];
    }
  | {
      readonly allowed: true;
      readonly groups: readonly DocVersionGroup[];
      readonly historyDigestSha256: string;
      readonly snapshotDownloadAllowed: boolean;
      readonly versions: readonly DocVersionRecord[];
    };

/** Inputs for checking whether an actor may restore a document to a prior version. */
export interface EvaluateVersionRestoreInput {
  readonly access: EffectiveDocAccessResult;
  readonly docExists: boolean;
  readonly docId: string;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly version: DocVersionRecord | null;
}

/** Decision payload permitting or refusing a document version restore. */
export type VersionRestoreDecision =
  | {
      readonly allowed: false;
      readonly code: 'doc-unavailable' | 'version-restore-denied';
    }
  | {
      readonly allowed: true;
      readonly version: DocVersionRecord;
    };

/** Inputs for zero-oracle authorization of comparing two documents across scopes and org ceilings. */
export interface EvaluateTwoDocCompareInput {
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly requestedMode: 'preview' | 'propose-suggestions';
  readonly sourceAccess: EffectiveDocAccessResult;
  readonly sourceDocExists: boolean;
  readonly sourceDocId: string;
  readonly sourcePolicy: DocSharePolicy;
  readonly sourceSpaceId: string;
  readonly sourceTenantId?: string;
  readonly targetAccess: EffectiveDocAccessResult;
  readonly targetDocExists: boolean;
  readonly targetDocId: string;
  readonly targetPolicy: DocSharePolicy;
  readonly targetSpaceId: string;
  readonly targetTenantId?: string;
}

/** Decision payload permitting preview/tracked-suggestion compare or returning a uniform denial code. */
export type TwoDocCompareDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'compare-disabled'
        | 'compare-same-document'
        | 'cross-tenant-compare-denied'
        | 'doc-unavailable'
        | 'source-export-disabled'
        | 'target-write-denied';
    }
  | {
      readonly allowed: true;
      readonly authoredIntent: 'propose';
      readonly canDecide: boolean;
      readonly mode: 'preview' | 'propose-suggestions';
      readonly writePolicy: 'read-only' | 'propose-only';
    };

/** Line-level addition, removal, and modification counts summarizing a two-document diff. */
export interface DocComparisonSummary {
  readonly addedLines: number;
  readonly changedLines: number;
  readonly removedLines: number;
  readonly unchangedLines: number;
}

/** Clusters consecutive version records into named milestones and autosave groups. */
export function groupDocVersions(
  versions: readonly DocVersionRecord[],
  options: GroupDocVersionsOptions = {}
): DocVersionGroup[] {
  const clusterWindowMs =
    options.clusterWindowMs ?? DEFAULT_VERSION_CLUSTER_WINDOW_MS;
  const filter = options.filter ?? 'all';
  const recentLimit = options.recentLimit ?? 25;

  let filtered = [...versions].sort(
    (a, b) => b.createdAtMs - a.createdAtMs || b.revision - a.revision
  );
  if (filter === 'named') {
    filtered = filtered.filter((v) => v.isNamed);
  } else if (filter === 'recent') {
    filtered = filtered.slice(0, Math.max(1, recentLimit));
  }

  const groups: DocVersionGroup[] = [];
  let bucket: DocVersionRecord[] = [];

  const flushBucket = () => {
    if (bucket.length === 0) return;
    const latest = bucket[0];
    const earliest = bucket.at(-1);
    if (!latest || !earliest) return;
    const authors: string[] = [];
    for (const item of bucket) {
      const authorLabel = item.authorName ?? item.authorId;
      if (!authors.includes(authorLabel)) authors.push(authorLabel);
    }
    const namedVersion = bucket.find((item) => item.isNamed);
    groups.push({
      authors,
      endAtMs: latest.createdAtMs,
      groupId: `grp_${latest.versionId}`,
      hasNamedVersion: Boolean(namedVersion),
      label:
        namedVersion?.name ??
        (bucket.length === 1
          ? `Revision ${latest.revision}`
          : `${bucket.length} edits (r${earliest.revision}-r${latest.revision})`),
      latestVersionId: latest.versionId,
      startAtMs: earliest.createdAtMs,
      versions: bucket,
    });
    bucket = [];
  };

  for (const version of filtered) {
    if (version.isNamed) {
      flushBucket();
      bucket = [version];
      flushBucket();
      continue;
    }
    if (bucket.length === 0) {
      bucket = [version];
      continue;
    }
    const previous = bucket.at(-1);
    if (
      previous &&
      previous.createdAtMs - version.createdAtMs <= clusterWindowMs
    ) {
      bucket.push(version);
    } else {
      flushBucket();
      bucket = [version];
    }
  }
  flushBucket();

  return groups;
}

/** Computes the canonical SHA-256 content digest of a serialized document snapshot. */
export async function computeDocContentSha256(value: unknown): Promise<string> {
  return sha256HexUtf8(canonicalJsonStringify(value));
}

/** Projects filtered, grouped version history and its canonical digest when the actor is authorized to view history. */
export async function projectAuthorizedVersionHistory(
  input: ProjectVersionHistoryInput
): Promise<ProjectedVersionHistoryResult> {
  const canViewHistory =
    input.docExists &&
    input.access.allowed &&
    matchesScope(input.policy, input) &&
    input.policy.allowVersionHistoryForRoles.includes(input.access.role);

  if (!canViewHistory) {
    return {
      allowed: false,
      code: 'doc-unavailable',
      groups: [],
      historyDigestSha256: EMPTY_VERSION_HISTORY_DIGEST_SHA256,
      snapshotDownloadAllowed: false,
      versions: [],
    };
  }

  const scopedVersions = input.versions.filter((v) => matchesScope(v, input));
  const groups = groupDocVersions(scopedVersions, {
    clusterWindowMs: input.clusterWindowMs,
    filter: input.filter,
    recentLimit: input.recentLimit,
  });
  const projectedVersions = groups.flatMap((g) => g.versions);
  const snapshotDownloadAllowed = !input.access.disableExport;

  const sanitizedVersions: DocVersionRecord[] = snapshotDownloadAllowed
    ? projectedVersions
    : projectedVersions.map((v) => {
        const { snapshotRef: _omit, ...metaOnly } = v;
        return metaOnly;
      });

  const historyDigestSha256 = await sha256HexUtf8(
    canonicalJsonStringify(
      sanitizedVersions.map((v) => ({
        authorId: v.authorId,
        contentSha256: v.contentSha256,
        createdAtMs: v.createdAtMs,
        isNamed: v.isNamed,
        name: v.name ?? null,
        revision: v.revision,
        versionId: v.versionId,
      }))
    )
  );

  const sanitizedGroups = groupDocVersions(sanitizedVersions, {
    clusterWindowMs: input.clusterWindowMs,
    filter: input.filter,
    recentLimit: input.recentLimit,
  });

  return {
    allowed: true,
    groups: sanitizedGroups,
    historyDigestSha256,
    snapshotDownloadAllowed,
    versions: sanitizedVersions,
  };
}

/** Authorizes restoring a document to a historical version based on effective role and document availability. */
export function evaluateVersionRestore(
  input: EvaluateVersionRestoreInput
): VersionRestoreDecision {
  if (!input.docExists || !input.access.allowed) {
    return { allowed: false, code: 'doc-unavailable' };
  }
  if (input.access.role !== 'editor' && input.access.role !== 'owner') {
    return { allowed: false, code: 'version-restore-denied' };
  }
  if (input.version === null || !matchesScope(input.version, input)) {
    return { allowed: false, code: 'doc-unavailable' };
  }
  return { allowed: true, version: input.version };
}

/** Authorizes comparing two documents without leaking existence across tenant, space, or role boundaries. */
export function evaluateTwoDocCompare(
  input: EvaluateTwoDocCompareInput
): TwoDocCompareDecision {
  const sourceTenant = input.sourceTenantId ?? input.sourcePolicy.tenantId;
  const targetTenant = input.targetTenantId ?? input.targetPolicy.tenantId;
  if (
    (sourceTenant !== undefined || targetTenant !== undefined) &&
    (!isNonEmptyString(sourceTenant) ||
      !isNonEmptyString(targetTenant) ||
      sourceTenant !== targetTenant)
  ) {
    return { allowed: false, code: 'cross-tenant-compare-denied' };
  }

  if (
    input.sourceSpaceId === input.targetSpaceId &&
    input.sourceDocId === input.targetDocId
  ) {
    return { allowed: false, code: 'compare-same-document' };
  }

  if (
    !input.sourceDocExists ||
    !input.sourceAccess.allowed ||
    !input.targetDocExists ||
    !input.targetAccess.allowed
  ) {
    return { allowed: false, code: 'doc-unavailable' };
  }

  if (
    !matchesScope(input.sourcePolicy, {
      docId: input.sourceDocId,
      spaceId: input.sourceSpaceId,
      tenantId: input.sourceTenantId,
    }) ||
    !matchesScope(input.targetPolicy, {
      docId: input.targetDocId,
      spaceId: input.targetSpaceId,
      tenantId: input.targetTenantId,
    })
  ) {
    return { allowed: false, code: 'doc-unavailable' };
  }

  if (
    input.orgCeiling?.allowTwoDocCompare === false ||
    !input.sourcePolicy.allowTwoDocCompare ||
    !input.targetPolicy.allowTwoDocCompare
  ) {
    return { allowed: false, code: 'compare-disabled' };
  }

  // Cross-document compare exports source content into target; enforce source disableExport.
  if (
    input.sourceAccess.disableExport ||
    computeMemberDisableExport(
      input.sourceAccess.role,
      input.sourcePolicy,
      input.orgCeiling
    )
  ) {
    return { allowed: false, code: 'source-export-disabled' };
  }

  if (input.requestedMode === 'preview') {
    return {
      allowed: true,
      authoredIntent: 'propose',
      canDecide: false,
      mode: 'preview',
      writePolicy: 'read-only',
    };
  }

  if (
    input.targetAccess.role !== 'commenter' &&
    input.targetAccess.role !== 'editor' &&
    input.targetAccess.role !== 'owner'
  ) {
    return { allowed: false, code: 'target-write-denied' };
  }

  return {
    allowed: true,
    authoredIntent: 'propose',
    canDecide:
      input.targetAccess.role === 'editor' ||
      input.targetAccess.role === 'owner',
    mode: 'propose-suggestions',
    writePolicy: 'propose-only',
  };
}

/** Computes added, removed, and changed line counts between two line arrays. */
export function summarizeDocComparison(
  beforeLines: readonly string[],
  afterLines: readonly string[]
): DocComparisonSummary {
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  let addedLines = 0;
  let removedLines = 0;
  let changedLines = 0;
  let unchangedLines = 0;

  for (let i = 0; i < maxLen; i += 1) {
    const before = beforeLines[i];
    const after = afterLines[i];
    if (before === undefined && after !== undefined) {
      addedLines += 1;
    } else if (before !== undefined && after === undefined) {
      removedLines += 1;
    } else if (before === after) {
      unchangedLines += 1;
    } else {
      changedLines += 1;
    }
  }

  return { addedLines, changedLines, removedLines, unchangedLines };
}
