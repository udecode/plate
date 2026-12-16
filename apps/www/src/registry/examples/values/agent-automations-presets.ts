import {
  type AgentConnectorManifest,
  type AgentSkillSpec,
  type OrgAutomationManagedPolicy,
  type ScheduledAgentTaskSpec,
  computeConnectorManifestDigestSha256,
  computeNextAutomationRunMs,
  computeSkillInstructionDigestSha256,
  parseAutomationCron,
} from 'platejs/ai/automations';

function nextScheduledRunMs(cron: string, nowMs: number): number | undefined {
  const parsed = parseAutomationCron(cron);
  return parsed.ok
    ? (computeNextAutomationRunMs(parsed.cron, nowMs) ?? undefined)
    : undefined;
}

export function createDemoOrgAutomationPolicy(): OrgAutomationManagedPolicy {
  return {
    allowedConnectors: ['github-main', 'slack-ops', 'mcp-analytics'],
    allowedMcpHosts: ['mcp.acme.example'],
    allowUnattendedTasks: true,
    connectorOverrides: {
      'slack-ops': 'always-ask',
    },
    maxExecutionMode: 'auto',
    maxRunsPerTenantPerDay: 50,
    minCronIntervalMinutes: 5,
    policyVersion: 'org-policy-v1',
    requireHumanApprovalForDestructive: true,
    requireHumanApprovalForExternalSend: true,
    requireSkillApprovalForUnattended: true,
    requireSoDForSkillApproval: true,
    toolOverrides: {
      'github.merge_pr': 'deny',
      'slack.post_message': 'always-ask',
    },
  };
}

export function createDemoAutomationFixtures(
  nowMs: number = Date.now()
): Readonly<{
  connectors: readonly AgentConnectorManifest[];
  orgPolicy: OrgAutomationManagedPolicy;
  skills: readonly AgentSkillSpec[];
  tasks: readonly ScheduledAgentTaskSpec[];
}> {
  const orgPolicy = createDemoOrgAutomationPolicy();

  const githubBase = {
    allowedHosts: ['api.github.com'],
    authKind: 'oauth2' as const,
    connectorId: 'github-main',
    credentialRevision: 1,
    endpointOrigin: 'https://api.github.com',
    grantedScopes: ['repo:read'],
    kind: 'github' as const,
    label: 'GitHub',
    providerAccountId: 'github:acme-org',
    requiredScopes: ['repo:read'],
    status: 'connected' as const,
    tools: [
      {
        defaultDecision: 'auto' as const,
        description: 'List open pull requests and review status.',
        label: 'List Pull Requests',
        name: 'github.list_prs',
        requiredScopes: ['repo:read'],
        risk: 'read' as const,
      },
      {
        defaultDecision: 'always-ask' as const,
        description: 'Post a review comment on a pull request.',
        label: 'Comment on PR',
        name: 'github.create_comment',
        requiredScopes: ['repo:read', 'pull_requests:write'],
        risk: 'write' as const,
      },
      {
        defaultDecision: 'deny' as const,
        description: 'Merge a pull request into the base branch.',
        label: 'Merge Pull Request',
        name: 'github.merge_pr',
        requiredScopes: ['repo:read', 'pull_requests:write'],
        risk: 'destructive' as const,
      },
    ],
  };

  const slackBase = {
    allowedHosts: ['slack.com'],
    authKind: 'oauth2' as const,
    connectorId: 'slack-ops',
    credentialRevision: 1,
    endpointOrigin: 'https://slack.com',
    grantedScopes: ['channels:read', 'chat:write'],
    kind: 'slack' as const,
    label: 'Slack',
    providerAccountId: 'slack:T04ACME',
    requiredScopes: ['channels:read', 'chat:write'],
    status: 'connected' as const,
    tools: [
      {
        defaultDecision: 'auto' as const,
        description: 'Read recent messages in a channel thread.',
        label: 'Read Thread',
        name: 'slack.read_thread',
        requiredScopes: ['channels:read'],
        risk: 'read' as const,
      },
      {
        defaultDecision: 'always-ask' as const,
        description: 'Post a release digest to a Slack channel.',
        label: 'Post Channel Message',
        name: 'slack.post_message',
        requiredScopes: ['chat:write'],
        risk: 'external-send' as const,
      },
    ],
  };

  const mcpBase = {
    allowedHosts: ['mcp.acme.example'],
    authKind: 'bearer-mcp' as const,
    connectorId: 'mcp-analytics',
    credentialRevision: 1,
    endpointOrigin: 'https://mcp.acme.example',
    grantedScopes: ['metrics:read'],
    kind: 'mcp-http' as const,
    label: 'Metrics MCP',
    providerAccountId: 'mcp:acme-metrics',
    requiredScopes: ['metrics:read'],
    status: 'connected' as const,
    tools: [
      {
        defaultDecision: 'always-ask' as const,
        description: 'Query KPI metrics via Streamable HTTP MCP.',
        label: 'Query KPI Metrics',
        name: 'mcp.query_metrics',
        requiredScopes: ['metrics:read'],
        risk: 'external-send' as const,
      },
    ],
  };

  const githubConnector: AgentConnectorManifest = {
    ...githubBase,
    manifestDigestSha256: computeConnectorManifestDigestSha256(githubBase),
  };
  const slackConnector: AgentConnectorManifest = {
    ...slackBase,
    manifestDigestSha256: computeConnectorManifestDigestSha256(slackBase),
  };
  const mcpConnector: AgentConnectorManifest = {
    ...mcpBase,
    manifestDigestSha256: computeConnectorManifestDigestSha256(mcpBase),
  };
  const connectors: AgentConnectorManifest[] = [
    githubConnector,
    slackConnector,
    mcpConnector,
  ];

  const releaseDigestSkillBase = {
    allowedTools: [
      'artifact.propose_diff',
      'github.list_prs',
      'slack.post_message',
    ],
    approvalOverrides: { 'slack.post_message': 'always-ask' as const },
    approvedAtMs: 1_765_000_000_000,
    approvedBy: 'user:reviewer',
    contributorIds: ['user:alex'],
    createdBy: 'user:alex',
    description:
      'Summarizes merged PRs into a tracked Plate release brief and drafts a Slack update.',
    group: 'Automations',
    id: 'skill_release_digest',
    instructions:
      'Collect merged pull requests since the last release, propose a tracked section update in the Release Brief artifact, and queue a #releases Slack post for human approval.',
    keywords: ['release', 'pr', 'slack', 'digest'],
    label: 'Release Digest',
    name: 'release-digest',
    requiredConnectors: ['github-main', 'slack-ops'],
    revision: 1,
    status: 'approved' as const,
    template:
      'Summarize this week’s merged PRs into the Release Brief and draft the #releases announcement.',
  };

  const kpiCheckSkillBase = {
    allowedTools: ['artifact.propose_diff', 'mcp.query_metrics'],
    approvedAtMs: 1_765_000_000_000,
    approvedBy: 'user:reviewer',
    contributorIds: ['user:alex'],
    createdBy: 'user:alex',
    description:
      'Pulls weekly KPI numbers from Metrics MCP and proposes a table update.',
    group: 'Automations',
    id: 'skill_kpi_brief',
    instructions:
      'Query weekly activation and retention KPIs via Metrics MCP and propose tracked updates into the KPI Review artifact.',
    keywords: ['kpi', 'metrics', 'mcp'],
    label: 'KPI Brief',
    name: 'kpi-brief',
    requiredConnectors: ['mcp-analytics'],
    revision: 1,
    status: 'approved' as const,
    template:
      'Pull weekly KPI metrics via Metrics MCP and update the scorecard.',
  };

  const releaseDigestSkill: AgentSkillSpec = {
    ...releaseDigestSkillBase,
    instructionDigestSha256: computeSkillInstructionDigestSha256(
      releaseDigestSkillBase
    ),
  };
  const kpiCheckSkill: AgentSkillSpec = {
    ...kpiCheckSkillBase,
    instructionDigestSha256:
      computeSkillInstructionDigestSha256(kpiCheckSkillBase),
  };
  const skills: AgentSkillSpec[] = [releaseDigestSkill, kpiCheckSkill];

  const tasks: ScheduledAgentTaskSpec[] = [
    {
      approvalOverrides: { 'slack.post_message': 'always-ask' },
      connectorIds: ['github-main', 'slack-ops'],
      createdBy: 'user:alex',
      cron: '0 9 * * 1-5',
      enabled: true,
      executionMode: 'auto',
      id: 'task_release_digest',
      instructions:
        'Draft the daily release brief and pause before posting to #releases.',
      name: 'Daily Release Brief',
      nextRunAtMs: nextScheduledRunMs('0 9 * * 1-5', nowMs),
      pinnedConnectorDigests: {
        'github-main': githubConnector.manifestDigestSha256,
        'slack-ops': slackConnector.manifestDigestSha256,
      },
      pinnedSkillDigestSha256: releaseDigestSkill.instructionDigestSha256,
      revision: 1,
      skillId: releaseDigestSkill.id,
      spaceId: 'workspace-default',
      targetDocId: 'release-brief',
      tenantId: 'tenant_demo',
    },
    {
      connectorIds: ['mcp-analytics'],
      createdBy: 'user:alex',
      cron: '0 10 * * 1',
      enabled: true,
      executionMode: 'manual',
      id: 'task_weekly_kpi',
      instructions: 'Refresh the weekly KPI scorecard from Metrics MCP.',
      name: 'Weekly KPI Scorecard',
      nextRunAtMs: nextScheduledRunMs('0 10 * * 1', nowMs),
      pinnedConnectorDigests: {
        'mcp-analytics': mcpConnector.manifestDigestSha256,
      },
      pinnedSkillDigestSha256: kpiCheckSkill.instructionDigestSha256,
      revision: 1,
      skillId: kpiCheckSkill.id,
      spaceId: 'workspace-default',
      targetDocId: 'release-brief',
      tenantId: 'tenant_demo',
    },
  ];

  return { connectors, orgPolicy, skills, tasks };
}
