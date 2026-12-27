import { isPlainRecord } from '../../internal/engine-kit';
import { hasUnsafeIdentifierChars } from './context';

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

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const ALLOWED_POLICY_KEYS = new Set([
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

const REVISION_REQUIREMENT_SET = new Set<RevisionReceiptRequirement>([
  'any',
  'comparison',
  'ink-loop',
  'none',
]);

const MAX_LIST_ITEMS = 256;

const MAX_IDENTIFIER_LENGTH = 128;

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

function parseStringList(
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

function parseBudgets(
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

/** Validates an untrusted managed policy JSON payload fail-closed before enforcement. */
export function parseManagedWorkspacePolicy(
  input: unknown
): ParsedManagedPolicyResult {
  if (!isPlainRecord(input)) {
    return {
      code: 'invalid-root',
      detail: 'Managed workspace policy must be a plain object.',
      ok: false,
    };
  }

  const keys = Object.getOwnPropertyNames(input);
  for (const key of keys) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return {
        code: 'prototype-pollution-key',
        detail: `Managed policy contains forbidden key "${key}".`,
        ok: false,
      };
    }
    if (!ALLOWED_POLICY_KEYS.has(key)) {
      return {
        code: 'unknown-key',
        detail: `Managed policy contains unknown key "${key}".`,
        ok: false,
      };
    }
  }

  if (input.version !== 1) {
    return {
      code: 'invalid-version',
      detail: 'Managed policy version must be 1.',
      ok: false,
    };
  }

  if (
    typeof input.policyId !== 'string' ||
    !input.policyId.trim() ||
    input.policyId.trim().length > MAX_IDENTIFIER_LENGTH ||
    hasUnsafeIdentifierChars(input.policyId.trim())
  ) {
    return {
      code: 'invalid-field',
      detail: 'policyId must be a non-empty safe string.',
      ok: false,
    };
  }

  if (!isRuntimeMode(input.maxRuntimeMode)) {
    return {
      code: 'invalid-mode',
      detail: 'maxRuntimeMode must be a valid AgentRuntimeMode.',
      ok: false,
    };
  }

  if (
    input.maxInteractionMode !== undefined &&
    !isInteractionMode(input.maxInteractionMode)
  ) {
    return {
      code: 'invalid-mode',
      detail: 'maxInteractionMode must be "plan" or "default".',
      ok: false,
    };
  }

  const boolFields = [
    'allowManagedMcpServersOnly',
    'allowManagedPermissionRulesOnly',
    'disableBypassPermissionsMode',
  ] as const;

  for (const field of boolFields) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') {
      return {
        code: 'invalid-field',
        detail: `${field} must be a boolean.`,
        ok: false,
      };
    }
  }

  if (
    input.disableBypassPermissionsMode === true &&
    input.maxRuntimeMode === 'full-access'
  ) {
    return {
      code: 'invalid-bypass-combination',
      detail:
        'disableBypassPermissionsMode cannot be true when maxRuntimeMode is "full-access".',
      ok: false,
    };
  }

  if (
    input.requireRevisionReceipt !== undefined &&
    (typeof input.requireRevisionReceipt !== 'string' ||
      !REVISION_REQUIREMENT_SET.has(
        input.requireRevisionReceipt as RevisionReceiptRequirement
      ))
  ) {
    return {
      code: 'invalid-field',
      detail:
        'requireRevisionReceipt must be "none", "ink-loop", "comparison", or "any".',
      ok: false,
    };
  }

  const listFields = [
    'allowedCommands',
    'allowedContextKinds',
    'allowedEgressHosts',
    'allowedMcpServers',
    'allowedSkills',
    'allowedTools',
    'askTools',
    'deniedCommands',
    'deniedMcpServers',
    'deniedSkills',
    'deniedTools',
  ] as const;

  const parsedLists: Record<string, readonly string[]> = {};
  for (const field of listFields) {
    if (input[field] === undefined) continue;
    const res = parseStringList(input[field], field);
    if (!res.ok) return res;
    parsedLists[field] =
      field === 'allowedEgressHosts'
        ? Object.freeze(res.values.map((host) => host.toLowerCase()))
        : res.values;
  }

  let budgets: ManagedBudgetLimits | undefined;
  if (input.budgets !== undefined) {
    const budgetRes = parseBudgets(input.budgets);
    if (!budgetRes.ok) return budgetRes;
    ({ budgets } = budgetRes);
  }

  const policy: ManagedWorkspacePolicyDocument = Object.freeze({
    ...(parsedLists.allowedCommands
      ? { allowedCommands: parsedLists.allowedCommands }
      : {}),
    ...(parsedLists.allowedContextKinds
      ? { allowedContextKinds: parsedLists.allowedContextKinds }
      : {}),
    ...(parsedLists.allowedEgressHosts
      ? { allowedEgressHosts: parsedLists.allowedEgressHosts }
      : {}),
    ...(parsedLists.allowedMcpServers
      ? { allowedMcpServers: parsedLists.allowedMcpServers }
      : {}),
    ...(parsedLists.allowedSkills
      ? { allowedSkills: parsedLists.allowedSkills }
      : {}),
    ...(parsedLists.allowedTools
      ? { allowedTools: parsedLists.allowedTools }
      : {}),
    ...(typeof input.allowManagedMcpServersOnly === 'boolean'
      ? { allowManagedMcpServersOnly: input.allowManagedMcpServersOnly }
      : {}),
    ...(typeof input.allowManagedPermissionRulesOnly === 'boolean'
      ? {
          allowManagedPermissionRulesOnly:
            input.allowManagedPermissionRulesOnly,
        }
      : {}),
    ...(parsedLists.askTools ? { askTools: parsedLists.askTools } : {}),
    ...(budgets ? { budgets } : {}),
    ...(parsedLists.deniedCommands
      ? { deniedCommands: parsedLists.deniedCommands }
      : {}),
    ...(parsedLists.deniedMcpServers
      ? { deniedMcpServers: parsedLists.deniedMcpServers }
      : {}),
    ...(parsedLists.deniedSkills
      ? { deniedSkills: parsedLists.deniedSkills }
      : {}),
    ...(parsedLists.deniedTools
      ? { deniedTools: parsedLists.deniedTools }
      : {}),
    ...(typeof input.disableBypassPermissionsMode === 'boolean'
      ? { disableBypassPermissionsMode: input.disableBypassPermissionsMode }
      : {}),
    ...(input.maxInteractionMode !== undefined
      ? { maxInteractionMode: input.maxInteractionMode }
      : {}),
    maxRuntimeMode: input.maxRuntimeMode,
    policyId: input.policyId.trim(),
    ...(input.requireRevisionReceipt !== undefined
      ? {
          requireRevisionReceipt:
            input.requireRevisionReceipt as RevisionReceiptRequirement,
        }
      : {}),
    version: 1,
  });

  return { ok: true, policy };
}
