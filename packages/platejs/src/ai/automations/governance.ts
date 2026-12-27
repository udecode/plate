import { isValidAutomationIdentifier } from './canonical-json';
import type {
  ConnectorAdapterKind,
  AgentConnectorManifest,
} from './connectors';
import type { AgentSkillSpec } from './skills';
import type { ToolArgumentDiffEntry } from './tool-arguments';

/** Controls whether scheduled agent runs execute automatically or wait for manual triggers. */
export type AutomationExecutionMode = 'auto' | 'manual';

/** Policy decision controlling whether an agent tool runs automatically, pauses for human approval, or is denied. */
export type ToolGovernanceDecision = 'always-ask' | 'auto' | 'deny';

/** Server-side risk tier assigned to an automation tool call for approval floor enforcement. */
export type ToolRiskLevel = 'destructive' | 'external-send' | 'read' | 'write';

/** Lifecycle state of a paused tool call awaiting single-use human review. */
export type PendingApprovalStatus =
  | 'approved'
  | 'consumed'
  | 'denied'
  | 'expired'
  | 'pending';

/** Workspace role used to evaluate approval authority and separation of duties. */
export type AutomationPrincipalRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

/** Managed workspace policy ceiling intersected with automation egress and MCP allowlists. */
export type AutomationManagedWorkspaceBridge = Readonly<{
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  allowManagedMcpServersOnly?: boolean;
  askTools?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  maxRuntimeMode?:
    | 'approval-required'
    | 'auto'
    | 'auto-accept-edits'
    | 'full-access'
    | 'propose-only'
    | 'read-only';
}>;

/** Organization-wide non-loosening governance ceilings for connectors, schedules, and tool approvals. */
export type OrgAutomationManagedPolicy = Readonly<{
  allowedConnectors?: readonly string[];
  allowedMcpHosts?: readonly string[];
  allowUnattendedTasks: boolean;
  connectorOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  deniedConnectors?: readonly string[];
  maxExecutionMode: AutomationExecutionMode;
  maxRunsPerTenantPerDay?: number;
  minCronIntervalMinutes?: number;
  policyVersion: string;
  requireHumanApprovalForDestructive: boolean;
  requireHumanApprovalForExternalSend: boolean;
  requireSkillApprovalForUnattended: boolean;
  requireSoDForSkillApproval: boolean;
  riskFloorOverrides?: Readonly<
    Partial<Record<ToolRiskLevel, ToolGovernanceDecision>>
  >;
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

/** Workspace or task policy override validated to only tighten organization ceilings. */
export type AutomationPolicyOverride = Readonly<{
  connectorOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  executionMode?: AutomationExecutionMode;
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

/** Policy layer that produced the winning decision for a tool call evaluation. */
export type ToolGovernanceSource =
  | 'connector-override'
  | 'default'
  | 'mcp-floor'
  | 'org-managed-policy'
  | 'risk-floor'
  | 'skill-override'
  | 'task-mode'
  | 'task-override'
  | 'workspace-managed-policy'
  | 'workspace-policy';

/** Fail-closed result of evaluating a tool call against org policy, skill, connector, and risk floors. */
export type ToolGovernanceEvaluation = Readonly<{
  decision: 'allow' | 'deny' | 'pause-for-approval';
  effectiveExecutionMode: AutomationExecutionMode;
  effectiveRisk: ToolRiskLevel;
  effectiveRule: ToolGovernanceDecision;
  enforcedBy: ToolGovernanceSource;
  nonLooseningClamped: boolean;
  reason: string;
}>;

/** Stored approval record binding a paused run to its canonical argument digest and scrubbed diff. */
export type PendingToolApprovalRecord = Readonly<{
  approvalId: string;
  argumentsDigestSha256: string;
  argsDiff: readonly ToolArgumentDiffEntry[];
  argsPreview: Readonly<Record<string, unknown>>;
  connectorId?: string;
  connectorManifestDigestSha256?: string;
  credentialRevision?: number;
  decisionAtMs?: number;
  decisionBy?: string;
  effectId: string;
  expiresAtMs: number;
  operationDestination?: string;
  providerAccountId?: string;
  requestedAtMs: number;
  risk: ToolRiskLevel;
  runId: string;
  skillDigestSha256: string;
  skillId: string;
  skillRevision: number;
  spaceId: string;
  status: PendingApprovalStatus;
  stepIndex: number;
  targetDocId: string;
  taskId?: string;
  tenantId: string;
  toolName: string;
}>;

/** Authoritative server-side risk classifications for built-in artifact and connector tools. */
export const BUILT_IN_TOOL_RISK_CATALOG: Readonly<
  Record<string, ToolRiskLevel>
> = {
  'artifact.propose_diff': 'write',
  'artifact.read': 'read',
  'github.create_comment': 'write',
  'github.create_issue': 'write',
  'github.delete_branch': 'destructive',
  'github.get_issue': 'read',
  'github.list_prs': 'read',
  'github.merge_pr': 'destructive',
  'slack.delete_message': 'destructive',
  'slack.list_channels': 'read',
  'slack.post_message': 'external-send',
  'slack.read_thread': 'read',
  'slack.send_dm': 'external-send',
};

const AGENT_ACTOR_PREFIXES = [
  'agent:',
  'ai:',
  'automation:',
  'bot:',
  'cron:',
  'service:',
  'system:',
];

const SEVERITY_BY_DECISION: Readonly<Record<ToolGovernanceDecision, number>> = {
  'always-ask': 1,
  auto: 0,
  deny: 2,
};

const DECISION_BY_SEVERITY: readonly ToolGovernanceDecision[] = [
  'auto',
  'always-ask',
  'deny',
];

/** Verifies that an approval actor is a non-agent human principal. */
export function isHumanApproverActor(
  actor: unknown,
  options?: Readonly<{ isAgentFn?: (actor: string) => boolean }>
): boolean {
  if (typeof actor !== 'string') return false;
  const trimmed = actor.trim();
  if (trimmed.length === 0 || trimmed !== actor) return false;
  const lowered = trimmed.toLowerCase();
  if (
    lowered === 'agent' ||
    lowered === 'ai' ||
    lowered === 'system' ||
    lowered === 'cron'
  ) {
    return false;
  }
  for (const prefix of AGENT_ACTOR_PREFIXES) {
    if (lowered.startsWith(prefix)) return false;
  }
  if (options?.isAgentFn?.(trimmed)) return false;
  return true;
}

/** Resolves the authoritative risk floor for a tool name, defaulting unknown MCP tools conservatively. */
export function classifyServerToolRisk(
  toolName: string,
  connectorKind?: ConnectorAdapterKind
): ToolRiskLevel {
  if (connectorKind === 'mcp-http') {
    return 'external-send';
  }
  const catalogRisk = BUILT_IN_TOOL_RISK_CATALOG[toolName];
  if (catalogRisk) return catalogRisk;
  return 'external-send';
}

/** Evaluates an automation tool call fail-closed across org policy, connector status, scopes, and risk floors. */
export function evaluateToolGovernance(
  input: Readonly<{
    connector?: AgentConnectorManifest | null;
    orgPolicy: OrgAutomationManagedPolicy;
    skill?: Pick<
      AgentSkillSpec,
      'allowedTools' | 'approvalOverrides' | 'name'
    > | null;
    taskMode: AutomationExecutionMode;
    taskOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
    toolName: string;
    unattended: boolean;
    workspaceManagedPolicy?: AutomationManagedWorkspaceBridge | null;
    workspaceOverride?: AutomationPolicyOverride | null;
  }>
): ToolGovernanceEvaluation {
  const {
    connector,
    orgPolicy,
    skill,
    taskMode,
    taskOverrides,
    toolName,
    workspaceManagedPolicy,
    workspaceOverride,
  } = input;

  const effectiveRisk = classifyServerToolRisk(toolName, connector?.kind);

  let effectiveExecutionMode: AutomationExecutionMode = taskMode;
  let nonLooseningClamped = false;

  if (
    orgPolicy.maxExecutionMode === 'manual' &&
    effectiveExecutionMode === 'auto'
  ) {
    effectiveExecutionMode = 'manual';
    nonLooseningClamped = true;
  }
  if (workspaceOverride?.executionMode === 'manual') {
    effectiveExecutionMode = 'manual';
  } else if (
    workspaceOverride?.executionMode === 'auto' &&
    orgPolicy.maxExecutionMode === 'manual'
  ) {
    nonLooseningClamped = true;
  }

  let severity = 0;
  let enforcedBy: ToolGovernanceSource = 'default';
  let reason = 'Allowed by policy.';

  const raise = (
    next: ToolGovernanceDecision,
    source: ToolGovernanceSource,
    nextReason: string
  ) => {
    const nextSev = SEVERITY_BY_DECISION[next];
    if (nextSev > severity) {
      severity = nextSev;
      enforcedBy = source;
      reason = nextReason;
    }
  };

  if (!isValidAutomationIdentifier(toolName)) {
    return {
      decision: 'deny',
      effectiveExecutionMode,
      effectiveRisk,
      effectiveRule: 'deny',
      enforcedBy: 'org-managed-policy',
      nonLooseningClamped,
      reason: 'Tool name is not a canonical lowercase identifier.',
    };
  }

  // 1. Intersect monotonically with #29 ManagedWorkspacePolicyDocument when present.
  if (workspaceManagedPolicy) {
    if (workspaceManagedPolicy.deniedTools?.includes(toolName)) {
      raise(
        'deny',
        'workspace-managed-policy',
        `Tool "${toolName}" is denied by Managed Workspace Policy.`
      );
    }
    if (
      workspaceManagedPolicy.allowedTools &&
      !workspaceManagedPolicy.allowedTools.includes(toolName)
    ) {
      raise(
        'deny',
        'workspace-managed-policy',
        `Tool "${toolName}" is outside Managed Workspace Policy allowedTools.`
      );
    }
    if (workspaceManagedPolicy.askTools?.includes(toolName)) {
      raise(
        'always-ask',
        'workspace-managed-policy',
        `Tool "${toolName}" requires approval under Managed Workspace Policy.`
      );
    }
    if (skill) {
      if (workspaceManagedPolicy.deniedSkills?.includes(skill.name)) {
        raise(
          'deny',
          'workspace-managed-policy',
          `Skill "${skill.name}" is denied by Managed Workspace Policy.`
        );
      }
      if (
        workspaceManagedPolicy.allowedSkills &&
        !workspaceManagedPolicy.allowedSkills.includes(skill.name)
      ) {
        raise(
          'deny',
          'workspace-managed-policy',
          `Skill "${skill.name}" is outside Managed Workspace Policy allowedSkills.`
        );
      }
    }
    if (connector && connector.kind === 'mcp-http') {
      if (
        workspaceManagedPolicy.deniedMcpServers?.includes(connector.connectorId)
      ) {
        raise(
          'deny',
          'workspace-managed-policy',
          `MCP connector "${connector.connectorId}" is denied by Managed Workspace Policy.`
        );
      }
      if (
        workspaceManagedPolicy.allowManagedMcpServersOnly &&
        (!workspaceManagedPolicy.allowedMcpServers ||
          !workspaceManagedPolicy.allowedMcpServers.includes(
            connector.connectorId
          ))
      ) {
        raise(
          'deny',
          'workspace-managed-policy',
          `MCP connector "${connector.connectorId}" is not in allowedMcpServers.`
        );
      }
      const { allowedEgressHosts } = workspaceManagedPolicy;
      if (allowedEgressHosts) {
        const normalizedEgressHosts = new Set(
          allowedEgressHosts.map((h) => h.toLowerCase())
        );
        const hostAllowed = connector.allowedHosts.every((host) =>
          normalizedEgressHosts.has(host.toLowerCase())
        );
        if (!hostAllowed) {
          raise(
            'deny',
            'workspace-managed-policy',
            `Connector "${connector.connectorId}" host is outside allowedEgressHosts.`
          );
        }
      }
    }
    if (
      workspaceManagedPolicy.maxRuntimeMode === 'read-only' &&
      effectiveRisk !== 'read'
    ) {
      raise(
        'deny',
        'workspace-managed-policy',
        'Managed Workspace Policy enforces read-only runtime mode.'
      );
    }
    if (
      workspaceManagedPolicy.maxRuntimeMode === 'approval-required' &&
      effectiveRisk !== 'read'
    ) {
      raise(
        'always-ask',
        'workspace-managed-policy',
        'Managed Workspace Policy requires approval for mutating tools.'
      );
    }
  }

  // 2. Org Managed Policy connector & tool gates (strictly non-loosening).
  if (connector) {
    if (orgPolicy.deniedConnectors?.includes(connector.connectorId)) {
      raise(
        'deny',
        'org-managed-policy',
        `Connector "${connector.connectorId}" is denied by Org Managed Policy.`
      );
    }
    if (orgPolicy.allowedConnectors !== undefined) {
      if (!orgPolicy.allowedConnectors.includes(connector.connectorId)) {
        raise(
          'deny',
          'org-managed-policy',
          `Connector "${connector.connectorId}" is not in Org Managed Policy allowedConnectors.`
        );
      }
    } else if (connector.kind === 'mcp-http') {
      raise(
        'deny',
        'org-managed-policy',
        'Custom MCP HTTP connectors require explicit Org Managed Policy allowlisting.'
      );
    }
    if (
      connector.kind === 'mcp-http' &&
      orgPolicy.allowedMcpHosts !== undefined
    ) {
      const allowedHostSet = new Set(
        orgPolicy.allowedMcpHosts.map((h) => h.toLowerCase())
      );
      if (
        !connector.allowedHosts.every((h) =>
          allowedHostSet.has(h.toLowerCase())
        )
      ) {
        raise(
          'deny',
          'org-managed-policy',
          `MCP connector "${connector.connectorId}" host is not in allowedMcpHosts.`
        );
      }
    }
    const orgConnectorRule =
      orgPolicy.connectorOverrides?.[connector.connectorId];
    if (orgConnectorRule) {
      raise(
        orgConnectorRule,
        'org-managed-policy',
        `Org Managed Policy enforces "${orgConnectorRule}" on connector "${connector.connectorId}".`
      );
    }
  }

  const orgToolRule = orgPolicy.toolOverrides?.[toolName];
  if (orgToolRule) {
    raise(
      orgToolRule,
      'org-managed-policy',
      `Org Managed Policy enforces "${orgToolRule}" on tool "${toolName}".`
    );
  }

  const riskFloor = orgPolicy.riskFloorOverrides?.[effectiveRisk];
  if (riskFloor) {
    raise(
      riskFloor,
      'risk-floor',
      `Org risk floor enforces "${riskFloor}" for ${effectiveRisk} tools.`
    );
  }
  if (
    effectiveRisk === 'external-send' &&
    orgPolicy.requireHumanApprovalForExternalSend
  ) {
    raise(
      'always-ask',
      'risk-floor',
      'Org Managed Policy requires human approval for external-send tools.'
    );
  }
  if (
    effectiveRisk === 'destructive' &&
    orgPolicy.requireHumanApprovalForDestructive
  ) {
    raise(
      'always-ask',
      'risk-floor',
      'Org Managed Policy requires human approval for destructive tools.'
    );
  }

  // 3. Conservative floor for mcp-http or unknown tools unless explicitly overridden to auto by Org Policy.
  const isUnknownBuiltIn = !BUILT_IN_TOOL_RISK_CATALOG[toolName];
  if (
    (connector?.kind === 'mcp-http' || isUnknownBuiltIn) &&
    orgToolRule !== 'auto'
  ) {
    raise(
      'always-ask',
      'mcp-floor',
      'MCP and unrecognized tools default to Always Ask unless explicitly allowlisted by Org Managed Policy.'
    );
  }

  // 4. Skill allowedTools intersection (empty allowedTools allows zero tools).
  if (skill && !skill.allowedTools.includes(toolName)) {
    raise(
      'deny',
      'skill-override',
      `Tool "${toolName}" is not in skill "${skill.name}" allowedTools.`
    );
  }

  // 5. Connector tool manifest defaultDecision.
  const declaredTool = connector?.tools.find((t) => t.name === toolName);
  if (connector && !declaredTool) {
    raise(
      'deny',
      'connector-override',
      `Tool "${toolName}" is not declared in connector "${connector.connectorId}".`
    );
  }
  if (connector && declaredTool) {
    raise(
      declaredTool.defaultDecision,
      'connector-override',
      `Connector "${connector.connectorId}" defaults "${toolName}" to "${declaredTool.defaultDecision}".`
    );
  }

  const orgAndRiskSeverity = severity;

  // 6. Lower-layer overrides (workspace, task mode, skill, task): can only tighten, NEVER loosen.
  const checkLowerOverride = (
    requested: ToolGovernanceDecision | undefined,
    source: ToolGovernanceSource,
    label: string
  ) => {
    if (!requested) return;
    const reqSev = SEVERITY_BY_DECISION[requested];
    if (reqSev < orgAndRiskSeverity) {
      nonLooseningClamped = true;
      return;
    }
    if (reqSev > severity) {
      severity = reqSev;
      enforcedBy = source;
      reason = `${label} enforces "${requested}" on "${toolName}".`;
    }
  };

  if (connector) {
    checkLowerOverride(
      workspaceOverride?.connectorOverrides?.[connector.connectorId],
      'workspace-policy',
      'Workspace override'
    );
  }
  checkLowerOverride(
    workspaceOverride?.toolOverrides?.[toolName],
    'workspace-policy',
    'Workspace override'
  );

  if (effectiveExecutionMode === 'manual' && effectiveRisk !== 'read') {
    raise(
      'always-ask',
      'task-mode',
      'Manual execution mode requires human approval for non-read tools.'
    );
  }

  if (connector) {
    checkLowerOverride(
      skill?.approvalOverrides?.[connector.connectorId],
      'skill-override',
      'Skill override'
    );
    checkLowerOverride(
      taskOverrides?.[connector.connectorId],
      'task-override',
      'Task override'
    );
  }
  checkLowerOverride(
    skill?.approvalOverrides?.[toolName],
    'skill-override',
    'Skill override'
  );
  checkLowerOverride(
    taskOverrides?.[toolName],
    'task-override',
    'Task override'
  );

  const effectiveRule = DECISION_BY_SEVERITY[severity];
  const decision =
    effectiveRule === 'deny'
      ? 'deny'
      : effectiveRule === 'always-ask'
        ? 'pause-for-approval'
        : 'allow';

  return {
    decision,
    effectiveExecutionMode,
    effectiveRisk,
    effectiveRule,
    enforcedBy,
    nonLooseningClamped,
    reason,
  };
}

/** Rejects workspace or task overrides that attempt to relax organization governance ceilings. */
export function validatePolicyOverrideNonLoosening(
  orgPolicy: OrgAutomationManagedPolicy,
  override: AutomationPolicyOverride
):
  | Readonly<{ ok: true }>
  | Readonly<{
      code: 'org-policy-loosening-forbidden';
      detail: string;
      ok: false;
    }> {
  if (
    orgPolicy.maxExecutionMode === 'manual' &&
    override.executionMode === 'auto'
  ) {
    return {
      code: 'org-policy-loosening-forbidden',
      detail:
        'Cannot loosen executionMode to "auto" when Org Managed Policy enforces "manual".',
      ok: false,
    };
  }
  if (override.toolOverrides) {
    for (const [tool, requested] of Object.entries(override.toolOverrides)) {
      const orgRule = orgPolicy.toolOverrides?.[tool];
      if (
        orgRule &&
        SEVERITY_BY_DECISION[requested] < SEVERITY_BY_DECISION[orgRule]
      ) {
        return {
          code: 'org-policy-loosening-forbidden',
          detail: `Cannot loosen tool "${tool}" from org "${orgRule}" to "${requested}".`,
          ok: false,
        };
      }
    }
  }
  if (override.connectorOverrides) {
    for (const [connectorId, requested] of Object.entries(
      override.connectorOverrides
    )) {
      if (
        orgPolicy.deniedConnectors?.includes(connectorId) &&
        requested !== 'deny'
      ) {
        return {
          code: 'org-policy-loosening-forbidden',
          detail: `Cannot loosen denied connector "${connectorId}" to "${requested}".`,
          ok: false,
        };
      }
      const orgRule = orgPolicy.connectorOverrides?.[connectorId];
      if (
        orgRule &&
        SEVERITY_BY_DECISION[requested] < SEVERITY_BY_DECISION[orgRule]
      ) {
        return {
          code: 'org-policy-loosening-forbidden',
          detail: `Cannot loosen connector "${connectorId}" from org "${orgRule}" to "${requested}".`,
          ok: false,
        };
      }
    }
  }
  return { ok: true };
}
