import {
  type AgentConnectorManifest,
  type AgentSkillSpec,
  type AutomationExecutionMode,
  type AutomationManagedWorkspaceBridge,
  type AutomationPolicyOverride,
  automationSha256HexSync,
  BUILT_IN_TOOL_RISK_CATALOG,
  DECISION_BY_SEVERITY,
  isValidAutomationIdentifier,
  MAX_AUTOMATION_JSON_DEPTH,
  type OrgAutomationManagedPolicy,
  PROTOTYPE_KEYS,
  SECRET_KEY_TOKENS,
  SECRET_VALUE_PATTERNS,
  SEVERITY_BY_DECISION,
  type ToolArgumentDiffEntry,
  type ToolArgumentSecretFinding,
  type ToolGovernanceDecision,
  type ToolGovernanceEvaluation,
  type ToolGovernanceSource,
} from './automations-01';
import { classifyServerToolRisk } from './automations-02';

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

function isSecretKeyName(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
  return SECRET_KEY_TOKENS.some((token) => normalized.includes(token));
}

function detectSecretValueKind(
  value: string
): ToolArgumentSecretFinding['kind'] | null {
  for (const entry of SECRET_VALUE_PATTERNS) {
    if (entry.pattern.test(value)) return entry.kind;
  }
  return null;
}

function formatRedactedToken(raw: string): string {
  const digest = automationSha256HexSync(raw).slice(0, 8);
  return `[REDACTED len=${raw.length} sha256=${digest}]`;
}

/** Scans proposed tool arguments for bearer tokens, API keys, and private key material. */
export function detectSecretsInToolArguments(args: unknown): Readonly<{
  findings: readonly ToolArgumentSecretFinding[];
  hasSecrets: boolean;
}> {
  const findings: ToolArgumentSecretFinding[] = [];
  const walk = (node: unknown, path: string, depth: number) => {
    if (
      depth > MAX_AUTOMATION_JSON_DEPTH ||
      node === null ||
      node === undefined
    ) {
      return;
    }
    if (typeof node === 'string') {
      const kind = detectSecretValueKind(node);
      if (kind) findings.push({ kind, path: path || '$' });
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = path ? `${path}.${k}` : k;
        if (
          isSecretKeyName(k) &&
          v !== null &&
          v !== undefined &&
          (typeof v === 'string'
            ? v.length > 0
            : Array.isArray(v)
              ? v.length > 0
              : true)
        ) {
          findings.push({ kind: 'secret-key-name', path: nextPath });
        } else {
          walk(v, nextPath, depth + 1);
        }
      }
    }
  };
  walk(args, '', 0);
  return { findings, hasSecrets: findings.length > 0 };
}

/** Redacts secret-bearing values in tool arguments before rendering human approval previews. */
export function scrubSensitiveToolArguments(
  args: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  const scrub = (node: unknown, depth: number): unknown => {
    if (depth > MAX_AUTOMATION_JSON_DEPTH) return '[TRUNCATED]';
    if (
      node === null ||
      node === undefined ||
      typeof node === 'boolean' ||
      typeof node === 'number'
    ) {
      return node;
    }
    if (typeof node === 'string') {
      const kind = detectSecretValueKind(node);
      return kind ? formatRedactedToken(node) : node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => scrub(item, depth + 1));
    }
    if (typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node).sort()) {
        if (PROTOTYPE_KEYS.has(key)) continue;
        const val = (node as Record<string, unknown>)[key];
        if (isSecretKeyName(key) && val !== null && val !== undefined) {
          const text = typeof val === 'string' ? val : JSON.stringify(val);
          out[key] = formatRedactedToken(text ?? '');
        } else {
          out[key] = scrub(val, depth + 1);
        }
      }
      return out;
    }
    return '[UNSUPPORTED]';
  };
  return scrub(args, 0) as Readonly<Record<string, unknown>>;
}

function flattenScrubbedArgs(
  value: Readonly<Record<string, unknown>>,
  prefix = '',
  depth = 0
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  if (depth > MAX_AUTOMATION_JSON_DEPTH) {
    out[prefix || '$'] = '[TRUNCATED]';
    return out;
  }
  for (const key of Object.keys(value).sort()) {
    const path = prefix ? `${prefix}.${key}` : key;
    const item = value[key];
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const nested = flattenScrubbedArgs(
        item as Readonly<Record<string, unknown>>,
        path,
        depth + 1
      );
      for (const [nk, nv] of Object.entries(nested)) {
        out[nk] = nv;
      }
    } else {
      out[path] = typeof item === 'string' ? item : JSON.stringify(item);
    }
  }
  return out;
}

/** Builds a secret-scrubbed field diff between baseline and proposed tool arguments. */
export function computeToolArgumentDiff(
  baselineArgs: Readonly<Record<string, unknown>> | null | undefined,
  proposedArgs: Readonly<Record<string, unknown>>
): readonly ToolArgumentDiffEntry[] {
  const beforeFlat = baselineArgs
    ? flattenScrubbedArgs(scrubSensitiveToolArguments(baselineArgs))
    : {};
  const afterFlat = flattenScrubbedArgs(
    scrubSensitiveToolArguments(proposedArgs)
  );
  const keys = [
    ...new Set([...Object.keys(beforeFlat), ...Object.keys(afterFlat)]),
  ].sort();
  const entries: ToolArgumentDiffEntry[] = [];
  for (const path of keys) {
    const hasBefore = Object.hasOwn(beforeFlat, path);
    const hasAfter = Object.hasOwn(afterFlat, path);
    if (!hasBefore && hasAfter) {
      entries.push({ after: afterFlat[path], change: 'added', path });
    } else if (hasBefore && !hasAfter) {
      entries.push({ before: beforeFlat[path], change: 'removed', path });
    } else if (beforeFlat[path] !== afterFlat[path]) {
      entries.push({
        after: afterFlat[path],
        before: beforeFlat[path],
        change: 'changed',
        path,
      });
    }
  }
  return entries;
}

export function parseCronField(
  field: string,
  min: number,
  max: number,
  normalizeSevenToZero = false
):
  | Readonly<{ ok: true; restricted: boolean; values: readonly number[] }>
  | Readonly<{ ok: false }> {
  const trimmed = field.trim();
  if (!trimmed) return { ok: false };
  const restricted = trimmed !== '*' && !trimmed.startsWith('*/');
  const set = new Set<number>();
  const parts = trimmed.split(',');
  for (const part of parts) {
    if (!part) return { ok: false };
    const slashParts = part.split('/');
    if (slashParts.length > 2) return { ok: false };
    const [rangePart] = slashParts;
    const step = slashParts.length === 2 ? Number(slashParts[1]) : 1;
    if (!Number.isInteger(step) || step < 1) return { ok: false };

    let start = min;
    let end = max;
    if (rangePart !== '*') {
      const dashParts = rangePart.split('-');
      if (dashParts.length === 1) {
        if (!/^\d+$/.test(dashParts[0])) return { ok: false };
        start = Number(dashParts[0]);
        end = slashParts.length === 2 ? max : start;
      } else if (dashParts.length === 2) {
        if (!/^\d+$/.test(dashParts[0]) || !/^\d+$/.test(dashParts[1])) {
          return { ok: false };
        }
        start = Number(dashParts[0]);
        end = Number(dashParts[1]);
      } else {
        return { ok: false };
      }
      if (start < min || end > max || start > end) return { ok: false };
    }
    for (let v = start; v <= end; v += step) {
      set.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }
  if (set.size === 0) return { ok: false };
  return {
    ok: true,
    restricted,
    values: [...set].sort((a, b) => a - b),
  };
}
