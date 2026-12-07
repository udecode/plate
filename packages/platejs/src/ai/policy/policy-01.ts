/** Execution autonomy level ordered from read-only through full-access. */
export type AgentRuntimeMode =
  | 'approval-required'
  | 'auto'
  | 'auto-accept-edits'
  | 'full-access'
  | 'propose-only'
  | 'read-only';

/** Interactive session mode distinguishing planning turns from default execution. */
export type AgentInteractionMode = 'default' | 'plan';

/** Outcome of matching a single workspace policy rule against a tool or command. */
export type PolicyRuleDecision = 'allow' | 'ask' | 'deny';

/** Verification proof required before an agent revision may be accepted. */
export type RevisionReceiptRequirement =
  | 'any'
  | 'comparison'
  | 'ink-loop'
  | 'none';

/** Numeric caps on change size, deleted character ratio, and commit rate per window. */
export type ManagedBudgetLimits = Readonly<{
  maxChangeBytes?: number;
  maxCommitsPerWindow?: number;
  maxDeletedCharRatio?: number;
  maxDeletedChars?: number;
  maxOpsPerCommit?: number;
  maxRoomAgentCommitsPerWindow?: number;
  maxTouchedBlocks?: number;
  windowMs?: number;
}>;

/** Authoritative organization policy defining mode ceilings, tool rules, budgets, and egress allowlists. */
export type ManagedWorkspacePolicyDocument = Readonly<{
  allowedCommands?: readonly string[];
  allowedContextKinds?: readonly string[];
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  allowManagedMcpServersOnly?: boolean;
  allowManagedPermissionRulesOnly?: boolean;
  askTools?: readonly string[];
  budgets?: ManagedBudgetLimits;
  deniedCommands?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  disableBypassPermissionsMode?: boolean;
  maxInteractionMode?: AgentInteractionMode;
  maxRuntimeMode: AgentRuntimeMode;
  policyId: string;
  requireRevisionReceipt?: RevisionReceiptRequirement;
  version: 1;
}>;

/** Machine-readable validation error returned when a managed policy document is malformed. */
export type ManagedPolicyParseErrorCode =
  | 'invalid-budget'
  | 'invalid-bypass-combination'
  | 'invalid-field'
  | 'invalid-mode'
  | 'invalid-root'
  | 'invalid-string-list'
  | 'invalid-version'
  | 'prototype-pollution-key'
  | 'unknown-key';

/** Result of parsing and validating an untrusted managed workspace policy object. */
export type ParsedManagedPolicyResult =
  | Readonly<{
      ok: true;
      policy: ManagedWorkspacePolicyDocument;
    }>
  | Readonly<{
      code: ManagedPolicyParseErrorCode;
      detail: string;
      ok: false;
    }>;

/** Lower-precedence workspace or user policy layer intersected with organization ceilings. */
export type WorkspaceLayerPolicyOverride = Readonly<{
  allowedCommands?: readonly string[];
  allowedContextKinds?: readonly string[];
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  askTools?: readonly string[];
  budgets?: ManagedBudgetLimits;
  deniedCommands?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
  maxInteractionMode?: AgentInteractionMode;
  maxRuntimeMode?: AgentRuntimeMode;
  requireRevisionReceipt?: RevisionReceiptRequirement;
}>;

/** Managed policy, grant constraints, and overrides combined to compute effective permissions. */
export type ResolveWorkspacePolicyInput = Readonly<{
  grantAllowedTools?: readonly string[];
  grantInteractionMode?: AgentInteractionMode;
  grantMaxRuntimeMode?: AgentRuntimeMode;
  managed: ManagedWorkspacePolicyDocument;
  requestBypassPermissions?: boolean;
  requestedInteractionMode?: AgentInteractionMode;
  requestedRuntimeMode?: AgentRuntimeMode;
  session?: WorkspaceLayerPolicyOverride;
  workspace?: WorkspaceLayerPolicyOverride;
}>;

/** Resolved fail-closed workspace policy after monotonic tightening across all policy layers. */
export type EffectiveWorkspacePolicy = Readonly<{
  allowedCommands: readonly string[] | null;
  allowedContextKinds: readonly string[] | null;
  allowedEgressHosts: readonly string[] | null;
  allowedMcpServers: readonly string[] | null;
  allowedSkills: readonly string[] | null;
  allowedTools: readonly string[] | null;
  allowManagedMcpServersOnly: boolean;
  allowManagedPermissionRulesOnly: boolean;
  askTools: readonly string[];
  budgets: ManagedBudgetLimits;
  deniedCommands: readonly string[];
  deniedMcpServers: readonly string[];
  deniedSkills: readonly string[];
  deniedTools: readonly string[];
  disableBypassPermissionsMode: boolean;
  interactionMode: AgentInteractionMode;
  maxInteractionMode: AgentInteractionMode;
  maxRuntimeMode: AgentRuntimeMode;
  policyId: string;
  requireRevisionReceipt: RevisionReceiptRequirement;
  runtimeMode: AgentRuntimeMode;
}>;

/** Reason code emitted when an override or grant attempts to bypass or escalate policy ceilings. */
export type EffectiveWorkspacePolicyDenialCode =
  | 'managed-policy-bypass-denied'
  | 'managed-policy-interaction-escalation-denied'
  | 'managed-policy-invalid'
  | 'managed-policy-mode-escalation-denied';

/** Outcome of resolving effective workspace policy across managed, workspace, and grant layers. */
export type EffectiveWorkspacePolicyResult =
  | Readonly<{
      effective: EffectiveWorkspacePolicy;
      ok: true;
    }>
  | Readonly<{
      code: EffectiveWorkspacePolicyDenialCode;
      detail: string;
      ok: false;
    }>;

/** Invocation metadata for a tool, command, skill, or MCP server checked against effective policy. */
export type ToolDecisionInput = Readonly<{
  commandName?: string;
  isWriteTool?: boolean;
  mcpServer?: string;
  skillName?: string;
  tool: string;
}>;

/** Audit reason identifying which policy rule or mode ceiling produced a tool decision. */
export type ToolDecisionReason =
  | 'allowed'
  | 'approval-required-mode'
  | 'ask-rule'
  | 'command-denied'
  | 'command-not-allowlisted'
  | 'mcp-server-denied'
  | 'mcp-server-not-allowlisted'
  | 'read-only-mode'
  | 'skill-denied'
  | 'skill-not-allowlisted'
  | 'tool-denied'
  | 'tool-not-allowlisted';

/** Final allow, ask, or deny verdict paired with its audit reason. */
export type ToolDecisionOutcome = Readonly<{
  decision: PolicyRuleDecision;
  reason: ToolDecisionReason;
}>;

/** Parent effective policy and child request parameters evaluated when spawning a sub-agent. */
export type ResolveDelegatedAgentInput = Readonly<{
  childRequestBypassPermissions?: boolean;
  childRequestedInteractionMode?: AgentInteractionMode;
  childRequestedRuntimeMode?: AgentRuntimeMode;
  childRequestedTools?: readonly string[];
  managed: ManagedWorkspacePolicyDocument;
  parentAllowedTools?: readonly string[] | null;
  parentInteractionMode: AgentInteractionMode;
  parentRuntimeMode: AgentRuntimeMode;
}>;

/** Denial code emitted when a delegated child requests privileges exceeding its parent policy. */
export type DelegatedAgentDenialCode =
  | 'managed-policy-bypass-denied'
  | 'managed-policy-child-interaction-escalation-denied'
  | 'managed-policy-child-mode-escalation-denied'
  | 'managed-policy-child-tool-escalation-denied'
  | 'managed-policy-parent-above-ceiling';

/** Monotonically tightened runtime mode, interaction mode, and tool allowlist for a child agent. */
export type DelegatedAgentPolicyResult =
  | Readonly<{
      allowedTools: readonly string[] | null;
      interactionMode: AgentInteractionMode;
      ok: true;
      runtimeMode: AgentRuntimeMode;
    }>
  | Readonly<{
      code: DelegatedAgentDenialCode;
      detail: string;
      ok: false;
    }>;

/** Inline mention prefix introducing a structured workspace context reference. */
export type WorkspaceContextTrigger = '#' | '@';

/** Validated context chip reference extracted from prompt text with character offsets. */
export type ParsedWorkspaceContextRef = Readonly<{
  end: number;
  id: string;
  kind: string;
  label: string;
  raw: string;
  start: number;
  trigger: WorkspaceContextTrigger;
}>;

/** Category of Unicode smuggling, bidi spoofing, or delimiter breakout detected in untrusted context. */
export type PromptInjectionSignalKind =
  | 'bidi-control-spoofing'
  | 'control-char-smuggling'
  | 'delimiter-breakout-attempt'
  | 'unicode-tag-smuggling'
  | 'variation-selector-smuggling'
  | 'zero-width-obfuscation';

/** Aggregated count of one prompt-injection signal category found during sanitization. */
export type PromptInjectionSignal = Readonly<{
  count: number;
  kind: PromptInjectionSignalKind;
}>;

/** Controls whether prose formatting characters such as ZWNJ/ZWJ are preserved during sanitization. */
export type SanitizeContextOptions = Readonly<{
  /** `'prose'` preserves ZWNJ (`U+200C`) and ZWJ (`U+200D`); `'identifier'` strips them too. */
  mode?: 'identifier' | 'prose';
}>;

/** Sanitized untrusted text paired with stripped character count and detected injection signals. */
export type SanitizedContextResult = Readonly<{
  signals: readonly PromptInjectionSignal[];
  strippedCount: number;
  text: string;
}>;

/** Untrusted context payload and per-turn nonce wrapped for prompt isolation. */
export type SpotlitContextInput = Readonly<{
  content: string;
  id: string;
  kind: string;
  label?: string;
  nonce: string;
}>;

/** Nonce-tagged XML spotlight envelope and companion system instruction warning the model. */
export type SpotlitContextOutput = Readonly<{
  nonce: string;
  systemNotice: string;
  tagName: string;
  xml: string;
}>;

/** Egress allowlist and private-network blocking options governing outbound agent URLs. */
export type EgressUrlPolicyOptions = Readonly<{
  allowedEgressHosts?: readonly string[] | null;
  /** Conservative default is `true`: untrusted turn context requires explicit host allowlist. */
  hasUntrustedContext?: boolean;
  secretPatterns?: readonly RegExp[];
}>;

/** Reason code explaining why an outbound agent URL was blocked. */
export type EgressUrlDenialCode =
  | 'egress-host-not-allowlisted'
  | 'egress-invalid-url'
  | 'egress-private-host'
  | 'egress-scheme-not-https'
  | 'egress-secret-taint'
  | 'egress-userinfo-forbidden';

/** Normalized safe URL or fail-closed denial reason from egress evaluation. */
export type EgressUrlDecision =
  | Readonly<{
      host: string;
      ok: true;
      url: string;
    }>
  | Readonly<{
      code: EgressUrlDenialCode;
      detail: string;
      ok: false;
    }>;

/** Minimal tool invocation descriptor checked by local editor agent guards. */
export type LocalAgentToolCallLike = Readonly<{
  name: string;
  readOnly?: boolean;
  writes?: boolean;
}>;

/** Editor agent options shape tightened by a local managed policy guard. */
export type LocalAgentBaseOptions = Readonly<{
  access?: 'edit' | 'suggest';
  allow?: (call: LocalAgentToolCallLike) => Promise<boolean> | boolean;
  allowRemoteMediaUrl?: (url: string) => boolean;
  filter?: unknown;
}>;

/** Reusable guard applying resolved managed workspace policy to local editor agent options. */
export type LocalAgentPolicyGuard = Readonly<{
  applyToAgentOptions: <TOptions extends LocalAgentBaseOptions>(
    base: TOptions,
    overrides?: Readonly<{
      commandName?: string;
      mcpServer?: string;
      skillName?: string;
    }>
  ) => Omit<TOptions, 'access' | 'allow' | 'allowRemoteMediaUrl'> &
    Readonly<{
      access: 'edit' | 'suggest';
      allow: (call: LocalAgentToolCallLike) => Promise<boolean>;
      allowRemoteMediaUrl: (url: string) => boolean;
    }>;
  effective: EffectiveWorkspacePolicy;
  evaluateTool: (input: ToolDecisionInput) => ToolDecisionOutcome;
  policy: ManagedWorkspacePolicyDocument;
}>;

/** Strict total ordering of runtime modes used for monotonic permission clamping. */
export const AGENT_RUNTIME_MODE_RANK: Readonly<
  Record<AgentRuntimeMode, number>
> = Object.freeze({
  'approval-required': 2,
  auto: 4,
  'auto-accept-edits': 3,
  'full-access': 5,
  'propose-only': 1,
  'read-only': 0,
});

/** Ordering of interaction modes ensuring plan-only ceilings cannot escalate to default. */
export const AGENT_INTERACTION_MODE_RANK: Readonly<
  Record<AgentInteractionMode, number>
> = Object.freeze({
  default: 1,
  plan: 0,
});

const RUNTIME_MODE_BY_RANK: readonly AgentRuntimeMode[] = Object.freeze([
  'read-only',
  'propose-only',
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
]);

const INTERACTION_MODE_BY_RANK: readonly AgentInteractionMode[] = Object.freeze(
  ['plan', 'default']
);

export const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const ALLOWED_POLICY_KEYS = new Set([
  'allowedCommands',
  'allowedContextKinds',
  'allowedEgressHosts',
  'allowedMcpServers',
  'allowedSkills',
  'allowedTools',
  'allowManagedMcpServersOnly',
  'allowManagedPermissionRulesOnly',
  'askTools',
  'budgets',
  'deniedCommands',
  'deniedMcpServers',
  'deniedSkills',
  'deniedTools',
  'disableBypassPermissionsMode',
  'maxInteractionMode',
  'maxRuntimeMode',
  'policyId',
  'requireRevisionReceipt',
  'version',
]);

const ALLOWED_BUDGET_KEYS = new Set([
  'maxChangeBytes',
  'maxCommitsPerWindow',
  'maxDeletedCharRatio',
  'maxDeletedChars',
  'maxOpsPerCommit',
  'maxRoomAgentCommitsPerWindow',
  'maxTouchedBlocks',
  'windowMs',
]);

export const REVISION_REQUIREMENT_SET = new Set<RevisionReceiptRequirement>([
  'any',
  'comparison',
  'ink-loop',
  'none',
]);

const MAX_LIST_ITEMS = 256;

export const MAX_IDENTIFIER_LENGTH = 128;

export const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const KIND_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export const FORBIDDEN_ENCODED_PATTERN = /%(?:2e|2f|5c|00)/i;

export const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

export const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

export const UNSAFE_REF_LOOKALIKE_PATTERN = /[\u2024-\u2026\uFF0E\uFF0F\uFF3C]/;

export const CONTEXT_TAG_PATTERN =
  /<(mention|ref)\s+ref="([^"<>\r\n]+)">([^<>\r\n]*)<\/\1>/g;

export const DELIMITER_BREAKOUT_PATTERN =
  /<\/?(?:untrusted-context(?:-[A-Za-z0-9_-]+)?|mention|ref|context|system|assistant|tool_call)\b|(?:^|\n)\s*(?:system|developer)\s*:/i;

export const BUILTIN_SECRET_URL_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bsk-(?:live|proj|test)?-?[A-Za-z0-9_-]{16,}/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:xox[baprs])-[A-Za-z0-9-]{10,}/,
  /-----BEGIN\s+[A-Z ]+PRIVATE\s+KEY-----/i,
  /\b(?:api[_-]?key|access[_-]?token|secret|password|bearer|token)=[^&#\s]{8,}/i,
]);

/** Compares two runtime modes by privilege rank. */
export function compareRuntimeModes(
  left: AgentRuntimeMode,
  right: AgentRuntimeMode
): number {
  const leftRank = AGENT_RUNTIME_MODE_RANK[left];
  const rightRank = AGENT_RUNTIME_MODE_RANK[right];
  if (leftRank === undefined || rightRank === undefined) {
    throw new Error(
      `Invalid agent runtime mode comparison: "${String(left)}" vs "${String(right)}".`
    );
  }
  return leftRank - rightRank;
}

/** Returns the stricter of two agent runtime modes. */
export function minRuntimeMode(
  left: AgentRuntimeMode,
  right: AgentRuntimeMode
): AgentRuntimeMode {
  const leftRank = AGENT_RUNTIME_MODE_RANK[left];
  const rightRank = AGENT_RUNTIME_MODE_RANK[right];
  if (leftRank === undefined || rightRank === undefined) {
    return 'read-only';
  }
  const rank = Math.min(leftRank, rightRank);

  return RUNTIME_MODE_BY_RANK[rank] ?? 'read-only';
}

/** Compares two interaction modes by privilege rank. */
export function compareInteractionModes(
  left: AgentInteractionMode,
  right: AgentInteractionMode
): number {
  const leftRank = AGENT_INTERACTION_MODE_RANK[left];
  const rightRank = AGENT_INTERACTION_MODE_RANK[right];
  if (leftRank === undefined || rightRank === undefined) {
    throw new Error(
      `Invalid agent interaction mode comparison: "${String(left)}" vs "${String(right)}".`
    );
  }
  return leftRank - rightRank;
}

/** Returns the stricter of two agent interaction modes. */
export function minInteractionMode(
  left: AgentInteractionMode,
  right: AgentInteractionMode
): AgentInteractionMode {
  const leftRank = AGENT_INTERACTION_MODE_RANK[left];
  const rightRank = AGENT_INTERACTION_MODE_RANK[right];
  if (leftRank === undefined || rightRank === undefined) {
    return 'plan';
  }
  const rank = Math.min(leftRank, rightRank);

  return INTERACTION_MODE_BY_RANK[rank] ?? 'plan';
}

/**
 * Partial order for revision receipt strictness:
 * `'none'` < `'any'` < `'ink-loop'` and `'none'` < `'any'` < `'comparison'`.
 * `'ink-loop'` and `'comparison'` are incomparable, so switching between them is not a tightening,
 * and merging `'ink-loop'` or `'comparison'` with `'any'` or the other specific kind never downgrades.
 */
export function isRevisionReceiptTightening(
  base: RevisionReceiptRequirement,
  candidate: RevisionReceiptRequirement
): boolean {
  if (base === candidate) return true;
  if (base === 'none') return true;
  if (
    base === 'any' &&
    (candidate === 'ink-loop' || candidate === 'comparison')
  ) {
    return true;
  }

  return false;
}

export function mergeRevisionReceiptRequirement(
  left: RevisionReceiptRequirement,
  right: RevisionReceiptRequirement | undefined
): RevisionReceiptRequirement {
  if (!right || right === 'none') return left;
  if (left === 'none' || left === 'any') return right;
  if (left === right) return left;

  return left;
}

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

export function isRuntimeMode(value: unknown): value is AgentRuntimeMode {
  return (
    typeof value === 'string' && Object.hasOwn(AGENT_RUNTIME_MODE_RANK, value)
  );
}

export function isInteractionMode(
  value: unknown
): value is AgentInteractionMode {
  return (
    typeof value === 'string' &&
    Object.hasOwn(AGENT_INTERACTION_MODE_RANK, value)
  );
}

export function isIllegalXmlControlCode(cp: number): boolean {
  return (
    cp <= 0x08 ||
    cp === 0x0b ||
    cp === 0x0c ||
    (cp >= 0x0e && cp <= 0x1f) ||
    cp === 0x7f
  );
}

export function isUnicodeTagCodePoint(cp: number): boolean {
  return cp >= 0xe_00_00 && cp <= 0xe_00_7f;
}

export function isVariationSelectorCodePoint(cp: number): boolean {
  return (
    (cp >= 0xfe_00 && cp <= 0xfe_0f) || (cp >= 0xe_01_00 && cp <= 0xe_01_ef)
  );
}

export function isBidiControlCodePoint(cp: number): boolean {
  return (
    cp === 0x06_1c ||
    cp === 0x20_0e ||
    cp === 0x20_0f ||
    (cp >= 0x20_2a && cp <= 0x20_2e) ||
    (cp >= 0x20_66 && cp <= 0x20_69)
  );
}

export function isZeroWidthSpaceCodePoint(
  cp: number,
  mode: 'identifier' | 'prose'
): boolean {
  if (cp === 0x20_0b || cp === 0x20_60 || cp === 0xfe_ff) return true;
  if (mode === 'identifier' && (cp === 0x20_0c || cp === 0x20_0d)) return true;

  return false;
}

export function hasUnsafeIdentifierChars(value: string): boolean {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (
      cp <= 0x1f ||
      cp === 0x7f ||
      isUnicodeTagCodePoint(cp) ||
      isVariationSelectorCodePoint(cp) ||
      isBidiControlCodePoint(cp) ||
      isZeroWidthSpaceCodePoint(cp, 'identifier')
    ) {
      return true;
    }
  }

  return false;
}

export function parseStringList(
  value: unknown,
  field: string
):
  | Readonly<{ ok: true; values: readonly string[] }>
  | Readonly<{ code: ManagedPolicyParseErrorCode; detail: string; ok: false }> {
  if (!Array.isArray(value)) {
    return {
      code: 'invalid-string-list',
      detail: `${field} must be an array of strings.`,
      ok: false,
    };
  }
  if (value.length > MAX_LIST_ITEMS) {
    return {
      code: 'invalid-string-list',
      detail: `${field} exceeds maximum length of ${MAX_LIST_ITEMS}.`,
      ok: false,
    };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      return {
        code: 'invalid-string-list',
        detail: `${field} entries must be strings.`,
        ok: false,
      };
    }
    const trimmed = item.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_IDENTIFIER_LENGTH ||
      hasUnsafeIdentifierChars(trimmed)
    ) {
      return {
        code: 'invalid-string-list',
        detail: `${field} contains an empty, oversized, or unsafe control-char entry.`,
        ok: false,
      };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }

  return { ok: true, values: Object.freeze(out) };
}

export function parseBudgets(
  value: unknown
):
  | Readonly<{ budgets: ManagedBudgetLimits; ok: true }>
  | Readonly<{ code: ManagedPolicyParseErrorCode; detail: string; ok: false }> {
  if (!isPlainRecord(value)) {
    return {
      code: 'invalid-budget',
      detail: 'budgets must be a plain object.',
      ok: false,
    };
  }
  const keys = Object.getOwnPropertyNames(value);
  const parsed: Record<string, number> = {};
  for (const key of keys) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return {
        code: 'prototype-pollution-key',
        detail: `budgets contains forbidden key "${key}".`,
        ok: false,
      };
    }
    if (!ALLOWED_BUDGET_KEYS.has(key)) {
      return {
        code: 'unknown-key',
        detail: `budgets contains unknown key "${key}".`,
        ok: false,
      };
    }
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return {
        code: 'invalid-budget',
        detail: `budgets.${key} must be a finite positive number.`,
        ok: false,
      };
    }
    if (key === 'maxDeletedCharRatio') {
      if (raw > 1) {
        return {
          code: 'invalid-budget',
          detail: 'budgets.maxDeletedCharRatio must be <= 1.',
          ok: false,
        };
      }
      parsed[key] = raw;
    } else {
      const floored = Math.floor(raw);
      if (floored <= 0) {
        return {
          code: 'invalid-budget',
          detail: `budgets.${key} must be >= 1.`,
          ok: false,
        };
      }
      parsed[key] = floored;
    }
  }

  return { budgets: Object.freeze(parsed as ManagedBudgetLimits), ok: true };
}
