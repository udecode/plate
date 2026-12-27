import {
  type ManagedBudgetLimits,
  type AgentInteractionMode,
  type AgentRuntimeMode,
  type RevisionReceiptRequirement,
  type ManagedWorkspacePolicyDocument,
  type PolicyRuleDecision,
  parseManagedWorkspacePolicy,
  isRuntimeMode,
  isInteractionMode,
  minRuntimeMode,
  minInteractionMode,
  compareRuntimeModes,
  compareInteractionModes,
  mergeRevisionReceiptRequirement,
} from './managed-policy';

/** Lower-precedence workspace or user policy layer intersected with organization ceilings. */
export type WorkspaceLayerPolicyOverride = Readonly<{
  allowedCommands?: readonly string[];
  allowedContextKinds?: readonly string[];
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  askTools?: readonly string[];
  budgets?: ManagedBudgetLimits;
  deniedCommands?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  maxInteractionMode?: AgentInteractionMode;
  maxRuntimeMode?: AgentRuntimeMode;
  requireRevisionReceipt?: RevisionReceiptRequirement;
}>;

/** Managed policy, grant constraints, and overrides combined to compute effective permissions. */
export type ResolveWorkspacePolicyInput = Readonly<{
  grantAllowedTools?: readonly string[];
  grantInteractionMode?: AgentInteractionMode;
  grantMaxRuntimeMode?: AgentRuntimeMode;
  managed: ManagedWorkspacePolicyDocument;
  requestBypassPermissions?: boolean;
  requestedInteractionMode?: AgentInteractionMode;
  requestedRuntimeMode?: AgentRuntimeMode;
  session?: WorkspaceLayerPolicyOverride;
  workspace?: WorkspaceLayerPolicyOverride;
}>;

/** Resolved fail-closed workspace policy after monotonic tightening across all policy layers. */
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

/** Reason code emitted when an override or grant attempts to bypass or escalate policy ceilings. */
export type EffectiveWorkspacePolicyDenialCode =
  | 'managed-policy-bypass-denied'
  | 'managed-policy-interaction-escalation-denied'
  | 'managed-policy-invalid'
  | 'managed-policy-mode-escalation-denied';

/** Outcome of resolving effective workspace policy across managed, workspace, and grant layers. */
export type EffectiveWorkspacePolicyResult =
  | Readonly<{
      effective: EffectiveWorkspacePolicy;
      ok: true;
    }>
  | Readonly<{
      code: EffectiveWorkspacePolicyDenialCode;
      detail: string;
      ok: false;
    }>;

/** Invocation metadata for a tool, command, skill, or MCP server checked against effective policy. */
export type ToolDecisionInput = Readonly<{
  commandName?: string;
  isWriteTool?: boolean;
  mcpServer?: string;
  skillName?: string;
  tool: string;
}>;

/** Audit reason identifying which policy rule or mode ceiling produced a tool decision. */
export type ToolDecisionReason =
  | 'allowed'
  | 'approval-required-mode'
  | 'ask-rule'
  | 'command-denied'
  | 'command-not-allowlisted'
  | 'mcp-server-denied'
  | 'mcp-server-not-allowlisted'
  | 'read-only-mode'
  | 'skill-denied'
  | 'skill-not-allowlisted'
  | 'tool-denied'
  | 'tool-not-allowlisted';

/** Final allow, ask, or deny verdict paired with its audit reason. */
export type ToolDecisionOutcome = Readonly<{
  decision: PolicyRuleDecision;
  reason: ToolDecisionReason;
}>;

function intersectOptionalLists(
  lists: ReadonlyArray<readonly string[] | undefined>
): readonly string[] | null {
  let current: string[] | null = null;
  for (const list of lists) {
    if (list === undefined) continue;
    if (current === null) {
      current = [...list];
    } else {
      const nextSet = new Set(list);
      current = current.filter((item) => nextSet.has(item));
    }
  }

  return current === null ? null : Object.freeze(current);
}

function unionLists(
  lists: ReadonlyArray<readonly string[] | undefined>
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }

  return Object.freeze(out);
}

/** Computes the per-field minimum across two budget cap objects so overrides never loosen limits. */
export function tightenManagedBudgets(
  base: ManagedBudgetLimits | undefined,
  override: ManagedBudgetLimits | undefined
): ManagedBudgetLimits {
  if (!base && !override) return Object.freeze({});
  const pickMin = (a?: number, b?: number): number | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return Math.min(a, b);
  };
  const pickMax = (a?: number, b?: number): number | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return Math.max(a, b);
  };

  const maxChangeBytes = pickMin(
    base?.maxChangeBytes,
    override?.maxChangeBytes
  );
  const maxCommitsPerWindow = pickMin(
    base?.maxCommitsPerWindow,
    override?.maxCommitsPerWindow
  );
  const maxDeletedCharRatio = pickMin(
    base?.maxDeletedCharRatio,
    override?.maxDeletedCharRatio
  );
  const maxDeletedChars = pickMin(
    base?.maxDeletedChars,
    override?.maxDeletedChars
  );
  const maxOpsPerCommit = pickMin(
    base?.maxOpsPerCommit,
    override?.maxOpsPerCommit
  );
  const maxRoomAgentCommitsPerWindow = pickMin(
    base?.maxRoomAgentCommitsPerWindow,
    override?.maxRoomAgentCommitsPerWindow
  );
  const maxTouchedBlocks = pickMin(
    base?.maxTouchedBlocks,
    override?.maxTouchedBlocks
  );
  const windowMs = pickMax(base?.windowMs, override?.windowMs);

  return Object.freeze({
    ...(maxChangeBytes !== undefined ? { maxChangeBytes } : {}),
    ...(maxCommitsPerWindow !== undefined ? { maxCommitsPerWindow } : {}),
    ...(maxDeletedCharRatio !== undefined ? { maxDeletedCharRatio } : {}),
    ...(maxDeletedChars !== undefined ? { maxDeletedChars } : {}),
    ...(maxOpsPerCommit !== undefined ? { maxOpsPerCommit } : {}),
    ...(maxRoomAgentCommitsPerWindow !== undefined
      ? { maxRoomAgentCommitsPerWindow }
      : {}),
    ...(maxTouchedBlocks !== undefined ? { maxTouchedBlocks } : {}),
    ...(windowMs !== undefined ? { windowMs } : {}),
  });
}

/** Combines managed policy, workspace overrides, and grants using strict monotonic intersection. */
export function resolveEffectiveWorkspacePolicy(
  input: ResolveWorkspacePolicyInput
): EffectiveWorkspacePolicyResult {
  const parsed = parseManagedWorkspacePolicy(input.managed);
  if (!parsed.ok) {
    return {
      code: 'managed-policy-invalid',
      detail: parsed.detail,
      ok: false,
    };
  }
  const managed = parsed.policy;
  const disableBypass = managed.disableBypassPermissionsMode === true;
  const allowManagedOnly = managed.allowManagedPermissionRulesOnly === true;
  const allowManagedMcpOnly = managed.allowManagedMcpServersOnly === true;

  for (const [label, mode] of [
    ['workspace.maxRuntimeMode', input.workspace?.maxRuntimeMode],
    ['session.maxRuntimeMode', input.session?.maxRuntimeMode],
    ['grantMaxRuntimeMode', input.grantMaxRuntimeMode],
    ['requestedRuntimeMode', input.requestedRuntimeMode],
  ] as const) {
    if (mode !== undefined && !isRuntimeMode(mode)) {
      return {
        code: 'managed-policy-mode-escalation-denied',
        detail: `Invalid ${label}: "${String(mode)}".`,
        ok: false,
      };
    }
  }
  for (const [label, mode] of [
    ['workspace.maxInteractionMode', input.workspace?.maxInteractionMode],
    ['session.maxInteractionMode', input.session?.maxInteractionMode],
    ['grantInteractionMode', input.grantInteractionMode],
    ['requestedInteractionMode', input.requestedInteractionMode],
  ] as const) {
    if (mode !== undefined && !isInteractionMode(mode)) {
      return {
        code: 'managed-policy-interaction-escalation-denied',
        detail: `Invalid ${label}: "${String(mode)}".`,
        ok: false,
      };
    }
  }

  let ceilingRuntimeMode = managed.maxRuntimeMode;
  if (input.workspace?.maxRuntimeMode) {
    ceilingRuntimeMode = minRuntimeMode(
      ceilingRuntimeMode,
      input.workspace.maxRuntimeMode
    );
  }
  if (input.session?.maxRuntimeMode) {
    ceilingRuntimeMode = minRuntimeMode(
      ceilingRuntimeMode,
      input.session.maxRuntimeMode
    );
  }
  if (input.grantMaxRuntimeMode) {
    ceilingRuntimeMode = minRuntimeMode(
      ceilingRuntimeMode,
      input.grantMaxRuntimeMode
    );
  }

  let ceilingInteractionMode: AgentInteractionMode =
    managed.maxInteractionMode ?? 'default';
  if (input.workspace?.maxInteractionMode) {
    ceilingInteractionMode = minInteractionMode(
      ceilingInteractionMode,
      input.workspace.maxInteractionMode
    );
  }
  if (input.session?.maxInteractionMode) {
    ceilingInteractionMode = minInteractionMode(
      ceilingInteractionMode,
      input.session.maxInteractionMode
    );
  }
  if (input.grantInteractionMode) {
    ceilingInteractionMode = minInteractionMode(
      ceilingInteractionMode,
      input.grantInteractionMode
    );
  }

  if (
    input.requestBypassPermissions === true &&
    (disableBypass || ceilingRuntimeMode !== 'full-access')
  ) {
    return {
      code: 'managed-policy-bypass-denied',
      detail: 'Bypass permissions mode is forbidden by Managed Policy.',
      ok: false,
    };
  }

  if (
    input.requestedRuntimeMode !== undefined &&
    compareRuntimeModes(input.requestedRuntimeMode, ceilingRuntimeMode) > 0
  ) {
    return {
      code: 'managed-policy-mode-escalation-denied',
      detail: `Requested runtimeMode "${input.requestedRuntimeMode}" exceeds Managed Policy ceiling "${ceilingRuntimeMode}".`,
      ok: false,
    };
  }

  if (
    input.requestedInteractionMode !== undefined &&
    compareInteractionModes(
      input.requestedInteractionMode,
      ceilingInteractionMode
    ) > 0
  ) {
    return {
      code: 'managed-policy-interaction-escalation-denied',
      detail: `Requested interactionMode "${input.requestedInteractionMode}" exceeds Managed Policy ceiling "${ceilingInteractionMode}".`,
      ok: false,
    };
  }

  const runtimeMode = input.requestedRuntimeMode ?? ceilingRuntimeMode;
  const interactionMode =
    input.requestedInteractionMode ?? ceilingInteractionMode;

  const deniedTools = unionLists([
    managed.deniedTools,
    input.workspace?.deniedTools,
    input.session?.deniedTools,
  ]);
  const deniedToolSet = new Set(deniedTools);

  const askTools = allowManagedOnly
    ? unionLists([managed.askTools])
    : unionLists([
        managed.askTools,
        input.workspace?.askTools,
        input.session?.askTools,
      ]);

  const rawAllowedTools = allowManagedOnly
    ? intersectOptionalLists([
        managed.allowedTools ?? [],
        input.grantAllowedTools,
      ])
    : intersectOptionalLists([
        managed.allowedTools,
        input.workspace?.allowedTools,
        input.session?.allowedTools,
        input.grantAllowedTools,
      ]);

  const allowedTools =
    rawAllowedTools === null
      ? null
      : Object.freeze(
          rawAllowedTools.filter((tool) => !deniedToolSet.has(tool))
        );

  const deniedMcpServers = unionLists([
    managed.deniedMcpServers,
    input.workspace?.deniedMcpServers,
    input.session?.deniedMcpServers,
  ]);
  const deniedMcpSet = new Set(deniedMcpServers);
  const rawAllowedMcpServers = allowManagedMcpOnly
    ? intersectOptionalLists([managed.allowedMcpServers ?? []])
    : intersectOptionalLists([
        managed.allowedMcpServers,
        input.workspace?.allowedMcpServers,
        input.session?.allowedMcpServers,
      ]);
  const allowedMcpServers =
    rawAllowedMcpServers === null
      ? null
      : Object.freeze(
          rawAllowedMcpServers.filter((server) => !deniedMcpSet.has(server))
        );

  const deniedSkills = unionLists([
    managed.deniedSkills,
    input.workspace?.deniedSkills,
    input.session?.deniedSkills,
  ]);
  const deniedSkillSet = new Set(deniedSkills);
  const rawAllowedSkills = allowManagedOnly
    ? intersectOptionalLists([managed.allowedSkills])
    : intersectOptionalLists([
        managed.allowedSkills,
        input.workspace?.allowedSkills,
        input.session?.allowedSkills,
      ]);
  const allowedSkills =
    rawAllowedSkills === null
      ? null
      : Object.freeze(
          rawAllowedSkills.filter((skill) => !deniedSkillSet.has(skill))
        );

  const deniedCommands = unionLists([
    managed.deniedCommands,
    input.workspace?.deniedCommands,
    input.session?.deniedCommands,
  ]);
  const deniedCommandSet = new Set(deniedCommands);
  const rawAllowedCommands = allowManagedOnly
    ? intersectOptionalLists([managed.allowedCommands])
    : intersectOptionalLists([
        managed.allowedCommands,
        input.workspace?.allowedCommands,
        input.session?.allowedCommands,
      ]);
  const allowedCommands =
    rawAllowedCommands === null
      ? null
      : Object.freeze(
          rawAllowedCommands.filter((cmd) => !deniedCommandSet.has(cmd))
        );

  const allowedContextKinds = intersectOptionalLists([
    managed.allowedContextKinds,
    input.workspace?.allowedContextKinds,
    input.session?.allowedContextKinds,
  ]);

  const allowedEgressHosts = intersectOptionalLists([
    managed.allowedEgressHosts,
    input.workspace?.allowedEgressHosts?.map((h) => h.toLowerCase()),
    input.session?.allowedEgressHosts?.map((h) => h.toLowerCase()),
  ]);

  const requireRevisionReceipt = mergeRevisionReceiptRequirement(
    mergeRevisionReceiptRequirement(
      managed.requireRevisionReceipt ?? 'none',
      input.workspace?.requireRevisionReceipt
    ),
    input.session?.requireRevisionReceipt
  );

  const budgets = tightenManagedBudgets(
    tightenManagedBudgets(managed.budgets, input.workspace?.budgets),
    input.session?.budgets
  );

  return {
    effective: Object.freeze({
      allowedCommands,
      allowedContextKinds,
      allowedEgressHosts,
      allowedMcpServers,
      allowedSkills,
      allowedTools,
      allowManagedMcpServersOnly: allowManagedMcpOnly,
      allowManagedPermissionRulesOnly: allowManagedOnly,
      askTools,
      budgets,
      deniedCommands,
      deniedMcpServers,
      deniedSkills,
      deniedTools,
      disableBypassPermissionsMode: disableBypass,
      interactionMode,
      maxInteractionMode: ceilingInteractionMode,
      maxRuntimeMode: ceilingRuntimeMode,
      policyId: managed.policyId,
      requireRevisionReceipt,
      runtimeMode,
    }),
    ok: true,
  };
}

/** Evaluates whether a tool, shell command, skill, or MCP call is allowed, asked, or denied. */
export function evaluatePolicyToolDecision(
  effective: EffectiveWorkspacePolicy,
  input: ToolDecisionInput
): ToolDecisionOutcome {
  if (input.mcpServer !== undefined) {
    if (effective.deniedMcpServers.includes(input.mcpServer)) {
      return { decision: 'deny', reason: 'mcp-server-denied' };
    }
    if (
      effective.allowedMcpServers !== null &&
      !effective.allowedMcpServers.includes(input.mcpServer)
    ) {
      return { decision: 'deny', reason: 'mcp-server-not-allowlisted' };
    }
  }

  if (input.skillName !== undefined) {
    if (effective.deniedSkills.includes(input.skillName)) {
      return { decision: 'deny', reason: 'skill-denied' };
    }
    if (
      effective.allowedSkills !== null &&
      !effective.allowedSkills.includes(input.skillName)
    ) {
      return { decision: 'deny', reason: 'skill-not-allowlisted' };
    }
  }

  if (input.commandName !== undefined) {
    if (effective.deniedCommands.includes(input.commandName)) {
      return { decision: 'deny', reason: 'command-denied' };
    }
    if (
      effective.allowedCommands !== null &&
      !effective.allowedCommands.includes(input.commandName)
    ) {
      return { decision: 'deny', reason: 'command-not-allowlisted' };
    }
  }

  if (effective.deniedTools.includes(input.tool)) {
    return { decision: 'deny', reason: 'tool-denied' };
  }

  if (
    effective.allowedTools !== null &&
    !effective.allowedTools.includes(input.tool)
  ) {
    return { decision: 'deny', reason: 'tool-not-allowlisted' };
  }

  if (input.isWriteTool && effective.runtimeMode === 'read-only') {
    return { decision: 'deny', reason: 'read-only-mode' };
  }

  if (effective.askTools.includes(input.tool)) {
    return { decision: 'ask', reason: 'ask-rule' };
  }

  if (input.isWriteTool && effective.runtimeMode === 'approval-required') {
    return { decision: 'ask', reason: 'approval-required-mode' };
  }

  return { decision: 'allow', reason: 'allowed' };
}
