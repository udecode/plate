import {
  type AgentInteractionMode,
  type AgentRuntimeMode,
  BUDGET_KEYS,
  INTERACTION_MODES,
  type ManagedBudgetLimits,
  type ManagedWorkspacePolicyDocument,
  type PolicyLists,
  RUNTIME_MODES,
  type RevisionReceiptRequirement,
  parseManagedWorkspacePolicy,
} from './managed-policy';
import { isAbove, isOneOf, least } from './order';

/** What a workspace or a session asks for. It can only tighten the policy above it. */
export type WorkspaceLayerPolicyOverride = PolicyLists &
  Readonly<{
    budgets?: ManagedBudgetLimits;
    maxInteractionMode?: AgentInteractionMode;
    maxRuntimeMode?: AgentRuntimeMode;
    requireRevisionReceipt?: RevisionReceiptRequirement;
  }>;

type Denied<Code extends string> = Readonly<{
  code: Code;
  detail: string;
  ok: false;
}>;

/** The policy that applies to a turn. A list that is null allows everything that is not denied. */
export type EffectiveWorkspacePolicy = Readonly<{
  allowedCommands: readonly string[] | null;
  allowedContextKinds: readonly string[] | null;
  allowedEgressHosts: readonly string[] | null;
  allowedMcpServers: readonly string[] | null;
  allowedSkills: readonly string[] | null;
  allowedTools: readonly string[] | null;
  allowManagedMcpServersOnly: boolean;
  allowManagedPermissionRulesOnly: boolean;
  askTools: readonly string[];
  budgets: ManagedBudgetLimits;
  deniedCommands: readonly string[];
  deniedMcpServers: readonly string[];
  deniedSkills: readonly string[];
  deniedTools: readonly string[];
  disableBypassPermissionsMode: boolean;
  interactionMode: AgentInteractionMode;
  maxInteractionMode: AgentInteractionMode;
  maxRuntimeMode: AgentRuntimeMode;
  policyId: string;
  requireRevisionReceipt: RevisionReceiptRequirement;
  runtimeMode: AgentRuntimeMode;
}>;

type Lists = ReadonlyArray<readonly string[] | undefined>;

/** What every list allows, or null where there is no list. */
const intersect = (lists: Lists): readonly string[] | null => {
  const [first, ...rest] = lists.filter((list) => list !== undefined);

  return first
    ? first.filter((item) => rest.every((list) => list.includes(item)))
    : null;
};

const union = (lists: Lists): readonly string[] => [
  ...new Set(lists.flatMap((list) => list ?? [])),
];

/** The tighter of two budgets, limit by limit. */
export function tightenManagedBudgets(
  base: ManagedBudgetLimits = {},
  override: ManagedBudgetLimits = {}
): ManagedBudgetLimits {
  return Object.fromEntries(
    BUDGET_KEYS.flatMap((key) => {
      const values = [base[key], override[key]].filter(
        (value) => value !== undefined
      );
      // The same limit over a longer window is the tighter one.
      const tighter = key === 'windowMs' ? Math.max : Math.min;

      return values.length ? [[key, tighter(...values)]] : [];
    })
  );
}

const mergeReceipts = (
  left: RevisionReceiptRequirement,
  right: RevisionReceiptRequirement = 'none'
): RevisionReceiptRequirement =>
  right !== 'none' && (left === 'none' || left === 'any') ? right : left;

/** Finds the first of some modes that is not a known one. */
const findUnknownMode = (
  order: readonly string[],
  modes: Readonly<Record<string, string | undefined>>
): string | null => {
  const unknown = Object.entries(modes).find(
    ([, mode]) => mode !== undefined && !isOneOf(order, mode)
  );

  return unknown ? `Invalid ${unknown[0]}: "${String(unknown[1])}".` : null;
};

/** Combines the policy of an organization with the layers below it. Each layer can only tighten, and a request above the result is refused. */
export function resolveEffectiveWorkspacePolicy(
  input: Readonly<{
    grantAllowedTools?: readonly string[];
    grantInteractionMode?: AgentInteractionMode;
    grantMaxRuntimeMode?: AgentRuntimeMode;
    managed: ManagedWorkspacePolicyDocument;
    requestBypassPermissions?: boolean;
    requestedInteractionMode?: AgentInteractionMode;
    requestedRuntimeMode?: AgentRuntimeMode;
    session?: WorkspaceLayerPolicyOverride;
    workspace?: WorkspaceLayerPolicyOverride;
  }>
):
  | Denied<
      | 'managed-policy-bypass-denied'
      | 'managed-policy-interaction-escalation-denied'
      | 'managed-policy-invalid'
      | 'managed-policy-mode-escalation-denied'
    >
  | Readonly<{ effective: EffectiveWorkspacePolicy; ok: true }> {
  const parsed = parseManagedWorkspacePolicy(input.managed);

  if (!parsed.ok) {
    return { code: 'managed-policy-invalid', detail: parsed.detail, ok: false };
  }
  const {
    grantInteractionMode,
    grantMaxRuntimeMode,
    requestedInteractionMode,
    requestedRuntimeMode,
    session,
    workspace,
  } = input;
  const managed = parsed.policy;
  const layers = [managed, workspace, session];
  const denyRuntime = (detail: string) =>
    ({
      code: 'managed-policy-mode-escalation-denied',
      detail,
      ok: false,
    }) as const;
  const denyInteraction = (detail: string) =>
    ({
      code: 'managed-policy-interaction-escalation-denied',
      detail,
      ok: false,
    }) as const;
  const unknownRuntime = findUnknownMode(RUNTIME_MODES, {
    'workspace.maxRuntimeMode': workspace?.maxRuntimeMode,
    'session.maxRuntimeMode': session?.maxRuntimeMode,
    grantMaxRuntimeMode,
    requestedRuntimeMode,
  });
  const unknownInteraction = findUnknownMode(INTERACTION_MODES, {
    'workspace.maxInteractionMode': workspace?.maxInteractionMode,
    'session.maxInteractionMode': session?.maxInteractionMode,
    grantInteractionMode,
    requestedInteractionMode,
  });

  if (unknownRuntime) return denyRuntime(unknownRuntime);
  if (unknownInteraction) return denyInteraction(unknownInteraction);
  const maxRuntimeMode = least(
    RUNTIME_MODES,
    [
      ...layers.map((layer) => layer?.maxRuntimeMode),
      grantMaxRuntimeMode,
    ].filter((mode) => mode !== undefined)
  );
  const maxInteractionMode = least(
    INTERACTION_MODES,
    [
      'default' as const,
      ...layers.map((layer) => layer?.maxInteractionMode),
      grantInteractionMode,
    ].filter((mode) => mode !== undefined)
  );
  const runtimeMode = requestedRuntimeMode ?? maxRuntimeMode;
  const interactionMode = requestedInteractionMode ?? maxInteractionMode;

  // A policy that disables the bypass cannot allow full access, which the parser checks.
  if (input.requestBypassPermissions && maxRuntimeMode !== 'full-access') {
    return {
      code: 'managed-policy-bypass-denied',
      detail: 'Bypass permissions mode is forbidden by Managed Policy.',
      ok: false,
    };
  }
  if (isAbove(RUNTIME_MODES, runtimeMode, maxRuntimeMode)) {
    return denyRuntime(
      `Requested runtimeMode "${runtimeMode}" exceeds Managed Policy ceiling "${maxRuntimeMode}".`
    );
  }
  if (isAbove(INTERACTION_MODES, interactionMode, maxInteractionMode)) {
    return denyInteraction(
      `Requested interactionMode "${interactionMode}" exceeds Managed Policy ceiling "${maxInteractionMode}".`
    );
  }
  const {
    allowManagedMcpServersOnly = false,
    allowManagedPermissionRulesOnly = false,
    disableBypassPermissionsMode = false,
  } = managed;
  const listsOf = (key: keyof PolicyLists, isManagedOnly = false) =>
    (isManagedOnly ? [managed] : layers).map((layer) => layer?.[key]);
  const without = (
    allowed: readonly string[] | null,
    denied: readonly string[]
  ) => allowed?.filter((item) => !denied.includes(item)) ?? null;
  const deniedCommands = union(listsOf('deniedCommands'));
  const deniedMcpServers = union(listsOf('deniedMcpServers'));
  const deniedSkills = union(listsOf('deniedSkills'));
  const deniedTools = union(listsOf('deniedTools'));
  const isManagedOnly = allowManagedPermissionRulesOnly;

  return {
    effective: Object.freeze({
      allowedCommands: without(
        intersect(listsOf('allowedCommands', isManagedOnly)),
        deniedCommands
      ),
      allowedContextKinds: intersect(listsOf('allowedContextKinds')),
      allowedEgressHosts: intersect(
        listsOf('allowedEgressHosts').map((hosts) =>
          hosts?.map((host) => host.toLowerCase())
        )
      ),
      allowedMcpServers: without(
        intersect(
          allowManagedMcpServersOnly
            ? [managed.allowedMcpServers ?? []]
            : listsOf('allowedMcpServers')
        ),
        deniedMcpServers
      ),
      allowedSkills: without(
        intersect(listsOf('allowedSkills', isManagedOnly)),
        deniedSkills
      ),
      allowedTools: without(
        intersect([
          ...(isManagedOnly
            ? [managed.allowedTools ?? []]
            : listsOf('allowedTools')),
          input.grantAllowedTools,
        ]),
        deniedTools
      ),
      allowManagedMcpServersOnly,
      allowManagedPermissionRulesOnly,
      askTools: union(listsOf('askTools', isManagedOnly)),
      budgets: layers.reduce<ManagedBudgetLimits>(
        (budgets, layer) => tightenManagedBudgets(budgets, layer?.budgets),
        {}
      ),
      deniedCommands,
      deniedMcpServers,
      deniedSkills,
      deniedTools,
      disableBypassPermissionsMode,
      interactionMode,
      maxInteractionMode,
      maxRuntimeMode,
      policyId: managed.policyId,
      requireRevisionReceipt: layers.reduce<RevisionReceiptRequirement>(
        (receipt, layer) =>
          mergeReceipts(receipt, layer?.requireRevisionReceipt),
        'none'
      ),
      runtimeMode,
    }),
    ok: true,
  };
}

/** Decides whether a call of a tool runs, asks a person first, or is refused. */
export function evaluatePolicyToolDecision(
  policy: EffectiveWorkspacePolicy,
  call: Readonly<{
    commandName?: string;
    isWriteTool?: boolean;
    mcpServer?: string;
    skillName?: string;
    tool: string;
  }>
): Readonly<{
  decision: 'allow' | 'ask' | 'deny';
  reason:
    | `${'command' | 'mcp-server' | 'skill' | 'tool'}-${'denied' | 'not-allowlisted'}`
    | 'allowed'
    | 'approval-required-mode'
    | 'ask-rule'
    | 'read-only-mode';
}> {
  const parts = [
    [
      'mcp-server',
      call.mcpServer,
      policy.deniedMcpServers,
      policy.allowedMcpServers,
    ],
    ['skill', call.skillName, policy.deniedSkills, policy.allowedSkills],
    [
      'command',
      call.commandName,
      policy.deniedCommands,
      policy.allowedCommands,
    ],
    ['tool', call.tool, policy.deniedTools, policy.allowedTools],
  ] as const;

  for (const [kind, name, denied, allowed] of parts) {
    if (name === undefined) continue;
    if (denied.includes(name)) {
      return { decision: 'deny', reason: `${kind}-denied` };
    }
    if (allowed && !allowed.includes(name)) {
      return { decision: 'deny', reason: `${kind}-not-allowlisted` };
    }
  }
  if (call.isWriteTool && policy.runtimeMode === 'read-only') {
    return { decision: 'deny', reason: 'read-only-mode' };
  }
  if (policy.askTools.includes(call.tool)) {
    return { decision: 'ask', reason: 'ask-rule' };
  }

  return call.isWriteTool &&
    !isAbove(RUNTIME_MODES, policy.runtimeMode, 'approval-required')
    ? { decision: 'ask', reason: 'approval-required-mode' }
    : { decision: 'allow', reason: 'allowed' };
}

/** Decides what an agent that another agent starts may do. That is never more than its parent may. */
export function resolveDelegatedAgentPolicy(
  input: Readonly<{
    childRequestBypassPermissions?: boolean;
    childRequestedInteractionMode?: AgentInteractionMode;
    childRequestedRuntimeMode?: AgentRuntimeMode;
    childRequestedTools?: readonly string[];
    managed: ManagedWorkspacePolicyDocument;
    parentAllowedTools?: readonly string[] | null;
    parentInteractionMode: AgentInteractionMode;
    parentRuntimeMode: AgentRuntimeMode;
  }>
):
  | Denied<
      | 'managed-policy-bypass-denied'
      | 'managed-policy-child-interaction-escalation-denied'
      | 'managed-policy-child-mode-escalation-denied'
      | 'managed-policy-child-tool-escalation-denied'
      | 'managed-policy-parent-above-ceiling'
    >
  | Readonly<{
      allowedTools: readonly string[] | null;
      interactionMode: AgentInteractionMode;
      ok: true;
      runtimeMode: AgentRuntimeMode;
    }> {
  const deny = <Code extends string>(
    code: Code,
    detail: string
  ): Denied<Code> => ({ code, detail, ok: false });
  const parsed = parseManagedWorkspacePolicy(input.managed);

  if (!parsed.ok) {
    return deny('managed-policy-parent-above-ceiling', parsed.detail);
  }
  const { policy: managed } = parsed;
  const {
    childRequestedInteractionMode,
    childRequestedRuntimeMode,
    childRequestedTools,
    parentAllowedTools,
    parentInteractionMode,
    parentRuntimeMode,
  } = input;

  if (
    !isOneOf(RUNTIME_MODES, parentRuntimeMode) ||
    !isOneOf(INTERACTION_MODES, parentInteractionMode)
  ) {
    return deny(
      'managed-policy-parent-above-ceiling',
      'Parent agent runtime or interaction mode is invalid.'
    );
  }
  const runtimeMode = childRequestedRuntimeMode ?? parentRuntimeMode;
  const interactionMode =
    childRequestedInteractionMode ?? parentInteractionMode;

  if (!isOneOf(RUNTIME_MODES, runtimeMode)) {
    return deny(
      'managed-policy-child-mode-escalation-denied',
      `Invalid child runtimeMode "${String(runtimeMode)}".`
    );
  }
  if (!isOneOf(INTERACTION_MODES, interactionMode)) {
    return deny(
      'managed-policy-child-interaction-escalation-denied',
      `Invalid child interactionMode "${String(interactionMode)}".`
    );
  }
  if (
    isAbove(RUNTIME_MODES, parentRuntimeMode, managed.maxRuntimeMode) ||
    isAbove(
      INTERACTION_MODES,
      parentInteractionMode,
      managed.maxInteractionMode ?? 'default'
    )
  ) {
    return deny(
      'managed-policy-parent-above-ceiling',
      'Parent agent mode exceeds Managed Policy ceiling.'
    );
  }
  // The checks above leave full access to a parent only where the policy allows it.
  if (
    input.childRequestBypassPermissions &&
    parentRuntimeMode !== 'full-access'
  ) {
    return deny(
      'managed-policy-bypass-denied',
      'Delegated child cannot request bypass permissions mode.'
    );
  }
  if (isAbove(RUNTIME_MODES, runtimeMode, parentRuntimeMode)) {
    return deny(
      'managed-policy-child-mode-escalation-denied',
      `Child runtimeMode "${runtimeMode}" exceeds parent runtimeMode "${parentRuntimeMode}".`
    );
  }
  if (isAbove(INTERACTION_MODES, interactionMode, parentInteractionMode)) {
    return deny(
      'managed-policy-child-interaction-escalation-denied',
      `Child interactionMode "${interactionMode}" exceeds parent interactionMode "${parentInteractionMode}".`
    );
  }
  const denied = managed.deniedTools ?? [];
  const parentTools = intersect([
    parentAllowedTools ?? undefined,
    managed.allowManagedPermissionRulesOnly
      ? (managed.allowedTools ?? [])
      : managed.allowedTools,
  ]);

  for (const tool of childRequestedTools ?? []) {
    if (denied.includes(tool)) {
      return deny(
        'managed-policy-child-tool-escalation-denied',
        `Child requested denied tool "${tool}".`
      );
    }
    if (parentTools && !parentTools.includes(tool)) {
      return deny(
        'managed-policy-child-tool-escalation-denied',
        `Child requested tool "${tool}" outside parent allowlist.`
      );
    }
  }

  return {
    allowedTools: childRequestedTools
      ? union([childRequestedTools])
      : (parentTools?.filter((tool) => !denied.includes(tool)) ?? null),
    interactionMode,
    ok: true,
    runtimeMode,
  };
}
