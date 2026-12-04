// Pure zero-import Document Share, Comment Tasks, Named Version History & Two-Doc Compare engine
// (ES2023+DOM, "types": [], 5-way SHA-256 identical across MIT, Pro, Business, Agent, and Paper).

export const DOC_SHARE_ENGINE_VERSION = '1';
export const DOC_SHARE_TASK_DATA_KEY = 'docShareTask';
export const DEFAULT_MAX_SHARE_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_VERSION_CLUSTER_WINDOW_MS = 30 * 60 * 1000;
export const DEFAULT_MAX_SHARE_LINKS_PER_DOC = 50;
export const EMPTY_VERSION_HISTORY_DIGEST_SHA256 =
  '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

export type DocShareStoredRole = 'viewer' | 'commenter' | 'editor' | 'owner';
export type DocShareRole = 'none' | DocShareStoredRole;
export type DocShareGrantRole = 'viewer' | 'commenter' | 'editor';
export type DocShareDefaultLinkRole = 'none' | 'viewer' | 'commenter';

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

export type DocClientExportDeterrenceAction =
  | 'copy'
  | 'print'
  | 'client-download';

export type DocCommentTaskStatus = 'open' | 'done';
export type DocVersionFilter = 'all' | 'named' | 'recent';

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

const DOC_SERVER_EXPORT_FORMAT_SET = new Set<string>(DOC_SERVER_EXPORT_FORMATS);

const ROLE_RANK: Readonly<Record<DocShareRole, number>> = {
  commenter: 2,
  editor: 3,
  none: 0,
  owner: 4,
  viewer: 1,
};

const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export interface DocShareOrgCeiling {
  readonly allowGuestLinks?: boolean;
  readonly allowTwoDocCompare?: boolean;
  readonly forceDisableExport?: boolean;
  readonly maxGuestRole?: DocShareGrantRole;
  readonly maxLinkTtlMs?: number;
}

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

export interface DocShareRedemptionRecord {
  readonly actorId?: string;
  readonly docId: string;
  readonly linkId: string;
  readonly redeemedAtMs: number;
  readonly redemptionId: string;
  readonly spaceId: string;
  readonly tenantId?: string;
}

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

export interface CommentThreadLike {
  readonly data?: Record<string, unknown>;
  readonly id: string;
  readonly resolved?: boolean;
}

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

export interface EvaluateDocExportInput {
  readonly access: EffectiveDocAccessResult;
  readonly format: string;
  readonly orgCeiling?: DocShareOrgCeiling;
  readonly policy: DocSharePolicy;
}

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

export interface GroupDocVersionsOptions {
  readonly clusterWindowMs?: number;
  readonly filter?: DocVersionFilter;
  readonly recentLimit?: number;
}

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

export interface EvaluateVersionRestoreInput {
  readonly access: EffectiveDocAccessResult;
  readonly docExists: boolean;
  readonly docId: string;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly version: DocVersionRecord | null;
}

export type VersionRestoreDecision =
  | {
      readonly allowed: false;
      readonly code: 'doc-unavailable' | 'version-restore-denied';
    }
  | {
      readonly allowed: true;
      readonly version: DocVersionRecord;
    };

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

export interface DocComparisonSummary {
  readonly addedLines: number;
  readonly changedLines: number;
  readonly removedLines: number;
  readonly unchangedLines: number;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

export function isGrantDocShareRole(
  value: unknown
): value is DocShareGrantRole {
  return value === 'viewer' || value === 'commenter' || value === 'editor';
}

export function isDocShareRole(value: unknown): value is DocShareRole {
  return value === 'none' || isStoredDocShareRole(value);
}

export function minDocShareRole(
  a: DocShareRole,
  b: DocShareRole
): DocShareRole {
  if (!isDocShareRole(a) || !isDocShareRole(b)) return 'none';
  return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

export function maxDocShareRole(
  a: DocShareRole,
  b: DocShareRole
): DocShareRole {
  if (!isDocShareRole(a) || !isDocShareRole(b)) return 'none';
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
}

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

function matchesScope(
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

function computeMemberDisableExport(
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

function validateLinkActive(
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

export function resolveEffectiveDocAccess(
  input: ResolveEffectiveDocAccessInput
): EffectiveDocAccessResult {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  if (!matchesScope(input.policy, input)) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }

  const member = input.member ?? null;
  if (member !== null) {
    if (member.actorId !== input.actorId || !matchesScope(member, input)) {
      return { allowed: false, code: 'invalid-scope', role: 'none' };
    }
    if (member.revokedAtMs !== undefined) {
      return { allowed: false, code: 'member-revoked', role: 'none' };
    }
    if (!isStoredDocShareRole(member.role)) {
      return { allowed: false, code: 'invalid-scope', role: 'none' };
    }
    const sync = roleToSyncAccess(member.role);
    if (!sync) {
      return { allowed: false, code: 'doc-access-denied', role: 'none' };
    }
    const memberDisableExport = computeMemberDisableExport(
      member.role,
      input.policy,
      input.orgCeiling
    );
    const link = input.shareLink ?? null;
    if (link !== null) {
      const linkCheck = validateLinkActive(link, input);
      if (!linkCheck.ok) {
        return { allowed: false, code: linkCheck.code, role: 'none' };
      }
      return {
        allowed: true,
        decide: sync.decide,
        disableExport: memberDisableExport || link.disableExport,
        expiresAtMs: link.expiresAtMs,
        role: member.role,
        shareLinkId: link.linkId,
        syncAccess: sync.access,
        via: 'member',
      };
    }
    return {
      allowed: true,
      decide: sync.decide,
      disableExport: memberDisableExport,
      role: member.role,
      syncAccess: sync.access,
      via: 'member',
    };
  }

  const link = input.shareLink ?? null;
  if (link === null) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  const redemption = input.redemption ?? null;
  if (redemption === null) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  if (!matchesScope(redemption, input) || redemption.linkId !== link.linkId) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  const parsedGuest = parseGuestActorId(input.actorId);
  if (
    parsedGuest !== null &&
    (parsedGuest.linkId !== link.linkId ||
      parsedGuest.redemptionId !== redemption.redemptionId)
  ) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  if (
    redemption.actorId !== undefined &&
    redemption.actorId !== input.actorId
  ) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  if (parsedGuest === null && redemption.actorId !== input.actorId) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }

  const linkCheck = validateLinkActive(link, input);
  if (!linkCheck.ok) {
    return { allowed: false, code: linkCheck.code, role: 'none' };
  }
  const sync = roleToSyncAccess(linkCheck.clampedRole);
  if (!sync) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  const disableExport =
    link.disableExport ||
    computeMemberDisableExport(
      linkCheck.clampedRole,
      input.policy,
      input.orgCeiling
    );

  return {
    allowed: true,
    decide: sync.decide,
    disableExport,
    expiresAtMs: link.expiresAtMs,
    role: linkCheck.clampedRole,
    shareLinkId: link.linkId,
    syncAccess: sync.access,
    via: 'link',
  };
}

export function evaluateDocSharePolicyUpdate(
  input: EvaluateDocSharePolicyUpdateInput
): DocSharePolicyUpdateDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isFiniteTimestamp(input.nowMs) ||
    !matchesScope(input.current, {
      docId: input.current.docId,
      spaceId: input.current.spaceId,
      tenantId: input.tenantId,
    })
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner') {
    return { allowed: false, code: 'policy-update-denied' };
  }
  if (input.expectedRevision !== input.current.revision) {
    return { allowed: false, code: 'policy-revision-conflict' };
  }

  const nextAllowGuestLinks =
    input.patch.allowGuestLinks ?? input.current.allowGuestLinks;
  const nextAllowTwoDocCompare =
    input.patch.allowTwoDocCompare ?? input.current.allowTwoDocCompare;
  const nextDefaultLinkRole =
    input.patch.defaultLinkRole ?? input.current.defaultLinkRole;
  const nextDisableExportVC =
    input.patch.disableExportForViewerCommenter ??
    input.current.disableExportForViewerCommenter;
  const nextLockDisableExport =
    input.patch.lockDisableExport ?? input.current.lockDisableExport;
  const nextMaxGuestRole =
    input.patch.maxGuestRole ?? input.current.maxGuestRole;
  const nextMaxLinkTtlMs =
    input.patch.maxLinkTtlMs ?? input.current.maxLinkTtlMs;
  const nextHistoryRoles =
    input.patch.allowVersionHistoryForRoles ??
    input.current.allowVersionHistoryForRoles;

  if (
    !isGrantDocShareRole(nextMaxGuestRole) ||
    (nextDefaultLinkRole !== 'none' &&
      nextDefaultLinkRole !== 'viewer' &&
      nextDefaultLinkRole !== 'commenter') ||
    !Number.isSafeInteger(nextMaxLinkTtlMs) ||
    nextMaxLinkTtlMs < 60_000 ||
    !Array.isArray(nextHistoryRoles) ||
    !nextHistoryRoles.every(isStoredDocShareRole)
  ) {
    return { allowed: false, code: 'invalid-policy-value' };
  }

  const ceiling = input.orgCeiling;
  if (ceiling) {
    if (ceiling.allowGuestLinks === false && nextAllowGuestLinks) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (ceiling.allowTwoDocCompare === false && nextAllowTwoDocCompare) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (ceiling.forceDisableExport === true && !nextLockDisableExport) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (
      ceiling.maxGuestRole &&
      ROLE_RANK[nextMaxGuestRole] > ROLE_RANK[ceiling.maxGuestRole]
    ) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (
      ceiling.maxLinkTtlMs !== undefined &&
      nextMaxLinkTtlMs > ceiling.maxLinkTtlMs
    ) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
  }

  const dedupedRoles: DocShareStoredRole[] = [];
  for (const role of nextHistoryRoles) {
    if (!dedupedRoles.includes(role)) {
      dedupedRoles.push(role);
    }
  }

  return {
    allowed: true,
    next: {
      ...input.current,
      allowGuestLinks: nextAllowGuestLinks,
      allowTwoDocCompare: nextAllowTwoDocCompare,
      allowVersionHistoryForRoles: dedupedRoles,
      defaultLinkRole: nextDefaultLinkRole,
      disableExportForViewerCommenter: nextDisableExportVC,
      lockDisableExport: nextLockDisableExport,
      maxGuestRole: nextMaxGuestRole,
      maxLinkTtlMs: nextMaxLinkTtlMs,
      revision: input.current.revision + 1,
      updatedAtMs: input.nowMs,
      updatedBy: input.actorId,
    },
  };
}

export function evaluateDocMemberMutation(
  input: EvaluateDocMemberMutationInput
): DocMemberMutationDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.targetActorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner' && input.actorRole !== 'editor') {
    return { allowed: false, code: 'member-mutation-denied' };
  }

  const existing = input.existingMember ?? null;
  if (existing !== null && !matchesScope(existing, input)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  if (input.action === 'remove') {
    if (existing === null) {
      return { allowed: false, code: 'member-not-found' };
    }
    if (existing.role === 'owner') {
      if (input.actorRole !== 'owner') {
        return { allowed: false, code: 'owner-role-restricted' };
      }
      if (input.existingOwnerCount <= 1) {
        return { allowed: false, code: 'cannot-remove-last-owner' };
      }
    }
    return {
      allowed: true,
      record: {
        ...existing,
        revokedAtMs: input.nowMs,
        revokedBy: input.actorId,
      },
    };
  }

  if (!isStoredDocShareRole(input.targetRole)) {
    return { allowed: false, code: 'invalid-member-role' };
  }
  if (input.targetRole === 'owner' && input.actorRole !== 'owner') {
    return { allowed: false, code: 'owner-role-restricted' };
  }
  if (existing?.role === 'owner' && existing.revokedAtMs === undefined) {
    if (input.actorRole !== 'owner') {
      return { allowed: false, code: 'owner-role-restricted' };
    }
    if (input.targetRole !== 'owner' && input.existingOwnerCount <= 1) {
      return { allowed: false, code: 'cannot-remove-last-owner' };
    }
  }
  if (input.action === 'update' && existing === null) {
    return { allowed: false, code: 'member-not-found' };
  }

  return {
    allowed: true,
    record: {
      actorId: input.targetActorId,
      docId: input.docId,
      ...((input.targetEmail ?? existing?.email)
        ? { email: input.targetEmail ?? existing?.email }
        : {}),
      grantedAtMs: input.nowMs,
      grantedBy: input.actorId,
      ...((input.targetName ?? existing?.name)
        ? { name: input.targetName ?? existing?.name }
        : {}),
      role: input.targetRole,
      spaceId: input.spaceId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
    },
  };
}

export function evaluateShareLinkCreate(
  input: EvaluateShareLinkCreateInput
): ShareLinkCreateDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !SAFE_ID_PATTERN.test(input.linkId) ||
    !isFiniteTimestamp(input.nowMs) ||
    !matchesScope(input.policy, {
      docId: input.policy.docId,
      spaceId: input.policy.spaceId,
      tenantId: input.tenantId,
    })
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner' && input.actorRole !== 'editor') {
    return { allowed: false, code: 'link-create-denied' };
  }
  if (
    !input.policy.allowGuestLinks ||
    input.orgCeiling?.allowGuestLinks === false
  ) {
    return { allowed: false, code: 'guest-links-disabled' };
  }
  if (!isGrantDocShareRole(input.role)) {
    return { allowed: false, code: 'invalid-link-role' };
  }
  const ceilingMax = input.orgCeiling?.maxGuestRole ?? 'editor';
  const effectiveMaxRole = minDocShareRole(
    input.policy.maxGuestRole,
    ceilingMax
  );
  if (ROLE_RANK[input.role] > ROLE_RANK[effectiveMaxRole]) {
    return { allowed: false, code: 'role-exceeds-ceiling' };
  }

  const maxTtlMs = Math.min(
    input.policy.maxLinkTtlMs,
    input.orgCeiling?.maxLinkTtlMs ?? input.policy.maxLinkTtlMs
  );
  if (
    !isFiniteTimestamp(input.expiresAtMs) ||
    input.expiresAtMs <= input.nowMs ||
    input.expiresAtMs - input.nowMs > maxTtlMs
  ) {
    return { allowed: false, code: 'invalid-expiry' };
  }
  if (
    input.maxUses !== undefined &&
    (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1)
  ) {
    return { allowed: false, code: 'invalid-max-uses' };
  }
  if (!/^[a-f0-9]{64}$/.test(input.tokenHashSha256)) {
    return { allowed: false, code: 'invalid-token-hash' };
  }
  const maxLinks = input.maxLinksPerDoc ?? DEFAULT_MAX_SHARE_LINKS_PER_DOC;
  if (
    input.activeLinkCount !== undefined &&
    input.activeLinkCount >= maxLinks
  ) {
    return { allowed: false, code: 'link-limit-reached' };
  }

  const forceDisableExport =
    input.policy.lockDisableExport ||
    Boolean(input.orgCeiling?.forceDisableExport) ||
    (input.policy.disableExportForViewerCommenter &&
      (input.role === 'viewer' || input.role === 'commenter'));

  return {
    allowed: true,
    record: {
      createdAtMs: input.nowMs,
      createdBy: input.actorId,
      disableExport: Boolean(input.disableExport) || forceDisableExport,
      docId: input.policy.docId,
      expiresAtMs: input.expiresAtMs,
      ...(input.label ? { label: input.label.trim().slice(0, 120) } : {}),
      linkId: input.linkId,
      ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
      role: input.role,
      spaceId: input.policy.spaceId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
      tokenHashSha256: input.tokenHashSha256,
      useCount: 0,
    },
  };
}

export function evaluateShareLinkRedeem(
  input: EvaluateShareLinkRedeemInput
): ShareLinkRedeemDecision {
  if (!SAFE_ID_PATTERN.test(input.redemptionId)) {
    return { allowed: false, code: 'invalid-redemption-id' };
  }
  if (
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  const link = input.shareLink;
  if (link === null) {
    return { allowed: false, code: 'doc-access-denied' };
  }
  if (!SAFE_ID_PATTERN.test(link.linkId)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  const guestActorId = formatGuestActorId(link.linkId, input.redemptionId);
  const actorId = isNonEmptyString(input.actorId)
    ? input.actorId
    : guestActorId;

  const redemption: DocShareRedemptionRecord = {
    actorId,
    docId: input.docId,
    linkId: link.linkId,
    redeemedAtMs: input.nowMs,
    redemptionId: input.redemptionId,
    spaceId: input.spaceId,
    ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
  };

  const effective = resolveEffectiveDocAccess({
    actorId,
    docId: input.docId,
    isLinkRevoked: input.isLinkRevoked,
    member: input.member ?? null,
    nowMs: input.nowMs,
    orgCeiling: input.orgCeiling,
    policy: input.policy,
    redemption,
    shareLink: link,
    spaceId: input.spaceId,
    tenantId: input.tenantId,
  });

  if (!effective.allowed) {
    return { allowed: false, code: effective.code };
  }

  const alreadyClaimed = input.alreadyClaimedRedemption === true;
  if (
    !alreadyClaimed &&
    link.maxUses !== undefined &&
    link.useCount >= link.maxUses
  ) {
    return { allowed: false, code: 'link-exhausted' };
  }

  return {
    access: effective,
    allowed: true,
    guestActorId,
    incrementUseCount: !alreadyClaimed,
    linkId: link.linkId,
    redemption,
  };
}

export function evaluateDocExport(
  input: EvaluateDocExportInput
): DocExportDecision {
  if (!DOC_SERVER_EXPORT_FORMAT_SET.has(input.format)) {
    return { allowed: false, code: 'invalid-export-format' };
  }
  if (!input.access.allowed) {
    return { allowed: false, code: 'doc-access-denied' };
  }
  const format = input.format as DocServerExportFormat;
  const disabled =
    input.access.disableExport ||
    computeMemberDisableExport(
      input.access.role,
      input.policy,
      input.orgCeiling
    );
  if (disabled) {
    return { allowed: false, code: 'export-disabled' };
  }
  return { allowed: true, format };
}

function isCommentTaskRecordLike(
  value: unknown
): value is DocCommentTaskRecord {
  if (!isRecordObject(value)) return false;
  return (
    isNonEmptyString(value.taskId) &&
    isNonEmptyString(value.docId) &&
    isNonEmptyString(value.spaceId) &&
    isNonEmptyString(value.threadId) &&
    isNonEmptyString(value.assigneeId) &&
    isNonEmptyString(value.assignedBy) &&
    isFiniteTimestamp(value.assignedAtMs) &&
    (value.status === 'open' || value.status === 'done') &&
    typeof value.summary === 'string' &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) >= 1
  );
}

export function extractCommentTasksFromThreads(
  threads: readonly CommentThreadLike[]
): DocCommentTaskRecord[] {
  const tasks: DocCommentTaskRecord[] = [];
  for (const thread of threads) {
    const raw = thread.data?.[DOC_SHARE_TASK_DATA_KEY];
    if (isCommentTaskRecordLike(raw) && raw.threadId === thread.id) {
      tasks.push(raw);
    }
  }
  return tasks;
}

export function attachCommentTaskToThreadData(
  data: Record<string, unknown> | undefined,
  task: DocCommentTaskRecord | null
): Record<string, unknown> {
  const next: Record<string, unknown> = data ? { ...data } : {};
  if (task === null) {
    delete next[DOC_SHARE_TASK_DATA_KEY];
  } else {
    next[DOC_SHARE_TASK_DATA_KEY] = task;
  }
  return next;
}

export function evaluateCommentTaskMutation(
  input: EvaluateCommentTaskMutationInput
): CommentTaskMutationDecision {
  if (
    input.action !== 'assign' &&
    input.action !== 'reassign' &&
    input.action !== 'complete' &&
    input.action !== 'reopen' &&
    input.action !== 'unassign'
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isNonEmptyString(input.threadId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole === 'none' || input.actorRole === 'viewer') {
    return { allowed: false, code: 'task-mutation-denied' };
  }
  if (
    input.actorRole !== 'commenter' &&
    input.actorRole !== 'editor' &&
    input.actorRole !== 'owner'
  ) {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const existing = input.existingTask ?? null;
  if (existing !== null) {
    if (
      !matchesScope(existing, input) ||
      existing.threadId !== input.threadId
    ) {
      return { allowed: false, code: 'invalid-scope' };
    }
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== existing.revision
    ) {
      return { allowed: false, code: 'task-revision-conflict' };
    }
  }

  const isPrivileged =
    input.actorRole === 'editor' || input.actorRole === 'owner';

  if (input.action === 'unassign') {
    if (existing === null) {
      return { allowed: false, code: 'task-not-found' };
    }
    if (!isPrivileged && existing.assignedBy !== input.actorId) {
      return { allowed: false, code: 'task-mutation-denied' };
    }
    return { allowed: true, task: null };
  }

  if (input.action === 'complete' || input.action === 'reopen') {
    if (existing === null) {
      return { allowed: false, code: 'task-not-found' };
    }
    if (
      !isPrivileged &&
      existing.assigneeId !== input.actorId &&
      existing.assignedBy !== input.actorId
    ) {
      return { allowed: false, code: 'task-mutation-denied' };
    }
    if (input.action === 'complete') {
      return {
        allowed: true,
        task: {
          ...existing,
          completedAtMs: input.nowMs,
          completedBy: input.actorId,
          revision: existing.revision + 1,
          status: 'done',
        },
      };
    }
    const reopened: DocCommentTaskRecord = {
      assignedAtMs: existing.assignedAtMs,
      assignedBy: existing.assignedBy,
      assigneeId: existing.assigneeId,
      ...(existing.assigneeName ? { assigneeName: existing.assigneeName } : {}),
      docId: existing.docId,
      ...(existing.dueAtMs !== undefined ? { dueAtMs: existing.dueAtMs } : {}),
      revision: existing.revision + 1,
      spaceId: existing.spaceId,
      status: 'open',
      summary: existing.summary,
      taskId: existing.taskId,
      ...(existing.tenantId !== undefined
        ? { tenantId: existing.tenantId }
        : {}),
      threadId: existing.threadId,
    };
    return { allowed: true, task: reopened };
  }

  if (
    !isNonEmptyString(input.assigneeId) ||
    input.isEligibleAssignee !== true
  ) {
    return { allowed: false, code: 'assignee-not-allowed' };
  }
  if (input.action === 'reassign' && existing === null) {
    return { allowed: false, code: 'task-not-found' };
  }
  if (
    existing !== null &&
    !isPrivileged &&
    existing.assignedBy !== input.actorId &&
    existing.assigneeId !== input.actorId
  ) {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const taskId = existing?.taskId ?? input.taskId;
  if (!isNonEmptyString(taskId)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  const nextRevision = existing ? existing.revision + 1 : 1;
  const summary = (input.summary ?? existing?.summary ?? '')
    .trim()
    .slice(0, 280);

  return {
    allowed: true,
    task: {
      assignedAtMs: input.nowMs,
      assignedBy: input.actorId,
      assigneeId: input.assigneeId,
      ...(input.assigneeName ? { assigneeName: input.assigneeName } : {}),
      docId: input.docId,
      ...(input.dueAtMs !== undefined
        ? { dueAtMs: input.dueAtMs }
        : existing?.dueAtMs !== undefined
          ? { dueAtMs: existing.dueAtMs }
          : {}),
      revision: nextRevision,
      spaceId: input.spaceId,
      status: 'open',
      summary,
      taskId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
      threadId: input.threadId,
    },
  };
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'boolean' || type === 'number') {
    return JSON.stringify(value);
  }
  if (type === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item))).join(',')}]`;
  }
  if (type === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
  }
  return 'null';
}

function stripTaskKey(
  data: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!data) return {};
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k !== DOC_SHARE_TASK_DATA_KEY && v !== undefined) {
      copy[k] = v;
    }
  }
  return copy;
}

export function evaluateCommentThreadUpsert(
  input: EvaluateCommentThreadUpsertInput
): CommentThreadUpsertDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isNonEmptyString(input.threadId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole === 'none' || input.actorRole === 'viewer') {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const prevSiblings = stripTaskKey(input.previousData);
  const nextSiblings = stripTaskKey(input.nextData);
  if (
    input.preserveSiblingKeys &&
    canonicalJsonStringify(prevSiblings) !==
      canonicalJsonStringify(nextSiblings)
  ) {
    return { allowed: false, code: 'sibling-data-tampered' };
  }

  const prevRaw = input.previousData?.[DOC_SHARE_TASK_DATA_KEY];
  const nextRaw = input.nextData?.[DOC_SHARE_TASK_DATA_KEY];
  const prevTask = isCommentTaskRecordLike(prevRaw) ? prevRaw : null;

  if (nextRaw === undefined && prevRaw === undefined) {
    return {
      allowed: true,
      data: nextSiblings,
      task: null,
      taskChanged: false,
    };
  }
  if (
    prevTask !== null &&
    nextRaw !== undefined &&
    canonicalJsonStringify(prevTask) === canonicalJsonStringify(nextRaw)
  ) {
    return {
      allowed: true,
      data: attachCommentTaskToThreadData(nextSiblings, prevTask),
      task: prevTask,
      taskChanged: false,
    };
  }

  if (nextRaw === undefined || nextRaw === null) {
    const decision = evaluateCommentTaskMutation({
      action: 'unassign',
      actorId: input.actorId,
      actorRole: input.actorRole,
      docId: input.docId,
      existingTask: prevTask,
      expectedRevision: input.expectedTaskRevision,
      nowMs: input.nowMs,
      spaceId: input.spaceId,
      tenantId: input.tenantId,
      threadId: input.threadId,
    });
    if (!decision.allowed) {
      return { allowed: false, code: decision.code };
    }
    return {
      allowed: true,
      data: attachCommentTaskToThreadData(nextSiblings, null),
      task: null,
      taskChanged: true,
    };
  }

  if (!isRecordObject(nextRaw)) {
    return { allowed: false, code: 'task-field-forged' };
  }

  // Reject client forging server-stamped attribution fields on create or transition.
  if (
    nextRaw.assignedBy !== undefined &&
    nextRaw.assignedBy !== input.actorId &&
    nextRaw.assignedBy !== prevTask?.assignedBy
  ) {
    return { allowed: false, code: 'task-field-forged' };
  }
  if (
    nextRaw.completedBy !== undefined &&
    nextRaw.completedBy !== input.actorId &&
    nextRaw.completedBy !== prevTask?.completedBy
  ) {
    return { allowed: false, code: 'task-field-forged' };
  }
  if (prevTask === null && nextRaw.status === 'done') {
    return { allowed: false, code: 'task-field-forged' };
  }

  const assigneeId =
    typeof nextRaw.assigneeId === 'string' ? nextRaw.assigneeId : undefined;
  const { status } = nextRaw;

  let action: 'assign' | 'reassign' | 'complete' | 'reopen';
  if (prevTask === null) {
    action = 'assign';
  } else if (status === 'done' && prevTask.status === 'open') {
    action = 'complete';
  } else if (status === 'open' && prevTask.status === 'done') {
    action = 'reopen';
  } else {
    action = 'reassign';
  }

  const eligible =
    action === 'assign' || action === 'reassign'
      ? Boolean(assigneeId && input.isEligibleAssignee?.(assigneeId))
      : undefined;

  const decision = evaluateCommentTaskMutation({
    action,
    actorId: input.actorId,
    actorRole: input.actorRole,
    assigneeId,
    assigneeName:
      typeof nextRaw.assigneeName === 'string'
        ? nextRaw.assigneeName
        : undefined,
    docId: input.docId,
    dueAtMs: isFiniteTimestamp(nextRaw.dueAtMs) ? nextRaw.dueAtMs : undefined,
    existingTask: prevTask,
    expectedRevision: input.expectedTaskRevision,
    isEligibleAssignee: eligible,
    nowMs: input.nowMs,
    spaceId: input.spaceId,
    summary: typeof nextRaw.summary === 'string' ? nextRaw.summary : undefined,
    taskId:
      typeof nextRaw.taskId === 'string' && nextRaw.taskId.trim().length > 0
        ? nextRaw.taskId
        : `task_${input.threadId}`,
    tenantId: input.tenantId,
    threadId: input.threadId,
  });

  if (!decision.allowed) {
    return { allowed: false, code: decision.code };
  }

  return {
    allowed: true,
    data: attachCommentTaskToThreadData(nextSiblings, decision.task),
    task: decision.task,
    taskChanged: true,
  };
}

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

export async function sha256HexUtf8(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function generateShareLinkToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `pdl_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export async function hashShareLinkTokenSha256(token: string): Promise<string> {
  if (!isNonEmptyString(token)) {
    throw new Error('Share link token must be a non-empty string.');
  }
  return sha256HexUtf8(token);
}

export async function computeDocContentSha256(value: unknown): Promise<string> {
  return sha256HexUtf8(canonicalJsonStringify(value));
}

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

export function evaluateTwoDocCompare(
  input: EvaluateTwoDocCompareInput
): TwoDocCompareDecision {
  if (
    (input.sourceTenantId !== undefined ||
      input.targetTenantId !== undefined) &&
    (!isNonEmptyString(input.sourceTenantId) ||
      !isNonEmptyString(input.targetTenantId) ||
      input.sourceTenantId !== input.targetTenantId)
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
