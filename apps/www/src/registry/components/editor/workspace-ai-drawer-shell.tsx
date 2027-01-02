import { cn } from 'cn';
import {
  type AgentGrantorPolicy,
  type EffectiveApprovalResolution,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  resolveEffectiveApprovalMode,
  resolveEffectivePageAgentAccess,
  type WorkspaceAgentAccessLevel,
  type WorkspaceAiApprovalMode,
} from 'platejs/agent/policy';
import {
  computeNextCronRunMs,
  type ScheduledAiTask,
  type WorkspaceContextPage,
} from 'platejs/agent/runs';

export const APPROVAL_MODE_LABELS: Readonly<
  Record<WorkspaceAiApprovalMode, string>
> = {
  'always-ask': 'Always ask',
  auto: 'Auto',
  'review-for-me': 'Review for me',
};

export const ACCESS_LABELS: Readonly<
  Record<WorkspaceAgentAccessLevel, string>
> = {
  edit: 'Edit',
  none: 'No access',
  read: 'Read',
  suggest: 'Suggest',
};

export const GRANTOR_POLICY_LABELS: Readonly<
  Record<AgentGrantorPolicy, string>
> = {
  disabled: 'Disabled',
  'editors-and-owners': 'Editors and owners',
  'owners-only': 'Owners only',
  'workspace-members': 'Workspace members',
};

/** Everything needed to answer "what can the workspace agent do on this page?". */
export interface WorkspaceAiAccessModel {
  readonly agentId: string;
  readonly grants: readonly PageAgentGrant[];
  readonly nowMs: number;
  readonly settingsByPage: Readonly<Record<string, PageAgentAccessSettings>>;
  readonly spaceId: string;
}

export interface WorkspaceAiPolicy {
  readonly disableAutoMode?: boolean;
  readonly maxApprovalMode?: WorkspaceAiApprovalMode;
}

export function findActivePageGrant(
  access: WorkspaceAiAccessModel,
  pageId: string
): PageAgentGrant | null {
  let latest: PageAgentGrant | null = null;

  for (const grant of access.grants) {
    if (
      grant.pageId !== pageId ||
      grant.agentId !== access.agentId ||
      grant.revokedAtMs !== undefined
    ) {
      continue;
    }
    if (!latest || grant.createdAtMs >= latest.createdAtMs) latest = grant;
  }

  return latest;
}

export function resolveWorkspaceAgentAccess(
  access: WorkspaceAiAccessModel,
  pageId: string
): WorkspaceAgentAccessLevel {
  const settings = access.settingsByPage[pageId];

  if (!settings) return 'none';

  return resolveEffectivePageAgentAccess({
    expectedAgentId: access.agentId,
    expectedSpaceId: access.spaceId,
    grant: findActivePageGrant(access, pageId),
    nowMs: access.nowMs,
    settings,
  }).access;
}

export function resolveWorkspaceApproval(
  access: WorkspaceAiAccessModel,
  pageId: string,
  requestedMode: WorkspaceAiApprovalMode,
  policy?: WorkspaceAiPolicy
): EffectiveApprovalResolution {
  return resolveEffectiveApprovalMode({
    disableAutoMode: policy?.disableAutoMode,
    maxApprovalMode: policy?.maxApprovalMode,
    pageAccess: resolveWorkspaceAgentAccess(access, pageId),
    requestedMode,
  });
}

export type WorkspaceAiCapabilityLabel =
  | 'Direct edit'
  | 'No access'
  | 'Read-only'
  | 'Suggest';

export function describeApproval(resolution: EffectiveApprovalResolution): {
  label: WorkspaceAiCapabilityLabel;
  reason?: string;
} {
  if (!resolution.allowed) {
    return { label: 'No access', reason: resolution.reason };
  }
  if (resolution.capability === 'read-only') {
    return { label: 'Read-only', reason: resolution.reason };
  }

  return {
    label: resolution.editorAccess === 'edit' ? 'Direct edit' : 'Suggest',
    reason: resolution.reason,
  };
}

export const CAPABILITY_TONE: Readonly<
  Record<WorkspaceAiCapabilityLabel, string>
> = {
  'Direct edit':
    'border-emerald-700 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/75 dark:text-emerald-300',
  'No access': 'border-input bg-muted text-muted-foreground',
  'Read-only': 'border-input bg-muted text-muted-foreground',
  Suggest: 'border-input bg-muted text-foreground',
};

export function formatUtcRun(ms: number | null): string {
  if (ms === null) return 'Not scheduled';

  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Zero-JS snapshot of the workspace AI companion. It renders titles and policy
 * only, never page bodies, and drops pages the agent cannot read.
 */
export function WorkspaceAiDrawerStatic({
  access,
  activePageId,
  approvalMode,
  className,
  entityLabel = 'page',
  instructionPageIds,
  pages,
  policy,
  skillPageIds,
  tasks,
}: {
  access: WorkspaceAiAccessModel;
  activePageId: string | null;
  approvalMode: WorkspaceAiApprovalMode;
  className?: string;
  entityLabel?: 'document' | 'page';
  instructionPageIds: readonly string[];
  pages: readonly WorkspaceContextPage[];
  policy?: WorkspaceAiPolicy;
  skillPageIds: readonly string[];
  tasks: readonly ScheduledAiTask[];
}) {
  const visibleTitle = (pageId: string) => {
    if (resolveWorkspaceAgentAccess(access, pageId) === 'none') return null;

    return pages.find((page) => page.pageId === pageId)?.title ?? null;
  };
  const activePage = activePageId
    ? pages.find((page) => page.pageId === activePageId)
    : undefined;
  const capability = activePageId
    ? describeApproval(
        resolveWorkspaceApproval(access, activePageId, approvalMode, policy)
      )
    : null;
  const instructionTitles = instructionPageIds.flatMap(
    (id) => visibleTitle(id) ?? []
  );
  const skillTitles = skillPageIds.flatMap((id) => visibleTitle(id) ?? []);
  const visibleTasks = tasks.filter((task) => visibleTitle(task.targetPageId));
  const settings = activePageId
    ? access.settingsByPage[activePageId]
    : undefined;
  const activeGrants = activePageId
    ? access.grants.filter(
        (grant) =>
          grant.pageId === activePageId &&
          grant.revokedAtMs === undefined &&
          grant.expiresAtMs > access.nowMs
      ).length
    : 0;

  return (
    <aside
      aria-label="Workspace AI summary"
      className={cn(
        'flex w-full max-w-sm flex-col gap-4 rounded-xl border bg-background p-4 text-sm',
        className
      )}
      data-workspace-ai-drawer-static=""
    >
      <header className="flex items-center justify-between gap-2">
        <span className="font-semibold">Workspace AI</span>
        <span className="text-xs text-muted-foreground">
          {APPROVAL_MODE_LABELS[approvalMode]}
        </span>
      </header>

      {activePage && capability ? (
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center rounded-md border bg-muted/60 px-2 py-0.5 text-xs font-medium"
            data-workspace-ai-active-chip=""
          >
            Active {entityLabel}: {activePage.title}
          </span>
          <span
            className={cn(
              'rounded-md border px-1.5 py-0.5 text-xs font-medium',
              CAPABILITY_TONE[capability.label]
            )}
            title={capability.reason}
          >
            {capability.label}
          </span>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No {entityLabel} attached.
        </p>
      )}

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Instructions</dt>
        <dd>{instructionTitles.join(', ') || 'None'}</dd>
        <dt className="text-muted-foreground">Skills</dt>
        <dd>{skillTitles.join(', ') || 'None'}</dd>
        {settings && (
          <>
            <dt className="text-muted-foreground">Who can grant</dt>
            <dd>{GRANTOR_POLICY_LABELS[settings.grantorPolicy]}</dd>
            <dt className="text-muted-foreground">Max access</dt>
            <dd>{ACCESS_LABELS[settings.maxAccess]}</dd>
            <dt className="text-muted-foreground">Scheduled runs</dt>
            <dd>{settings.allowScheduledRuns ? 'Allowed' : 'Off'}</dd>
            <dt className="text-muted-foreground">Active grants</dt>
            <dd>{activeGrants}</dd>
          </>
        )}
      </dl>

      {visibleTasks.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Scheduled tasks
          </h3>
          <ul className="flex flex-col gap-1.5">
            {visibleTasks.map((task) => (
              <li
                className="rounded-lg border px-2.5 py-2"
                data-workspace-ai-task={task.taskId}
                key={task.taskId}
              >
                <div className="font-medium">{task.title}</div>
                <div className="text-xs text-muted-foreground">
                  <code>{task.cron}</code> · next{' '}
                  {formatUtcRun(computeNextCronRunMs(task.cron, access.nowMs))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
