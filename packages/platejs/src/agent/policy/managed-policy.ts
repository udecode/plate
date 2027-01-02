import { isPlainRecord } from '../../internal/engine-kit';
import { isPrototypeKey } from '../canonical-json';
import { isFiniteNumber } from '../shared';
import { hasUnseenChar } from './context';
import { isOneOf, least } from './order';

export const RUNTIME_MODES = [
  'read-only',
  'propose-only',
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
] as const;
export const INTERACTION_MODES = ['plan', 'default'] as const;

/** How much an agent may do on its own. */
export type AgentRuntimeMode = (typeof RUNTIME_MODES)[number];

/** Whether an agent only plans, or also acts. */
export type AgentInteractionMode = (typeof INTERACTION_MODES)[number];

/** The proof that a revision of an agent needs before it is accepted. */
export type RevisionReceiptRequirement =
  | 'any'
  | 'comparison'
  | 'ink-loop'
  | 'none';

/** How much an agent may change, and how often. */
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

export type PolicyLists = Readonly<{
  allowedCommands?: readonly string[];
  allowedContextKinds?: readonly string[];
  allowedEgressHosts?: readonly string[];
  allowedMcpServers?: readonly string[];
  allowedSkills?: readonly string[];
  allowedTools?: readonly string[];
  askTools?: readonly string[];
  deniedCommands?: readonly string[];
  deniedMcpServers?: readonly string[];
  deniedSkills?: readonly string[];
  deniedTools?: readonly string[];
}>;

/** What an organization lets its agents do. No other layer can loosen it. */
export type ManagedWorkspacePolicyDocument = PolicyLists &
  Readonly<{
    allowManagedMcpServersOnly?: boolean;
    allowManagedPermissionRulesOnly?: boolean;
    budgets?: ManagedBudgetLimits;
    disableBypassPermissionsMode?: boolean;
    maxInteractionMode?: AgentInteractionMode;
    maxRuntimeMode: AgentRuntimeMode;
    policyId: string;
    requireRevisionReceipt?: RevisionReceiptRequirement;
    version: 1;
  }>;

type ParseFailure = Readonly<{
  code:
    | 'invalid-budget'
    | 'invalid-bypass-combination'
    | 'invalid-field'
    | 'invalid-mode'
    | 'invalid-root'
    | 'invalid-string-list'
    | 'invalid-version'
    | 'prototype-pollution-key'
    | 'unknown-key';
  detail: string;
  ok: false;
}>;

const ALLOW_KEYS = [
  'allowedCommands',
  'allowedContextKinds',
  'allowedEgressHosts',
  'allowedMcpServers',
  'allowedSkills',
  'allowedTools',
] as const;
const DENY_KEYS = [
  'deniedCommands',
  'deniedMcpServers',
  'deniedSkills',
  'deniedTools',
] as const;
const LIST_KEYS = [...ALLOW_KEYS, 'askTools', ...DENY_KEYS] as const;
const FLAG_KEYS = [
  'allowManagedMcpServersOnly',
  'allowManagedPermissionRulesOnly',
  'disableBypassPermissionsMode',
] as const;
/** In the order in which a parsed policy is written. */
const POLICY_KEYS = [
  ...ALLOW_KEYS,
  'allowManagedMcpServersOnly',
  'allowManagedPermissionRulesOnly',
  'askTools',
  'budgets',
  ...DENY_KEYS,
  'disableBypassPermissionsMode',
  'maxInteractionMode',
  'maxRuntimeMode',
  'policyId',
  'requireRevisionReceipt',
  'version',
];
export const BUDGET_KEYS = [
  'maxChangeBytes',
  'maxCommitsPerWindow',
  'maxDeletedCharRatio',
  'maxDeletedChars',
  'maxOpsPerCommit',
  'maxRoomAgentCommitsPerWindow',
  'maxTouchedBlocks',
  'windowMs',
] as const;
const RECEIPTS = ['any', 'comparison', 'ink-loop', 'none'] as const;

const MAX_LIST_ITEMS = 256;
const MAX_IDENTIFIER_CHARS = 128;

const compareIn = <T extends string>(
  kind: string,
  order: readonly T[],
  left: T,
  right: T
): number => {
  if (!isOneOf(order, left) || !isOneOf(order, right)) {
    throw new Error(
      `Invalid agent ${kind} mode comparison: "${String(left)}" vs "${String(right)}".`
    );
  }

  return order.indexOf(left) - order.indexOf(right);
};

/** Above zero where the first mode allows more. Throws for an unknown mode. */
export const compareRuntimeModes = (
  left: AgentRuntimeMode,
  right: AgentRuntimeMode
): number => compareIn('runtime', RUNTIME_MODES, left, right);

/** Above zero where the first mode allows more. Throws for an unknown mode. */
export const compareInteractionModes = (
  left: AgentInteractionMode,
  right: AgentInteractionMode
): number => compareIn('interaction', INTERACTION_MODES, left, right);

/** The stricter of two modes. An unknown one counts as the strictest. */
export const minRuntimeMode = (
  left: AgentRuntimeMode,
  right: AgentRuntimeMode
): AgentRuntimeMode => least(RUNTIME_MODES, [left, right]);

/** The stricter of two modes. An unknown one counts as the strictest. */
export const minInteractionMode = (
  left: AgentInteractionMode,
  right: AgentInteractionMode
): AgentInteractionMode => least(INTERACTION_MODES, [left, right]);

/** Whether a requirement asks for at least as much as another. A comparison and an ink loop are different proofs, so neither replaces the other. */
export const isRevisionReceiptTightening = (
  base: RevisionReceiptRequirement,
  candidate: RevisionReceiptRequirement
): boolean =>
  base === candidate ||
  base === 'none' ||
  (base === 'any' && candidate !== 'none');

const refuse = (code: ParseFailure['code'], detail: string): ParseFailure => ({
  code,
  detail,
  ok: false,
});

const isIdentifier = (text: string): boolean =>
  !!text && text.length <= MAX_IDENTIFIER_CHARS && !hasUnseenChar(text);

function findBadKey(
  input: Readonly<Record<string, unknown>>,
  known: readonly string[],
  owner: string
): ParseFailure | null {
  for (const key of Object.getOwnPropertyNames(input)) {
    if (isPrototypeKey(key)) {
      return refuse(
        'prototype-pollution-key',
        `${owner} contains forbidden key "${key}".`
      );
    }
    if (!known.includes(key)) {
      return refuse('unknown-key', `${owner} contains unknown key "${key}".`);
    }
  }

  return null;
}

function readList(value: unknown, field: string): ParseFailure | string[] {
  const fail = (problem: string) =>
    refuse('invalid-string-list', `${field} ${problem}`);

  if (!Array.isArray(value)) return fail('must be an array of strings.');
  if (value.length > MAX_LIST_ITEMS) {
    return fail(`exceeds maximum length of ${MAX_LIST_ITEMS}.`);
  }
  const items = new Set<string>();

  for (const item of value) {
    if (typeof item !== 'string') return fail('entries must be strings.');
    if (!isIdentifier(item.trim())) {
      return fail(
        'contains an empty, oversized, or unsafe control-char entry.'
      );
    }
    items.add(item.trim());
  }

  return [...items];
}

function readBudgets(
  value: unknown
): ParseFailure | Readonly<{ budgets: ManagedBudgetLimits }> {
  const fail = (problem: string) => refuse('invalid-budget', problem);

  if (!isPlainRecord(value)) return fail('budgets must be a plain object.');
  const budgets: Record<string, number> = {};

  for (const [key, raw] of Object.entries(value)) {
    if (raw === undefined) continue;
    const isRatio = key === 'maxDeletedCharRatio';

    if (!isFiniteNumber(raw) || raw <= 0) {
      return fail(`budgets.${key} must be a finite positive number.`);
    }
    if (isRatio && raw > 1) return fail(`budgets.${key} must be <= 1.`);
    if (!isRatio && raw < 1) return fail(`budgets.${key} must be >= 1.`);
    budgets[key] = isRatio ? raw : Math.floor(raw);
  }

  return { budgets };
}

/** Reads a policy that came from outside. A key or a value that it does not know fails the whole policy. */
export function parseManagedWorkspacePolicy(
  input: unknown
):
  | ParseFailure
  | Readonly<{ ok: true; policy: ManagedWorkspacePolicyDocument }> {
  if (!isPlainRecord(input)) {
    return refuse(
      'invalid-root',
      'Managed workspace policy must be a plain object.'
    );
  }
  const badKey = findBadKey(input, POLICY_KEYS, 'Managed policy');

  if (badKey) return badKey;
  const policyId =
    typeof input.policyId === 'string' ? input.policyId.trim() : '';

  if (input.version !== 1) {
    return refuse('invalid-version', 'Managed policy version must be 1.');
  }
  if (!isIdentifier(policyId)) {
    return refuse('invalid-field', 'policyId must be a non-empty safe string.');
  }
  if (!isOneOf(RUNTIME_MODES, input.maxRuntimeMode)) {
    return refuse(
      'invalid-mode',
      'maxRuntimeMode must be a valid AgentRuntimeMode.'
    );
  }
  if (
    input.maxInteractionMode !== undefined &&
    !isOneOf(INTERACTION_MODES, input.maxInteractionMode)
  ) {
    return refuse(
      'invalid-mode',
      'maxInteractionMode must be "plan" or "default".'
    );
  }
  for (const key of FLAG_KEYS) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      return refuse('invalid-field', `${key} must be a boolean.`);
    }
  }
  if (
    input.disableBypassPermissionsMode === true &&
    input.maxRuntimeMode === 'full-access'
  ) {
    return refuse(
      'invalid-bypass-combination',
      'disableBypassPermissionsMode cannot be true when maxRuntimeMode is "full-access".'
    );
  }
  if (
    input.requireRevisionReceipt !== undefined &&
    !isOneOf(RECEIPTS, input.requireRevisionReceipt)
  ) {
    return refuse(
      'invalid-field',
      'requireRevisionReceipt must be "none", "ink-loop", "comparison", or "any".'
    );
  }
  const parsed: Record<string, unknown> = { ...input, policyId };

  for (const key of LIST_KEYS) {
    if (input[key] === undefined) continue;
    const list = readList(input[key], key);

    if (!Array.isArray(list)) return list;
    parsed[key] =
      key === 'allowedEgressHosts'
        ? list.map((host) => host.toLowerCase())
        : list;
  }
  if (input.budgets !== undefined) {
    const result =
      (isPlainRecord(input.budgets)
        ? findBadKey(input.budgets, BUDGET_KEYS, 'budgets')
        : null) ?? readBudgets(input.budgets);

    if ('code' in result) return result;
    parsed.budgets = result.budgets;
  }

  return {
    ok: true,
    policy: Object.freeze(
      Object.fromEntries(
        POLICY_KEYS.filter((key) => parsed[key] !== undefined).map((key) => [
          key,
          parsed[key],
        ])
      )
    ) as ManagedWorkspacePolicyDocument,
  };
}
