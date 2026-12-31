import { isAbove, isOneOf, least } from './order';

const DEFAULT_MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const ACCESS_LEVELS = ['none', 'read', 'suggest', 'edit'] as const;
export const APPROVAL_MODES = ['always-ask', 'review-for-me', 'auto'] as const;
const GRANTOR_POLICIES = [
  'disabled',
  'owners-only',
  'editors-and-owners',
  'workspace-members',
] as const;
/** In the order in which the grantor policies let them in. */
const MEMBER_ROLES = ['owner', 'editor', 'member', 'viewer', 'guest'] as const;

/** When an edit of an agent waits for a person. */
export type WorkspaceAiApprovalMode = (typeof APPROVAL_MODES)[number];

/** What an agent may do to a page. */
export type WorkspaceAgentAccessLevel = (typeof ACCESS_LEVELS)[number];

/** What an agent without a grant may do to a page. */
export type PageDefaultAgentAccess = 'none' | 'read';

/** Who may give an agent access to a page. */
export type AgentGrantorPolicy = (typeof GRANTOR_POLICIES)[number];

/** The role of a person in a workspace. */
export type WorkspaceMemberRole = (typeof MEMBER_ROLES)[number];

/** What the owner of a page lets agents do there. */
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

/** The access of one agent to one page, until it expires. */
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

/** What an agent may do to a page in one turn, and when it has to ask. */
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

type Refusal = Readonly<{ allowed: false; code: string; reason: string }>;
type Rule = readonly [isBroken: boolean, code: string, reason: string];

const findRefusal = (rules: readonly Rule[]): Refusal | null => {
  const [, code, reason] = rules.find(([isBroken]) => isBroken) ?? [];

  return code && reason ? { allowed: false, code, reason } : null;
};

/** Checks whether a value is a supported agent access level. */
export const isValidAgentAccessLevel = (
  value: unknown
): value is WorkspaceAgentAccessLevel => isOneOf(ACCESS_LEVELS, value);

/** Checks whether a value is a supported workspace AI approval mode. */
export const isValidApprovalMode = (
  value: unknown
): value is WorkspaceAiApprovalMode => isOneOf(APPROVAL_MODES, value);

/** Whether an actor is an agent and not a person. */
export const isAgentActorId = (actorId: string): boolean =>
  /^(agent|ai):/i.test(actorId.trim());

/** Whether a person in this role may give an agent access under a policy. */
export const canRoleGrantAgentAccess = (
  role: WorkspaceMemberRole,
  policy: AgentGrantorPolicy
): boolean =>
  isOneOf(MEMBER_ROLES, role) &&
  MEMBER_ROLES.indexOf(role) < GRANTOR_POLICIES.indexOf(policy);

/** Lowers the requested approval mode to what the page and the policy allow. */
export function resolveEffectiveApprovalMode({
  disableAutoMode,
  maxApprovalMode = 'auto',
  pageAccess,
  proposeOnly,
  requestedMode,
  unattended,
}: {
  readonly disableAutoMode?: boolean;
  readonly maxApprovalMode?: WorkspaceAiApprovalMode;
  readonly pageAccess: WorkspaceAgentAccessLevel;
  readonly proposeOnly?: boolean;
  readonly requestedMode: WorkspaceAiApprovalMode;
  readonly unattended?: boolean;
}): EffectiveApprovalResolution {
  if (
    !isValidApprovalMode(requestedMode) ||
    !isValidApprovalMode(maxApprovalMode) ||
    !isValidAgentAccessLevel(pageAccess)
  ) {
    return {
      allowed: false,
      code: 'invalid-input',
      reason: 'Unknown approval mode or page access level.',
    };
  }
  if (pageAccess === 'none') {
    return {
      allowed: false,
      code: 'no-page-access',
      reason: 'Agents have no access to this page.',
    };
  }
  let effectiveMode = least(APPROVAL_MODES, [requestedMode, maxApprovalMode]);
  const reasons =
    effectiveMode === requestedMode
      ? []
      : [`clamped by maxApprovalMode (${maxApprovalMode})`];

  if (effectiveMode === 'auto') {
    let bar: string | undefined;

    if (disableAutoMode) bar = 'because auto mode is disabled by policy';
    else if (proposeOnly) {
      bar = 'because propose-only policy requires suggestions';
    } else if (pageAccess === 'read') bar = 'to read-only page access';
    else if (pageAccess === 'suggest') bar = 'by page suggest-only grant';
    if (bar) {
      effectiveMode = 'review-for-me';
      reasons.push(`clamped ${bar}`);
    }
  }
  const outcome = {
    allowed: true,
    clamped: reasons.length > 0,
    effectiveMode,
    ...(reasons.length ? { reason: reasons.join('; ') } : {}),
  } as const;

  if (pageAccess === 'read') return { ...outcome, capability: 'read-only' };
  if (unattended && effectiveMode === 'always-ask') {
    return {
      allowed: false,
      code: 'unsupported-unattended-mode',
      reason:
        'Unattended scheduled runs cannot wait for interactive always-ask confirmation.',
    };
  }

  return {
    ...outcome,
    capability: 'write',
    editorAccess: effectiveMode === 'auto' ? 'edit' : 'suggest',
    requiresPreToolApproval: effectiveMode === 'always-ask',
  };
}

/** Decides whether a person may change what agents do on a page. Only its owner may, within the limits of the organization. */
export function evaluatePageAgentAccessSettingsUpdate({
  actorId,
  actorIsAgent = false,
  actorRole,
  current,
  expectedRevision,
  next,
  orgAllowScheduledRuns = true,
  orgMaxGrantorPolicy = 'workspace-members',
  orgMaxPageAgentAccess = 'edit',
}: {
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
}): Readonly<{ allowed: true }> | Refusal {
  const { allowScheduledRuns, defaultAccess, grantorPolicy, maxAccess } = next;
  const isDisabled = grantorPolicy === 'disabled';

  return (
    findRefusal([
      [
        !actorId.trim() || actorIsAgent || isAgentActorId(actorId),
        'agent-cannot-update-settings',
        'Agent principals cannot modify page agent access settings.',
      ],
      [
        actorRole !== 'owner',
        'owner-required',
        'Only a page owner can update Share-modal agent access settings.',
      ],
      [
        !Number.isSafeInteger(expectedRevision) ||
          expectedRevision !== current.revision,
        'revision-conflict',
        'Page agent access settings revision mismatch.',
      ],
      [
        !isOneOf(GRANTOR_POLICIES, grantorPolicy) ||
          !isValidAgentAccessLevel(maxAccess) ||
          !isOneOf(['none', 'read'], defaultAccess),
        'invalid-settings',
        'Settings contain an invalid grantorPolicy, maxAccess, or defaultAccess (writes require explicit grants).',
      ],
      [
        isAbove(GRANTOR_POLICIES, grantorPolicy, orgMaxGrantorPolicy),
        'org-grantor-policy-exceeded',
        `Grantor policy '${grantorPolicy}' loosens org ceiling '${orgMaxGrantorPolicy}'.`,
      ],
      [
        isAbove(ACCESS_LEVELS, maxAccess, orgMaxPageAgentAccess),
        'org-max-access-exceeded',
        `Page maxAccess '${maxAccess}' exceeds org ceiling '${orgMaxPageAgentAccess}'.`,
      ],
      [
        isAbove(ACCESS_LEVELS, defaultAccess, maxAccess),
        'default-exceeds-max',
        'defaultAccess cannot exceed maxAccess.',
      ],
      [
        isDisabled && defaultAccess !== 'none',
        'disabled-requires-no-default-access',
        'Disabled pages must set defaultAccess to none.',
      ],
      [
        allowScheduledRuns && !orgAllowScheduledRuns,
        'org-scheduled-runs-disabled',
        'Organization policy disables scheduled AI task runs.',
      ],
      [
        isDisabled && allowScheduledRuns,
        'disabled-forbids-scheduled-runs',
        'Disabled pages cannot allow scheduled AI runs.',
      ],
    ]) ?? { allowed: true }
  );
}

/** Decides whether a person may give an agent access to a page. Nobody can give more than they have. */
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
}):
  | Readonly<{
      allowed: true;
      effectiveAccess: WorkspaceAgentAccessLevel;
      expiresAtMs: number;
    }>
  | Refusal {
  const {
    allowScheduledRuns,
    grantorPageAccess,
    grantorRole,
    maxGrantTtlMs = DEFAULT_MAX_GRANT_TTL_MS,
    nowMs,
    orgMaxGrantorPolicy,
    orgMaxPageAgentAccess = 'edit',
    requestedAccess,
    settings,
    ttlMs,
  } = input;
  const grantorId = input.grantorActorId.trim();
  const agentId = input.agentId.trim();
  const policy = isOneOf(GRANTOR_POLICIES, orgMaxGrantorPolicy)
    ? least(GRANTOR_POLICIES, [settings.grantorPolicy, orgMaxGrantorPolicy])
    : settings.grantorPolicy;
  const ceiling = least(ACCESS_LEVELS, [
    settings.maxAccess,
    grantorPageAccess,
    orgMaxPageAgentAccess,
  ]);

  return (
    findRefusal([
      [
        !grantorId || !agentId,
        'invalid-principal',
        'Grantor and agent identifiers are required.',
      ],
      [
        !!input.grantorIsAgent ||
          isAgentActorId(grantorId) ||
          grantorId === agentId,
        'agent-self-grant-forbidden',
        'Agent principals cannot grant agent access to pages.',
      ],
      [
        !isOneOf(MEMBER_ROLES, grantorRole) ||
          !isOneOf(GRANTOR_POLICIES, settings.grantorPolicy) ||
          ![grantorPageAccess, requestedAccess, settings.maxAccess].every(
            isValidAgentAccessLevel
          ),
        'invalid-grant-input',
        'Unknown role, access level, or grantor policy.',
      ],
      [
        requestedAccess === 'none',
        'empty-grant-access',
        'Requested access must be read, suggest, or edit.',
      ],
      [
        !canRoleGrantAgentAccess(grantorRole, policy),
        'grantor-role-denied',
        `Role '${grantorRole}' cannot grant agent access under '${policy}'.`,
      ],
      [
        grantorPageAccess === 'none',
        'grantor-lacks-page-access',
        'Grantor has no access to this page.',
      ],
      [
        isAbove(ACCESS_LEVELS, requestedAccess, grantorPageAccess),
        'exceeds-grantor-page-access',
        `Grantor with '${grantorPageAccess}' access cannot grant '${requestedAccess}'.`,
      ],
      [
        isAbove(ACCESS_LEVELS, requestedAccess, ceiling),
        'exceeds-access-ceiling',
        `Requested access '${requestedAccess}' exceeds allowed ceiling '${ceiling}'.`,
      ],
      [
        allowScheduledRuns && !settings.allowScheduledRuns,
        'page-scheduled-runs-disabled',
        'This page does not allow scheduled AI runs.',
      ],
      [
        allowScheduledRuns && input.orgAllowScheduledRuns === false,
        'org-scheduled-runs-disabled',
        'Organization policy disables scheduled AI runs.',
      ],
      [
        ![ttlMs, maxGrantTtlMs, nowMs].every(Number.isFinite) ||
          ttlMs <= 0 ||
          ttlMs > maxGrantTtlMs,
        'invalid-ttl',
        `Grant TTL must be positive and at most ${maxGrantTtlMs}ms.`,
      ],
    ]) ?? {
      allowed: true,
      effectiveAccess: requestedAccess,
      expiresAtMs: nowMs + ttlMs,
    }
  );
}

/** Works out what an agent may do to a page now, from its settings and the grant. */
export function resolveEffectivePageAgentAccess({
  expectedAgentId,
  expectedSpaceId,
  grant,
  nowMs,
  orgAllowScheduledRuns = true,
  orgMaxPageAgentAccess = 'edit',
  requesterPageAccess = 'edit',
  requireScheduledRun = false,
  settings,
}: {
  readonly expectedAgentId: string;
  readonly expectedSpaceId: string;
  readonly grant: PageAgentGrant | null | undefined;
  readonly nowMs: number;
  readonly orgAllowScheduledRuns?: boolean;
  readonly orgMaxPageAgentAccess?: WorkspaceAgentAccessLevel;
  readonly requesterPageAccess?: WorkspaceAgentAccessLevel;
  readonly requireScheduledRun?: boolean;
  readonly settings: PageAgentAccessSettings;
}): Readonly<{
  access: WorkspaceAgentAccessLevel;
  allowed: boolean;
  reason?: string;
}> {
  const ceiling = least(ACCESS_LEVELS, [
    settings.maxAccess,
    orgMaxPageAgentAccess,
    requesterPageAccess,
  ]);
  const access = least(ACCESS_LEVELS, [
    grant ? grant.access : settings.defaultAccess,
    ceiling,
  ]);
  const rules: ReadonlyArray<readonly [boolean, string]> = [
    [
      !isOneOf(GRANTOR_POLICIES, settings.grantorPolicy) ||
        !isValidAgentAccessLevel(settings.maxAccess) ||
        !isOneOf(['none', 'read'], settings.defaultAccess),
      'invalid-settings',
    ],
    [settings.spaceId !== expectedSpaceId, 'space-mismatch'],
    [settings.grantorPolicy === 'disabled', 'page-agent-access-disabled'],
    [
      requireScheduledRun && !settings.allowScheduledRuns,
      'scheduled-runs-disabled',
    ],
    [
      requireScheduledRun && !orgAllowScheduledRuns,
      'org-scheduled-runs-disabled',
    ],
    [ceiling === 'none', 'access-ceiling-none'],
    ...(grant
      ? ([
          [
            grant.pageId !== settings.pageId ||
              grant.spaceId !== expectedSpaceId ||
              grant.agentId !== expectedAgentId,
            'grant-binding-mismatch',
          ],
          [grant.revokedAtMs !== undefined, 'grant-revoked'],
          [
            !Number.isFinite(nowMs) || nowMs >= grant.expiresAtMs,
            'grant-expired',
          ],
          [
            requireScheduledRun && !grant.allowScheduledRuns,
            'grant-disallows-scheduled-runs',
          ],
          [!isValidAgentAccessLevel(grant.access), 'invalid-grant-access'],
          [access === 'none', 'effective-access-none'],
        ] as const)
      : ([
          [requireScheduledRun, 'missing-scheduled-grant'],
          [access === 'none', 'missing-grant'],
        ] as const)),
  ];
  const refusal = rules.find(([isBroken]) => isBroken);

  return refusal
    ? { access: 'none', allowed: false, reason: refusal[1] }
    : { access, allowed: true };
}
