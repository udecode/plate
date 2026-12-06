import { cn } from 'cn';
import {
  CalendarIcon,
  Link2Icon,
  LockIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import type * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type AgentConnectorManifest,
  type AgentSkillSpec,
  type OrgAutomationManagedPolicy,
  type ScheduledAgentTaskSpec,
  type ToolGovernanceDecision,
  type ToolRiskLevel,
  AUTOMATION_CRON_PRESETS,
  detectSkillInstructionDrift,
} from '@/registry/lib/agent-automation-engine';

export const AUTOMATION_RISK_LABELS: Readonly<Record<ToolRiskLevel, string>> = {
  destructive: 'Destructive',
  'external-send': 'External send',
  read: 'Read',
  write: 'Write',
};

export const AUTOMATION_RISK_CLASSES: Readonly<Record<ToolRiskLevel, string>> =
  {
    destructive: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
    'external-send':
      'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
    read: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
    write: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  };

export const AUTOMATION_RULE_LABELS: Readonly<
  Record<ToolGovernanceDecision, string>
> = {
  'always-ask': 'Always ask',
  auto: 'Auto',
  deny: 'Deny',
};

/** Formats a UTC timestamp the same way on the server and the client. */
export function formatAutomationUtc(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return 'Not scheduled';
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function shortAutomationDigest(digest: string): string {
  return digest.slice(0, 12);
}

export function describeAutomationCron(cron: string): string {
  return (
    AUTOMATION_CRON_PRESETS.find((preset) => preset.cron === cron)?.label ??
    'Custom UTC schedule'
  );
}

export function AutomationRiskPill({
  className,
  risk,
}: Readonly<{ className?: string; risk: ToolRiskLevel }>) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-xs leading-none font-medium',
        AUTOMATION_RISK_CLASSES[risk],
        className
      )}
      data-risk={risk}
      data-slot="automation-risk-pill"
    >
      {AUTOMATION_RISK_LABELS[risk]}
    </span>
  );
}

export function OrgPolicyLockBadge({
  children = 'Org policy',
  className,
  title,
}: Readonly<{
  children?: React.ReactNode;
  className?: string;
  title?: string;
}>) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-300 bg-violet-50 px-1.5 py-0.5 text-xs leading-none font-medium text-violet-800 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200',
        className
      )}
      data-slot="org-policy-lock"
      title={title}
    >
      <LockIcon aria-hidden className="size-3" />
      {children}
    </span>
  );
}

function SummarySection({
  children,
  icon,
  title,
}: Readonly<{
  children: React.ReactNode;
  icon: React.ReactNode;
  title: string;
}>) {
  return (
    <section
      className="flex flex-col gap-2"
      data-slot="automation-summary-section"
    >
      <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {icon}
        {title}
      </h3>
      <ul className="flex flex-col gap-1.5">{children}</ul>
    </section>
  );
}

/**
 * Server-safe summary of configured skills, connectors, scheduled tasks and
 * Org Managed Policy locks. Renders with no client JavaScript.
 */
export function AgentAutomationsSummaryStatic({
  className,
  connectors,
  orgPolicy,
  skills,
  tasks,
}: Readonly<{
  className?: string;
  connectors: readonly AgentConnectorManifest[];
  orgPolicy: OrgAutomationManagedPolicy;
  skills: readonly AgentSkillSpec[];
  tasks: readonly ScheduledAgentTaskSpec[];
}>) {
  const locks: ReadonlyArray<
    Readonly<{ key: string; rule: ToolGovernanceDecision; target: string }>
  > = [
    ...Object.entries(orgPolicy.toolOverrides ?? {}).map(([target, rule]) => ({
      key: `tool:${target}`,
      rule,
      target,
    })),
    ...Object.entries(orgPolicy.connectorOverrides ?? {}).map(
      ([target, rule]) => ({ key: `connector:${target}`, rule, target })
    ),
    ...(orgPolicy.deniedConnectors ?? []).map((target) => ({
      key: `denied:${target}`,
      rule: 'deny' as const,
      target,
    })),
  ];

  return (
    <div
      className={cn(
        'grid gap-4 rounded-lg border bg-card p-4 text-sm text-card-foreground sm:grid-cols-2',
        className
      )}
      data-slot="agent-automations-summary"
    >
      <SummarySection
        icon={<PlateAiIcon aria-hidden className="size-3.5" />}
        title="Skills"
      >
        {skills.map((skill) => (
          <li key={skill.id} className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{skill.label}</span>
            <code className="rounded bg-muted px-1 text-xs">${skill.name}</code>
            <span className="text-xs text-muted-foreground capitalize">
              {skill.status} · rev {skill.revision} ·{' '}
              {shortAutomationDigest(skill.instructionDigestSha256)}
            </span>
          </li>
        ))}
      </SummarySection>

      <SummarySection
        icon={<Link2Icon aria-hidden className="size-3.5" />}
        title="Connectors"
      >
        {connectors.map((connector) => (
          <li
            key={connector.connectorId}
            className="flex flex-wrap items-center gap-1.5"
            data-state={connector.status}
          >
            <span className="font-medium">{connector.label}</span>
            <span className="text-xs text-muted-foreground">
              {connector.status} · {connector.allowedHosts.join(', ')} ·{' '}
              {connector.tools.length} tools
            </span>
          </li>
        ))}
      </SummarySection>

      <SummarySection
        icon={<CalendarIcon aria-hidden className="size-3.5" />}
        title="Scheduled tasks"
      >
        {tasks.map((task) => {
          const skill = skills.find((item) => item.id === task.skillId);
          const drifted = skill
            ? detectSkillInstructionDrift(task.pinnedSkillDigestSha256, skill)
                .drifted
            : true;

          return (
            <li
              key={task.id}
              className="flex flex-col gap-0.5"
              data-state={task.enabled ? 'active' : 'paused'}
            >
              <span className="font-medium">{task.name}</span>
              <span className="text-xs text-muted-foreground">
                <code>{task.cron}</code> · {describeAutomationCron(task.cron)} ·{' '}
                {task.executionMode === 'auto' ? 'Auto' : 'Manual'} · next{' '}
                {formatAutomationUtc(task.nextRunAtMs)}
              </span>
              {drifted && (
                <span className="text-xs font-medium text-red-700 dark:text-red-300">
                  Skill drifted from pinned digest. Runs are refused.
                </span>
              )}
            </li>
          );
        })}
      </SummarySection>

      <SummarySection
        icon={<ShieldCheckIcon aria-hidden className="size-3.5" />}
        title={`Org policy ${orgPolicy.policyVersion}`}
      >
        <li className="text-xs text-muted-foreground">
          Max mode {orgPolicy.maxExecutionMode === 'auto' ? 'Auto' : 'Manual'}
          {orgPolicy.requireHumanApprovalForExternalSend &&
            ' · external sends need approval'}
          {orgPolicy.requireHumanApprovalForDestructive &&
            ' · destructive tools need approval'}
        </li>
        {locks.map(({ key, rule, target }) => (
          <li key={key} className="flex flex-wrap items-center gap-1.5">
            <OrgPolicyLockBadge>
              {AUTOMATION_RULE_LABELS[rule]}
            </OrgPolicyLockBadge>
            <code className="text-xs">{target}</code>
          </li>
        ))}
      </SummarySection>
    </div>
  );
}
