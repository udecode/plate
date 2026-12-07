import {
  type AgentInteractionMode,
  ALLOWED_POLICY_KEYS,
  compareInteractionModes,
  compareRuntimeModes,
  type EffectiveWorkspacePolicy,
  type EffectiveWorkspacePolicyResult,
  FORBIDDEN_OBJECT_KEYS,
  hasUnsafeIdentifierChars,
  isInteractionMode,
  isPlainRecord,
  isRuntimeMode,
  type ManagedBudgetLimits,
  type ManagedWorkspacePolicyDocument,
  MAX_IDENTIFIER_LENGTH,
  mergeRevisionReceiptRequirement,
  minInteractionMode,
  minRuntimeMode,
  parseBudgets,
  type ParsedManagedPolicyResult,
  parseStringList,
  type ResolveWorkspacePolicyInput,
  REVISION_REQUIREMENT_SET,
  type RevisionReceiptRequirement,
  type ToolDecisionInput,
  type ToolDecisionOutcome,
} from './policy-01';

/** Validates an untrusted managed policy JSON payload fail-closed before enforcement. */
export function parseManagedWorkspacePolicy(
  input: unknown
): ParsedManagedPolicyResult {
  if (!isPlainRecord(input)) {
    return {
      code: 'invalid-root',
      detail: 'Managed workspace policy must be a plain object.',
      ok: false,
    };
  }

  const keys = Object.getOwnPropertyNames(input);
  for (const key of keys) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return {
        code: 'prototype-pollution-key',
        detail: `Managed policy contains forbidden key "${key}".`,
        ok: false,
      };
    }
    if (!ALLOWED_POLICY_KEYS.has(key)) {
      return {
        code: 'unknown-key',
        detail: `Managed policy contains unknown key "${key}".`,
        ok: false,
      };
    }
  }

  if (input.version !== 1) {
    return {
      code: 'invalid-version',
      detail: 'Managed policy version must be 1.',
      ok: false,
    };
  }

  if (
    typeof input.policyId !== 'string' ||
    !input.policyId.trim() ||
    input.policyId.trim().length > MAX_IDENTIFIER_LENGTH ||
    hasUnsafeIdentifierChars(input.policyId.trim())
  ) {
    return {
      code: 'invalid-field',
      detail: 'policyId must be a non-empty safe string.',
      ok: false,
    };
  }

  if (!isRuntimeMode(input.maxRuntimeMode)) {
    return {
      code: 'invalid-mode',
      detail: 'maxRuntimeMode must be a valid AgentRuntimeMode.',
      ok: false,
    };
  }

  if (
    input.maxInteractionMode !== undefined &&
    !isInteractionMode(input.maxInteractionMode)
  ) {
    return {
      code: 'invalid-mode',
      detail: 'maxInteractionMode must be "plan" or "default".',
      ok: false,
    };
  }

  const boolFields = [
    'allowManagedMcpServersOnly',
    'allowManagedPermissionRulesOnly',
    'disableBypassPermissionsMode',
  ] as const;

  for (const field of boolFields) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') {
      return {
        code: 'invalid-field',
        detail: `${field} must be a boolean.`,
        ok: false,
      };
    }
  }

  if (
    input.disableBypassPermissionsMode === true &&
    input.maxRuntimeMode === 'full-access'
  ) {
    return {
      code: 'invalid-bypass-combination',
      detail:
        'disableBypassPermissionsMode cannot be true when maxRuntimeMode is "full-access".',
      ok: false,
    };
  }

  if (
    input.requireRevisionReceipt !== undefined &&
    (typeof input.requireRevisionReceipt !== 'string' ||
      !REVISION_REQUIREMENT_SET.has(
        input.requireRevisionReceipt as RevisionReceiptRequirement
      ))
  ) {
    return {
      code: 'invalid-field',
      detail:
        'requireRevisionReceipt must be "none", "ink-loop", "comparison", or "any".',
      ok: false,
    };
  }

  const listFields = [
    'allowedCommands',
    'allowedContextKinds',
    'allowedEgressHosts',
    'allowedMcpServers',
    'allowedSkills',
    'allowedTools',
    'askTools',
    'deniedCommands',
    'deniedMcpServers',
    'deniedSkills',
    'deniedTools',
  ] as const;

  const parsedLists: Record<string, readonly string[]> = {};
  for (const field of listFields) {
    if (input[field] === undefined) continue;
    const res = parseStringList(input[field], field);
    if (!res.ok) return res;
    parsedLists[field] =
      field === 'allowedEgressHosts'
        ? Object.freeze(res.values.map((host) => host.toLowerCase()))
        : res.values;
  }

  let budgets: ManagedBudgetLimits | undefined;
  if (input.budgets !== undefined) {
    const budgetRes = parseBudgets(input.budgets);
    if (!budgetRes.ok) return budgetRes;
    ({ budgets } = budgetRes);
  }

  const policy: ManagedWorkspacePolicyDocument = Object.freeze({
    ...(parsedLists.allowedCommands
      ? { allowedCommands: parsedLists.allowedCommands }
      : {}),
    ...(parsedLists.allowedContextKinds
      ? { allowedContextKinds: parsedLists.allowedContextKinds }
      : {}),
    ...(parsedLists.allowedEgressHosts
      ? { allowedEgressHosts: parsedLists.allowedEgressHosts }
      : {}),
    ...(parsedLists.allowedMcpServers
      ? { allowedMcpServers: parsedLists.allowedMcpServers }
      : {}),
    ...(parsedLists.allowedSkills
      ? { allowedSkills: parsedLists.allowedSkills }
      : {}),
    ...(parsedLists.allowedTools
      ? { allowedTools: parsedLists.allowedTools }
      : {}),
    ...(typeof input.allowManagedMcpServersOnly === 'boolean'
      ? { allowManagedMcpServersOnly: input.allowManagedMcpServersOnly }
      : {}),
    ...(typeof input.allowManagedPermissionRulesOnly === 'boolean'
      ? {
          allowManagedPermissionRulesOnly:
            input.allowManagedPermissionRulesOnly,
        }
      : {}),
    ...(parsedLists.askTools ? { askTools: parsedLists.askTools } : {}),
    ...(budgets ? { budgets } : {}),
    ...(parsedLists.deniedCommands
      ? { deniedCommands: parsedLists.deniedCommands }
      : {}),
    ...(parsedLists.deniedMcpServers
      ? { deniedMcpServers: parsedLists.deniedMcpServers }
      : {}),
    ...(parsedLists.deniedSkills
      ? { deniedSkills: parsedLists.deniedSkills }
      : {}),
    ...(parsedLists.deniedTools
      ? { deniedTools: parsedLists.deniedTools }
      : {}),
    ...(typeof input.disableBypassPermissionsMode === 'boolean'
      ? { disableBypassPermissionsMode: input.disableBypassPermissionsMode }
      : {}),
    ...(input.maxInteractionMode !== undefined
      ? { maxInteractionMode: input.maxInteractionMode }
      : {}),
    maxRuntimeMode: input.maxRuntimeMode,
    policyId: input.policyId.trim(),
    ...(input.requireRevisionReceipt !== undefined
      ? {
          requireRevisionReceipt:
            input.requireRevisionReceipt as RevisionReceiptRequirement,
        }
      : {}),
    version: 1,
  });

  return { ok: true, policy };
}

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
