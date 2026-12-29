/** Schema version tag for the document sharing policy engine. */
export const DOC_SHARE_ENGINE_VERSION = '1';

/** Default 30-day maximum lifetime enforced on guest share links. */
export const DEFAULT_MAX_SHARE_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Default cap on active guest share links permitted per document. */
export const DEFAULT_MAX_SHARE_LINKS_PER_DOC = 50;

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

const DOC_SERVER_EXPORT_FORMAT_SET = new Set<string>(DOC_SERVER_EXPORT_FORMATS);

const ROLE_RANK: Readonly<Record<DocShareRole, number>> = {
  commenter: 2,
  editor: 3,
  none: 0,
  owner: 4,
  viewer: 1,
};

const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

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

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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
  if (expected.tenantId !== undefined || record.tenantId !== undefined) {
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

/** Resolves an actor's effective role, sync grant, and export restriction from membership, guest link, policy, and org ceiling. */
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

/** Validates a proposed `DocSharePolicy` mutation against caller authority and organization ceilings. */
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

/** Authorizes inviting, updating, or removing a collaborator while preventing last-owner lockouts. */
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

/** Validates share link creation parameters against role permissions, TTL caps, and active-link limits. */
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

/** Authorizes redeeming a guest share link while enforcing expiry, revocation, and atomic usage caps. */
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

/** Enforces `disableExport` and org export ceilings on server-side document export requests. */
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

/** Computes a lowercase hexadecimal SHA-256 digest of a UTF-8 string using WebCrypto. */
export async function sha256HexUtf8(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Generates a 256-bit cryptographically random URL-safe guest share link token via WebCrypto. */
export function generateShareLinkToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `pdl_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** Hashes a raw guest share link token with SHA-256 so servers store only irreversible token digests. */
export async function hashShareLinkTokenSha256(token: string): Promise<string> {
  if (!isNonEmptyString(token)) {
    throw new Error('Share link token must be a non-empty string.');
  }
  return sha256HexUtf8(token);
}
