// Pure zero-import Document Share, Comment Tasks, Named Version History & Two-Doc Compare engine
// (ES2023+DOM, "types": [], 5-way SHA-256 identical across MIT, Pro, Business, Agent, and Paper).

/** Schema version tag for the document sharing policy engine. */
export const DOC_SHARE_ENGINE_VERSION = '1';

/** Key under a comment thread's `data` object where `DocCommentTaskRecord` state is stored. */
export const DOC_SHARE_TASK_DATA_KEY = 'docShareTask';

/** Default 30-day maximum lifetime enforced on guest share links. */
export const DEFAULT_MAX_SHARE_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Default 30-minute clustering window used to group consecutive autosave versions. */
export const DEFAULT_VERSION_CLUSTER_WINDOW_MS = 30 * 60 * 1000;

/** Default cap on active guest share links permitted per document. */
export const DEFAULT_MAX_SHARE_LINKS_PER_DOC = 50;

/** Canonical SHA-256 digest representing an empty projected version history list. */
export const EMPTY_VERSION_HISTORY_DIGEST_SHA256 =
  '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

/** Persisted collaborator role granted on a document (`viewer`, `commenter`, `editor`, or `owner`). */
export type DocShareStoredRole = 'viewer' | 'commenter' | 'editor' | 'owner';

/** Effective document access role including unauthenticated or revoked access (`none`). */
export type DocShareRole = 'none' | DocShareStoredRole;

/** Assignable collaborator role excluding `owner` (`viewer`, `commenter`, or `editor`). */
export type DocShareGrantRole = 'viewer' | 'commenter' | 'editor';

/** Maximum role permitted for default guest share links (`none`, `viewer`, or `commenter`). */
export type DocShareDefaultLinkRole = 'none' | 'viewer' | 'commenter';

/** Supported server-side document export formats governed by `disableExport` policy. */
export type DocServerExportFormat =
  | 'pdf'
  | 'docx'
  | 'markdown'
  | 'html'
  | 'json'
  | 'plain-text'
  | 'csv'
  | 'xlsx'
  | 'deck'
  | 'citations'
  | 'tab-bundle';

/** Client-side copy/print/download deterrence action identifiers when export is restricted. */
export type DocClientExportDeterrenceAction =
  | 'copy'
  | 'print'
  | 'client-download';

/** Completion status (`open` or `done`) of a comment-attached action item. */
export type DocCommentTaskStatus = 'open' | 'done';

/** Filter mode (`all`, `named`, or `recent`) for projecting document version history. */
export type DocVersionFilter = 'all' | 'named' | 'recent';

/** Ordered list of all server export formats checked by `evaluateDocExport`. */
export const DOC_SERVER_EXPORT_FORMATS: readonly DocServerExportFormat[] = [
  'pdf',
  'docx',
  'markdown',
  'html',
  'json',
  'plain-text',
  'csv',
  'xlsx',
  'deck',
  'citations',
  'tab-bundle',
];

export const DOC_SERVER_EXPORT_FORMAT_SET = new Set<string>(
  DOC_SERVER_EXPORT_FORMATS
);

export const ROLE_RANK: Readonly<Record<DocShareRole, number>> = {
  commenter: 2,
  editor: 3,
  none: 0,
  owner: 4,
  viewer: 1,
};

export const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** Organization-wide upper-bound policy restricting guest links, export toggles, and two-doc compare. */
export interface DocShareOrgCeiling {
  readonly allowGuestLinks?: boolean;
  readonly allowTwoDocCompare?: boolean;
  readonly forceDisableExport?: boolean;
  readonly maxGuestRole?: DocShareGrantRole;
  readonly maxLinkTtlMs?: number;
}

/** Per-document sharing, guest link, export-disable, version-history, and compare policy configuration. */
export interface DocSharePolicy {
  readonly allowGuestLinks: boolean;
  readonly allowTwoDocCompare: boolean;
  readonly allowVersionHistoryForRoles: readonly DocShareStoredRole[];
  readonly defaultLinkRole: DocShareDefaultLinkRole;
  readonly disableExportForViewerCommenter: boolean;
  readonly docId: string;
  readonly lockDisableExport: boolean;
  readonly maxGuestRole: DocShareGrantRole;
  readonly maxLinkTtlMs: number;
  readonly revision: number;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly updatedAtMs: number;
  readonly updatedBy: string;
}

/** Stored direct collaborator membership record binding an actor to a document role. */
export interface DocMemberRecord {
  readonly actorId: string;
  readonly docId: string;
  readonly email?: string;
  readonly grantedAtMs: number;
  readonly grantedBy: string;
  readonly name?: string;
  readonly revokedAtMs?: number;
  readonly revokedBy?: string;
  readonly role: DocShareStoredRole;
  readonly spaceId: string;
  readonly tenantId?: string;
}

/** Stored guest share link record with hashed token, role, expiry, usage cap, and export setting. */
export interface DocShareLinkRecord {
  readonly createdAtMs: number;
  readonly createdBy: string;
  readonly disableExport: boolean;
  readonly docId: string;
  readonly expiresAtMs: number;
  readonly label?: string;
  readonly linkId: string;
  readonly maxUses?: number;
  readonly revokedAtMs?: number;
  readonly revokedBy?: string;
  readonly role: DocShareGrantRole;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly tokenHashSha256: string;
  readonly useCount: number;
}

/** Audit record capturing an individual redemption of a guest share link. */
export interface DocShareRedemptionRecord {
  readonly actorId?: string;
  readonly docId: string;
  readonly linkId: string;
  readonly redeemedAtMs: number;
  readonly redemptionId: string;
  readonly spaceId: string;
  readonly tenantId?: string;
}

/** Structured `@assignee` task state stored on a comment thread. */
export interface DocCommentTaskRecord {
  readonly assignedAtMs: number;
  readonly assignedBy: string;
  readonly assigneeId: string;
  readonly assigneeName?: string;
  readonly completedAtMs?: number;
  readonly completedBy?: string;
  readonly docId: string;
  readonly dueAtMs?: number;
  readonly revision: number;
  readonly spaceId: string;
  readonly status: DocCommentTaskStatus;
  readonly summary: string;
  readonly taskId: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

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

/** Minimal comment thread shape inspected when extracting or validating comment tasks. */
export interface CommentThreadLike {
  readonly data?: Record<string, unknown>;
  readonly id: string;
  readonly resolved?: boolean;
}

/** Resolved access decision returning either a denial code or effective role, sync grant, and export flags. */
export type EffectiveDocAccessResult =
  | {
      readonly allowed: false;
      readonly code:
        | 'doc-access-denied'
        | 'guest-links-disabled'
        | 'invalid-scope'
        | 'link-expired'
        | 'link-revoked'
        | 'member-revoked';
      readonly role: 'none';
    }
  | {
      readonly allowed: true;
      readonly decide: boolean;
      readonly disableExport: boolean;
      readonly expiresAtMs?: number;
      readonly role: DocShareStoredRole;
      readonly shareLinkId?: string;
      readonly syncAccess: 'read' | 'suggest' | 'edit';
      readonly via: 'member' | 'link';
    };

/** Inputs combining direct membership, guest link state, policy, and org ceiling to resolve effective access. */
export interface ResolveEffectiveDocAccessInput {
  readonly actorId: string;
  readonly docId: string;
  readonly isLinkRevoked?: boolean;
  readonly member?: DocMemberRecord | null;
  readonly nowMs: number;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly policy: DocSharePolicy;
  readonly redemption?: DocShareRedemptionRecord | null;
  readonly shareLink?: DocShareLinkRecord | null;
  readonly spaceId: string;
  readonly tenantId?: string;
}

/** Inputs for authorizing and validating a proposed `DocSharePolicy` change. */
export interface EvaluateDocSharePolicyUpdateInput {
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly current: DocSharePolicy;
  readonly expectedRevision: number;
  readonly nowMs: number;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly patch: {
    readonly allowGuestLinks?: boolean;
    readonly allowTwoDocCompare?: boolean;
    readonly allowVersionHistoryForRoles?: readonly DocShareStoredRole[];
    readonly defaultLinkRole?: DocShareDefaultLinkRole;
    readonly disableExportForViewerCommenter?: boolean;
    readonly lockDisableExport?: boolean;
    readonly maxGuestRole?: DocShareGrantRole;
    readonly maxLinkTtlMs?: number;
  };
  readonly tenantId?: string;
}

/** Decision payload approving a normalized policy update or returning a denial code. */
export type DocSharePolicyUpdateDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'invalid-policy-value'
        | 'invalid-scope'
        | 'org-ceiling-violation'
        | 'policy-revision-conflict'
        | 'policy-update-denied';
    }
  | {
      readonly allowed: true;
      readonly next: DocSharePolicy;
    };

/** Inputs for authorizing a member invite, role update, or removal against last-owner invariants. */
export interface EvaluateDocMemberMutationInput {
  readonly action: 'invite' | 'update' | 'remove';
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly docId: string;
  readonly existingMember?: DocMemberRecord | null;
  readonly existingOwnerCount: number;
  readonly nowMs: number;
  readonly spaceId: string;
  readonly targetActorId: string;
  readonly targetEmail?: string;
  readonly targetName?: string;
  readonly targetRole?: DocShareStoredRole;
  readonly tenantId?: string;
}

/** Decision payload approving a collaborator mutation or returning a denial code. */
export type DocMemberMutationDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'cannot-remove-last-owner'
        | 'invalid-member-role'
        | 'invalid-scope'
        | 'member-mutation-denied'
        | 'member-not-found'
        | 'owner-role-restricted';
    }
  | {
      readonly allowed: true;
      readonly record: DocMemberRecord;
    };

/** Inputs for authorizing creation of a new guest share link against role, TTL, and cap limits. */
export interface EvaluateShareLinkCreateInput {
  readonly activeLinkCount?: number;
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly disableExport?: boolean;
  readonly expiresAtMs: number;
  readonly label?: string;
  readonly linkId: string;
  readonly maxLinksPerDoc?: number;
  readonly maxUses?: number;
  readonly nowMs: number;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly policy: DocSharePolicy;
  readonly role: DocShareGrantRole;
  readonly tenantId?: string;
  readonly tokenHashSha256: string;
}

/** Decision payload approving share link creation or returning a denial code. */
export type ShareLinkCreateDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'guest-links-disabled'
        | 'invalid-expiry'
        | 'invalid-link-role'
        | 'invalid-max-uses'
        | 'invalid-scope'
        | 'invalid-token-hash'
        | 'link-create-denied'
        | 'link-limit-reached'
        | 'role-exceeds-ceiling';
    }
  | {
      readonly allowed: true;
      readonly record: DocShareLinkRecord;
    };

/** Inputs for validating a guest share link redemption against expiry, revocation, and atomic max-uses caps. */
export interface EvaluateShareLinkRedeemInput {
  readonly actorId?: string;
  readonly alreadyClaimedRedemption?: boolean;
  readonly docId: string;
  readonly isLinkRevoked?: boolean;
  readonly member?: DocMemberRecord | null;
  readonly nowMs: number;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly policy: DocSharePolicy;
  readonly redemptionId: string;
  readonly shareLink: DocShareLinkRecord | null;
  readonly spaceId: string;
  readonly tenantId?: string;
}

/** Decision payload approving link redemption with granted role or returning a denial code. */
export type ShareLinkRedeemDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'doc-access-denied'
        | 'guest-links-disabled'
        | 'invalid-redemption-id'
        | 'invalid-scope'
        | 'link-exhausted'
        | 'link-expired'
        | 'link-revoked'
        | 'member-revoked';
    }
  | {
      readonly access: Extract<
        EffectiveDocAccessResult,
        { readonly allowed: true }
      >;
      readonly allowed: true;
      readonly guestActorId: string;
      readonly incrementUseCount: boolean;
      readonly linkId: string;
      readonly redemption: DocShareRedemptionRecord;
    };

/** Inputs for deciding whether an actor's effective access permits a server-side export format. */
export interface EvaluateDocExportInput {
  readonly access: EffectiveDocAccessResult;
  readonly format: string;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly policy: DocSharePolicy;
}

/** Decision payload permitting or denying a server-side document export. */
export type DocExportDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'doc-access-denied'
        | 'export-disabled'
        | 'invalid-export-format';
    }
  | {
      readonly allowed: true;
      readonly format: DocServerExportFormat;
    };

/** Inputs for authorizing assign, reassign, complete, reopen, or unassign actions on a comment task. */
export interface EvaluateCommentTaskMutationInput {
  readonly action: 'assign' | 'reassign' | 'complete' | 'reopen' | 'unassign';
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  readonly docId: string;
  readonly dueAtMs?: number;
  readonly existingTask?: DocCommentTaskRecord | null;
  readonly expectedRevision?: number;
  readonly isEligibleAssignee?: boolean;
  readonly nowMs: number;
  readonly spaceId: string;
  readonly summary?: string;
  readonly taskId?: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

/** Decision payload approving a comment task update or returning a denial code. */
export type CommentTaskMutationDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'assignee-not-allowed'
        | 'invalid-scope'
        | 'task-mutation-denied'
        | 'task-not-found'
        | 'task-revision-conflict';
    }
  | {
      readonly allowed: true;
      readonly task: DocCommentTaskRecord | null;
    };

/** Inputs for validating a comment thread upsert so untrusted clients cannot forge task metadata. */
export interface EvaluateCommentThreadUpsertInput {
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly docId: string;
  readonly expectedTaskRevision?: number;
  readonly isEligibleAssignee?: (assigneeId: string) => boolean;
  readonly nextData: Record<string, unknown> | undefined;
  readonly nowMs: number;
  readonly preserveSiblingKeys?: boolean;
  readonly previousData: Record<string, unknown> | undefined;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

/** Decision payload approving a comment thread upsert with sanitized task data or returning a denial code. */
export type CommentThreadUpsertDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'assignee-not-allowed'
        | 'invalid-scope'
        | 'sibling-data-tampered'
        | 'task-field-forged'
        | 'task-mutation-denied'
        | 'task-not-found'
        | 'task-revision-conflict';
    }
  | {
      readonly allowed: true;
      readonly data: Record<string, unknown>;
      readonly task: DocCommentTaskRecord | null;
      readonly taskChanged: boolean;
    };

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

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isRecordObject(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Type guard checking whether a value is one of the persisted roles (`viewer`, `commenter`, `editor`, `owner`). */
export function isStoredDocShareRole(
  value: unknown
): value is DocShareStoredRole {
  return (
    value === 'viewer' ||
    value === 'commenter' ||
    value === 'editor' ||
    value === 'owner'
  );
}

/** Type guard checking whether a value is a grantable non-owner role (`viewer`, `commenter`, `editor`). */
export function isGrantDocShareRole(
  value: unknown
): value is DocShareGrantRole {
  return value === 'viewer' || value === 'commenter' || value === 'editor';
}

/** Type guard checking whether a value is a valid `DocShareRole` including `none`. */
export function isDocShareRole(value: unknown): value is DocShareRole {
  return value === 'none' || isStoredDocShareRole(value);
}

/** Returns the lower-privilege role of two `DocShareRole` values along the role lattice. */
export function minDocShareRole(
  a: DocShareRole,
  b: DocShareRole
): DocShareRole {
  if (!isDocShareRole(a) || !isDocShareRole(b)) return 'none';
  return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

/** Returns the higher-privilege role of two `DocShareRole` values along the role lattice. */
export function maxDocShareRole(
  a: DocShareRole,
  b: DocShareRole
): DocShareRole {
  if (!isDocShareRole(a) || !isDocShareRole(b)) return 'none';
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
}

/** Maps a `DocShareRole` to its real-time sync server access level (`read`, `suggest`, or `edit`) and `decide` permission. */
export function roleToSyncAccess(role: DocShareRole): {
  readonly access: 'read' | 'suggest' | 'edit';
  readonly decide: boolean;
} | null {
  if (role === 'owner' || role === 'editor') {
    return { access: 'edit', decide: true };
  }
  if (role === 'commenter') {
    return { access: 'suggest', decide: false };
  }
  if (role === 'viewer') {
    return { access: 'read', decide: false };
  }
  return null;
}

/** Formats a validated guest actor identifier from a share link ID and redemption ID. */
export function formatGuestActorId(
  linkId: string,
  redemptionId: string
): string {
  if (!SAFE_ID_PATTERN.test(linkId) || !SAFE_ID_PATTERN.test(redemptionId)) {
    throw new Error(
      'Guest actor linkId and redemptionId must match [A-Za-z0-9._-]{1,64}.'
    );
  }
  return `guest:${linkId}:${redemptionId}`;
}

/** Parses a formatted guest actor identifier back into its `linkId` and `redemptionId`, or returns `null`. */
export function parseGuestActorId(
  actorId: string
): { readonly linkId: string; readonly redemptionId: string } | null {
  if (typeof actorId !== 'string' || !actorId.startsWith('guest:')) {
    return null;
  }
  const parts = actorId.split(':');
  if (parts.length !== 3) return null;
  const [, linkId, redemptionId] = parts;
  if (!linkId || !redemptionId) return null;
  if (!SAFE_ID_PATTERN.test(linkId) || !SAFE_ID_PATTERN.test(redemptionId)) {
    return null;
  }
  return { linkId, redemptionId };
}

export function matchesScope(
  record: {
    readonly docId: string;
    readonly spaceId: string;
    readonly tenantId?: string;
  },
  expected: {
    readonly docId: string;
    readonly spaceId: string;
    readonly tenantId?: string;
  }
): boolean {
  if (record.docId !== expected.docId || record.spaceId !== expected.spaceId) {
    return false;
  }
  if (expected.tenantId !== undefined) {
    if (!isNonEmptyString(expected.tenantId)) return false;
    if (!isNonEmptyString(record.tenantId)) return false;
    return record.tenantId === expected.tenantId;
  }
  return true;
}

export function computeMemberDisableExport(
  role: DocShareStoredRole,
  policy: DocSharePolicy,
  orgCeiling?: DocShareOrgCeiling
): boolean {
  if (orgCeiling?.forceDisableExport) return true;
  if (policy.lockDisableExport) return true;
  if (
    policy.disableExportForViewerCommenter &&
    (role === 'viewer' || role === 'commenter')
  ) {
    return true;
  }
  return false;
}

export function validateLinkActive(
  link: DocShareLinkRecord,
  input: {
    readonly docId: string;
    readonly isLinkRevoked?: boolean;
    readonly nowMs: number;
    readonly orgCeiling?: DocShareOrgCeiling;
    readonly policy: DocSharePolicy;
    readonly spaceId: string;
    readonly tenantId?: string;
  }
):
  | { readonly ok: true; readonly clampedRole: DocShareGrantRole }
  | {
      readonly code:
        | 'guest-links-disabled'
        | 'invalid-scope'
        | 'link-expired'
        | 'link-revoked';
      readonly ok: false;
    } {
  if (!matchesScope(link, input)) {
    return { code: 'invalid-scope', ok: false };
  }
  if (
    !input.policy.allowGuestLinks ||
    input.orgCeiling?.allowGuestLinks === false
  ) {
    return { code: 'guest-links-disabled', ok: false };
  }
  if (link.revokedAtMs !== undefined || input.isLinkRevoked === true) {
    return { code: 'link-revoked', ok: false };
  }
  if (!isFiniteTimestamp(link.expiresAtMs) || input.nowMs >= link.expiresAtMs) {
    return { code: 'link-expired', ok: false };
  }
  if (!isGrantDocShareRole(link.role)) {
    return { code: 'invalid-scope', ok: false };
  }
  const ceilingMax = input.orgCeiling?.maxGuestRole ?? 'editor';
  const policyMax = isGrantDocShareRole(input.policy.maxGuestRole)
    ? input.policy.maxGuestRole
    : 'viewer';
  const clamped = minDocShareRole(
    link.role,
    minDocShareRole(policyMax, ceilingMax)
  );
  if (!isGrantDocShareRole(clamped)) {
    return { code: 'guest-links-disabled', ok: false };
  }
  return { clampedRole: clamped, ok: true };
}
