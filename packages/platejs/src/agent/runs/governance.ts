import { type AgentRuntimeMode, RUNTIME_MODES } from '../policy/managed-policy';
import { isAbove } from '../policy/order';
import type {
  AgentConnectorManifest,
  ConnectorAdapterKind,
} from './connectors';
import type { AgentSkillSpec } from './skills';
import type { ToolArgumentDiffEntry } from './tool-arguments';
import { isValidAutomationIdentifier, refuse } from './validation';

/** From the least to the most strict. */
const DECISIONS = ['auto', 'always-ask', 'deny'] as const;

/** Whether a tool runs, waits for a person, or is refused. */
export type ToolGovernanceDecision = (typeof DECISIONS)[number];

/** Whether a scheduled task writes on its own or waits for a person. */
export type AutomationExecutionMode = 'auto' | 'manual';

/** What a tool can do at worst. */
export type ToolRiskLevel = 'destructive' | 'external-send' | 'read' | 'write';

/** Where the approval of one call stands. */
export type PendingApprovalStatus =
  | 'approved'
  | 'consumed'
  | 'denied'
  | 'expired'
  | 'pending';

/** The role of the person who owns a scheduled task. */
export type AutomationPrincipalRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

type DecisionsById = Readonly<Record<string, ToolGovernanceDecision>>;

/** The part of a managed workspace policy that limits tools and connectors. */
type ManagedToolLimits = Readonly<{
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  allowManagedMcpServersOnly?: boolean;
  askTools?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  maxRuntimeMode?: AgentRuntimeMode;
}>;

/** What an organization allows its scheduled agents to do. Nothing below it can allow more. */
export type OrgAutomationManagedPolicy = Readonly<{
  allowedConnectors?: readonly string[];
  allowedMcpHosts?: readonly string[];
  allowUnattendedTasks: boolean;
  connectorOverrides?: DecisionsById;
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
  toolOverrides?: DecisionsById;
}>;

/** What a workspace or a task asks for on top of the policy of its organization. */
export type AutomationPolicyOverride = Readonly<{
  connectorOverrides?: DecisionsById;
  executionMode?: AutomationExecutionMode;
  toolOverrides?: DecisionsById;
}>;

/** Whether one call of a tool may run, and which rule said so. */
export type ToolGovernanceEvaluation = Readonly<{
  decision: 'allow' | 'deny' | 'pause-for-approval';
  effectiveExecutionMode: AutomationExecutionMode;
  effectiveRisk: ToolRiskLevel;
  effectiveRule: ToolGovernanceDecision;
  enforcedBy:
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
  nonLooseningClamped: boolean;
  reason: string;
}>;

/** A call that waits for a person, tied to the digest of its arguments. */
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

const TOOL_RISKS: ReadonlyMap<string, ToolRiskLevel> = new Map([
  ['artifact.propose_diff', 'write'],
  ['artifact.read', 'read'],
  ['github.create_comment', 'write'],
  ['github.create_issue', 'write'],
  ['github.delete_branch', 'destructive'],
  ['github.get_issue', 'read'],
  ['github.list_prs', 'read'],
  ['github.merge_pr', 'destructive'],
  ['slack.delete_message', 'destructive'],
  ['slack.list_channels', 'read'],
  ['slack.post_message', 'external-send'],
  ['slack.read_thread', 'read'],
  ['slack.send_dm', 'external-send'],
]);

const MACHINE_ACTOR_RE =
  /^(?:agent|ai|cron|system)$|^(?:agent|ai|automation|bot|cron|service|system):/i;

/** Whether an actor is a person, who alone can approve a call. */
export const isHumanApproverActor = (actor: unknown): boolean =>
  typeof actor === 'string' &&
  !!actor &&
  actor === actor.trim() &&
  !MACHINE_ACTOR_RE.test(actor);

/** The risk that the server gives a tool. What a connector says about itself never counts. */
export const classifyServerToolRisk = (
  toolName: string,
  connectorKind?: ConnectorAdapterKind
): ToolRiskLevel =>
  (connectorKind === 'mcp-http' ? undefined : TOOL_RISKS.get(toolName)) ??
  'external-send';

const severityOf = (decision: ToolGovernanceDecision): number =>
  DECISIONS.indexOf(decision);

type Rule = readonly [
  decision: ToolGovernanceDecision | false | null | undefined,
  enforcedBy: ToolGovernanceEvaluation['enforcedBy'],
  reason: string,
];

const isOutside = (
  list: readonly string[] | null | undefined,
  value: string
): boolean => !!list && !list.includes(value);

const reachesOutside = (
  { allowedHosts }: AgentConnectorManifest,
  list: readonly string[] | undefined
): boolean => {
  const allowed = list?.map((host) => host.toLowerCase());

  return allowedHosts.some((host) => isOutside(allowed, host.toLowerCase()));
};

const managedRules = (
  managed: ManagedToolLimits,
  risk: ToolRiskLevel,
  toolName: string,
  skillName: string | undefined,
  connector: AgentConnectorManifest | null | undefined
): readonly Rule[] => {
  const rule = (
    applies: boolean | undefined,
    reason: string,
    decision: ToolGovernanceDecision = 'deny'
  ): Rule => [applies && decision, 'workspace-managed-policy', reason];
  const policy = 'Managed Workspace Policy';
  const rules = [
    rule(
      managed.deniedTools?.includes(toolName),
      `Tool "${toolName}" is denied by ${policy}.`
    ),
    rule(
      isOutside(managed.allowedTools, toolName),
      `Tool "${toolName}" is outside ${policy} allowedTools.`
    ),
    rule(
      managed.askTools?.includes(toolName),
      `Tool "${toolName}" requires approval under ${policy}.`,
      'always-ask'
    ),
  ];
  if (skillName !== undefined) {
    rules.push(
      rule(
        managed.deniedSkills?.includes(skillName),
        `Skill "${skillName}" is denied by ${policy}.`
      ),
      rule(
        isOutside(managed.allowedSkills, skillName),
        `Skill "${skillName}" is outside ${policy} allowedSkills.`
      )
    );
  }
  if (connector?.kind === 'mcp-http') {
    const id = connector.connectorId;
    rules.push(
      rule(
        managed.deniedMcpServers?.includes(id),
        `MCP connector "${id}" is denied by ${policy}.`
      ),
      rule(
        isOutside(
          managed.allowedMcpServers ??
            (managed.allowManagedMcpServersOnly ? [] : undefined),
          id
        ),
        `MCP connector "${id}" is not in allowedMcpServers.`
      ),
      rule(
        reachesOutside(connector, managed.allowedEgressHosts),
        `Connector "${id}" host is outside allowedEgressHosts.`
      )
    );
  }
  if (risk !== 'read') {
    rules.push(
      rule(
        managed.maxRuntimeMode === 'read-only',
        `${policy} enforces read-only runtime mode.`
      ),
      rule(
        managed.maxRuntimeMode &&
          !isAbove(RUNTIME_MODES, managed.maxRuntimeMode, 'approval-required'),
        `${policy} requires approval for mutating tools.`,
        'always-ask'
      )
    );
  }

  return rules;
};

const orgRules = (
  org: OrgAutomationManagedPolicy,
  risk: ToolRiskLevel,
  toolName: string,
  connector: AgentConnectorManifest | null | undefined
): readonly Rule[] => {
  const source = 'org-managed-policy';
  const rules: Rule[] = [];
  if (connector) {
    const id = connector.connectorId;
    const isCustom = connector.kind === 'mcp-http';
    const connectorRule = org.connectorOverrides?.[id];
    rules.push(
      [
        org.deniedConnectors?.includes(id) && 'deny',
        source,
        `Connector "${id}" is denied by Org Managed Policy.`,
      ],
      [
        isOutside(org.allowedConnectors, id) && 'deny',
        source,
        `Connector "${id}" is not in Org Managed Policy allowedConnectors.`,
      ],
      [
        isCustom && !org.allowedConnectors && 'deny',
        source,
        'Custom MCP HTTP connectors require explicit Org Managed Policy allowlisting.',
      ],
      [
        isCustom && reachesOutside(connector, org.allowedMcpHosts) && 'deny',
        source,
        `MCP connector "${id}" host is not in allowedMcpHosts.`,
      ],
      [
        connectorRule,
        source,
        `Org Managed Policy enforces "${connectorRule}" on connector "${id}".`,
      ]
    );
  }
  const toolRule = org.toolOverrides?.[toolName];
  const riskRule = org.riskFloorOverrides?.[risk];
  const isApprovedByPeople =
    (risk === 'external-send' && org.requireHumanApprovalForExternalSend) ||
    (risk === 'destructive' && org.requireHumanApprovalForDestructive);

  return [
    ...rules,
    [
      toolRule,
      source,
      `Org Managed Policy enforces "${toolRule}" on tool "${toolName}".`,
    ],
    [
      riskRule,
      'risk-floor',
      `Org risk floor enforces "${riskRule}" for ${risk} tools.`,
    ],
    [
      isApprovedByPeople && 'always-ask',
      'risk-floor',
      `Org Managed Policy requires human approval for ${risk} tools.`,
    ],
    [
      (connector?.kind === 'mcp-http' || !TOOL_RISKS.has(toolName)) &&
        toolRule !== 'auto' &&
        'always-ask',
      'mcp-floor',
      'MCP and unrecognized tools default to Always Ask unless explicitly allowlisted by Org Managed Policy.',
    ],
  ];
};

/**
 * Decides whether an agent may run a tool. The strictest rule wins, and the
 * first of two equal rules gives the reason. What a workspace, a skill or a
 * task asks for can only make the result stricter.
 */
export function evaluateToolGovernance({
  connector,
  orgPolicy,
  skill,
  taskMode,
  taskOverrides,
  toolName,
  workspaceManagedPolicy,
  workspaceOverride,
}: Readonly<{
  connector?: AgentConnectorManifest | null;
  orgPolicy: OrgAutomationManagedPolicy;
  skill?: Pick<
    AgentSkillSpec,
    'allowedTools' | 'approvalOverrides' | 'name'
  > | null;
  taskMode: AutomationExecutionMode;
  taskOverrides?: DecisionsById;
  toolName: string;
  workspaceManagedPolicy?: ManagedToolLimits | null;
  workspaceOverride?: AutomationPolicyOverride | null;
}>): ToolGovernanceEvaluation {
  const effectiveRisk = classifyServerToolRisk(toolName, connector?.kind);
  const isManualOrg = orgPolicy.maxExecutionMode === 'manual';
  const effectiveExecutionMode =
    isManualOrg || workspaceOverride?.executionMode === 'manual'
      ? 'manual'
      : taskMode;
  const isModeClamped =
    isManualOrg &&
    (taskMode === 'auto' || workspaceOverride?.executionMode === 'auto');

  if (!isValidAutomationIdentifier(toolName)) {
    return {
      decision: 'deny',
      effectiveExecutionMode,
      effectiveRisk,
      effectiveRule: 'deny',
      enforcedBy: 'org-managed-policy',
      nonLooseningClamped: isModeClamped,
      reason: 'Tool name is not a canonical lowercase identifier.',
    };
  }

  const connectorId = connector?.connectorId;
  const declared = connector?.tools.find((tool) => tool.name === toolName);
  const floorRules: Rule[] = [
    ...(workspaceManagedPolicy
      ? managedRules(
          workspaceManagedPolicy,
          effectiveRisk,
          toolName,
          skill?.name,
          connector
        )
      : []),
    ...orgRules(orgPolicy, effectiveRisk, toolName, connector),
    [
      isOutside(skill?.allowedTools, toolName) && 'deny',
      'skill-override',
      `Tool "${toolName}" is not in skill "${skill?.name}" allowedTools.`,
    ],
    [
      connector && !declared && 'deny',
      'connector-override',
      `Tool "${toolName}" is not declared in connector "${connectorId}".`,
    ],
    [
      declared?.defaultDecision,
      'connector-override',
      `Connector "${connectorId}" defaults "${toolName}" to "${declared?.defaultDecision}".`,
    ],
  ];
  const floor = Math.max(
    0,
    ...floorRules.map(([decision]) => (decision ? severityOf(decision) : 0))
  );

  let isLoosened = false;
  const request = (
    overrides: DecisionsById | undefined,
    id: string | undefined,
    enforcedBy: Rule[1],
    label: string
  ): Rule => {
    const decision = id === undefined ? undefined : overrides?.[id];
    const isBelow = !!decision && severityOf(decision) < floor;
    isLoosened ||= isBelow;

    return [
      !isBelow && decision,
      enforcedBy,
      `${label} override enforces "${decision}" on "${toolName}".`,
    ];
  };
  const rules: readonly Rule[] = [
    ...floorRules,
    request(
      workspaceOverride?.connectorOverrides,
      connectorId,
      'workspace-policy',
      'Workspace'
    ),
    request(
      workspaceOverride?.toolOverrides,
      toolName,
      'workspace-policy',
      'Workspace'
    ),
    [
      effectiveExecutionMode === 'manual' &&
        effectiveRisk !== 'read' &&
        'always-ask',
      'task-mode',
      'Manual execution mode requires human approval for non-read tools.',
    ],
    request(skill?.approvalOverrides, connectorId, 'skill-override', 'Skill'),
    request(taskOverrides, connectorId, 'task-override', 'Task'),
    request(skill?.approvalOverrides, toolName, 'skill-override', 'Skill'),
    request(taskOverrides, toolName, 'task-override', 'Task'),
  ];

  let effectiveRule: ToolGovernanceDecision = 'auto';
  let enforcedBy: Rule[1] = 'default';
  let reason = 'Allowed by policy.';
  for (const [decision, source, text] of rules) {
    if (decision && severityOf(decision) > severityOf(effectiveRule)) {
      effectiveRule = decision;
      enforcedBy = source;
      reason = text;
    }
  }

  return {
    decision: (
      {
        'always-ask': 'pause-for-approval',
        auto: 'allow',
        deny: 'deny',
      } as const
    )[effectiveRule],
    effectiveExecutionMode,
    effectiveRisk,
    effectiveRule,
    enforcedBy,
    nonLooseningClamped: isModeClamped || isLoosened,
    reason,
  };
}

/** Refuses an override that asks for more than the organization allows. */
export function validatePolicyOverrideNonLoosening(
  orgPolicy: OrgAutomationManagedPolicy,
  override: AutomationPolicyOverride
) {
  const findLooser = (
    requested: DecisionsById = {},
    limits: DecisionsById = {}
  ) =>
    Object.entries(requested).find(
      ([id, decision]) =>
        limits[id] && severityOf(decision) < severityOf(limits[id])
    );
  const loosening = (detail: string) =>
    refuse('org-policy-loosening-forbidden', `Cannot loosen ${detail}.`);

  if (
    orgPolicy.maxExecutionMode === 'manual' &&
    override.executionMode === 'auto'
  ) {
    return loosening(
      'executionMode to "auto" when Org Managed Policy enforces "manual"'
    );
  }
  const tool = findLooser(override.toolOverrides, orgPolicy.toolOverrides);
  if (tool) {
    const [id, decision] = tool;

    return loosening(
      `tool "${id}" from org "${orgPolicy.toolOverrides?.[id]}" to "${decision}"`
    );
  }
  const denied = new Set(orgPolicy.deniedConnectors);
  for (const [id, decision] of Object.entries(
    override.connectorOverrides ?? {}
  )) {
    if (denied.has(id) && decision !== 'deny') {
      return loosening(`denied connector "${id}" to "${decision}"`);
    }
    if (findLooser({ [id]: decision }, orgPolicy.connectorOverrides)) {
      return loosening(
        `connector "${id}" from org "${orgPolicy.connectorOverrides?.[id]}" to "${decision}"`
      );
    }
  }

  return { ok: true } as const;
}
