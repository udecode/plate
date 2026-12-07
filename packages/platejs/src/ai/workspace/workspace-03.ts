import {
  DEFAULT_MAX_SCHEDULED_RUNS_PER_DAY,
  isValidAgentAccessLevel,
  isValidWorkspaceMemberRole,
  minAgentAccessLevel,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  resolveEffectiveApprovalMode,
  type ScheduledAiTask,
  type WorkspaceAgentAccessLevel,
  type WorkspaceAiApprovalMode,
  type WorkspaceContextPage,
  type WorkspaceContextPageKind,
  type WorkspaceMemberRole,
  type WorkspaceSearchHit,
} from './workspace-01';
import {
  computeWorkspacePageContentSha256,
  parseCronSchedule,
  resolveEffectivePageAgentAccess,
  truncateSurrogateSafe,
} from './workspace-02';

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

/** Routes a workspace query across authorized pages and ranks zero-oracle search hits. */
export function evaluateSearchOrAskQuery(input: {
  readonly activePageId?: string | null;
  readonly canReadPage: (pageId: string) => boolean;
  readonly expectedSpaceId?: string;
  readonly kindFilter?: 'all' | WorkspaceContextPageKind;
  readonly limit?: number;
  readonly pages: readonly WorkspaceContextPage[];
  readonly query: string;
  readonly resolvePageAgentAccess?: (
    pageId: string
  ) => WorkspaceAgentAccessLevel;
  readonly titleOnly?: boolean;
}): Readonly<{
  askAction: Readonly<{
    attachActivePage: boolean;
    label: string;
    matchedPageIds: readonly string[];
    query: string;
  }>;
  hits: readonly WorkspaceSearchHit[];
}> {
  const query = input.query.trim();
  const lowerQuery = query.toLowerCase();
  const tokens = lowerQuery.split(/\s+/).filter(Boolean);
  const kindFilter = input.kindFilter ?? 'all';
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 10)));

  const canHumanRead = (pageId: string): boolean => {
    try {
      return Boolean(input.canReadPage(pageId));
    } catch {
      return false;
    }
  };

  const canAgentRead = (pageId: string): boolean => {
    if (!canHumanRead(pageId)) return false;
    if (!input.resolvePageAgentAccess) return true;
    try {
      const access = input.resolvePageAgentAccess(pageId);
      return isValidAgentAccessLevel(access) && access !== 'none';
    } catch {
      return false;
    }
  };

  const scored: WorkspaceSearchHit[] = [];
  for (const page of input.pages) {
    if (input.expectedSpaceId && page.spaceId !== input.expectedSpaceId) {
      continue;
    }
    if (!canHumanRead(page.pageId)) continue;
    if (kindFilter !== 'all' && page.kind !== kindFilter) continue;

    const titleLower = page.title.toLowerCase();
    const triggerLower = (page.trigger ?? '').toLowerCase();
    const tagsLower = (page.tags ?? []).join(' ').toLowerCase();
    const bodyLower = input.titleOnly ? '' : page.markdown.toLowerCase();

    let score = 0;
    let matchedInTitle = false;

    if (tokens.length === 0) {
      score = page.pageId === input.activePageId ? 10 : 1;
    } else {
      if (titleLower === lowerQuery || triggerLower === lowerQuery) {
        score += 100;
        matchedInTitle = true;
      } else if (titleLower.includes(lowerQuery)) {
        score += 60;
        matchedInTitle = true;
      }
      for (const token of tokens) {
        if (titleLower.includes(token)) {
          score += 20;
          matchedInTitle = true;
        }
        if (triggerLower && triggerLower.includes(token)) {
          score += 18;
          matchedInTitle = true;
        }
        if (tagsLower.includes(token)) {
          score += 10;
        }
        if (!input.titleOnly && bodyLower.includes(token)) {
          score += 6;
        }
      }
    }

    if (score <= 0) continue;

    const snippetSource = page.markdown
      .replace(/^\s*\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?\s*$/gm, ' ')
      .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
      .replace(/```[^\n]*/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[#>*_`|~]+/g, ' ')
      .replace(/(?:^|\s):?-{3,}:?(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = truncateSurrogateSafe(snippetSource, 140);
    scored.push({
      kind: page.kind,
      matchedInTitle,
      pageId: page.pageId,
      score,
      snippet,
      title: page.title,
      ...(page.trigger ? { trigger: page.trigger } : {}),
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.title.localeCompare(b.title) ||
      a.pageId.localeCompare(b.pageId)
  );

  const hits = scored.slice(0, limit);
  const attachActivePage =
    Boolean(input.activePageId) && canAgentRead(input.activePageId as string);
  const matchedPageIds = hits
    .filter((h) => canAgentRead(h.pageId))
    .slice(0, 3)
    .map((h) => h.pageId);

  return {
    askAction: {
      attachActivePage,
      label: query ? `Ask Workspace AI: "${query}"` : 'Ask Workspace AI',
      matchedPageIds,
      query,
    },
    hits,
  };
}
