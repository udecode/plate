import { sha256HexSync } from '../../internal/edge-crypto';

/** Controls whether scheduled agent runs execute automatically or wait for manual triggers. */
export type AutomationExecutionMode = 'auto' | 'manual';

/** Policy decision controlling whether an agent tool runs automatically, pauses for human approval, or is denied. */
export type ToolGovernanceDecision = 'always-ask' | 'auto' | 'deny';

/** Server-side risk tier assigned to an automation tool call for approval floor enforcement. */
export type ToolRiskLevel = 'destructive' | 'external-send' | 'read' | 'write';

/** Supported external integration adapter families for agent automations. */
export type ConnectorAdapterKind = 'github' | 'mcp-http' | 'slack';

/** Connection lifecycle state determining whether an OAuth or MCP connector may execute. */
export type ConnectorConnectionStatus = 'connected' | 'expired' | 'revoked';

/** Review lifecycle state of a reusable automation skill definition. */
export type AgentSkillStatus = 'approved' | 'archived' | 'draft';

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

/** Lifecycle state of a paused tool call awaiting single-use human review. */
export type PendingApprovalStatus =
  | 'approved'
  | 'consumed'
  | 'denied'
  | 'expired'
  | 'pending';

/** Workspace role used to evaluate approval authority and separation of duties. */
export type AutomationPrincipalRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

/** Prompt-editor skill descriptor projected from an approved automation skill. */
export type CompiledPromptSkill = Readonly<{
  description?: string;
  group?: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  template?: string;
}>;

/** Versioned automation skill specification binding instructions, allowed tools, and required connectors. */
export type AgentSkillSpec = Readonly<{
  allowedTools: readonly string[];
  approvalOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  approvedAtMs?: number;
  approvedBy?: string;
  contributorIds: readonly string[];
  createdBy: string;
  description?: string;
  group?: string;
  id: string;
  instructionDigestSha256: string;
  instructions: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  requiredConnectors: readonly string[];
  revision: number;
  status: AgentSkillStatus;
  template?: string;
}>;

/** Individual callable tool exposed by a connector manifest with its scope and risk metadata. */
export type ConnectorToolDefinition = Readonly<{
  defaultDecision: ToolGovernanceDecision;
  description?: string;
  label: string;
  name: string;
  requiredScopes: readonly string[];
  risk: ToolRiskLevel;
}>;

/** Signed external connector declaration pinning endpoint origin, allowed hosts, scopes, and tool catalog. */
export type AgentConnectorManifest = Readonly<{
  allowedHosts: readonly string[];
  authKind: 'bearer-mcp' | 'oauth2';
  connectorId: string;
  credentialRevision: number;
  endpointOrigin: string;
  grantedScopes: readonly string[];
  kind: ConnectorAdapterKind;
  label: string;
  manifestDigestSha256: string;
  providerAccountId: string;
  requiredScopes: readonly string[];
  status: ConnectorConnectionStatus;
  tools: readonly ConnectorToolDefinition[];
}>;

/** Managed workspace policy ceiling intersected with automation egress and MCP allowlists. */
export type AutomationManagedWorkspaceBridge = Readonly<{
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  allowManagedMcpServersOnly?: boolean;
  askTools?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  maxRuntimeMode?:
    | 'approval-required'
    | 'auto'
    | 'auto-accept-edits'
    | 'full-access'
    | 'propose-only'
    | 'read-only';
}>;

/** Organization-wide non-loosening governance ceilings for connectors, schedules, and tool approvals. */
export type OrgAutomationManagedPolicy = Readonly<{
  allowedConnectors?: readonly string[];
  allowedMcpHosts?: readonly string[];
  allowUnattendedTasks: boolean;
  connectorOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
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
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

/** Workspace or task policy override validated to only tighten organization ceilings. */
export type AutomationPolicyOverride = Readonly<{
  connectorOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  executionMode?: AutomationExecutionMode;
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

/** Policy layer that produced the winning decision for a tool call evaluation. */
export type ToolGovernanceSource =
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

/** Fail-closed result of evaluating a tool call against org policy, skill, connector, and risk floors. */
export type ToolGovernanceEvaluation = Readonly<{
  decision: 'allow' | 'deny' | 'pause-for-approval';
  effectiveExecutionMode: AutomationExecutionMode;
  effectiveRisk: ToolRiskLevel;
  effectiveRule: ToolGovernanceDecision;
  enforcedBy: ToolGovernanceSource;
  nonLooseningClamped: boolean;
  reason: string;
}>;

/** Detected credential or secret token found inside proposed tool arguments before approval. */
export type ToolArgumentSecretFinding = Readonly<{
  kind:
    | 'aws-access-key'
    | 'bearer-or-basic-header'
    | 'github-token'
    | 'jwt'
    | 'openai-or-api-key'
    | 'private-key-pem'
    | 'secret-key-name'
    | 'slack-token';
  path: string;
}>;

/** Field-level change between baseline and proposed tool arguments shown on approval cards. */
export type ToolArgumentDiffEntry = Readonly<{
  after?: string;
  before?: string;
  change: 'added' | 'changed' | 'removed';
  path: string;
}>;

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

/** Stored approval record binding a paused run to its canonical argument digest and scrubbed diff. */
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

/** Maximum nesting depth allowed when canonicalizing automation payloads. */
export const MAX_AUTOMATION_JSON_DEPTH = 16;

/** Maximum total object keys permitted in a canonicalized automation payload. */
export const MAX_AUTOMATION_JSON_KEYS = 256;

/** Maximum UTF-8 byte size permitted for canonicalized automation payloads. */
export const MAX_AUTOMATION_JSON_BYTES = 65_536;

/** Maximum character length permitted for automation skill instruction bodies. */
export const MAX_SKILL_INSTRUCTIONS_CHARS = 16_384;

/** Maximum character length permitted for prompt skill template snippets. */
export const MAX_SKILL_TEMPLATE_CHARS = 8192;

/** Minimum interval in minutes enforced between consecutive scheduled task runs. */
export const DEFAULT_MIN_CRON_INTERVAL_MINUTES = 5;

/** Default daily execution cap applied per tenant when org policy omits a tighter ceiling. */
export const DEFAULT_MAX_RUNS_PER_TENANT_PER_DAY = 100;

/** Pinned HTTPS host allowlists for built-in GitHub and Slack connectors. */
export const BUILT_IN_CONNECTOR_DEFAULT_HOSTS: Readonly<
  Record<ConnectorAdapterKind, readonly string[]>
> = {
  github: ['api.github.com'],
  'mcp-http': [],
  slack: ['slack.com'],
};

/** Authoritative server-side risk classifications for built-in artifact and connector tools. */
export const BUILT_IN_TOOL_RISK_CATALOG: Readonly<
  Record<string, ToolRiskLevel>
> = {
  'artifact.propose_diff': 'write',
  'artifact.read': 'read',
  'github.create_comment': 'write',
  'github.create_issue': 'write',
  'github.delete_branch': 'destructive',
  'github.get_issue': 'read',
  'github.list_prs': 'read',
  'github.merge_pr': 'destructive',
  'slack.delete_message': 'destructive',
  'slack.list_channels': 'read',
  'slack.post_message': 'external-send',
  'slack.read_thread': 'read',
  'slack.send_dm': 'external-send',
};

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

const IDENTIFIER_RE = /^[a-z][a-z0-9._:-]{0,127}$/;

const SKILL_SLUG_RE = /^[a-z][a-z0-9-]{1,47}$/;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const AGENT_ACTOR_PREFIXES = [
  'agent:',
  'ai:',
  'automation:',
  'bot:',
  'cron:',
  'service:',
  'system:',
];

export const SEVERITY_BY_DECISION: Readonly<
  Record<ToolGovernanceDecision, number>
> = {
  'always-ask': 1,
  auto: 0,
  deny: 2,
};

export const DECISION_BY_SEVERITY: readonly ToolGovernanceDecision[] = [
  'auto',
  'always-ask',
  'deny',
];

export const SECRET_KEY_TOKENS = [
  'accesstoken',
  'apikey',
  'auth',
  'authorization',
  'bearer',
  'clientsecret',
  'cookie',
  'credential',
  'oauth',
  'passwd',
  'password',
  'privatekey',
  'refreshtoken',
  'secret',
  'token',
];

export const SECRET_VALUE_PATTERNS: ReadonlyArray<
  Readonly<{
    kind: ToolArgumentSecretFinding['kind'];
    pattern: RegExp;
  }>
> = [
  {
    kind: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { kind: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  {
    kind: 'openai-or-api-key',
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'private-key-pem', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    kind: 'bearer-or-basic-header',
    pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i,
  },
  {
    kind: 'jwt',
    pattern:
      /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
];

function utf8BytesStrict(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (i + 1 >= input.length) {
        throw new Error('lone-surrogate');
      }
      const next = input.charCodeAt(i + 1);
      if (next < 0xdc_00 || next > 0xdf_ff) {
        throw new Error('lone-surrogate');
      }
      i += 1;
      const cp = ((code - 0xd8_00) << 10) + (next - 0xdc_00) + 0x1_00_00;
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      throw new Error('lone-surrogate');
    } else if (code < 0x80) {
      out.push(code);
    } else if (code < 0x8_00) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

/** Checks whether a string contains unpaired UTF-16 surrogates that fail strict UTF-8 encoding. */
export function hasLoneSurrogate(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (i + 1 >= input.length) return true;
      const next = input.charCodeAt(i + 1);
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

/** Deterministic zero-dependency synchronous SHA-256 hex digest (unique name avoids barrel collisions). */
export function automationSha256HexSync(input: string): string {
  return sha256HexSync(utf8BytesStrict(input));
}

/** Validates safe automation entity identifiers while rejecting prototype keys and control characters. */
export function isValidAutomationIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return IDENTIFIER_RE.test(value);
}

/** Validates lowercase kebab-case skill slugs invoked from the prompt editor. */
export function isValidSkillSlug(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return SKILL_SLUG_RE.test(value);
}

/** Checks whether a value is a lowercase 64-character hexadecimal SHA-256 digest. */
export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

/** Verifies that an approval actor is a non-agent human principal. */
export function isHumanApproverActor(
  actor: unknown,
  options?: Readonly<{ isAgentFn?: (actor: string) => boolean }>
): boolean {
  if (typeof actor !== 'string') return false;
  const trimmed = actor.trim();
  if (trimmed.length === 0 || trimmed !== actor) return false;
  const lowered = trimmed.toLowerCase();
  if (
    lowered === 'agent' ||
    lowered === 'ai' ||
    lowered === 'system' ||
    lowered === 'cron'
  ) {
    return false;
  }
  for (const prefix of AGENT_ACTOR_PREFIXES) {
    if (lowered.startsWith(prefix)) return false;
  }
  if (options?.isAgentFn?.(trimmed)) return false;
  return true;
}

/** Result of strict JSON canonicalization with depth, key, byte, and surrogate checks. */
export type CanonicalJsonResult =
  | Readonly<{ canonicalJson: string; ok: true }>
  | Readonly<{
      code:
        | 'byte-limit-exceeded'
        | 'cycle-detected'
        | 'depth-exceeded'
        | 'invalid-number'
        | 'key-limit-exceeded'
        | 'lone-surrogate'
        | 'prototype-key'
        | 'unsupported-type';
      detail: string;
      ok: false;
    }>;

/** Produces deterministic key-sorted JSON while rejecting lone surrogates, prototype keys, and oversized payloads. */
export function canonicalAutomationJson(
  value: unknown,
  options?: Readonly<{
    maxBytes?: number;
    maxDepth?: number;
    maxKeys?: number;
  }>
): CanonicalJsonResult {
  const maxDepth = options?.maxDepth ?? MAX_AUTOMATION_JSON_DEPTH;
  const maxKeys = options?.maxKeys ?? MAX_AUTOMATION_JSON_KEYS;
  const maxBytes = options?.maxBytes ?? MAX_AUTOMATION_JSON_BYTES;
  let totalKeys = 0;
  const active = new Set<object>();

  const serialize = (node: unknown, depth: number): CanonicalJsonResult => {
    if (depth > maxDepth) {
      return {
        code: 'depth-exceeded',
        detail: `JSON depth exceeded maximum of ${maxDepth}.`,
        ok: false,
      };
    }
    if (node === null) {
      return { canonicalJson: 'null', ok: true };
    }
    if (typeof node === 'boolean') {
      return { canonicalJson: node ? 'true' : 'false', ok: true };
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        return {
          code: 'invalid-number',
          detail: 'Non-finite numbers (NaN/Infinity) are rejected.',
          ok: false,
        };
      }
      return {
        canonicalJson: Object.is(node, -0) ? '0' : JSON.stringify(node),
        ok: true,
      };
    }
    if (typeof node === 'string') {
      if (hasLoneSurrogate(node)) {
        return {
          code: 'lone-surrogate',
          detail: 'Unpaired UTF-16 surrogates are rejected.',
          ok: false,
        };
      }
      return { canonicalJson: JSON.stringify(node), ok: true };
    }
    if (typeof node !== 'object') {
      return {
        code: 'unsupported-type',
        detail: `Unsupported JSON value type: ${typeof node}.`,
        ok: false,
      };
    }
    if (active.has(node)) {
      return {
        code: 'cycle-detected',
        detail: 'Cyclic structures are rejected.',
        ok: false,
      };
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        const parts: string[] = [];
        for (const item of node) {
          if (item === undefined) {
            return {
              code: 'unsupported-type',
              detail: 'Undefined array elements are rejected.',
              ok: false,
            };
          }
          const res = serialize(item, depth + 1);
          if (!res.ok) return res;
          parts.push(res.canonicalJson);
        }
        return { canonicalJson: `[${parts.join(',')}]`, ok: true };
      }

      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        return {
          code: 'unsupported-type',
          detail: 'Only plain JSON objects are permitted.',
          ok: false,
        };
      }

      const keys = Object.keys(node).sort();
      const parts: string[] = [];
      for (const key of keys) {
        if (PROTOTYPE_KEYS.has(key)) {
          return {
            code: 'prototype-key',
            detail: `Forbidden key "${key}" rejected.`,
            ok: false,
          };
        }
        if (hasLoneSurrogate(key)) {
          return {
            code: 'lone-surrogate',
            detail: 'Unpaired UTF-16 surrogate in object key rejected.',
            ok: false,
          };
        }
        const val = (node as Record<string, unknown>)[key];
        if (val === undefined) continue;
        totalKeys += 1;
        if (totalKeys > maxKeys) {
          return {
            code: 'key-limit-exceeded',
            detail: `JSON key count exceeded maximum of ${maxKeys}.`,
            ok: false,
          };
        }
        const res = serialize(val, depth + 1);
        if (!res.ok) return res;
        parts.push(`${JSON.stringify(key)}:${res.canonicalJson}`);
      }
      return { canonicalJson: `{${parts.join(',')}}`, ok: true };
    } finally {
      active.delete(node);
    }
  };

  const result = serialize(value, 0);
  if (!result.ok) return result;
  const byteLength = utf8BytesStrict(result.canonicalJson).length;
  if (byteLength > maxBytes) {
    return {
      code: 'byte-limit-exceeded',
      detail: `Serialized payload (${byteLength} bytes) exceeded maximum of ${maxBytes} bytes.`,
      ok: false,
    };
  }
  return result;
}

/** Hashes canonicalized tool arguments to bind human approvals to exact call inputs. */
export function computeToolArgumentsDigestSha256(
  args: unknown
):
  | Readonly<{ canonicalJson: string; digestSha256: string; ok: true }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return {
      code: 'invalid-arguments-root',
      detail: 'Tool arguments must be a plain JSON object.',
      ok: false,
    };
  }
  const canonical = canonicalAutomationJson(args);
  if (!canonical.ok) return canonical;
  return {
    canonicalJson: canonical.canonicalJson,
    digestSha256: automationSha256HexSync(canonical.canonicalJson),
    ok: true,
  };
}
