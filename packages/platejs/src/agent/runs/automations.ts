import {
  type ParsedAutomationCron,
  MIN_CRON_GAP_MINUTES,
  parseCron,
} from '../cron';
import {
  type AgentConnectorManifest,
  checkConnectorScopes,
  computeConnectorManifestDigestSha256,
} from './connectors';
import type {
  AutomationExecutionMode,
  AutomationPrincipalRole,
  OrgAutomationManagedPolicy,
  ToolGovernanceDecision,
} from './governance';
import { type AgentSkillSpec, detectSkillInstructionDrift } from './skills';
import {
  digestOf,
  findRefusal,
  refuse,
  type Refusal,
  uniqueSorted,
} from './validation';

/** Where one run of an automation stands. */
export type AutomationRunStatus =
  | 'abandoned'
  | 'cancelled'
  | 'completed'
  | 'denied'
  | 'expired'
  | 'failed'
  | 'paused_for_approval'
  | 'queued'
  | 'resumed'
  | 'running';

/** A task that repeats, with the digests of the skill and the connectors that a person approved. */
export type ScheduledAgentTaskSpec = Readonly<{
  approvalOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  connectorIds: readonly string[];
  createdBy: string;
  cron: string;
  enabled: boolean;
  executionMode: AutomationExecutionMode;
  id: string;
  instructions: string;
  name: string;
  nextRunAtMs?: number;
  pinnedConnectorDigests: Readonly<Record<string, string>>;
  pinnedGrantId?: string;
  pinnedSkillDigestSha256: string;
  revision: number;
  skillId: string;
  spaceId: string;
  targetDocId: string;
  tenantId: string;
}>;

/** How often the automations of a tenant run in a day when its policy sets no limit. */
export const DEFAULT_MAX_RUNS_PER_TENANT_PER_DAY = 100;

/** Schedules to offer to a person who creates a task. */
export const AUTOMATION_CRON_PRESETS: ReadonlyArray<
  Readonly<{
    cron: string;
    description: string;
    id: string;
    label: string;
    suggestedMode: AutomationExecutionMode;
  }>
> = [
  {
    cron: '0 9 * * 1-5',
    description:
      'Weekday 09:00 UTC executive brief drafted into the active artifact.',
    id: 'daily-morning-brief',
    label: 'Daily Morning Brief',
    suggestedMode: 'auto',
  },
  {
    cron: '0 10 * * 1',
    description:
      'Monday 10:00 UTC GitHub PR & issue digest with Slack post approval.',
    id: 'weekly-pr-digest',
    label: 'Weekly PR & Issue Digest',
    suggestedMode: 'auto',
  },
  {
    cron: '*/15 * * * *',
    description:
      'Every 15 minutes incident triage pausing before external alerts.',
    id: 'quarter-hour-triage',
    label: 'Incident Triage (15m)',
    suggestedMode: 'manual',
  },
  {
    cron: '0 17 * * 1-5',
    description:
      'Weekday 17:00 UTC doc sync proposing tracked updates before sign-off.',
    id: 'eod-doc-sync',
    label: 'End-of-Day Doc Sync',
    suggestedMode: 'manual',
  },
];

const CRON_CODES = {
  impossible: 'impossible-cron-schedule',
  malformed: 'invalid-cron',
  'too-frequent': 'cron-interval-too-frequent',
} as const;

/** Reads the cron expression of a task, and refuses one that runs too often. */
export function parseAutomationCron(
  expression: string,
  {
    minIntervalMinutes = MIN_CRON_GAP_MINUTES,
  }: Readonly<{
    minIntervalMinutes?: number;
  }> = {}
): Readonly<{ cron: ParsedAutomationCron; ok: true }> | Refusal {
  const parsed = parseCron(expression, minIntervalMinutes);

  return parsed.ok ? parsed : refuse(CRON_CODES[parsed.fault], parsed.reason);
}

/**
 * Checks a task right before it runs: its creator can still write, and the
 * skill, the connectors and their scopes are what a person approved.
 */
export function planAutomationTaskFire({
  connectorsById,
  creatorActive,
  creatorCanWriteTarget,
  creatorRole,
  orgPolicy,
  requiredToolScopesByConnector = {},
  skill,
  task,
}: Readonly<{
  connectorsById: Readonly<Record<string, AgentConnectorManifest>>;
  creatorActive: boolean;
  creatorCanWriteTarget: boolean;
  creatorRole: AutomationPrincipalRole;
  orgPolicy: OrgAutomationManagedPolicy;
  requiredToolScopesByConnector?: Readonly<Record<string, readonly string[]>>;
  skill: AgentSkillSpec | null;
  task: ScheduledAgentTaskSpec;
}>):
  | Readonly<{ effectiveExecutionMode: AutomationExecutionMode; ok: true }>
  | Refusal {
  const refusal = findRefusal([
    [
      !orgPolicy.allowUnattendedTasks,
      'unattended-disabled',
      'Org Managed Policy disables unattended scheduled tasks.',
    ],
    [
      !task.enabled,
      'task-disabled',
      `Scheduled task "${task.id}" is disabled.`,
    ],
    [
      !creatorActive || creatorRole === 'viewer' || !creatorCanWriteTarget,
      'creator-acl-revoked',
      'Task creator is inactive, demoted, or no longer holds target artifact write access.',
    ],
  ]);
  if (refusal) return refusal;
  if (!skill || skill.status === 'archived') {
    return refuse(
      'skill-missing',
      `Skill "${task.skillId}" is missing or archived.`
    );
  }
  if (
    orgPolicy.requireSkillApprovalForUnattended &&
    skill.status !== 'approved'
  ) {
    return refuse(
      'skill-not-approved',
      `Skill "${skill.name}" must be human-approved before unattended execution.`
    );
  }
  if (
    detectSkillInstructionDrift(task.pinnedSkillDigestSha256, skill).drifted
  ) {
    return refuse(
      'skill-instruction-drift',
      `Skill "${skill.name}" drifted from pinned digest ${task.pinnedSkillDigestSha256.slice(0, 12)}.`
    );
  }

  const { allowedConnectors, deniedConnectors } = orgPolicy;
  for (const id of uniqueSorted([
    ...task.connectorIds,
    ...skill.requiredConnectors,
  ])) {
    const connector = connectorsById[id];
    const isCustom = connector?.kind === 'mcp-http';
    const connectorRefusal = findRefusal([
      [
        !!deniedConnectors?.includes(id),
        'connector-not-allowed',
        `Connector "${id}" is denied by Org Managed Policy.`,
      ],
      [
        !connector,
        'connector-missing',
        `Required connector "${id}" is missing.`,
      ],
      [
        !!allowedConnectors && !allowedConnectors.includes(id),
        'connector-not-allowed',
        `Connector "${id}" is not in Org Managed Policy allowedConnectors.`,
      ],
      [
        isCustom && !allowedConnectors,
        'connector-not-allowed',
        `MCP HTTP connector "${id}" requires explicit Org Managed Policy allowlisting.`,
      ],
    ]);
    if (connectorRefusal) return connectorRefusal;
    if (
      task.pinnedConnectorDigests[id] !==
      computeConnectorManifestDigestSha256(connector)
    ) {
      return refuse(
        'connector-manifest-drift',
        `Connector "${id}" manifest or credential drifted from pinned task digest.`
      );
    }
    const scopes = checkConnectorScopes(connector, [
      ...connector.requiredScopes,
      ...(requiredToolScopesByConnector[id] ?? []),
    ]);
    if (!scopes.ok) {
      return refuse(
        'connector-scope-revoked',
        `Connector "${id}" failed scope check (${scopes.reason}).`
      );
    }
  }

  return {
    effectiveExecutionMode:
      orgPolicy.maxExecutionMode === 'manual' ? 'manual' : task.executionMode,
    ok: true,
  };
}

/** One id for one step of one run, so that a retry never sends a call twice. */
export const computeAutomationEffectId = (
  input: Readonly<{
    argumentsDigestSha256: string;
    runId: string;
    stepIndex: number;
    tenantId: string;
    toolName: string;
  }>
): string => `eff_${digestOf(input, 'effectId input').slice(0, 32)}`;
