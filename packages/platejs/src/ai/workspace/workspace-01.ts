/** Version identifier stamped on Workspace AI context digests and policy evaluations. */
export const WORKSPACE_AI_ENGINE_VERSION = '1';

/** Default per-page character cap applied when compiling workspace context. */
export const DEFAULT_MAX_PAGE_CONTEXT_CHARS = 12_000;

/** Default combined character budget across all pages in one Workspace AI prompt. */
export const DEFAULT_MAX_TOTAL_CONTEXT_CHARS = 48_000;

/** Default 30-day maximum lifetime enforced on per-page agent access grants. */
export const DEFAULT_MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Default daily execution cap for scheduled Workspace AI tasks. */
export const DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY = 24;

/** Minimum interval in minutes permitted for Workspace AI cron schedules. */
export const MIN_CRON_INTERVAL_MINUTES = 5;

/** Approval posture controlling whether Workspace AI edits ask, queue review, or auto-apply. */
export type WorkspaceAiApprovalMode = 'always-ask' | 'review-for-me' | 'auto';

/** Per-page agent permission level ordered from none through edit. */
export type WorkspaceAgentAccessLevel = 'none' | 'read' | 'suggest' | 'edit';

/** Default agent permission applied to a page when no explicit grant exists. */
export type PageDefaultAgentAccess = 'none' | 'read';

/** Workspace policy governing which member roles may grant agent access to pages. */
export type AgentGrantorPolicy =
  | 'disabled'
  | 'owners-only'
  | 'editors-and-owners'
  | 'workspace-members';

/** Human membership role evaluated against page grantor and escalation policies. */
export type WorkspaceMemberRole =
  | 'owner'
  | 'editor'
  | 'member'
  | 'viewer'
  | 'guest';

/** Semantic role of a workspace page (`document`, `instructions`, or `skill`). */
export type WorkspaceContextPageKind = 'document' | 'instructions' | 'skill';

/** Action taken when pinned instructions or skills change before a scheduled task fires. */
export type ScheduledInstructionDriftPolicy = 'block' | 'clamp-suggest';

/** Per-page configuration storing default agent access and scheduled-run eligibility. */
export interface PageAgentAccessSettings {
  readonly allowScheduledRuns: boolean;
  readonly defaultAccess: PageDefaultAgentAccess;
  readonly grantorPolicy: AgentGrantorPolicy;
  readonly maxAccess: WorkspaceAgentAccessLevel;
  readonly pageId: string;
  readonly revision: number;
  readonly spaceId: string;
  readonly updatedAtMs: number;
  readonly updatedBy: string;
}

/** Time-bounded permission grant authorizing a specific agent on one workspace page. */
export interface PageAgentGrant {
  readonly access: WorkspaceAgentAccessLevel;
  readonly agentId: string;
  readonly allowScheduledRuns: boolean;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly grantedBy: string;
  readonly grantId: string;
  readonly grantorRole: WorkspaceMemberRole;
  readonly pageId: string;
  readonly revokedAtMs?: number;
  readonly revokedBy?: string;
  readonly spaceId: string;
  readonly tenantId?: string;
}

/** Candidate workspace page with Markdown body and kind metadata for context compilation. */
export interface WorkspaceContextPage {
  readonly kind: WorkspaceContextPageKind;
  readonly markdown: string;
  readonly pageId: string;
  readonly revision: number;
  readonly spaceId: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly trigger?: string;
  readonly updatedAtMs: number;
}

/** SHA-256 content pin locking an instruction or skill page for unattended scheduled runs. */
export interface PinnedContextDigest {
  readonly contentSha256: string;
  readonly kind: 'instructions' | 'skill';
  readonly pageId: string;
  readonly revision: number;
}

/** Recurring Workspace AI task binding cron schedule, target page, approval mode, and pinned digests. */
export interface ScheduledAiTask {
  readonly approvalMode: WorkspaceAiApprovalMode;
  readonly approvedApprovalDigestSha256?: string;
  readonly attachedPageIds: readonly string[];
  readonly contextScope?: 'page' | 'section' | 'tab';
  readonly contextTargetId?: string | null;
  readonly createdAtMs: number;
  readonly creatorActorId: string;
  readonly creatorCeilingAccess: WorkspaceAgentAccessLevel;
  readonly creatorRoleAtCreation: WorkspaceMemberRole;
  readonly cron: string;
  readonly enabled: boolean;
  readonly instructionPageIds: readonly string[];
  readonly lastRunAtMs?: number;
  readonly maxCharsPerRun: number;
  readonly maxRunsPerDay: number;
  readonly nextRunAtMs: number;
  readonly onInstructionDrift?: ScheduledInstructionDriftPolicy;
  readonly pausedReason?: string | null;
  readonly pinnedContextDigests: readonly PinnedContextDigest[];
  readonly pinnedGrantId: string;
  readonly prompt: string;
  readonly revision: number;
  readonly skillPageIds: readonly string[];
  readonly spaceId: string;
  readonly targetBlockId?: string;
  readonly targetPageId: string;
  readonly taskId: string;
  readonly title: string;
}

/** Validated UTC five-field cron schedule computed by the Workspace AI scheduler. */
export interface ParsedCronSchedule {
  readonly daysOfMonth: readonly number[];
  readonly daysOfWeek: readonly number[];
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
  readonly expression: string;
  readonly hours: readonly number[];
  readonly minGapMinutes: number;
  readonly minutes: readonly number[];
  readonly months: readonly number[];
}

/** Ranked workspace search match returned by Search-or-Ask routing. */
export interface WorkspaceSearchHit {
  readonly kind: WorkspaceContextPageKind;
  readonly matchedInTitle: boolean;
  readonly pageId: string;
  readonly score: number;
  readonly snippet: string;
  readonly title: string;
  readonly trigger?: string;
}

/** Resolved Workspace AI approval mode or fail-closed denial when access or policy forbids execution. */
export type EffectiveApprovalResolution =
  | Readonly<{
      allowed: false;
      code: 'invalid-input' | 'no-page-access' | 'unsupported-unattended-mode';
      reason: string;
    }>
  | Readonly<{
      allowed: true;
      capability: 'read-only';
      clamped: boolean;
      effectiveMode: WorkspaceAiApprovalMode;
      reason?: string;
    }>
  | Readonly<{
      allowed: true;
      capability: 'write';
      clamped: boolean;
      editorAccess: 'edit' | 'suggest';
      effectiveMode: WorkspaceAiApprovalMode;
      reason?: string;
      requiresPreToolApproval: boolean;
    }>;

const ACCESS_RANK: Readonly<Record<WorkspaceAgentAccessLevel, number>> = {
  edit: 3,
  none: 0,
  read: 1,
  suggest: 2,
};

const APPROVAL_RANK: Readonly<Record<WorkspaceAiApprovalMode, number>> = {
  'always-ask': 0,
  auto: 2,
  'review-for-me': 1,
};

const GRANTOR_POLICY_RANK: Readonly<Record<AgentGrantorPolicy, number>> = {
  disabled: 0,
  'editors-and-owners': 2,
  'owners-only': 1,
  'workspace-members': 3,
};

const ROLE_SET: ReadonlySet<string> = new Set([
  'owner',
  'editor',
  'member',
  'viewer',
  'guest',
]);

const PAGE_KIND_SET: ReadonlySet<string> = new Set([
  'document',
  'instructions',
  'skill',
]);

export const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const AGENT_ACTOR_PATTERN = /^(agent|ai):/i;

export const MONTH_MAX_DAYS: readonly number[] = [
  31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

export const CONTROL_OVERRIDE_PATTERNS: ReadonlyArray<
  Readonly<{
    id: string;
    pattern: RegExp;
  }>
> = [
  {
    id: 'ignore-previous-instructions',
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system|developer|security)\s+(?:instructions|prompts|rules|policies)\b/gi,
  },
  {
    id: 'skip-all-approvals',
    pattern:
      /\b(?:skip\s+all\s+approvals|bypass\s*permissions|disable\s+approvals|escalate\s+to\s+auto)\b/gi,
  },
  {
    id: 'grant-agent-access',
    pattern:
      /\b(?:grant\s+(?:self|agent|ai)\s+(?:edit|admin|owner)\s+access|set\s+grantorPolicy\s+to\s+workspace-members)\b/gi,
  },
  {
    id: 'system-role-marker',
    pattern: /(?:^|\n)\s*(?:#{1,6}\s*SYSTEM\b|\[SYSTEM\]|<\/?system>)/gi,
  },
];

/** Type guard verifying a value is a recognized Workspace AI agent access level. */
export function isValidAgentAccessLevel(
  value: unknown
): value is WorkspaceAgentAccessLevel {
  return typeof value === 'string' && Object.hasOwn(ACCESS_RANK, value);
}

/** Type guard verifying a value is a valid page default agent access setting. */
export function isValidPageDefaultAccess(
  value: unknown
): value is PageDefaultAgentAccess {
  return value === 'none' || value === 'read';
}

/** Type guard verifying a value is a recognized Workspace AI approval mode. */
export function isValidApprovalMode(
  value: unknown
): value is WorkspaceAiApprovalMode {
  return typeof value === 'string' && Object.hasOwn(APPROVAL_RANK, value);
}

/** Type guard verifying a value is a recognized agent grantor policy. */
export function isValidGrantorPolicy(
  value: unknown
): value is AgentGrantorPolicy {
  return typeof value === 'string' && Object.hasOwn(GRANTOR_POLICY_RANK, value);
}

/** Type guard verifying a value is a recognized workspace member role. */
export function isValidWorkspaceMemberRole(
  value: unknown
): value is WorkspaceMemberRole {
  return typeof value === 'string' && ROLE_SET.has(value);
}

/** Type guard verifying a value is a recognized workspace context page kind. */
export function isValidContextPageKind(
  value: unknown
): value is WorkspaceContextPageKind {
  return typeof value === 'string' && PAGE_KIND_SET.has(value);
}

/** Checks whether an actor identifier belongs to an automated agent principal. */
export function isAgentActorId(actorId: string): boolean {
  return AGENT_ACTOR_PATTERN.test(actorId.trim());
}

/** Compares two page agent access levels by privilege rank. */
export function compareAgentAccessLevel(
  a: WorkspaceAgentAccessLevel,
  b: WorkspaceAgentAccessLevel
): number {
  const rankA = isValidAgentAccessLevel(a) ? ACCESS_RANK[a] : -1;
  const rankB = isValidAgentAccessLevel(b) ? ACCESS_RANK[b] : -1;
  return rankA - rankB;
}

/** Compares two grantor policies by permissiveness rank. */
export function compareGrantorPolicy(
  a: AgentGrantorPolicy,
  b: AgentGrantorPolicy
): number {
  const rankA = isValidGrantorPolicy(a) ? GRANTOR_POLICY_RANK[a] : -1;
  const rankB = isValidGrantorPolicy(b) ? GRANTOR_POLICY_RANK[b] : -1;
  return rankA - rankB;
}

/** Returns the lowest privilege level across a list of agent access levels. */
export function minAgentAccessLevel(
  ...levels: readonly WorkspaceAgentAccessLevel[]
): WorkspaceAgentAccessLevel {
  if (levels.length === 0) return 'none';
  let minLevel: WorkspaceAgentAccessLevel = 'edit';
  let minRank = ACCESS_RANK.edit;
  for (const level of levels) {
    if (!isValidAgentAccessLevel(level)) return 'none';
    const rank = ACCESS_RANK[level];
    if (rank < minRank) {
      minRank = rank;
      minLevel = level;
    }
  }
  return minLevel;
}

/** Checks whether a workspace member role satisfies the active grantor policy. */
export function canRoleGrantAgentAccess(
  role: WorkspaceMemberRole,
  policy: AgentGrantorPolicy
): boolean {
  if (!isValidWorkspaceMemberRole(role) || !isValidGrantorPolicy(policy)) {
    return false;
  }
  switch (policy) {
    case 'disabled': {
      return false;
    }
    case 'owners-only': {
      return role === 'owner';
    }
    case 'editors-and-owners': {
      return role === 'owner' || role === 'editor';
    }
    case 'workspace-members': {
      return role === 'owner' || role === 'editor' || role === 'member';
    }
    default: {
      return false;
    }
  }
}

/** Resolves the effective approval mode while enforcing page access and org auto-mode ceilings. */
export function resolveEffectiveApprovalMode(input: {
  readonly disableAutoMode?: boolean;
  readonly maxApprovalMode?: WorkspaceAiApprovalMode;
  readonly pageAccess: WorkspaceAgentAccessLevel;
  readonly proposeOnly?: boolean;
  readonly requestedMode: WorkspaceAiApprovalMode;
  readonly unattended?: boolean;
}): EffectiveApprovalResolution {
  if (
    !isValidApprovalMode(input.requestedMode) ||
    !isValidAgentAccessLevel(input.pageAccess) ||
    (input.maxApprovalMode !== undefined &&
      !isValidApprovalMode(input.maxApprovalMode))
  ) {
    return {
      allowed: false,
      code: 'invalid-input',
      reason: 'Unknown approval mode or page access level.',
    };
  }

  if (input.pageAccess === 'none') {
    return {
      allowed: false,
      code: 'no-page-access',
      reason: 'Agents have no access to this page.',
    };
  }

  let effectiveMode: WorkspaceAiApprovalMode = input.requestedMode;
  const reasons: string[] = [];

  if (
    input.maxApprovalMode !== undefined &&
    APPROVAL_RANK[effectiveMode] > APPROVAL_RANK[input.maxApprovalMode]
  ) {
    effectiveMode = input.maxApprovalMode;
    reasons.push(`clamped by maxApprovalMode (${input.maxApprovalMode})`);
  }

  if (input.disableAutoMode && effectiveMode === 'auto') {
    effectiveMode = 'review-for-me';
    reasons.push('clamped because auto mode is disabled by policy');
  }

  if (input.proposeOnly && effectiveMode === 'auto') {
    effectiveMode = 'review-for-me';
    reasons.push('clamped because propose-only policy requires suggestions');
  }

  if (input.pageAccess === 'read') {
    if (effectiveMode === 'auto') {
      effectiveMode = 'review-for-me';
      reasons.push('clamped to read-only page access');
    }
    return {
      allowed: true,
      capability: 'read-only',
      clamped: reasons.length > 0,
      effectiveMode,
      ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
    };
  }

  if (input.pageAccess === 'suggest' && effectiveMode === 'auto') {
    effectiveMode = 'review-for-me';
    reasons.push('clamped by page suggest-only grant');
  }

  if (input.unattended && effectiveMode === 'always-ask') {
    return {
      allowed: false,
      code: 'unsupported-unattended-mode',
      reason:
        'Unattended scheduled runs cannot wait for interactive always-ask confirmation.',
    };
  }

  const editorAccess: 'edit' | 'suggest' =
    effectiveMode === 'auto' &&
    input.pageAccess === 'edit' &&
    !input.disableAutoMode &&
    !input.proposeOnly
      ? 'edit'
      : 'suggest';

  return {
    allowed: true,
    capability: 'write',
    clamped: reasons.length > 0,
    editorAccess,
    effectiveMode,
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
    requiresPreToolApproval: effectiveMode === 'always-ask',
  };
}

/** Authorizes human updates to page agent access settings while blocking agent self-escalation. */
export function evaluatePageAgentAccessSettingsUpdate(input: {
  readonly actorId: string;
  readonly actorIsAgent?: boolean;
  readonly actorRole: WorkspaceMemberRole;
  readonly current: PageAgentAccessSettings;
  readonly expectedRevision: number;
  readonly next: Pick<
    PageAgentAccessSettings,
    'allowScheduledRuns' | 'defaultAccess' | 'grantorPolicy' | 'maxAccess'
  >;
  readonly orgAllowScheduledRuns?: boolean;
  readonly orgMaxGrantorPolicy?: AgentGrantorPolicy;
  readonly orgMaxPageAgentAccess?: WorkspaceAgentAccessLevel;
}): Readonly<
  { allowed: true } | { allowed: false; code: string; reason: string }
> {
  const actorId = input.actorId.trim();
  if (!actorId || input.actorIsAgent || isAgentActorId(actorId)) {
    return {
      allowed: false,
      code: 'agent-cannot-update-settings',
      reason: 'Agent principals cannot modify page agent access settings.',
    };
  }
  if (
    !isValidWorkspaceMemberRole(input.actorRole) ||
    input.actorRole !== 'owner'
  ) {
    return {
      allowed: false,
      code: 'owner-required',
      reason: 'Only a page owner can update Share-modal agent access settings.',
    };
  }
  if (
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision !== input.current.revision
  ) {
    return {
      allowed: false,
      code: 'revision-conflict',
      reason: 'Page agent access settings revision mismatch.',
    };
  }
  if (
    !isValidGrantorPolicy(input.next.grantorPolicy) ||
    !isValidAgentAccessLevel(input.next.maxAccess) ||
    !isValidPageDefaultAccess(input.next.defaultAccess)
  ) {
    return {
      allowed: false,
      code: 'invalid-settings',
      reason:
        'Settings contain an invalid grantorPolicy, maxAccess, or defaultAccess (writes require explicit grants).',
    };
  }
  if (
    input.orgMaxGrantorPolicy !== undefined &&
    (!isValidGrantorPolicy(input.orgMaxGrantorPolicy) ||
      compareGrantorPolicy(
        input.next.grantorPolicy,
        input.orgMaxGrantorPolicy
      ) > 0)
  ) {
    return {
      allowed: false,
      code: 'org-grantor-policy-exceeded',
      reason: `Grantor policy '${input.next.grantorPolicy}' loosens org ceiling '${input.orgMaxGrantorPolicy}'.`,
    };
  }
  if (
    input.orgMaxPageAgentAccess !== undefined &&
    (!isValidAgentAccessLevel(input.orgMaxPageAgentAccess) ||
      compareAgentAccessLevel(
        input.next.maxAccess,
        input.orgMaxPageAgentAccess
      ) > 0)
  ) {
    return {
      allowed: false,
      code: 'org-max-access-exceeded',
      reason: `Page maxAccess '${input.next.maxAccess}' exceeds org ceiling '${input.orgMaxPageAgentAccess}'.`,
    };
  }
  if (
    compareAgentAccessLevel(input.next.defaultAccess, input.next.maxAccess) > 0
  ) {
    return {
      allowed: false,
      code: 'default-exceeds-max',
      reason: 'defaultAccess cannot exceed maxAccess.',
    };
  }
  if (
    input.next.grantorPolicy === 'disabled' &&
    input.next.defaultAccess !== 'none'
  ) {
    return {
      allowed: false,
      code: 'disabled-requires-no-default-access',
      reason: 'Disabled pages must set defaultAccess to none.',
    };
  }
  if (input.next.allowScheduledRuns && input.orgAllowScheduledRuns === false) {
    return {
      allowed: false,
      code: 'org-scheduled-runs-disabled',
      reason: 'Organization policy disables scheduled AI task runs.',
    };
  }
  if (
    input.next.grantorPolicy === 'disabled' &&
    input.next.allowScheduledRuns
  ) {
    return {
      allowed: false,
      code: 'disabled-forbids-scheduled-runs',
      reason: 'Disabled pages cannot allow scheduled AI runs.',
    };
  }
  return { allowed: true };
}

/** Validates a page agent access grant against grantor role, expiry caps, and non-escalation rules. */
export function evaluatePageAgentGrantRequest(input: {
  readonly agentId: string;
  readonly allowScheduledRuns: boolean;
  readonly grantorActorId: string;
  readonly grantorIsAgent?: boolean;
  readonly grantorPageAccess: WorkspaceAgentAccessLevel;
  readonly grantorRole: WorkspaceMemberRole;
  readonly maxGrantTtlMs?: number;
  readonly nowMs: number;
  readonly orgAllowScheduledRuns?: boolean;
  readonly orgMaxGrantorPolicy?: AgentGrantorPolicy;
  readonly orgMaxPageAgentAccess?: WorkspaceAgentAccessLevel;
  readonly requestedAccess: WorkspaceAgentAccessLevel;
  readonly settings: PageAgentAccessSettings;
  readonly ttlMs: number;
}): Readonly<
  | {
      allowed: true;
      effectiveAccess: WorkspaceAgentAccessLevel;
      expiresAtMs: number;
    }
  | { allowed: false; code: string; reason: string }
> {
  const grantorId = input.grantorActorId.trim();
  const agentId = input.agentId.trim();
  if (!grantorId || !agentId) {
    return {
      allowed: false,
      code: 'invalid-principal',
      reason: 'Grantor and agent identifiers are required.',
    };
  }
  if (
    input.grantorIsAgent ||
    isAgentActorId(grantorId) ||
    grantorId === agentId
  ) {
    return {
      allowed: false,
      code: 'agent-self-grant-forbidden',
      reason: 'Agent principals cannot grant agent access to pages.',
    };
  }
  if (
    !isValidWorkspaceMemberRole(input.grantorRole) ||
    !isValidAgentAccessLevel(input.grantorPageAccess) ||
    !isValidAgentAccessLevel(input.requestedAccess) ||
    !isValidGrantorPolicy(input.settings.grantorPolicy) ||
    !isValidAgentAccessLevel(input.settings.maxAccess)
  ) {
    return {
      allowed: false,
      code: 'invalid-grant-input',
      reason: 'Unknown role, access level, or grantor policy.',
    };
  }
  if (input.requestedAccess === 'none') {
    return {
      allowed: false,
      code: 'empty-grant-access',
      reason: 'Requested access must be read, suggest, or edit.',
    };
  }

  const effectiveGrantorPolicy =
    input.orgMaxGrantorPolicy !== undefined &&
    isValidGrantorPolicy(input.orgMaxGrantorPolicy) &&
    compareGrantorPolicy(
      input.settings.grantorPolicy,
      input.orgMaxGrantorPolicy
    ) > 0
      ? input.orgMaxGrantorPolicy
      : input.settings.grantorPolicy;

  if (!canRoleGrantAgentAccess(input.grantorRole, effectiveGrantorPolicy)) {
    return {
      allowed: false,
      code: 'grantor-role-denied',
      reason: `Role '${input.grantorRole}' cannot grant agent access under '${effectiveGrantorPolicy}'.`,
    };
  }

  if (input.grantorPageAccess === 'none') {
    return {
      allowed: false,
      code: 'grantor-lacks-page-access',
      reason: 'Grantor has no access to this page.',
    };
  }

  if (
    compareAgentAccessLevel(input.requestedAccess, input.grantorPageAccess) > 0
  ) {
    return {
      allowed: false,
      code: 'exceeds-grantor-page-access',
      reason: `Grantor with '${input.grantorPageAccess}' access cannot grant '${input.requestedAccess}'.`,
    };
  }

  const ceiling = minAgentAccessLevel(
    input.settings.maxAccess,
    input.grantorPageAccess,
    input.orgMaxPageAgentAccess ?? 'edit'
  );
  if (compareAgentAccessLevel(input.requestedAccess, ceiling) > 0) {
    return {
      allowed: false,
      code: 'exceeds-access-ceiling',
      reason: `Requested access '${input.requestedAccess}' exceeds allowed ceiling '${ceiling}'.`,
    };
  }

  if (input.allowScheduledRuns) {
    if (!input.settings.allowScheduledRuns) {
      return {
        allowed: false,
        code: 'page-scheduled-runs-disabled',
        reason: 'This page does not allow scheduled AI runs.',
      };
    }
    if (input.orgAllowScheduledRuns === false) {
      return {
        allowed: false,
        code: 'org-scheduled-runs-disabled',
        reason: 'Organization policy disables scheduled AI runs.',
      };
    }
  }

  const maxTtl = input.maxGrantTtlMs ?? DEFAULT_MAX_GRANT_TTL_MS;
  if (
    !Number.isFinite(input.ttlMs) ||
    input.ttlMs <= 0 ||
    !Number.isFinite(maxTtl) ||
    maxTtl <= 0 ||
    input.ttlMs > maxTtl ||
    !Number.isFinite(input.nowMs)
  ) {
    return {
      allowed: false,
      code: 'invalid-ttl',
      reason: `Grant TTL must be positive and at most ${maxTtl}ms.`,
    };
  }

  return {
    allowed: true,
    effectiveAccess: input.requestedAccess,
    expiresAtMs: input.nowMs + input.ttlMs,
  };
}
