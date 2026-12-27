import { parseVixieCronField } from '../../internal/edge-cron';
import {
  type WorkspaceAiApprovalMode,
  type WorkspaceAgentAccessLevel,
  type WorkspaceMemberRole,
  type PageAgentGrant,
  type PageAgentAccessSettings,
  isValidWorkspaceMemberRole,
  isValidAgentAccessLevel,
  minAgentAccessLevel,
  resolveEffectivePageAgentAccess,
  resolveEffectiveApprovalMode,
} from './access';
import {
  type PinnedContextDigest,
  type WorkspaceContextPage,
  computeWorkspacePageContentSha256,
} from './context';

/** Default daily execution cap for scheduled Workspace AI tasks. */
export const DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY = 24;

/** Minimum interval in minutes permitted for Workspace AI cron schedules. */
export const MIN_CRON_INTERVAL_MINUTES = 5;

/** Action taken when pinned instructions or skills change before a scheduled task fires. */
export type ScheduledInstructionDriftPolicy = 'block' | 'clamp-suggest';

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

const MONTH_MAX_DAYS: readonly number[] = [
  31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

const CRON_PRESETS: Readonly<Record<string, string>> = {
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
  '@weekly': '0 0 * * 0',
};

function parseCronField(
  raw: string,
  min: number,
  max: number,
  normalizeSevenToZero = false
): Readonly<
  | { ok: true; values: readonly number[]; wildcard: boolean }
  | { ok: false; reason: string }
> {
  const parsed = parseVixieCronField(raw, min, max, {
    allowSingleStep: true,
    capStep: true,
    normalizeSevenToZero,
    trimParts: true,
  });
  if (!parsed.ok) return parsed;
  return { ok: true, values: parsed.values, wildcard: parsed.wildcard };
}

function hasConsecutiveHours(hours: readonly number[]): boolean {
  for (const h of hours) {
    const nextHour = (h + 1) % 24;
    if (hours.includes(nextHour)) return true;
  }
  return false;
}

function computeMinimumCronGapMinutes(
  minutes: readonly number[],
  hours: readonly number[]
): number {
  let minGap = 24 * 60;
  for (let i = 1; i < minutes.length; i += 1) {
    minGap = Math.min(minGap, minutes[i] - minutes[i - 1]);
  }
  const firstMinute = minutes[0];
  const lastMinute = minutes.at(-1);
  if (
    firstMinute !== undefined &&
    lastMinute !== undefined &&
    hasConsecutiveHours(hours)
  ) {
    const wrapGap = 60 - lastMinute + firstMinute;
    minGap = Math.min(minGap, wrapGap);
  }
  return minGap;
}

/** Parses and validates a UTC five-field Vixie cron expression with minimum interval enforcement. */
export function parseCronSchedule(
  expr: string
): Readonly<
  { ok: true; schedule: ParsedCronSchedule } | { ok: false; reason: string }
> {
  const raw = expr.trim();
  const expanded = CRON_PRESETS[raw.toLowerCase()] ?? raw;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      reason:
        'Cron expression must have 5 UTC fields (min hour dom month dow).',
    };
  }

  const minuteRes = parseCronField(fields[0], 0, 59);
  if (!minuteRes.ok) return minuteRes;
  const hourRes = parseCronField(fields[1], 0, 23);
  if (!hourRes.ok) return hourRes;
  const domRes = parseCronField(fields[2], 1, 31);
  if (!domRes.ok) return domRes;
  const monthRes = parseCronField(fields[3], 1, 12);
  if (!monthRes.ok) return monthRes;
  const dowRes = parseCronField(fields[4], 0, 6, true);
  if (!dowRes.ok) return dowRes;

  const minGapMinutes = computeMinimumCronGapMinutes(
    minuteRes.values,
    hourRes.values
  );
  if (minGapMinutes < MIN_CRON_INTERVAL_MINUTES) {
    return {
      ok: false,
      reason: `Cron fires every ${minGapMinutes}m, below the ${MIN_CRON_INTERVAL_MINUTES}-minute minimum interval.`,
    };
  }

  // Reject statically impossible (day-of-month, month) combinations when dow is wildcard.
  if (dowRes.wildcard && !domRes.wildcard) {
    const possible = monthRes.values.some((m) =>
      domRes.values.some((d) => d <= MONTH_MAX_DAYS[m - 1])
    );
    if (!possible) {
      return {
        ok: false,
        reason: 'Cron day-of-month never exists in any selected month.',
      };
    }
  }

  return {
    ok: true,
    schedule: {
      daysOfMonth: domRes.values,
      daysOfWeek: dowRes.values,
      domWildcard: domRes.wildcard,
      dowWildcard: dowRes.wildcard,
      expression: expanded,
      hours: hourRes.values,
      minGapMinutes,
      minutes: minuteRes.values,
      months: monthRes.values,
    },
  };
}

function matchesCronDay(
  schedule: ParsedCronSchedule,
  dayOfMonth: number,
  dayOfWeek: number
): boolean {
  const domMatch = schedule.daysOfMonth.includes(dayOfMonth);
  const dowMatch = schedule.daysOfWeek.includes(dayOfWeek);
  if (schedule.domWildcard && schedule.dowWildcard) return true;
  if (schedule.domWildcard) return dowMatch;
  if (schedule.dowWildcard) return domMatch;
  // Vixie cron OR semantics when both DOM and DOW are restricted.
  return domMatch || dowMatch;
}

/** Computes the next UTC execution timestamp for a Workspace AI cron expression. */
export function computeNextCronRunMs(
  expr: string,
  afterMs: number
): number | null {
  if (!Number.isFinite(afterMs)) return null;
  const parsed = parseCronSchedule(expr);
  if (!parsed.ok) return null;
  const s = parsed.schedule;

  const start = new Date(Math.floor(afterMs / 60_000) * 60_000 + 60_000);
  const maxYear = start.getUTCFullYear() + 8;

  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;
  let day = start.getUTCDate();
  let hour = start.getUTCHours();
  let minute = start.getUTCMinutes();

  while (year <= maxYear) {
    if (!s.months.includes(month)) {
      const nextMonth = s.months.find((m) => m > month);
      if (nextMonth !== undefined) {
        month = nextMonth;
      } else {
        year += 1;
        month = s.months[0];
      }
      day = 1;
      hour = 0;
      minute = 0;
      continue;
    }

    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day > daysInMonth) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      day = 1;
      hour = 0;
      minute = 0;
      continue;
    }

    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (!matchesCronDay(s, day, dow)) {
      day += 1;
      hour = 0;
      minute = 0;
      continue;
    }

    if (!s.hours.includes(hour)) {
      const nextHour = s.hours.find((h) => h > hour);
      if (nextHour !== undefined) {
        hour = nextHour;
      } else {
        day += 1;
        hour = 0;
      }
      minute = 0;
      continue;
    }

    const nextMinute = s.minutes.find((m) => m >= minute);
    if (nextMinute !== undefined) {
      return Date.UTC(year, month - 1, day, hour, nextMinute, 0, 0);
    }

    hour += 1;
    minute = 0;
    if (hour > 23) {
      day += 1;
      hour = 0;
    }
  }

  return null;
}

/** Formats a UTC timestamp into its `YYYY-MM-DD` daily quota bucket key. */
export function getUtcDayKey(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Evaluates creator permissions, instruction drift pins, and daily caps before running a scheduled task. */
export async function planScheduledAiTaskRun(input: {
  readonly creatorCurrentAccess: WorkspaceAgentAccessLevel;
  readonly creatorCurrentRole: WorkspaceMemberRole | null;
  readonly currentPinnedPages?: readonly WorkspaceContextPage[];
  readonly disableAutoMode?: boolean;
  readonly expectedAgentId: string;
  readonly grant: PageAgentGrant | null | undefined;
  readonly maxApprovalMode?: WorkspaceAiApprovalMode;
  readonly maxRunsPerDayCap?: number;
  readonly nowMs: number;
  readonly orgAllowScheduledRuns?: boolean;
  readonly orgMaxPageAgentAccess?: WorkspaceAgentAccessLevel;
  readonly proposeOnly?: boolean;
  readonly runsToday: number;
  readonly settings: PageAgentAccessSettings;
  readonly task: ScheduledAiTask;
}): Promise<
  Readonly<
    | {
        allowed: true;
        driftedPageIds: readonly string[];
        editorAccess: 'edit' | 'suggest';
        effectiveAccess: 'edit' | 'suggest';
        effectiveMode: 'auto' | 'review-for-me';
      }
    | { allowed: false; code: string; reason: string }
  >
> {
  const { task } = input;
  if (!task.enabled) {
    return {
      allowed: false,
      code: 'task-disabled',
      reason: 'Scheduled task is disabled.',
    };
  }
  const cronCheck = parseCronSchedule(task.cron);
  if (!cronCheck.ok) {
    return { allowed: false, code: 'invalid-cron', reason: cronCheck.reason };
  }
  if (
    !input.creatorCurrentRole ||
    !isValidWorkspaceMemberRole(input.creatorCurrentRole) ||
    input.creatorCurrentRole === 'viewer' ||
    input.creatorCurrentRole === 'guest'
  ) {
    return {
      allowed: false,
      code: 'creator-role-insufficient',
      reason:
        'Task creator no longer holds an active non-viewer workspace role.',
    };
  }
  if (
    !isValidAgentAccessLevel(input.creatorCurrentAccess) ||
    !isValidAgentAccessLevel(task.creatorCeilingAccess)
  ) {
    return {
      allowed: false,
      code: 'invalid-creator-access',
      reason: 'Creator access ceiling is invalid.',
    };
  }

  const dailyCap = Math.min(
    task.maxRunsPerDay,
    input.maxRunsPerDayCap ?? DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY
  );
  if (
    !Number.isFinite(dailyCap) ||
    dailyCap <= 0 ||
    !Number.isFinite(input.runsToday) ||
    input.runsToday >= dailyCap
  ) {
    return {
      allowed: false,
      code: 'daily-run-cap-reached',
      reason: `Scheduled task reached its UTC daily cap (${dailyCap}).`,
    };
  }

  if (
    !input.grant ||
    input.grant.grantId !== task.pinnedGrantId ||
    input.settings.pageId !== task.targetPageId ||
    input.settings.spaceId !== task.spaceId
  ) {
    return {
      allowed: false,
      code: 'pinned-grant-mismatch',
      reason:
        'Scheduled task pinned grant or target page settings do not match.',
    };
  }

  const creatorEffectiveCeiling = minAgentAccessLevel(
    task.creatorCeilingAccess,
    input.creatorCurrentAccess
  );

  const pageResolution = resolveEffectivePageAgentAccess({
    expectedAgentId: input.expectedAgentId,
    expectedSpaceId: task.spaceId,
    grant: input.grant,
    nowMs: input.nowMs,
    orgAllowScheduledRuns: input.orgAllowScheduledRuns,
    orgMaxPageAgentAccess: input.orgMaxPageAgentAccess,
    requesterPageAccess: creatorEffectiveCeiling,
    requireScheduledRun: true,
    settings: input.settings,
  });

  if (!pageResolution.allowed) {
    return {
      allowed: false,
      code: pageResolution.reason ?? 'page-access-denied',
      reason: `Target page denied scheduled run (${pageResolution.reason ?? 'denied'}).`,
    };
  }

  if (pageResolution.access === 'none' || pageResolution.access === 'read') {
    return {
      allowed: false,
      code: 'insufficient-page-access',
      reason: `Scheduled runs require suggest or edit access; effective access is '${pageResolution.access}'.`,
    };
  }

  const driftedPageIds: string[] = [];
  if (task.pinnedContextDigests.length > 0) {
    const liveMap = new Map<string, WorkspaceContextPage>();
    for (const p of input.currentPinnedPages ?? []) {
      if (p.spaceId === task.spaceId) liveMap.set(p.pageId, p);
    }
    for (const pinned of task.pinnedContextDigests) {
      const livePage = liveMap.get(pinned.pageId);
      if (
        !livePage ||
        livePage.kind !== pinned.kind ||
        livePage.revision !== pinned.revision
      ) {
        driftedPageIds.push(pinned.pageId);
        continue;
      }
      const liveSha = await computeWorkspacePageContentSha256(livePage);
      if (liveSha !== pinned.contentSha256) {
        driftedPageIds.push(pinned.pageId);
      }
    }
  }

  const driftPolicy = task.onInstructionDrift ?? 'block';
  if (driftedPageIds.length > 0 && driftPolicy === 'block') {
    return {
      allowed: false,
      code: 'instruction-drift-requires-reapproval',
      reason: `Linked instruction/skill pages changed since task approval: ${driftedPageIds.join(', ')}.`,
    };
  }

  const driftForcesSuggest =
    driftedPageIds.length > 0 && driftPolicy === 'clamp-suggest';

  const approval = resolveEffectiveApprovalMode({
    disableAutoMode: input.disableAutoMode || driftForcesSuggest,
    maxApprovalMode: input.maxApprovalMode,
    pageAccess: pageResolution.access,
    proposeOnly: input.proposeOnly || driftForcesSuggest,
    requestedMode: task.approvalMode,
    unattended: true,
  });

  if (!approval.allowed) {
    return {
      allowed: false,
      code: approval.code,
      reason: approval.reason,
    };
  }
  if (approval.capability !== 'write') {
    return {
      allowed: false,
      code: 'insufficient-page-access',
      reason: 'Scheduled task cannot write under read-only capability.',
    };
  }

  const effectiveMode: 'auto' | 'review-for-me' =
    approval.effectiveMode === 'auto' ? 'auto' : 'review-for-me';
  const effectiveAccess: 'edit' | 'suggest' =
    approval.editorAccess === 'edit' && pageResolution.access === 'edit'
      ? 'edit'
      : 'suggest';

  return {
    allowed: true,
    driftedPageIds,
    editorAccess: effectiveAccess,
    effectiveAccess,
    effectiveMode,
  };
}
