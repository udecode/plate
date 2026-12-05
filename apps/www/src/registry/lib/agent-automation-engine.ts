// Zero-import, brand-neutral Agent Skills, OAuth/MCP Connectors, Scheduled Tasks,
// and Non-Loosening Per-Tool Approval Governance Engine.
// Compiles cleanly under strict ES2023+DOM ("types": []) with zero external dependencies
// and is bundled 6-way byte-identically across MIT, Pro, Business, and template mirrors.

export type AutomationExecutionMode = 'auto' | 'manual';

export type ToolGovernanceDecision = 'always-ask' | 'auto' | 'deny';

export type ToolRiskLevel = 'destructive' | 'external-send' | 'read' | 'write';

export type ConnectorAdapterKind = 'github' | 'mcp-http' | 'slack';

export type ConnectorConnectionStatus = 'connected' | 'expired' | 'revoked';

export type AgentSkillStatus = 'approved' | 'archived' | 'draft';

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

export type PendingApprovalStatus =
  | 'approved'
  | 'consumed'
  | 'denied'
  | 'expired'
  | 'pending';

export type AutomationPrincipalRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

export type CompiledPromptSkill = Readonly<{
  description?: string;
  group?: string;
  keywords?: readonly string[];
  label: string;
  name: string;
  template?: string;
}>;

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

export type ConnectorToolDefinition = Readonly<{
  defaultDecision: ToolGovernanceDecision;
  description?: string;
  label: string;
  name: string;
  requiredScopes: readonly string[];
  risk: ToolRiskLevel;
}>;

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

export type AutomationPolicyOverride = Readonly<{
  connectorOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
  executionMode?: AutomationExecutionMode;
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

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

export type ToolGovernanceEvaluation = Readonly<{
  decision: 'allow' | 'deny' | 'pause-for-approval';
  effectiveExecutionMode: AutomationExecutionMode;
  effectiveRisk: ToolRiskLevel;
  effectiveRule: ToolGovernanceDecision;
  enforcedBy: ToolGovernanceSource;
  nonLooseningClamped: boolean;
  reason: string;
}>;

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

export type ToolArgumentDiffEntry = Readonly<{
  after?: string;
  before?: string;
  change: 'added' | 'changed' | 'removed';
  path: string;
}>;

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

export type AutomationCronPreset = Readonly<{
  cron: string;
  description: string;
  id: string;
  label: string;
  suggestedMode: AutomationExecutionMode;
}>;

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

export const MAX_AUTOMATION_JSON_DEPTH = 16;
export const MAX_AUTOMATION_JSON_KEYS = 256;
export const MAX_AUTOMATION_JSON_BYTES = 65_536;
export const MAX_SKILL_INSTRUCTIONS_CHARS = 16_384;
export const MAX_SKILL_TEMPLATE_CHARS = 8192;
export const DEFAULT_MIN_CRON_INTERVAL_MINUTES = 5;
export const DEFAULT_MAX_RUNS_PER_TENANT_PER_DAY = 100;

export const BUILT_IN_CONNECTOR_DEFAULT_HOSTS: Readonly<
  Record<ConnectorAdapterKind, readonly string[]>
> = {
  github: ['api.github.com'],
  'mcp-http': [],
  slack: ['slack.com'],
};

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
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AGENT_ACTOR_PREFIXES = [
  'agent:',
  'ai:',
  'automation:',
  'bot:',
  'cron:',
  'service:',
  'system:',
];
const SEVERITY_BY_DECISION: Readonly<Record<ToolGovernanceDecision, number>> = {
  'always-ask': 1,
  auto: 0,
  deny: 2,
};
const DECISION_BY_SEVERITY: readonly ToolGovernanceDecision[] = [
  'auto',
  'always-ask',
  'deny',
];

const SECRET_KEY_TOKENS = [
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

const SECRET_VALUE_PATTERNS: ReadonlyArray<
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

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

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
  const msg = utf8BytesStrict(input);
  const bitLenHi = Math.floor((msg.length * 8) / 0x1_00_00_00_00);
  const bitLenLo = (msg.length * 8) >>> 0;
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

export function isValidAutomationIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return IDENTIFIER_RE.test(value);
}

export function isValidSkillSlug(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return SKILL_SLUG_RE.test(value);
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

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

export function computeSkillInstructionDigestSha256(
  skill: Readonly<{
    allowedTools: readonly string[];
    approvalOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
    instructions: string;
    name: string;
    requiredConnectors: readonly string[];
    template?: string;
  }>
): string {
  const sortedOverrides: Record<string, ToolGovernanceDecision> = {};
  if (skill.approvalOverrides) {
    for (const key of Object.keys(skill.approvalOverrides).sort()) {
      const val = skill.approvalOverrides[key];
      if (val) sortedOverrides[key] = val;
    }
  }
  const payload = {
    allowedTools: [...new Set(skill.allowedTools)].sort(),
    approvalOverrides: sortedOverrides,
    instructions: skill.instructions,
    name: skill.name,
    requiredConnectors: [...new Set(skill.requiredConnectors)].sort(),
    template: skill.template ?? '',
  };
  const canonical = canonicalAutomationJson(payload);
  if (!canonical.ok) {
    throw new Error(`Invalid skill payload for digest: ${canonical.detail}`);
  }
  return automationSha256HexSync(canonical.canonicalJson);
}

export function detectSkillInstructionDrift(
  pinnedDigestSha256: string,
  skill: Pick<
    AgentSkillSpec,
    | 'allowedTools'
    | 'approvalOverrides'
    | 'instructions'
    | 'name'
    | 'requiredConnectors'
    | 'template'
  >
): Readonly<{
  actualDigestSha256: string;
  drifted: boolean;
  expectedDigestSha256: string;
}> {
  const actualDigestSha256 = computeSkillInstructionDigestSha256(skill);
  return {
    actualDigestSha256,
    drifted:
      !isValidSha256Hex(pinnedDigestSha256) ||
      actualDigestSha256 !== pinnedDigestSha256,
    expectedDigestSha256: pinnedDigestSha256,
  };
}

export function compileSkillToPromptSkill(
  skill: Pick<
    AgentSkillSpec,
    'description' | 'group' | 'keywords' | 'label' | 'name' | 'template'
  >,
  options?: Readonly<{ namespacePrefix?: string }>
): CompiledPromptSkill {
  const prefix = options?.namespacePrefix?.trim() ?? '';
  const name = prefix ? `${prefix}${skill.name}` : skill.name;
  return {
    ...(skill.description ? { description: skill.description } : {}),
    ...(skill.group ? { group: skill.group } : {}),
    ...(skill.keywords && skill.keywords.length > 0
      ? { keywords: [...skill.keywords] }
      : {}),
    label: skill.label,
    name,
    ...(skill.template ? { template: skill.template } : {}),
  };
}

export function validateSkillSpec(
  input: unknown
):
  | Readonly<{ ok: true; skill: AgentSkillSpec }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      code: 'invalid-skill',
      detail: 'Skill must be a plain object.',
      ok: false,
    };
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (PROTOTYPE_KEYS.has(key)) {
      return {
        code: 'prototype-key',
        detail: `Forbidden key "${key}".`,
        ok: false,
      };
    }
  }
  if (typeof raw.id !== 'string' || !isValidAutomationIdentifier(raw.id)) {
    return {
      code: 'invalid-skill-id',
      detail: 'Skill id must be a canonical lowercase identifier.',
      ok: false,
    };
  }
  if (!isValidSkillSlug(raw.name)) {
    return {
      code: 'invalid-skill-name',
      detail: 'Skill name must match ^[a-z][a-z0-9-]{1,47}$.',
      ok: false,
    };
  }
  if (
    typeof raw.label !== 'string' ||
    raw.label.trim().length === 0 ||
    raw.label.length > 80
  ) {
    return {
      code: 'invalid-skill-label',
      detail: 'Skill label must be 1..80 characters.',
      ok: false,
    };
  }
  if (
    typeof raw.instructions !== 'string' ||
    raw.instructions.trim().length === 0 ||
    raw.instructions.length > MAX_SKILL_INSTRUCTIONS_CHARS ||
    hasLoneSurrogate(raw.instructions)
  ) {
    return {
      code: 'invalid-skill-instructions',
      detail: `Skill instructions must be 1..${MAX_SKILL_INSTRUCTIONS_CHARS} valid UTF-16 chars.`,
      ok: false,
    };
  }
  if (
    raw.template !== undefined &&
    (typeof raw.template !== 'string' ||
      raw.template.length > MAX_SKILL_TEMPLATE_CHARS ||
      hasLoneSurrogate(raw.template))
  ) {
    return {
      code: 'invalid-skill-template',
      detail: `Skill template must be <= ${MAX_SKILL_TEMPLATE_CHARS} valid UTF-16 chars.`,
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.allowedTools) ||
    !raw.allowedTools.every(isValidAutomationIdentifier)
  ) {
    return {
      code: 'invalid-allowed-tools',
      detail:
        'allowedTools must be an array of canonical lowercase identifiers.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.requiredConnectors) ||
    !raw.requiredConnectors.every(isValidAutomationIdentifier)
  ) {
    return {
      code: 'invalid-required-connectors',
      detail:
        'requiredConnectors must be an array of canonical lowercase identifiers.',
      ok: false,
    };
  }
  const approvalOverrides: Record<string, ToolGovernanceDecision> = {};
  if (raw.approvalOverrides !== undefined) {
    if (
      !raw.approvalOverrides ||
      typeof raw.approvalOverrides !== 'object' ||
      Array.isArray(raw.approvalOverrides)
    ) {
      return {
        code: 'invalid-approval-overrides',
        detail: 'approvalOverrides must be an object.',
        ok: false,
      };
    }
    for (const [rawKey, v] of Object.entries(
      raw.approvalOverrides as Record<string, unknown>
    )) {
      const k: unknown = rawKey;
      if (!isValidAutomationIdentifier(k)) {
        return {
          code: 'invalid-approval-overrides',
          detail: `Invalid override key "${rawKey}".`,
          ok: false,
        };
      }
      if (v !== 'auto' && v !== 'always-ask' && v !== 'deny') {
        return {
          code: 'invalid-approval-overrides',
          detail: `Invalid override decision for "${k}".`,
          ok: false,
        };
      }
      approvalOverrides[k] = v;
    }
  }
  const { status } = raw;
  if (status !== 'draft' && status !== 'approved' && status !== 'archived') {
    return {
      code: 'invalid-skill-status',
      detail: 'Invalid skill status.',
      ok: false,
    };
  }
  if (
    typeof raw.revision !== 'number' ||
    !Number.isInteger(raw.revision) ||
    raw.revision < 1
  ) {
    return {
      code: 'invalid-skill-revision',
      detail: 'Skill revision must be an integer >= 1.',
      ok: false,
    };
  }
  if (typeof raw.createdBy !== 'string' || raw.createdBy.trim().length === 0) {
    return {
      code: 'invalid-created-by',
      detail: 'createdBy is required.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.contributorIds) ||
    raw.contributorIds.length === 0 ||
    !raw.contributorIds.every(
      (id) => typeof id === 'string' && id.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-contributors',
      detail: 'contributorIds must be a non-empty array of strings.',
      ok: false,
    };
  }

  const allowedTools = [...new Set(raw.allowedTools)].sort();
  const requiredConnectors = [...new Set(raw.requiredConnectors)].sort();
  const digest = computeSkillInstructionDigestSha256({
    allowedTools,
    approvalOverrides,
    instructions: raw.instructions,
    name: raw.name,
    requiredConnectors,
    template: typeof raw.template === 'string' ? raw.template : undefined,
  });

  if (
    raw.instructionDigestSha256 !== undefined &&
    raw.instructionDigestSha256 !== digest
  ) {
    return {
      code: 'skill-digest-mismatch',
      detail:
        'Submitted instructionDigestSha256 does not match canonical skill contents.',
      ok: false,
    };
  }

  const keywords =
    Array.isArray(raw.keywords) &&
    raw.keywords.every((k) => typeof k === 'string')
      ? [...new Set(raw.keywords.map((k) => k.trim()).filter(Boolean))]
      : undefined;

  return {
    ok: true,
    skill: {
      allowedTools,
      ...(Object.keys(approvalOverrides).length > 0
        ? { approvalOverrides }
        : {}),
      ...(typeof raw.approvedAtMs === 'number' &&
      Number.isFinite(raw.approvedAtMs)
        ? { approvedAtMs: raw.approvedAtMs }
        : {}),
      ...(typeof raw.approvedBy === 'string' && raw.approvedBy.trim()
        ? { approvedBy: raw.approvedBy.trim() }
        : {}),
      contributorIds: [
        ...new Set((raw.contributorIds as string[]).map((id) => id.trim())),
      ],
      createdBy: raw.createdBy.trim(),
      ...(typeof raw.description === 'string' && raw.description.trim()
        ? { description: raw.description.trim() }
        : {}),
      ...(typeof raw.group === 'string' && raw.group.trim()
        ? { group: raw.group.trim() }
        : {}),
      id: raw.id,
      instructionDigestSha256: digest,
      instructions: raw.instructions,
      ...(keywords && keywords.length > 0 ? { keywords } : {}),
      label: raw.label.trim(),
      name: raw.name,
      requiredConnectors,
      revision: raw.revision,
      status,
      ...(typeof raw.template === 'string' ? { template: raw.template } : {}),
    },
  };
}

function isDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host.endsWith('.')) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }
  // Reject IPv6 literals, mapped IPv6, bracketed addresses, IPv4 dotted quads, hex/octal/integer IPs
  if (host.includes(':') || host.startsWith('[') || host.endsWith(']')) {
    return true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const labels = host.split('.');
  if (labels.length < 2) return true;
  if (labels.every((part) => /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i.test(part))) {
    return true;
  }
  return false;
}

export function validateConnectorEndpointUrl(
  endpointUrl: string,
  options?: Readonly<{ allowedHosts?: readonly string[] }>
):
  | Readonly<{ host: string; ok: true; origin: string }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (typeof endpointUrl !== 'string' || endpointUrl.trim().length === 0) {
    return {
      code: 'invalid-url',
      detail: 'Connector endpoint URL is required.',
      ok: false,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    return {
      code: 'invalid-url',
      detail: 'Connector endpoint URL is malformed.',
      ok: false,
    };
  }
  if (parsed.protocol !== 'https:') {
    return {
      code: 'insecure-protocol',
      detail: 'Connector endpoints must use https:.',
      ok: false,
    };
  }
  if (parsed.username || parsed.password) {
    return {
      code: 'userinfo-forbidden',
      detail: 'Connector URLs must not contain userinfo.',
      ok: false,
    };
  }
  if (parsed.port && parsed.port !== '443') {
    return {
      code: 'non-standard-port',
      detail: 'Connector endpoints must use standard HTTPS port 443.',
      ok: false,
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (isDisallowedHost(host)) {
    return {
      code: 'ssrf-host-blocked',
      detail: `Connector host "${host}" is blocked by SSRF policy.`,
      ok: false,
    };
  }
  if (options?.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllowed = options.allowedHosts.map((h) => h.toLowerCase());
    if (!normalizedAllowed.includes(host)) {
      return {
        code: 'host-not-pinned',
        detail: `Connector host "${host}" is not in allowedHosts.`,
        ok: false,
      };
    }
  }
  return {
    host,
    ok: true,
    origin: parsed.origin,
  };
}

export function classifyServerToolRisk(
  toolName: string,
  connectorKind?: ConnectorAdapterKind
): ToolRiskLevel {
  if (connectorKind === 'mcp-http') {
    return 'external-send';
  }
  const catalogRisk = BUILT_IN_TOOL_RISK_CATALOG[toolName];
  if (catalogRisk) return catalogRisk;
  return 'external-send';
}

export function computeConnectorManifestDigestSha256(
  connector: Pick<
    AgentConnectorManifest,
    | 'allowedHosts'
    | 'authKind'
    | 'connectorId'
    | 'credentialRevision'
    | 'endpointOrigin'
    | 'grantedScopes'
    | 'kind'
    | 'providerAccountId'
    | 'requiredScopes'
    | 'tools'
  >
): string {
  const payload = {
    allowedHosts: [
      ...new Set(connector.allowedHosts.map((h) => h.toLowerCase())),
    ].sort(),
    authKind: connector.authKind,
    connectorId: connector.connectorId,
    credentialRevision: connector.credentialRevision,
    endpointOrigin: connector.endpointOrigin,
    grantedScopes: [...new Set(connector.grantedScopes)].sort(),
    kind: connector.kind,
    providerAccountId: connector.providerAccountId,
    requiredScopes: [...new Set(connector.requiredScopes)].sort(),
    tools: [...connector.tools]
      .map((tool) => ({
        defaultDecision: tool.defaultDecision,
        name: tool.name,
        requiredScopes: [...new Set(tool.requiredScopes)].sort(),
        risk: classifyServerToolRisk(tool.name, connector.kind),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
  const canonical = canonicalAutomationJson(payload);
  if (!canonical.ok) {
    throw new Error(
      `Invalid connector manifest for digest: ${canonical.detail}`
    );
  }
  return automationSha256HexSync(canonical.canonicalJson);
}

export function validateConnectorManifest(
  input: unknown,
  options?: Readonly<{ allowedCustomHosts?: readonly string[] }>
):
  | Readonly<{ connector: AgentConnectorManifest; ok: true }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      code: 'invalid-connector',
      detail: 'Connector must be a plain object.',
      ok: false,
    };
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (PROTOTYPE_KEYS.has(key)) {
      return {
        code: 'prototype-key',
        detail: `Forbidden key "${key}".`,
        ok: false,
      };
    }
  }
  if (!isValidAutomationIdentifier(raw.connectorId)) {
    return {
      code: 'invalid-connector-id',
      detail: 'connectorId must be a canonical lowercase identifier.',
      ok: false,
    };
  }
  const { kind } = raw;
  if (kind !== 'github' && kind !== 'slack' && kind !== 'mcp-http') {
    return {
      code: 'unsupported-connector-kind',
      detail:
        'First-slice connector kind must be "github", "slack", or "mcp-http".',
      ok: false,
    };
  }
  const { authKind } = raw;
  if (authKind !== 'oauth2' && authKind !== 'bearer-mcp') {
    return {
      code: 'invalid-auth-kind',
      detail: 'authKind must be "oauth2" or "bearer-mcp".',
      ok: false,
    };
  }
  if (
    typeof raw.label !== 'string' ||
    raw.label.trim().length === 0 ||
    raw.label.length > 80
  ) {
    return {
      code: 'invalid-label',
      detail: 'Connector label must be 1..80 characters.',
      ok: false,
    };
  }
  if (
    typeof raw.providerAccountId !== 'string' ||
    raw.providerAccountId.trim().length === 0 ||
    raw.providerAccountId.length > 128
  ) {
    return {
      code: 'invalid-provider-account',
      detail: 'providerAccountId is required (1..128 chars).',
      ok: false,
    };
  }
  if (
    typeof raw.credentialRevision !== 'number' ||
    !Number.isInteger(raw.credentialRevision) ||
    raw.credentialRevision < 1
  ) {
    return {
      code: 'invalid-credential-revision',
      detail: 'credentialRevision must be an integer >= 1.',
      ok: false,
    };
  }
  const { status } = raw;
  if (status !== 'connected' && status !== 'revoked' && status !== 'expired') {
    return {
      code: 'invalid-connector-status',
      detail: 'Invalid connector status.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.allowedHosts) ||
    raw.allowedHosts.length === 0 ||
    !raw.allowedHosts.every(
      (h) => typeof h === 'string' && !isDisallowedHost(h)
    )
  ) {
    return {
      code: 'invalid-allowed-hosts',
      detail: 'allowedHosts must be a non-empty array of safe HTTPS hostnames.',
      ok: false,
    };
  }
  const allowedHosts = [
    ...new Set((raw.allowedHosts as string[]).map((h) => h.toLowerCase())),
  ].sort();
  const pinnedDefaults = BUILT_IN_CONNECTOR_DEFAULT_HOSTS[kind];
  if (pinnedDefaults.length > 0) {
    const allowedSet = new Set(pinnedDefaults);
    if (options?.allowedCustomHosts) {
      for (const custom of options.allowedCustomHosts) {
        allowedSet.add(custom.toLowerCase());
      }
    }
    for (const host of allowedHosts) {
      if (!allowedSet.has(host)) {
        return {
          code: 'built-in-host-pin-violation',
          detail: `Host "${host}" is not allowed for built-in "${kind}" connector.`,
          ok: false,
        };
      }
    }
  }
  if (typeof raw.endpointOrigin !== 'string') {
    return {
      code: 'invalid-url',
      detail: 'endpointOrigin is required.',
      ok: false,
    };
  }
  const urlCheck = validateConnectorEndpointUrl(raw.endpointOrigin, {
    allowedHosts,
  });
  if (!urlCheck.ok) return urlCheck;

  if (
    !Array.isArray(raw.requiredScopes) ||
    !raw.requiredScopes.every(
      (s) => typeof s === 'string' && s.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-scopes',
      detail: 'requiredScopes must be an array of non-empty strings.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.grantedScopes) ||
    !raw.grantedScopes.every(
      (s) => typeof s === 'string' && s.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-scopes',
      detail: 'grantedScopes must be an array of non-empty strings.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.tools) ||
    raw.tools.length === 0 ||
    raw.tools.length > 64
  ) {
    return {
      code: 'invalid-tools',
      detail: 'Connector must declare 1..64 tools.',
      ok: false,
    };
  }

  const tools: ConnectorToolDefinition[] = [];
  const seenToolNames = new Set<string>();
  for (const item of raw.tools) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        code: 'invalid-tool',
        detail: 'Tool entry must be an object.',
        ok: false,
      };
    }
    const t = item as Record<string, unknown>;
    if (!isValidAutomationIdentifier(t.name)) {
      return {
        code: 'invalid-tool-name',
        detail: 'Tool name must be a canonical lowercase identifier.',
        ok: false,
      };
    }
    if (seenToolNames.has(t.name)) {
      return {
        code: 'duplicate-tool-name',
        detail: `Duplicate tool "${t.name}".`,
        ok: false,
      };
    }
    seenToolNames.add(t.name);
    if (typeof t.label !== 'string' || t.label.trim().length === 0) {
      return {
        code: 'invalid-tool-label',
        detail: `Tool "${t.name}" requires a label.`,
        ok: false,
      };
    }
    if (
      t.defaultDecision !== 'auto' &&
      t.defaultDecision !== 'always-ask' &&
      t.defaultDecision !== 'deny'
    ) {
      return {
        code: 'invalid-tool-decision',
        detail: `Invalid defaultDecision for "${t.name}".`,
        ok: false,
      };
    }
    if (
      !Array.isArray(t.requiredScopes) ||
      !t.requiredScopes.every(
        (s) => typeof s === 'string' && s.trim().length > 0
      )
    ) {
      return {
        code: 'invalid-tool-scopes',
        detail: `Invalid requiredScopes for "${t.name}".`,
        ok: false,
      };
    }
    const serverRisk = classifyServerToolRisk(t.name, kind);
    tools.push({
      defaultDecision:
        kind === 'mcp-http' && t.defaultDecision === 'auto'
          ? 'always-ask'
          : t.defaultDecision,
      ...(typeof t.description === 'string' && t.description.trim()
        ? { description: t.description.trim() }
        : {}),
      label: t.label.trim(),
      name: t.name,
      requiredScopes: [
        ...new Set((t.requiredScopes as string[]).map((s) => s.trim())),
      ].sort(),
      risk: serverRisk,
    });
  }

  const requiredScopes = [
    ...new Set((raw.requiredScopes as string[]).map((s) => s.trim())),
  ].sort();
  const grantedScopes = [
    ...new Set((raw.grantedScopes as string[]).map((s) => s.trim())),
  ].sort();
  const digest = computeConnectorManifestDigestSha256({
    allowedHosts,
    authKind,
    connectorId: raw.connectorId,
    credentialRevision: raw.credentialRevision,
    endpointOrigin: urlCheck.origin,
    grantedScopes,
    kind,
    providerAccountId: raw.providerAccountId.trim(),
    requiredScopes,
    tools,
  });

  if (
    raw.manifestDigestSha256 !== undefined &&
    raw.manifestDigestSha256 !== digest
  ) {
    return {
      code: 'connector-digest-mismatch',
      detail:
        'Submitted manifestDigestSha256 does not match canonical connector manifest.',
      ok: false,
    };
  }

  return {
    connector: {
      allowedHosts,
      authKind,
      connectorId: raw.connectorId,
      credentialRevision: raw.credentialRevision,
      endpointOrigin: urlCheck.origin,
      grantedScopes,
      kind,
      label: raw.label.trim(),
      manifestDigestSha256: digest,
      providerAccountId: raw.providerAccountId.trim(),
      requiredScopes,
      status,
      tools,
    },
    ok: true,
  };
}

export function checkConnectorScopes(
  connector: Pick<AgentConnectorManifest, 'grantedScopes' | 'status'>,
  requiredScopes: readonly string[]
):
  | Readonly<{ ok: true }>
  | Readonly<{
      missingScopes: readonly string[];
      ok: false;
      reason: 'connector-expired' | 'connector-revoked' | 'missing-scopes';
    }> {
  if (connector.status === 'revoked') {
    return {
      missingScopes: [...requiredScopes],
      ok: false,
      reason: 'connector-revoked',
    };
  }
  if (connector.status === 'expired') {
    return {
      missingScopes: [...requiredScopes],
      ok: false,
      reason: 'connector-expired',
    };
  }
  const granted = new Set(connector.grantedScopes);
  const missing = requiredScopes.filter((scope) => !granted.has(scope));
  if (missing.length > 0) {
    return { missingScopes: missing, ok: false, reason: 'missing-scopes' };
  }
  return { ok: true };
}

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

function parseCronField(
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

export function createDemoAutomationFixtures(): Readonly<{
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
    grantedScopes: ['repo:read', 'pull_requests:write'],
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
      nextRunAtMs: Date.UTC(2026, 11, 7, 9, 0, 0),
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
      nextRunAtMs: Date.UTC(2026, 11, 7, 10, 0, 0),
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
