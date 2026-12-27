import { parseVixieCronField } from '../../internal/edge-cron';
import {
  isValidSha256Hex,
  canonicalAutomationJson,
  automationSha256HexSync,
} from './canonical-json';
import {
  type AgentConnectorManifest,
  computeConnectorManifestDigestSha256,
  checkConnectorScopes,
} from './connectors';
import type {
  ToolGovernanceDecision,
  AutomationExecutionMode,
  AutomationPrincipalRole,
  OrgAutomationManagedPolicy,
} from './governance';
import { type AgentSkillSpec, detectSkillInstructionDrift } from './skills';

/** Finite state machine status for a single scheduled or manual automation run. */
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

/** Recurring automation task pinning a skill digest, connector manifests, schedule, and target document. */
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

/** Curated UTC cron schedule preset offered in the scheduled tasks studio. */
export type AutomationCronPreset = Readonly<{
  cron: string;
  description: string;
  id: string;
  label: string;
  suggestedMode: AutomationExecutionMode;
}>;

/** Expanded UTC five-field cron schedule used to compute next execution timestamps. */
export type ParsedAutomationCron = Readonly<{
  dom: readonly number[];
  domRestricted: boolean;
  dow: readonly number[];
  dowRestricted: boolean;
  expression: string;
  hour: readonly number[];
  minute: readonly number[];
  month: readonly number[];
}>;

/** State transition event accepted by the automation run state reducer. */
export type AutomationRunTransitionEvent =
  | Readonly<{ type: 'abandon' }>
  | Readonly<{ type: 'cancel' }>
  | Readonly<{ type: 'complete' }>
  | Readonly<{ type: 'deny' }>
  | Readonly<{ type: 'expire' }>
  | Readonly<{ type: 'fail' }>
  | Readonly<{ type: 'pause' }>
  | Readonly<{ type: 'resume' }>
  | Readonly<{ type: 'start' }>;

/** Runtime state and pinned digests verified before firing a scheduled automation run. */
export type AutomationTaskFireCheckInput = Readonly<{
  connectorsById: Readonly<Record<string, AgentConnectorManifest>>;
  creatorActive: boolean;
  creatorCanWriteTarget: boolean;
  creatorRole: AutomationPrincipalRole;
  orgPolicy: OrgAutomationManagedPolicy;
  requiredToolScopesByConnector?: Readonly<Record<string, readonly string[]>>;
  skill: AgentSkillSpec | null;
  task: ScheduledAgentTaskSpec;
}>;

/** Decision authorizing a scheduled task run or identifying drift, quota, or policy blocks. */
export type AutomationTaskFireCheckResult =
  | Readonly<{
      effectiveExecutionMode: AutomationExecutionMode;
      ok: true;
    }>
  | Readonly<{
      code:
        | 'connector-manifest-drift'
        | 'connector-missing'
        | 'connector-not-allowed'
        | 'connector-scope-revoked'
        | 'creator-acl-revoked'
        | 'skill-instruction-drift'
        | 'skill-missing'
        | 'skill-not-approved'
        | 'task-disabled'
        | 'unattended-disabled';
      detail: string;
      ok: false;
    }>;

/** Minimum interval in minutes enforced between consecutive scheduled task runs. */
export const DEFAULT_MIN_CRON_INTERVAL_MINUTES = 5;

/** Default daily execution cap applied per tenant when org policy omits a tighter ceiling. */
export const DEFAULT_MAX_RUNS_PER_TENANT_PER_DAY = 100;

/** Built-in weekday and weekly UTC cron presets for scheduled automation authoring. */
export const AUTOMATION_CRON_PRESETS: readonly AutomationCronPreset[] = [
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

function parseCronField(
  field: string,
  min: number,
  max: number,
  normalizeSevenToZero = false
):
  | Readonly<{ ok: true; restricted: boolean; values: readonly number[] }>
  | Readonly<{ ok: false }> {
  const parsed = parseVixieCronField(field, min, max, {
    allowSingleStep: true,
    capStep: false,
    normalizeSevenToZero,
  });
  if (!parsed.ok) return { ok: false };
  return {
    ok: true,
    restricted: parsed.restricted,
    values: parsed.values,
  };
}

/** Calculates the next UTC timestamp matching a parsed automation cron schedule. */
export function computeNextAutomationRunMs(
  cron: ParsedAutomationCron,
  afterMs: number
): number | null {
  if (!Number.isFinite(afterMs)) return null;
  const startMinute = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxHorizonMs = startMinute + (4 * 365 + 2) * 24 * 60 * 60_000;
  const monthSet = new Set(cron.month);
  const domSet = new Set(cron.dom);
  const dowSet = new Set(cron.dow);
  const hourSet = new Set(cron.hour);
  const minuteSet = new Set(cron.minute);

  const cursor = new Date(startMinute);
  while (cursor.getTime() <= maxHorizonMs) {
    const month = cursor.getUTCMonth() + 1;
    if (!monthSet.has(month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    const dayMatches =
      cron.domRestricted && cron.dowRestricted
        ? domSet.has(dom) || dowSet.has(dow)
        : domSet.has(dom) && dowSet.has(dow);
    if (!dayMatches) {
      cursor.setUTCDate(dom + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const hour = cursor.getUTCHours();
    if (!hourSet.has(hour)) {
      cursor.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }
    const minute = cursor.getUTCMinutes();
    if (!minuteSet.has(minute)) {
      cursor.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }
    return cursor.getTime();
  }
  return null;
}

/** Parses and validates a five-field UTC cron expression while enforcing minimum interval floors. */
export function parseAutomationCron(
  expression: string,
  options?: Readonly<{ minIntervalMinutes?: number }>
):
  | Readonly<{ cron: ParsedAutomationCron; ok: true }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (typeof expression !== 'string') {
    return {
      code: 'invalid-cron',
      detail: 'Cron expression must be a string.',
      ok: false,
    };
  }
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return {
      code: 'invalid-cron',
      detail: 'Cron expression must have exactly 5 UTC fields.',
      ok: false,
    };
  }
  const [minuteField, hourField, domField, monthField, dowField] = fields;
  const minute = parseCronField(minuteField, 0, 59);
  const hour = parseCronField(hourField, 0, 23);
  const dom = parseCronField(domField, 1, 31);
  const month = parseCronField(monthField, 1, 12);
  const dow = parseCronField(dowField, 0, 7, true);
  if (!minute.ok || !hour.ok || !dom.ok || !month.ok || !dow.ok) {
    return {
      code: 'invalid-cron',
      detail: 'Cron expression contains out-of-range or malformed fields.',
      ok: false,
    };
  }
  const parsed: ParsedAutomationCron = {
    dom: dom.values,
    domRestricted: dom.restricted,
    dow: dow.values,
    dowRestricted: dow.restricted,
    expression: fields.join(' '),
    hour: hour.values,
    minute: minute.values,
    month: month.values,
  };
  // Verify at least one fire exists within 4 years + 1 day (rejects impossible dates like 0 0 31 2 *).
  const firstRun = computeNextAutomationRunMs(
    parsed,
    Date.UTC(2026, 0, 1, 0, 0, 0)
  );
  if (firstRun === null) {
    return {
      code: 'impossible-cron-schedule',
      detail: 'Cron expression never matches a valid calendar date.',
      ok: false,
    };
  }
  const minInterval =
    options?.minIntervalMinutes ?? DEFAULT_MIN_CRON_INTERVAL_MINUTES;
  if (minInterval > 1) {
    const secondRun = computeNextAutomationRunMs(parsed, firstRun);
    if (secondRun !== null && secondRun - firstRun < minInterval * 60_000) {
      return {
        code: 'cron-interval-too-frequent',
        detail: `Minimum Cron interval is ${minInterval} minutes.`,
        ok: false,
      };
    }
  }
  return { cron: parsed, ok: true };
}

/** Validates creator status, skill and connector digest pins, org policy, and daily quota before firing a task. */
export function planAutomationTaskFire(
  input: AutomationTaskFireCheckInput
): AutomationTaskFireCheckResult {
  const {
    connectorsById,
    creatorActive,
    creatorCanWriteTarget,
    creatorRole,
    orgPolicy,
    requiredToolScopesByConnector,
    skill,
    task,
  } = input;

  if (!orgPolicy.allowUnattendedTasks) {
    return {
      code: 'unattended-disabled',
      detail: 'Org Managed Policy disables unattended scheduled tasks.',
      ok: false,
    };
  }
  if (!task.enabled) {
    return {
      code: 'task-disabled',
      detail: `Scheduled task "${task.id}" is disabled.`,
      ok: false,
    };
  }
  if (!creatorActive || creatorRole === 'viewer' || !creatorCanWriteTarget) {
    return {
      code: 'creator-acl-revoked',
      detail:
        'Task creator is inactive, demoted, or no longer holds target artifact write access.',
      ok: false,
    };
  }
  if (!skill || skill.status === 'archived') {
    return {
      code: 'skill-missing',
      detail: `Skill "${task.skillId}" is missing or archived.`,
      ok: false,
    };
  }
  if (
    orgPolicy.requireSkillApprovalForUnattended &&
    skill.status !== 'approved'
  ) {
    return {
      code: 'skill-not-approved',
      detail: `Skill "${skill.name}" must be human-approved before unattended execution.`,
      ok: false,
    };
  }
  const drift = detectSkillInstructionDrift(
    task.pinnedSkillDigestSha256,
    skill
  );
  if (drift.drifted) {
    return {
      code: 'skill-instruction-drift',
      detail: `Skill "${skill.name}" drifted from pinned digest ${task.pinnedSkillDigestSha256.slice(0, 12)}.`,
      ok: false,
    };
  }

  const requiredConnectors = [
    ...new Set([...task.connectorIds, ...skill.requiredConnectors]),
  ].sort();
  for (const connectorId of requiredConnectors) {
    if (orgPolicy.deniedConnectors?.includes(connectorId)) {
      return {
        code: 'connector-not-allowed',
        detail: `Connector "${connectorId}" is denied by Org Managed Policy.`,
        ok: false,
      };
    }
    const connector = connectorsById[connectorId];
    if (!connector) {
      return {
        code: 'connector-missing',
        detail: `Required connector "${connectorId}" is missing.`,
        ok: false,
      };
    }
    if (
      orgPolicy.allowedConnectors !== undefined &&
      !orgPolicy.allowedConnectors.includes(connectorId)
    ) {
      return {
        code: 'connector-not-allowed',
        detail: `Connector "${connectorId}" is not in Org Managed Policy allowedConnectors.`,
        ok: false,
      };
    }
    if (
      connector.kind === 'mcp-http' &&
      orgPolicy.allowedConnectors === undefined
    ) {
      return {
        code: 'connector-not-allowed',
        detail: `MCP HTTP connector "${connectorId}" requires explicit Org Managed Policy allowlisting.`,
        ok: false,
      };
    }
    const pinnedDigest = task.pinnedConnectorDigests[connectorId];
    const liveDigest = computeConnectorManifestDigestSha256(connector);
    if (
      !pinnedDigest ||
      !isValidSha256Hex(pinnedDigest) ||
      pinnedDigest !== liveDigest
    ) {
      return {
        code: 'connector-manifest-drift',
        detail: `Connector "${connectorId}" manifest or credential drifted from pinned task digest.`,
        ok: false,
      };
    }
    const requiredScopes = [
      ...new Set([
        ...connector.requiredScopes,
        ...(requiredToolScopesByConnector?.[connectorId] ?? []),
      ]),
    ];
    const scopeCheck = checkConnectorScopes(connector, requiredScopes);
    if (!scopeCheck.ok) {
      return {
        code: 'connector-scope-revoked',
        detail: `Connector "${connectorId}" failed scope check (${scopeCheck.reason}).`,
        ok: false,
      };
    }
  }

  const effectiveExecutionMode: AutomationExecutionMode =
    orgPolicy.maxExecutionMode === 'manual' ? 'manual' : task.executionMode;

  return {
    effectiveExecutionMode,
    ok: true,
  };
}

const LEGAL_RUN_TRANSITIONS: Readonly<
  Record<
    AutomationRunStatus,
    Readonly<
      Partial<Record<AutomationRunTransitionEvent['type'], AutomationRunStatus>>
    >
  >
> = {
  abandoned: {},
  cancelled: {},
  completed: {},
  denied: {},
  expired: {},
  failed: {},
  paused_for_approval: {
    abandon: 'abandoned',
    cancel: 'cancelled',
    deny: 'denied',
    expire: 'expired',
    resume: 'resumed',
  },
  queued: {
    cancel: 'cancelled',
    fail: 'failed',
    start: 'running',
  },
  resumed: {
    abandon: 'abandoned',
    cancel: 'cancelled',
    complete: 'completed',
    fail: 'failed',
    pause: 'paused_for_approval',
    start: 'running',
  },
  running: {
    abandon: 'abandoned',
    cancel: 'cancelled',
    complete: 'completed',
    fail: 'failed',
    pause: 'paused_for_approval',
  },
};

/** Applies a validated state transition to an automation run status. */
export function reduceAutomationRunState(
  current: AutomationRunStatus,
  event: AutomationRunTransitionEvent
):
  | Readonly<{ next: AutomationRunStatus; ok: true }>
  | Readonly<{ code: 'illegal-run-transition'; detail: string; ok: false }> {
  const next = LEGAL_RUN_TRANSITIONS[current]?.[event.type];
  if (!next) {
    return {
      code: 'illegal-run-transition',
      detail: `Cannot apply "${event.type}" from run status "${current}".`,
      ok: false,
    };
  }
  return { next, ok: true };
}

/** Derives a deterministic idempotency key for a single tool execution step inside an automation run. */
export function computeAutomationEffectId(
  input: Readonly<{
    argumentsDigestSha256: string;
    runId: string;
    stepIndex: number;
    tenantId: string;
    toolName: string;
  }>
): string {
  const canonical = canonicalAutomationJson(input);
  if (!canonical.ok) {
    throw new Error(`Invalid effectId input: ${canonical.detail}`);
  }
  return `eff_${automationSha256HexSync(canonical.canonicalJson).slice(0, 32)}`;
}
