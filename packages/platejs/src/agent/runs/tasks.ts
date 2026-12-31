import {
  type ParsedAutomationCron,
  computeNextAutomationRunMs,
  parseCron,
} from '../cron';
import {
  ACCESS_LEVELS,
  isValidAgentAccessLevel,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  resolveEffectiveApprovalMode,
  resolveEffectivePageAgentAccess,
  type WorkspaceAgentAccessLevel,
  type WorkspaceAiApprovalMode,
  type WorkspaceMemberRole,
} from '../policy/access';
import { least } from '../policy/order';
import {
  computeWorkspacePageContentSha256,
  type PinnedContextDigest,
  type WorkspaceContextPage,
} from './context';

/** How often a scheduled task runs in a day when its workspace sets no limit. */
export const DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY = 24;

/** What happens to a task when a page that it pinned has changed. */
export type ScheduledInstructionDriftPolicy = 'block' | 'clamp-suggest';

/** A task that repeats on one page, with the access and the pages that a person approved. */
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

/** Reads the cron expression of a task, and refuses one that runs too often. */
export function parseCronSchedule(
  expr: string
): Readonly<
  { ok: true; schedule: ParsedAutomationCron } | { ok: false; reason: string }
> {
  const parsed = parseCron(expr);

  return parsed.ok
    ? { ok: true, schedule: parsed.cron }
    : { ok: false, reason: parsed.reason };
}

/** The next UTC time that a cron expression runs, or `null` when there is none. */
export function computeNextCronRunMs(
  expr: string,
  afterMs: number
): number | null {
  const parsed = parseCron(expr);

  return parsed.ok ? computeNextAutomationRunMs(parsed.cron, afterMs) : null;
}

/** The UTC day of a time, such as `2026-12-04`, which is the key of a daily limit. */
export const getUtcDayKey = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10);

const findDriftedPages = async (
  { pinnedContextDigests, spaceId }: ScheduledAiTask,
  pages: readonly WorkspaceContextPage[]
): Promise<readonly string[]> => {
  const drifted: string[] = [];
  for (const {
    contentSha256,
    kind,
    pageId,
    revision,
  } of pinnedContextDigests) {
    const page = pages.findLast(
      (each) => each.pageId === pageId && each.spaceId === spaceId
    );
    const isSame =
      page?.kind === kind &&
      page.revision === revision &&
      (await computeWorkspacePageContentSha256(page)) === contentSha256;
    if (!isSame) drifted.push(pageId);
  }

  return drifted;
};

/**
 * Checks a task right before it runs with nobody there: its creator can still
 * write, its grant still counts, and the pages that it pinned are the same.
 */
export async function planScheduledAiTaskRun({
  creatorCurrentAccess,
  creatorCurrentRole,
  currentPinnedPages = [],
  disableAutoMode,
  expectedAgentId,
  grant,
  maxApprovalMode,
  maxRunsPerDayCap = DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY,
  nowMs,
  orgAllowScheduledRuns,
  orgMaxPageAgentAccess,
  proposeOnly,
  runsToday,
  settings,
  task,
}: {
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
  const refuse = (code: string, reason: string) =>
    ({ allowed: false, code, reason }) as const;

  if (!task.enabled) {
    return refuse('task-disabled', 'Scheduled task is disabled.');
  }
  const cron = parseCron(task.cron);
  if (!cron.ok) return refuse('invalid-cron', cron.reason);
  if (!['editor', 'member', 'owner'].includes(creatorCurrentRole ?? '')) {
    return refuse(
      'creator-role-insufficient',
      'Task creator no longer holds an active non-viewer workspace role.'
    );
  }
  if (
    !isValidAgentAccessLevel(creatorCurrentAccess) ||
    !isValidAgentAccessLevel(task.creatorCeilingAccess)
  ) {
    return refuse(
      'invalid-creator-access',
      'Creator access ceiling is invalid.'
    );
  }
  const dailyCap = Math.min(task.maxRunsPerDay, maxRunsPerDayCap);
  if (!(Number.isFinite(dailyCap) && runsToday < dailyCap && dailyCap > 0)) {
    return refuse(
      'daily-run-cap-reached',
      `Scheduled task reached its UTC daily cap (${dailyCap}).`
    );
  }
  if (
    grant?.grantId !== task.pinnedGrantId ||
    settings.pageId !== task.targetPageId ||
    settings.spaceId !== task.spaceId
  ) {
    return refuse(
      'pinned-grant-mismatch',
      'Scheduled task pinned grant or target page settings do not match.'
    );
  }

  const page = resolveEffectivePageAgentAccess({
    expectedAgentId,
    expectedSpaceId: task.spaceId,
    grant,
    nowMs,
    orgAllowScheduledRuns,
    orgMaxPageAgentAccess,
    requesterPageAccess: least(ACCESS_LEVELS, [
      task.creatorCeilingAccess,
      creatorCurrentAccess,
    ]),
    requireScheduledRun: true,
    settings,
  });
  if (!page.allowed) {
    return refuse(
      page.reason ?? 'page-access-denied',
      `Target page denied scheduled run (${page.reason ?? 'denied'}).`
    );
  }
  if (page.access === 'none' || page.access === 'read') {
    return refuse(
      'insufficient-page-access',
      `Scheduled runs require suggest or edit access; effective access is '${page.access}'.`
    );
  }

  const driftedPageIds = await findDriftedPages(task, currentPinnedPages);
  const hasDrifted = driftedPageIds.length > 0;
  if (hasDrifted && task.onInstructionDrift !== 'clamp-suggest') {
    return refuse(
      'instruction-drift-requires-reapproval',
      `Linked instruction/skill pages changed since task approval: ${driftedPageIds.join(', ')}.`
    );
  }
  const approval = resolveEffectiveApprovalMode({
    disableAutoMode: disableAutoMode || hasDrifted,
    maxApprovalMode,
    pageAccess: page.access,
    proposeOnly: proposeOnly || hasDrifted,
    requestedMode: task.approvalMode,
    unattended: true,
  });
  if (!approval.allowed) return refuse(approval.code, approval.reason);
  if (approval.capability !== 'write') {
    return refuse(
      'insufficient-page-access',
      'Scheduled task cannot write under read-only capability.'
    );
  }
  const access =
    page.access === 'edit' ? approval.editorAccess : ('suggest' as const);

  return {
    allowed: true,
    driftedPageIds,
    editorAccess: access,
    effectiveAccess: access,
    effectiveMode: approval.effectiveMode === 'auto' ? 'auto' : 'review-for-me',
  };
}
